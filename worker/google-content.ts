import { lookup } from "node:dns/promises";
import { get } from "node:https";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import robots from "robots-parser";
import { parseHTML } from "linkedom";
import { Readability } from "@mozilla/readability";
import { clean } from "../lib/google-feed";

const agent = "OpportunityFeedBot";
export const publicAddress = (ip: string) =>
  ipaddr.isValid(ip) && ipaddr.parse(ip).range() === "unicast";
export function approved(url: URL) {
  const host = url.hostname;
  return (
    url.protocol === "https:" &&
    !url.port &&
    !url.username &&
    !url.password &&
    !isIP(host) &&
    /^[a-z0-9.-]+\.[a-z]+$/.test(host) &&
    !/(^|\.)(google\.com|linkedin\.com|local|internal|localhost)$/.test(host) &&
    (process.env.GOOGLE_ALERTS_EXTRACT_ALLOWED_HOSTS || "")
      .split(",")
      .map((s) => s.trim())
      .includes(host)
  );
}
async function read(url: URL, signal: AbortSignal) {
  if (!approved(url)) throw Error();
  const ips = await lookup(url.hostname, { all: true });
  if (!ips.length || ips.some((i) => !publicAddress(i.address))) throw Error();
  const ip = ips[0];
  return new Promise<{ body: string; location?: string; type: string }>(
    (resolve, reject) => {
      const req = get(
        url,
        {
          signal,
          agent: false,
          family: ip.family,
          lookup: (_, __, done) => done(null, ip.address, ip.family),
          headers: { "User-Agent": agent, "Accept-Encoding": "identity" },
        },
        (res) => {
          const type = res.headers["content-type"]?.split(";")[0] || "";
          if (
            [301, 302, 303, 307, 308].includes(res.statusCode || 0) &&
            res.headers.location
          ) {
            res.destroy();
            resolve({ location: res.headers.location, body: "", type });
            return;
          }
          if (
            res.statusCode !== 200 ||
            !["text/html", "text/plain"].includes(type) ||
            res.headers["content-encoding"] ||
            res.headers["x-robots-tag"]?.includes("noai")
          ) {
            res.destroy();
            reject(Error());
            return;
          }
          const parts: Buffer[] = [];
          let n = 0;
          res
            .on("error", reject)
            .on("data", (b: Buffer) => {
              if ((n += b.length) > 2097152) {
                res.destroy();
                reject(Error());
              } else parts.push(b);
            })
            .on("end", () =>
              resolve({ body: Buffer.concat(parts).toString(), type }),
            );
        },
      );
      req.on("error", reject);
    },
  );
}
export function extractText(body: string, type: string) {
  if (
    /captcha|sign in to (continue|read)|subscribe to (read|continue)/i.test(
      body,
    )
  )
    return;
  if (type === "text/plain")
    return { text: clean(body).slice(0, 8000), method: "plain" };
  const { document } = parseHTML(body);
  if (document.querySelector("input[type=password],.paywall")) return;
  document
    .querySelectorAll(
      "nav,footer,script,style,aside,blockquote,.signature,.comments,.reply,.ad",
    )
    .forEach((n) => n.remove());
  const posts = document.querySelectorAll('article,[itemprop="articleBody"]');
  const first = document.querySelector('[data-post-number="1"]');
  if (!first && posts.length > 1) return;
  const original = first || posts[0];
  const text =
    original?.textContent ||
    new Readability(document as unknown as Document).parse()?.textContent;
  if (text)
    return {
      text: clean(text).slice(0, 8000),
      method: original ? "post" : "readability",
    };
}
export async function extract(raw: string) {
  try {
    const signal = AbortSignal.timeout(15000);
    let url = new URL(raw);
    if (!approved(url)) return;
    const policy = new URL("/robots.txt", url);
    const rules = await read(policy, signal);
    if (rules.location || rules.type !== "text/plain") return;
    const robot = robots(policy.href, rules.body);
    if ((robot.getCrawlDelay(agent) || 0) > 0) return;
    for (let i = 0; i <= 3; i++) {
      if (
        url.origin !== policy.origin ||
        !approved(url) ||
        !robot.isAllowed(url.href, agent)
      )
        return;
      const r = await read(url, signal);
      if (!r.location) return extractText(r.body, r.type);
      url = new URL(r.location, url);
    }
  } catch {
    return;
  }
}
