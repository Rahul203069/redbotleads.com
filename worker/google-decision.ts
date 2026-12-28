import { z } from "zod";
import { extract, publicAddress } from "./google-content";
import { lookup } from "node:dns/promises";
import type { GoogleAlertOpportunity } from "../generated/prisma/client";

const fact = z.string().max(350).nullable(),
  flag = z.boolean().nullable();
export const resultSchema = z.strictObject({
  decision: z.enum(["reject", "needs_content", "review", "qualify"]),
  buyer_type: fact,
  company: fact,
  commercial_buyer: flag,
  international_scope: flag,
  active_need: flag,
  actionable: flag,
  completed: flag,
  ongoing: flag,
  tender: flag,
  relative_timing: flag,
  services: z.array(z.string().max(100)).max(10),
  origin: fact,
  destination: fact,
  cargo: fact,
  volume: fact,
  recurring: flag,
  deadline: fact,
  timing_text: fact,
  pain_point: fact,
  language: fact,
  evidence: z.array(z.string().trim().min(5).max(500)).max(5),
  reason: z.string().min(1).max(600),
});
export type Decision = z.infer<typeof resultSchema>;
const norm = (s: string) => s.replace(/\s+/g, " ").trim();
export function gate(
  a: Decision,
  text: string | null,
  published: Date | null,
  days: number,
  tenders: boolean,
  now = Date.now(),
) {
  if (a.completed) return "reject";
  if (a.tender) return tenders ? "review" : "reject";
  if (a.decision !== "qualify") return a.decision;
  if (
    !a.active_need ||
    !a.commercial_buyer ||
    !a.international_scope ||
    !a.actionable ||
    !a.evidence.length ||
    (text !== null && !a.evidence.every((q) => norm(text).includes(norm(q))))
  )
    return "review";
  const deadline = a.deadline ? Date.parse(a.deadline + "T23:59:59Z") : 0;
  if (a.deadline && !Number.isFinite(deadline)) return "review";
  if (deadline && deadline < now) return "reject";
  if (
    (a.relative_timing && !published) ||
    (published && published.getTime() > now)
  )
    return "review";
  if (
    (!published || now - published.getTime() > days * 86400000) &&
    !deadline &&
    !a.ongoing
  )
    return "review";
  return "qualify";
}
export type Ask = (
  text: string,
  final: boolean,
  repair: boolean,
) => Promise<{ model: string; content: string }>;
export async function classify(
  o: Pick<
    GoogleAlertOpportunity,
    "title" | "snippet" | "canonical" | "published"
  >,
  days: number,
  tenders: boolean,
  ask: Ask,
  fetchPage = extract,
) {
  let text = [o.title, o.snippet].filter(Boolean).join("\n"),
    method: string | null = null,
    extraction = "skipped",
    model = "";
  for (const final of [false, true]) {
    let a: Decision | undefined;
    for (const repair of [false, true]) {
      const r = await ask(text, final, repair);
      model = r.model;
      try {
        a = resultSchema.parse(JSON.parse(r.content));
        break;
      } catch {
        continue;
      }
    }
    if (!a) break;
    if (a.decision === "needs_content" && !final) {
      const page = await fetchPage(o.canonical);
      if (!page?.text) {
        extraction = "unavailable";
        break;
      }
      extraction = "success";
      method = page.method;
      text = page.text;
      continue;
    }
    const d = gate(a, text, o.published, days, tenders);
    const state = d === "needs_content" ? "review" : d;
    return {
      state,
      reason:
        state === a.decision
          ? a.reason
          : "Eligibility or evidence check failed",
      analysis: a,
      extraction,
      method,
      model,
    };
  }
  return {
    state: "review",
    reason: "Insufficient content or invalid response",
    method,
    model,
    extraction,
  };
}
export async function isPublicLink(link: string) {
  try {
    const u = new URL(link);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.port)
      return false;
    const answers = await lookup(u.hostname, { all: true });
    return answers.length > 0 && answers.every((a) => publicAddress(a.address));
  } catch {
    return false;
  }
}
export function message(a: Decision, url: string, published: Date | null) {
  return (
    [
      "Google Alerts ? " + new URL(url).hostname,
      [a.origin, a.destination].filter(Boolean).join(" ? "),
      a.cargo,
      a.volume,
      a.services.join(", "),
      a.recurring ? "Recurring" : null,
      a.timing_text,
      a.deadline,
      a.reason,
      published?.toISOString().slice(0, 10),
    ]
      .filter(Boolean)
      .join("\n")
      .slice(0, 2000) +
    "\n" +
    url
  );
}
