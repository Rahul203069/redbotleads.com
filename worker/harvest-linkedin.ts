import { z } from "zod";
import { createTwitterApifyClient } from "./twitter-apify";
import type { LinkedinQuery } from "@/lib/linkedin-query-input";

export type LinkedinKind = "posts" | "jobs";
export type LinkedinItem = {
  externalId: string;
  query: string;
  type: "POST" | "JOB";
  title: string | null;
  body: string;
  author: string | null;
  authorProfileUrl: string | null;
  companyName: string | null;
  companyLinkedinUrl: string | null;
  companyWebsite: string | null;
  url: string;
  createdUtc: Date;
  rawJson: Record<string, unknown>;
};

export type Observation = {
  position: number;
  query?: string;
  externalId?: string;
  publishedAt?: Date;
  disposition: string;
};
const identity = z.object({ query: z.object({ search: z.string() }) });
const nullableText = z.string().nullish();
const postRow = z.object({
  id: z.string().regex(/^\d+$/), linkedinUrl: z.string().url(), content: z.string().min(1),
  postedAt: z.object({ date: z.string() }),
  author: z.object({ name: nullableText, linkedinUrl: nullableText, type: nullableText, website: nullableText }).nullish(),
  query: z.object({ search: z.string() }),
});
const jobRow = z.object({
  id: z.string().regex(/^\d+$/), linkedinUrl: z.string().url(), title: z.string().min(1),
  postedDate: z.string(), descriptionText: nullableText,
  company: z.object({ name: nullableText, linkedinUrl: nullableText, website: nullableText }).nullish(),
  query: z.object({ search: z.string(), location: nullableText }),
});

export const normalizedSearch = (query: string) => query.replace(/\\"/g, '"');

export function getLinkedinJobDateFilter(since: number, now: number) {
  const age = now - since;
  return age <= 86400 ? "24h" : age <= 7 * 86400 ? "week" : "month";
}

export function evaluateHarvestRun(kind: LinkedinKind, status: string, rows: unknown[], log: string, entries: LinkedinQuery[], since: number, until: number, maxItems: number) {
  const items: LinkedinItem[] = [];
  const counts = new Map<string, number>();
  const completed = new Map<string, number>();
  let invalid = false;
  const observations: Observation[] = [];
  for (const [index, row] of rows.entries()) {
    const observation: Observation = { position: index + 1, disposition: "INVALID" };
    if (kind === "posts") {
      observations.push(observation);
      const partial = identity.safeParse(row);
      if (partial.success) {
        const search = normalizedSearch(partial.data.query.search);
        if (entries.some(e => e.query === search)) observation.query = search;
      }
    }
    if (!row || typeof row !== "object" || Array.isArray(row)) { invalid = true; continue; }
    const parsed = kind === "posts" ? postRow.safeParse(row) : jobRow.safeParse(row);
    if (!parsed.success) { invalid = true; continue; }
    const data = parsed.data;
    const query = normalizedSearch(data.query.search);
    if (!entries.some((entry) => entry.query === query)) { invalid = true; continue; }
    counts.set(query, (counts.get(query) ?? 0) + 1);
    if ("content" in data) {
      const date = new Date(data.postedAt.date);
      if (!Number.isFinite(date.getTime())) { invalid = true; continue; }
      observation.externalId = "urn:li:activity:" + data.id;
      observation.publishedAt = date;
      if (date.getTime() < since * 1000 || date.getTime() >= until * 1000) {
        observation.disposition = "OUTSIDE_WINDOW";
        continue;
      }
      observation.disposition = "ELIGIBLE";
      items.push({ externalId: `urn:li:activity:${data.id}`, query, type: "POST", title: null, body: data.content,
        author: data.author?.name ?? null, authorProfileUrl: data.author?.linkedinUrl ?? null,
        companyName: data.author?.type === "company" ? data.author.name ?? null : null,
        companyLinkedinUrl: data.author?.type === "company" ? data.author.linkedinUrl ?? null : null,
        companyWebsite: data.author?.type === "company" ? data.author.website ?? null : null,
        url: data.linkedinUrl, createdUtc: date, rawJson: row as Record<string, unknown> });
    } else {
      const requested = entries[0];
      if ("location" in requested && data.query.location && data.query.location.toLowerCase() !== requested.location.toLowerCase()) {
        invalid = true;
        continue;
      }
      const date = new Date(data.postedDate);
      if (!Number.isFinite(date.getTime())) { invalid = true; continue; }
      if (date.getTime() < since * 1000 || date.getTime() >= until * 1000) continue;
      items.push({ externalId: `urn:li:jobPosting:${data.id}`, query, type: "JOB", title: data.title, body: data.descriptionText ?? "",
        author: data.company?.name ?? null, authorProfileUrl: null, companyName: data.company?.name ?? null,
        companyLinkedinUrl: data.company?.linkedinUrl ?? null, companyWebsite: data.company?.website ?? null,
        url: data.linkedinUrl, createdUtc: date, rawJson: row as Record<string, unknown> });
    }
  }
  if (kind === "posts") {
    for (const line of log.split(/\r?\n/)) {
      const report = line.match(/Scraped posts for (\{.*\})\. Posts found (\d+)\. Progress:/);
      if (!report) continue;
      try {
        const query = normalizedSearch(z.object({ search: z.string() }).parse(JSON.parse(report[1])).search);
        completed.set(query, Number(report[2]));
      } catch { invalid = true; }
    }
  } else {
    // Jobs run one query/location pair at a time, so the final count belongs to that pair.
    const reports = [...log.matchAll(/Finished scraping jobs\. Scraped pages: (\d+)\. Scraped items: (\d+)\./g)];
    if (reports.length === 1 && entries.length === 1 && Number(reports[0][1]) < 40) completed.set(entries[0].query, Number(reports[0][2]));
  }
  const failed = status !== "SUCCEEDED" || invalid || /\s(?:\[ERROR\]|ERROR\s)|Unsupported input|free (?:user|plan).*limit|quota exceeded/i.test(log.replace(/Scraped posts for \{.*\}/g, ""));
  const reachedLimits = [...log.matchAll(/Reached maxPosts limit: (\d+)/g)].map((match) => Number(match[1]));
  const effectiveLimit = Math.min(maxItems, ...reachedLimits);
  const complete = new Set(entries.filter((entry) => {
    const count = completed.get(entry.query);
    return !failed && count !== undefined && count === (counts.get(entry.query) ?? 0) && count < effectiveLimit;
  }).map((entry) => entry.query));
  return { observations, completed, effectiveLimit, items, complete, capped: [...completed.values()].some((count) => count >= effectiveLimit), invalid, returned: rows.length };
}

export function createHarvestClient(token: string, signal: AbortSignal, fetcher = fetch) {
  const apify = createTwitterApifyClient(token, signal, fetcher);
  return {
    async recoverStart(started: number, since: number, queries: string[], limit: number) {
      const response = await apify.request("/acts/harvestapi~linkedin-post-search/runs?desc=true&limit=100");
      const runs = z.object({ data:z.object({items:z.array(z.object({
        id:z.string(),startedAt:z.string(),defaultKeyValueStoreId:z.string(),
      }))}) }).parse(response);
      const matches: string[] = [];
      for (const run of runs.data.items) {
        const delta = Date.parse(run.startedAt) / 1000 - started;
        if (!Number.isFinite(delta) || delta < -10 || delta > 120) continue;
        const input = await apify.request(`/key-value-stores/${encodeURIComponent(run.defaultKeyValueStoreId)}/records/INPUT`,undefined,true);
        if (!input || typeof input !== "object") continue;
        const params = input as Record<string,unknown>;
        if (params.maxPosts === limit && params.postedLimitDate === new Date(since*1000).toISOString()
          && JSON.stringify(params.searchQueries) === JSON.stringify(queries)) matches.push(run.id);
      }
      return matches.length === 1 ? matches[0] : undefined;
    },
    async start(kind: LinkedinKind, entries: LinkedinQuery[], since: number, maxItems: number, until = Math.floor(Date.now() / 1000)) {
      const searchQueries = entries.map((entry) => entry.query);
      if (kind === "jobs" && (entries.length !== 1 || !("location" in entries[0]))) throw new Error("A LinkedIn job search requires one query and location");
      const cap = kind === "posts" ? entries.length * (maxItems * 0.002 + 0.001) + 0.001 : maxItems * 0.001 + 0.002;
      const input = kind === "posts" ? {
        searchQueries, postedLimitDate: new Date(since * 1000).toISOString(), sortBy: "date",
        maxPosts: maxItems, scrapeComments: false, scrapeReactions: false,
      } : {
        searchQueries, locations: [(entries[0] as LinkedinQuery & { location: string }).location],
        postedLimit: getLinkedinJobDateFilter(since, until), maxItems,
      };
      return apify.start(`harvestapi~linkedin-${kind === "posts" ? "post" : "job"}-search`,
        new URLSearchParams({ timeout: "600", maxTotalChargeUsd: cap.toFixed(5) }), input);
    },
    async collect(runId: string, kind: LinkedinKind, entries: LinkedinQuery[], since: number, until: number, maxItems: number) {
      const run = await apify.wait(runId);
      const [rows, log] = await Promise.all([apify.dataset(run.defaultDatasetId), apify.logs(runId)]);
      return { run, ...evaluateHarvestRun(kind, run.status, rows, `${log}\n${run.statusMessage ?? ""}`, entries, since, until, maxItems) };
    },
  };
}
