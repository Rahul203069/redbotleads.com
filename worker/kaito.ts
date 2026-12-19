import { createTwitterApifyClient, normalizeTwitterRows, type TwitterScrapeResult } from "./twitter-apify";
import type { TwitterWindow } from "./twitter-poll-state";
import { setTimeout as sleep } from "node:timers/promises";

const ACTOR = "kaitoeasyapi~twitter-x-data-tweet-scraper-pay-per-result-cheapest";
const FREE_PLAN_COOLDOWN_MS = 60 * 60_000;
// Kaito support recommends 20 items and a timestamp-bounded Latest search.
export const KAITO_MAX_ITEMS = 20;

export function buildKaitoSearchTerm(window: TwitterWindow) {
  if (window.queries.length !== 1 || window.since >= window.until) {
    throw new Error("Kaito requires one search term and a valid time window");
  }
  return `${window.queries[0]} since_time:${window.since} until_time:${window.until}`;
}

function readRunSummary(log: string) {
  const summary = log.split(/\r?\n/).findLast((line) => line.includes("[RunSummary]"));
  if (!summary) return null;
  const fields = Object.fromEntries([...summary.matchAll(/\b(\w+)=([^\s]+)/g)].map((match) => [match[1], match[2]]));
  const numeric = ["real", "mock", "gw_calls", "gw_fails", "r1_calls", "r1_fails", "r2_calls", "r2_fails", "r3_calls", "capped", "unrec_pages"];
  if (numeric.some((key) => !/^\d+$/.test(fields[key] ?? ""))) return null;
  // Kaito's live summary does not emit r3_fails when route three is unused.
  const r3Failures = fields.r3_fails ?? (Number(fields.r3_calls) === 0 ? "0" : "");
  if (!/^\d+$/.test(r3Failures)) return null;
  return {
    status: fields.status,
    real: Number(fields.real),
    mock: Number(fields.mock),
    calls: Number(fields.gw_calls) + Number(fields.r1_calls) + Number(fields.r2_calls) + Number(fields.r3_calls),
    failures: Number(fields.gw_fails) + Number(fields.r1_fails) + Number(fields.r2_fails) + Number(r3Failures),
    capped: Number(fields.capped),
    unreadPages: Number(fields.unrec_pages),
  };
}

export function evaluateKaitoResult(status: string, rows: unknown[], log: string, window: TwitterWindow, maxItems: number): TwitterScrapeResult {
  const { tweets, tweetRows, invalidTweetRows, outsideWindow } = normalizeTwitterRows(rows, window, window.queries[0]);
  const summary = readRunSummary(log);
  const stoppedEarly = /guardrail\/fatal stop|stopping remaining terms early/i.test(log);
  const result = { tweets, complete: false, capped: false, failedQueries: [] };

  if (summary && summary.mock > 0) return { ...result, tweets: [], reason: "kaito_mock_results" };
  if (status !== "SUCCEEDED") {
    return { ...result, tweets: summary ? tweets : [], reason: status === "TIMED-OUT" ? "deadline_reached" : status };
  }
  if (!summary) return { ...result, tweets: [], reason: "missing_or_invalid_run_report" };
  if (summary.status === "FREE_QUEUE_BUSY_SKIP") {
    return { ...result, tweets: [], reason: "kaito_free_plan_limit", providerBusy: true };
  }
  if (stoppedEarly || summary.failures > 0 || summary.unreadPages > 0) {
    return { ...result, reason: "kaito_incomplete_read", providerBusy: summary.failures > 0 };
  }
  if (summary.real !== rows.length || tweetRows !== rows.length || invalidTweetRows > 0) {
    return { ...result, reason: "dataset_report_mismatch" };
  }
  if (outsideWindow > 0) return { ...result, reason: "kaito_outside_window" };
  if (summary.calls === 0) return { ...result, reason: "kaito_no_search_read" };
  if (summary.real >= maxItems) return { ...result, capped: true, reason: "requested_limit_reached" };
  if (summary.capped > 0) return { ...result, reason: "kaito_incomplete_read" };
  const complete = (summary.status === "SUCCEEDED" && summary.real > 0)
    || (summary.status === "CLEAN_EMPTY" && summary.real === 0);
  return { ...result, complete, reason: complete ? "source_exhausted" : "kaito_incomplete_read" };
}

export function createKaitoClient(token: string, signal: AbortSignal, fetcher = fetch) {
  const apify = createTwitterApifyClient(token, signal, fetcher);
  return {
    async start(window: TwitterWindow, maxItems: number, timeoutSeconds = 120) {
      return apify.start(ACTOR, new URLSearchParams({
        build: "latest", timeout: String(timeoutSeconds), maxItems: String(maxItems), maxTotalChargeUsd: "0.01",
      }), {
        searchTerms: [buildKaitoSearchTerm(window)],
        queryType: "Latest",
        maxItems,
      });
    },
    async collect(runId: string, window: TwitterWindow, maxItems: number) {
      const run = await apify.wait(runId);
      const [rows, initialLog] = await Promise.all([apify.dataset(run.defaultDatasetId), apify.logs(runId)]);
      // Apify's final log may not have propagated when Actor status first becomes terminal.
      let log = initialLog;
      for (const delay of [500, 1000, 2000, 4000]) {
        if (readRunSummary(log)) break;
        await sleep(delay, undefined, { signal });
        log = await apify.logs(runId);
      }
      const result = evaluateKaitoResult(run.status, rows, log, window, maxItems);
      const quotaReached = result.reason === "kaito_free_plan_limit" || /free plan fair-use limit reached/i.test(run.statusMessage ?? "");
      const finishedAt = run.finishedAt ? Date.parse(run.finishedAt) : Date.now();
      return {
        ...result,
        ...(quotaReached ? {
          tweets: [], complete: false, capped: false, reason: "kaito_free_plan_limit", providerBusy: true,
          retryAt: finishedAt + FREE_PLAN_COOLDOWN_MS,
        } : {}),
        actorDurationMs: run.startedAt && run.finishedAt ? Date.parse(run.finishedAt) - Date.parse(run.startedAt) : null,
      };
    },
  };
}
