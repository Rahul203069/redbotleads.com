import {
  createHash,
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";
import { SaxesParser } from "saxes";
import { parseHTML } from "linkedom";
import { z } from "zod";
import type { PrismaClient } from "../generated/prisma/client";

export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const feed = z
  .string()
  .regex(/^https:\/\/www\.google\.com\/alerts\/feeds\/\d+\/\d+$/);
const row = z
  .object({
    source: z.literal("google_alerts"),
    campaign_id: z.string().trim().min(1),
    category: z.string().trim().min(1).max(200),
    query: z.string().trim().min(1).max(5000),
    rss_url: feed,
    poll_interval_minutes: z.number().int().min(1).max(1440).default(30),
    is_active: z.boolean(),
  })
  .strict();
function key() {
  const bytes = Buffer.from(process.env.GOOGLE_ALERTS_FEED_KEY ?? "", "base64");
  if (bytes.length !== 32) throw Error("Missing feed key");
  return bytes;
}
function seal(url: string, id: string) {
  const iv = randomBytes(12),
    c = createCipheriv("aes-256-gcm", key(), iv);
  c.setAAD(Buffer.from(id));
  return Buffer.concat([iv, c.update(url), c.final(), c.getAuthTag()]).toString(
    "base64",
  );
}
export function openUrl(data: string, id: string) {
  const b = Buffer.from(data, "base64"),
    c = createDecipheriv("aes-256-gcm", key(), b.subarray(0, 12));
  c.setAAD(Buffer.from(id));
  c.setAuthTag(b.subarray(-16));
  return feed.parse(
    Buffer.concat([c.update(b.subarray(12, -16)), c.final()]).toString(),
  );
}
export async function importFeeds(
  db: PrismaClient,
  raw: unknown,
  opts: {
    id: string;
    owner: string;
    label: string;
    policy?: string;
    dry?: boolean;
    override?: boolean;
  },
) {
  const parsed = z.array(row).min(1).safeParse(raw);
  if (!parsed.success)
    throw Error(
      "Invalid input at " +
        parsed.error.issues.map((i) => i.path.join(".")).join(","),
    );
  const rows = parsed.data;
  if (
    !opts.id ||
    !opts.owner ||
    !opts.label ||
    rows.some((r) => r.campaign_id !== opts.label) ||
    new Set(rows.map((r) => r.rss_url)).size !== rows.length
  )
    throw Error("Check campaign mapping or duplicate rows");
  return db.$transaction(
    async (tx) => {
      const campaign = await tx.campaign.findFirstOrThrow({
        where: { id: opts.id, userId: opts.owner },
      });
      if (!opts.policy && !campaign.googleAlertsPolicy && !campaign.description)
        throw Error("Campaign instructions required");
      let existing = 0;
      for (const [i, r] of rows.entries()) {
        const fingerprint = hash(r.rss_url),
          campaignId = campaign.id,
          where = { campaignId_fingerprint: { campaignId, fingerprint } };
        const prior = await tx.googleAlertFeed.findUnique({ where });
        if (prior) {
          existing++;
          openUrl(prior.encryptedUrl, campaignId);
        }
        const fields = {
          encryptedUrl: seal(r.rss_url, campaignId),
          category: r.category,
          query: r.query,
          minutes: r.poll_interval_minutes,
        };
        if (!opts.dry)
          await tx.googleAlertFeed.upsert({
            where,
            create: {
              campaignId,
              fingerprint,
              ...fields,
              active: r.is_active,
              nextPoll: new Date(
                Date.now() +
                  Math.floor((i * fields.minutes * 60000) / rows.length),
              ),
            },
            update: {
              ...fields,
              ...(opts.override ? { active: r.is_active } : {}),
            },
          });
      }
      if (!opts.dry)
        await tx.campaign.update({
          where: { id: campaign.id },
          data: {
            googleAlertsPolicy: opts.policy,
          },
        });
      return {
        total: rows.length,
        existing,
        added: rows.length - existing,
        dry: !!opts.dry,
      };
    },
    { timeout: 30000 },
  );
}
export function destination(raw: string) {
  let u = new URL(raw);
  if (
    ["google.com", "www.google.com"].includes(u.hostname) &&
    u.pathname === "/url"
  )
    u = new URL(u.searchParams.get("url") || u.searchParams.get("q") || "");
  if (
    !/^https?:$/.test(u.protocol) ||
    u.username ||
    u.password ||
    u.port ||
    !u.hostname.includes(".") ||
    /\/alerts\/feeds\//i.test(u.href) ||
    u.href.length > 4096 ||
    /^(www\.)?google\.com$/.test(u.hostname)
  )
    throw Error("Invalid destination");
  const original = u.href;
  for (const k of [...u.searchParams.keys()])
    if (/^(utm_.*|gclid|fbclid|msclkid|mc_eid|mc_cid)$/i.test(k))
      u.searchParams.delete(k);
  const canonical = u.href,
    domain = u.hostname;
  const activity =
    /(^|\.)linkedin\.com$/.test(domain) &&
    canonical.match(/activity[:-](\d+)/)?.[1];
  const linkedinId = activity ? "urn:li:activity:" + activity : null;
  return {
    original,
    canonical,
    domain,
    linkedinId,
    urlHash: hash(linkedinId || canonical),
  };
}
export function clean(s: string) {
  s = s.slice(0, 32000);
  const { document } = parseHTML("<html><body>" + s + "</body></html>");
  document.querySelectorAll("script,style,noscript").forEach((n) => n.remove());
  return (
    document.body.textContent
      ?.replace(/\s+/g, " ")
      .trim()
      .replace(/https?:\/\/\S*\/alerts\/feeds\/\S*/gi, "[private]") || ""
  );
}
const date = (s: string) =>
  Number.isFinite(Date.parse(s)) ? new Date(s) : null;
function entry(r: Record<string, string>) {
  const url = destination(r.alt || r.link || "");
  const title = clean(r.title || "").slice(0, 500) || null,
    snippet =
      clean(r.summary || r.content || r.encoded || r.description || "").slice(
        0,
        3000,
      ) || null;
  const guid = r.id || r.guid;
  return {
    ...url,
    title,
    snippet,
    externalId:
      guid && !guid.includes("/alerts/feeds/") && guid.length < 512
        ? guid
        : hash(guid || JSON.stringify([url.original, title])),
    contentHash: hash(JSON.stringify([title, snippet])),
    feedDate: date(r.updated || r.published || r.pubdate),
    published: date(r.published || r.pubdate),
  };
}
export function parseFeed(xml: string) {
  const parser = new SaxesParser({ xmlns: true }),
    stack: string[] = [],
    items: ReturnType<typeof entry>[] = [],
    bad: number[] = [];
  let valid = false,
    record: Record<string, string> | undefined,
    depth = 0;
  parser.on("doctype", () => {
    throw Error("DTD");
  });
  parser.on("opentag", (tag) => {
    if (items.length + bad.length >= 2000) throw Error("Entry limit");
    const name = tag.local.toLowerCase(),
      parent = stack.at(-1);
    stack.push(name);
    if (stack.length > 64) throw Error("Depth");
    if (stack.join("/") === "feed" || stack.join("/") === "rss/channel")
      valid = true;
    if (
      (parent === "feed" && name === "entry" && stack.length === 2) ||
      stack.join("/") === "rss/channel/item"
    ) {
      record = {};
      depth = stack.length;
    } else if (
      record &&
      stack.length === depth + 1 &&
      name === "link" &&
      tag.attributes.href &&
      (!tag.attributes.rel || tag.attributes.rel.value === "alternate")
    )
      record.alt = tag.attributes.href.value;
  });
  function text(t: string) {
    if (record && stack.length > depth) {
      const k = stack[depth];
      if (
        [
          "title",
          "id",
          "guid",
          "link",
          "updated",
          "published",
          "pubdate",
          "summary",
          "content",
          "encoded",
          "description",
        ].includes(k)
      )
        record[k] = (record[k] || "") + t;
    }
  }
  parser.on("text", text);
  parser.on("cdata", text);
  parser.on("closetag", () => {
    if (record && stack.length === depth) {
      try {
        items.push(entry(record));
      } catch {
        bad.push(items.length + bad.length);
      }
      record = undefined;
    }
    stack.pop();
  });
  parser.write(xml).close();
  if (!valid) throw Error("Invalid feed");
  return { items, bad };
}
export async function limited(response: Response) {
  if (!response.body) throw Error("Missing body");
  const reader = response.body.getReader(),
    chunks: Buffer[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((size += value.length) > 2097152) {
      await reader.cancel();
      throw Error("Too large");
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString();
}
export async function requestFeed(
  f: {
    encryptedUrl: string;
    campaignId: string;
    etag: string | null;
    modified: string | null;
  },
  http = fetch,
) {
  const res = await http(openUrl(f.encryptedUrl, f.campaignId), {
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: {
      ...(f.etag ? { "If-None-Match": f.etag } : {}),
      ...(f.modified ? { "If-Modified-Since": f.modified } : {}),
    },
  });
  if (res.status !== 200) {
    await res.body?.cancel();
    return {
      status: res.status,
      items: undefined,
      retry: res.headers.get("retry-after"),
    };
  }
  const parsed = parseFeed(await limited(res));
  return {
    status: 200,
    ...parsed,
    etag: res.headers.get("etag"),
    modified: res.headers.get("last-modified"),
  };
}
