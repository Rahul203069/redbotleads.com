import { z } from "zod";
import { parseApifyAccounts, ApifyHttpError, isCreditLimit, orderedAccounts, accountExhausted, accountSelected, splitApifyRunRef } from "./apify-accounts";

import { splitTwitterWindow, type TwitterWindow } from "./twitter-poll-state";

const APIFY_API = "https://api.apify.com/v2";
const PAGE_SIZE = 250;
const runSchema = z.object({ data: z.object({
  id: z.string(),
  status: z.string(),
  statusMessage: z.string().nullish(),
  startedAt: z.iso.datetime({ offset: true }).nullish(),
  finishedAt: z.iso.datetime({ offset: true }).nullish(),
  defaultDatasetId: z.string(),
  // Billing is optional. A change in provider metadata must never fail a scrape.
  usageTotalUsd: z.number().optional().catch(undefined),
  chargedEventCounts: z.record(z.string(), z.number()).optional().catch(undefined),
  pricingInfo: z.unknown().optional(),
  defaultKeyValueStoreId: z.string(),
}) });
const activeStatuses = new Set(["READY", "RUNNING", "TIMING-OUT", "ABORTING"]);

export type CollectedTweet = {
  externalId: string;
  type: "POST" | "COMMENT";
  body: string;
  author: string | null;
  url: string;
  createdUtc: Date;
  conversationExternalId: string | null;
  parentExternalId: string | null;
  query: string | null;
};

export type TwitterScrapeResult = {
  tweets: CollectedTweet[];
  complete: boolean;
  capped: boolean;
  reason: string;
  failedQueries: string[];
  providerBusy?: boolean;
  retryAt?: number;
};

export async function recoverTwitterWindow(
  window: TwitterWindow,
  tweets: Map<string, CollectedTweet>,
  scrape: (window: TwitterWindow) => Promise<{ result: TwitterScrapeResult; retry: () => Promise<void> }>,
  onError: (error: unknown) => void,
): Promise<Set<string>> {
  try {
    const { result, retry } = await scrape(window);
    for (const tweet of result.tweets) {
      const previous = tweets.get(tweet.externalId);
      if (!previous || (!previous.query && tweet.query)) tweets.set(tweet.externalId, tweet);
    }
    if (result.complete) return new Set(window.queries);

    if (result.providerBusy || (result.reason === "deadline_reached" && result.tweets.length === 0)) {
      await retry();
      return result.failedQueries.length > 0
        ? new Set(window.queries.filter((query) => !result.failedQueries.includes(query)))
        : new Set();
    }

    if (result.capped || result.reason === "deadline_reached") {
      const [firstWindow, secondWindow] = splitTwitterWindow(window);
      if (!firstWindow || !secondWindow) return new Set();
      const first = await recoverTwitterWindow(firstWindow, tweets, scrape, onError);
      const second = await recoverTwitterWindow(secondWindow, tweets, scrape, onError);
      // A time split needs coverage in both halves. A query split has disjoint targets.
      return firstWindow.since === secondWindow.since
        ? new Set([...first, ...second])
        : new Set([...first].filter((query) => second.has(query)));
    }

    if (result.failedQueries.length > 0 && result.failedQueries.length < window.queries.length) {
      const retryWindow = { ...window, queries: window.queries.filter((query) => result.failedQueries.includes(query)) };
      const recovered = await recoverTwitterWindow(retryWindow, tweets, scrape, onError);
      return new Set(window.queries.filter((query) => !result.failedQueries.includes(query) || recovered.has(query)));
    }

    // An unavailable or inconsistent report should be downloaded again from the same run.
    if (result.reason !== "missing_or_invalid_run_report" && result.reason !== "dataset_report_mismatch") {
      await retry();
    }
  } catch (error) {
    onError(error);
  }
  return new Set();
}

const tweetSchema = z.object({
  id: z.string().regex(/^\d+$/),
  text: z.string(),
  createdAt: z.string(),
  searchTerm: z.string().nullish(),
  input: z.string().nullish(),
  author: z.object({ username: z.string().nullish(), userName: z.string().nullish() }).nullish(),
  authorUsername: z.string().nullish(),
  isReply: z.boolean().nullish(),
  isRetweet: z.boolean().nullish(),
  conversationId: z.string().nullish(),
  inReplyToId: z.string().nullish(),
});

export function normalizeTwitterRows(rows: unknown[], window: TwitterWindow, singleQuery?: string) {
  const tweets: CollectedTweet[] = [];
  let tweetRows = 0;
  let invalidTweetRows = 0;
  let outsideWindow = 0;
  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const parsed = tweetSchema.safeParse(row);
    if (!parsed.success) {
      if ("text" in row || "createdAt" in row) invalidTweetRows++;
      continue;
    }
    tweetRows++;
    const tweet = parsed.data;
    const createdUtc = new Date(tweet.createdAt);
    const timestamp = createdUtc.getTime();
    if (!Number.isFinite(timestamp)) {
      invalidTweetRows++;
      continue;
    }
    if (timestamp < window.since * 1000 || timestamp >= window.until * 1000) {
      outsideWindow++;
      continue;
    }
    if (!tweet.text.trim() || tweet.isRetweet) continue;
    const author = tweet.author?.username || tweet.author?.userName || tweet.authorUsername || null;
    const handle = author && /^[a-zA-Z0-9_]{1,15}$/.test(author) ? author : null;
    const attribution = singleQuery || tweet.searchTerm || tweet.input;
    tweets.push({
      externalId: tweet.id,
      type: tweet.isReply || tweet.inReplyToId ? "COMMENT" : "POST",
      body: tweet.text.trim(),
      author,
      url: handle ? `https://x.com/${handle}/status/${tweet.id}` : `https://x.com/i/web/status/${tweet.id}`,
      createdUtc: createdUtc,
      conversationExternalId: tweet.conversationId ?? null,
      parentExternalId: tweet.inReplyToId ?? null,
      query: attribution && window.queries.includes(attribution) ? attribution : null,
    });
  }
  return { tweets, tweetRows, invalidTweetRows, outsideWindow };
}

export function createTwitterApifyClient(token: string, signal: AbortSignal, fetcher = fetch) {
  const accounts = parseApifyAccounts(token);
  const datasetAccounts = new Map<string, string>();
  const storeAccounts = new Map<string, string>();
  const accountFor = (name?: string) => {
    const account = name ? accounts.find(a => a.name === name) : accounts[0];
    if (!account) throw new Error(`Apify account ${name} is no longer configured`);
    return account;
  };
  async function request(path: string, init?: RequestInit, optional = false, raw = false, name?: string): Promise<unknown> {
    const storeId = path.match(/^\/key-value-stores\/([^/]+)\//)?.[1];
    const account = accountFor(name ?? (storeId ? storeAccounts.get(decodeURIComponent(storeId)) : undefined));
    const response = await fetcher(`${APIFY_API}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${account.token}`, "Content-Type": "application/json" },
      signal: AbortSignal.any([signal, AbortSignal.timeout(40_000)]),
    });
    if (optional && response.status === 404) return undefined;
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new ApifyHttpError(response.status, account.name, path.split("?")[0], isCreditLimit(response.status, body));
    }
    return raw ? response.text() : response.json();
  }

  return {
    request,
    async start(actor: string, options: URLSearchParams, input: Record<string, unknown>) {
      const candidates = orderedAccounts(accounts);
      for (const account of candidates) {
        try {
          const response = await request(`/acts/${actor}/runs?${options}`, {
            method: "POST", body: JSON.stringify(input),
          }, false, false, account.name);
          const id = z.object({ data: z.object({ id: z.string() }) }).parse(response).data.id;
          if (accounts.length === 1 && account.name === "default") return id;
          accountSelected(account.name);
          return `${account.name}~${id}`;
        } catch (error) {
          if (!(error instanceof ApifyHttpError) || accounts.length === 1) throw error;
          let exhausted = error.creditLimit;
          if (!exhausted && error.status === 403) {
            // Some exhausted accounts return a generic forbidden error. Confirm their
            // actual usage against the monthly account limit before rotating.
            const limits = await request("/users/me/limits", undefined, false, false, account.name)
              .then(value => z.object({ data: z.object({
                limits: z.object({ maxMonthlyUsageUsd: z.number().finite() }),
                current: z.object({ monthlyUsageUsd: z.number().finite() }),
              }) }).parse(value).data)
              .catch(() => null);
            exhausted = limits !== null && limits.current.monthlyUsageUsd >= limits.limits.maxMonthlyUsageUsd;
          }
          if (!exhausted) throw error;
          accountExhausted(account.name);
        }
      }
      throw new Error(`Apify credits exhausted for configured accounts: ${accounts.map(a => a.name).join(", ")}`);
    },
    async wait(runId: string) {
      const {id, name} = splitApifyRunRef(runId);
      let run;
      do {
        run = runSchema.parse(await request(`/actor-runs/${encodeURIComponent(id)}?waitForFinish=30`, undefined, false, false, name)).data;
      } while (activeStatuses.has(run.status));
      const account = accountFor(name);
      if (run.status !== "SUCCEEDED" && isCreditLimit(403, run.statusMessage ?? "") && accounts.length > 1) {
        accountExhausted(account.name);
      }
      datasetAccounts.set(run.defaultDatasetId, account.name);
      storeAccounts.set(run.defaultKeyValueStoreId, account.name);
      return run;
    },
    async dataset(datasetId: string) {
      const rows: unknown[] = [];
      const path = `/datasets/${encodeURIComponent(datasetId)}/items`;
      for (let offset = 0; ; offset += PAGE_SIZE) {
        const page = z.array(z.unknown()).parse(await request(`${path}?limit=${PAGE_SIZE}&offset=${offset}`, undefined, false, false, datasetAccounts.get(datasetId)));
        rows.push(...page);
        if (page.length < PAGE_SIZE) return rows;
      }
    },
    async logs(runId: string) {
      const {id, name} = splitApifyRunRef(runId);
      return z.string().parse(await request(`/logs/${encodeURIComponent(id)}`, undefined, false, true, name));
    },
  };
}
