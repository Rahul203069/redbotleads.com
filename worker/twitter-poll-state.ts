import { z } from "zod";

const querySchema = z.looseObject({
  query: z.string().trim().min(1),
  last_scraped_at: z.iso.datetime({ offset: true }).nullable(),
});

export const twitterQueriesSchema = z.array(querySchema);
export type TwitterQuery = z.infer<typeof querySchema>;
export type TwitterWindow = { queries: string[]; since: number; until: number };
export type TwitterBatch = TwitterWindow & { checkpoints: Record<string, string | null> };
export type TwitterScraperProvider = "knowten" | "kaito" | "xquik";
export type TwitterPollState = {
  provider?: TwitterScraperProvider;
  until: number;
  batches: TwitterBatch[];
  finishedBatches: number[];
  runs: Record<string, { id: string; retryAfterAttempt?: number; retryAt?: number }>;
};

export function oldestTwitterCheckpoints(entries: TwitterQuery[]) {
  const byQuery = new Map<string, string | null>();
  for (const { query, last_scraped_at: checkpoint } of entries) {
    const previous = byQuery.get(query);
    // If a query appears twice, cover the older checkpoint before advancing both.
    if (previous === undefined || checkpoint === null
      || (previous !== null && Date.parse(checkpoint) < Date.parse(previous))) {
      byQuery.set(query, checkpoint);
    }
  }
  return byQuery;
}

export function planTwitterBatches(
  entries: TwitterQuery[],
  until: number,
  initialSince: number | undefined,
  overlapSeconds: number,
  batchSize: number,
): TwitterBatch[] {
  const byQuery = oldestTwitterCheckpoints(entries);
  const firstSince = initialSince !== undefined && Number.isSafeInteger(initialSince)
    && initialSince >= 0 && initialSince < until
    ? initialSince
    : Math.max(0, until - 3600);
  const byStart = new Map<number, string[]>();
  for (const [query, checkpoint] of byQuery) {
    const previous = checkpoint === null ? null : Math.floor(Date.parse(checkpoint) / 1000);
    if (previous !== null && previous >= until) continue;
    const since = previous === null ? firstSince : Math.max(0, previous - overlapSeconds);
    const queries = byStart.get(since) ?? [];
    queries.push(query);
    byStart.set(since, queries);
  }

  const batches: TwitterBatch[] = [];
  for (const [since, queries] of byStart) {
    for (let index = 0; index < queries.length; index += batchSize) {
      const batch = queries.slice(index, index + batchSize);
      batches.push({
        since, until, queries: batch,
        checkpoints: Object.fromEntries(batch.map((query) => [query, byQuery.get(query) ?? null])),
      });
    }
  }
  return batches;
}

export function splitTwitterWindow(window: TwitterWindow): TwitterWindow[] {
  if (window.until - window.since > 1) {
    const middle = window.since + Math.floor((window.until - window.since) / 2);
    return [{ ...window, until: middle }, { ...window, since: middle }];
  }
  if (window.queries.length === 1) return [];
  const middle = Math.ceil(window.queries.length / 2);
  return [
    { ...window, queries: window.queries.slice(0, middle) },
    { ...window, queries: window.queries.slice(middle) },
  ];
}
