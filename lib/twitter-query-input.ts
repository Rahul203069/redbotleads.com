import { z } from "zod";

export const TWITTER_QUERY_INPUT_MAX_BYTES = 64 * 1024;
const MAX_STORED_QUERY_LENGTH = 512;
// Xquik adds time and filter operators to each submitted search term.
const MAX_INPUT_QUERY_LENGTH = 440;
const storedTwitterQueries = z.array(z.looseObject({
  query: z.string().trim().min(1).max(MAX_STORED_QUERY_LENGTH),
  last_scraped_at: z.iso.datetime({ offset: true }).nullable(),
})).min(1);
const importQueries = z.array(z.object({ query: z.string() }));

export function hasStoredTwitterQueries(value: unknown) {
  return storedTwitterQueries.safeParse(value).success;
}

export function hasRunnableTwitterQueries(value: unknown) {
  const parsed = storedTwitterQueries.safeParse(value);
  return parsed.success && parsed.data.every(({ query }) => query.length <= MAX_INPUT_QUERY_LENGTH);
}

export function getEditableTwitterQueries(value: unknown): { query: string; last_scraped_at: string | null }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || typeof entry.query !== "string") return [];
    return [{
      query: entry.query,
      last_scraped_at: typeof entry.last_scraped_at === "string" ? entry.last_scraped_at : null,
    }];
  });
}

export function isTwitterScrapingConfigured(campaign: {
  twitter_enabled: boolean;
  twitter_queries: unknown;
  enabledPlatforms: readonly string[];
}) {
  return campaign.twitter_enabled
    && campaign.enabledPlatforms.includes("X")
    && hasStoredTwitterQueries(campaign.twitter_queries);
}

export type TwitterQueryInputResult =
  | { ok: true; queries: string[] }
  | { ok: false; message: string };

function normalizeQueries(lines: string[]): TwitterQueryInputResult {
  const queries = new Set<string>();
  for (const [index, line] of lines.entries()) {
    const query = line.trim();
    if (!query) continue;
    if (/[\r\n]/.test(query)) {
      return { ok: false, message: `Query ${index + 1} must be on a single line.` };
    }
    if (query.length > MAX_INPUT_QUERY_LENGTH) {
      return { ok: false, message: `Query ${index + 1} is longer than ${MAX_INPUT_QUERY_LENGTH} characters. Shorten or split it for X search.` };
    }
    queries.add(query);
  }
  if (queries.size === 0) return { ok: false, message: "Add at least one Twitter query." };
  return { ok: true, queries: [...queries] };
}

export function parseTwitterQueryInput(text: string, format: "text" | "json" = "text"): TwitterQueryInputResult {
  if (new TextEncoder().encode(text).byteLength > TWITTER_QUERY_INPUT_MAX_BYTES) {
    return { ok: false, message: "Keep query lists under 64 KB." };
  }
  if (format === "text") return normalizeQueries(text.split(/\r\n|[\r\n]/));

  let value: unknown;
  try {
    value = JSON.parse(text.trim());
  } catch {
    return { ok: false, message: "This file is not valid JSON." };
  }
  const entries = value && typeof value === "object" && "twitter_queries" in value
    ? value.twitter_queries
    : value;
  const parsed = importQueries.safeParse(entries);
  if (!parsed.success) {
    return { ok: false, message: "Use a twitter_queries list with a query string in each entry." };
  }
  return normalizeQueries(parsed.data.map(({ query }) => query));
}
