import { setTimeout as sleep } from "node:timers/promises";
import { createTwitterApifyClient, normalizeTwitterRows, type TwitterScrapeResult } from "./twitter-apify";
import type { TwitterWindow } from "./twitter-poll-state";

const ACTOR = "knowten~twitter-scraper-ultra";
// The live Actor caps free-plan runs at 200 results. Each search has its own
// limit as well, so a saturated term must be scraped again in smaller windows.
export const KNOWTEN_MAX_ITEMS = 200;
const MAX_ITEMS_PER_TERM = 20;

function readRunReport(log: string) {
  const queries: { count: number; status: string }[] = [];
  let started = 0;
  let total: number | undefined;
  for (const line of log.split(/\r?\n/)) {
    if (line.includes("INFO  [Search] Per-term:")) {
      if (started !== queries.length) return null;
      started++;
    }
    const completed = line.match(/INFO\s+Search '.*' completed with (\d+) records \(status: ([A-Z_]+)\)\.$/);
    if (completed) {
      if (started !== queries.length + 1) return null;
      queries.push({ count: Number(completed[1]), status: completed[2] });
    }
    const summary = line.match(/INFO\s+Process completed\. Total extracted: (\d+)\s*$/);
    if (summary) {
      total = Number(summary[1]);
    }
  }
  return { queries, started, total };
}

export function evaluateKnowtenResult(status: string, rows: unknown[], log: string, window: TwitterWindow, maxItems: number): TwitterScrapeResult {
  const fullTextRows = rows.map((row) => {
    if (row && typeof row === "object" && "fullText" in row && typeof row.fullText === "string" && row.fullText.trim()) {
      return { ...row, text: row.fullText };
    }
    return row;
  });
  const { tweets, tweetRows, invalidTweetRows, outsideWindow } = normalizeTwitterRows(
    fullTextRows, window, window.queries.length === 1 ? window.queries[0] : undefined,
  );
  const report = readRunReport(log);
  const result = { tweets, complete: false, capped: false, failedQueries: [] };
  if (status !== "SUCCEEDED") {
    return { ...result, reason: status === "TIMED-OUT" ? "deadline_reached" : status };
  }
  if (!report || report.total === undefined || report.started > window.queries.length) {
    return { ...result, reason: "missing_or_invalid_run_report" };
  }
  const reportedCount = report.queries.reduce((count, query) => count + query.count, 0);
  if (report.total !== rows.length || reportedCount !== rows.length || tweetRows !== rows.length || invalidTweetRows > 0) {
    return { ...result, reason: "dataset_report_mismatch" };
  }
  if (outsideWindow > 0) return { ...result, reason: "knowten_outside_window" };

  const perTermLimit = Math.min(MAX_ITEMS_PER_TERM, maxItems);
  const capped = rows.length >= maxItems || report.queries.some(({ count, status }) =>
    count >= perTermLimit || /(?:MAX|LIMIT|CAP)_/.test(status));
  if (capped) return { ...result, capped: true, reason: "requested_limit_reached" };

  // Searches run sequentially. A remaining or failed term cannot advance its
  // checkpoint just because the Actor returned SUCCEEDED for the overall run.
  const failedQueries = window.queries.filter((_, index) => report.queries[index]?.status !== "NO_MORE_RESULTS");
  return {
    ...result,
    complete: failedQueries.length === 0,
    failedQueries,
    reason: failedQueries.length === 0 ? "source_exhausted" : "knowten_incomplete_read",
  };
}

export function createKnowtenClient(token: string, signal: AbortSignal, fetcher = fetch) {
  const apify = createTwitterApifyClient(token, signal, fetcher);
  return {
    async start(window: TwitterWindow, maxItems: number, timeoutSeconds = 900) {
      if (window.queries.length === 0 || window.since >= window.until) {
        throw new Error("Knowten requires search terms and a valid time window");
      }
      // $0.30/1,000 tweets, plus a tiny per-run fee. Leave enough room for
      // the start charge and a clean finish at the configured result limit.
      const maxTotalChargeUsd = (maxItems * 0.0003 + 0.001).toFixed(5);
      return apify.start(ACTOR, new URLSearchParams({ timeout: String(timeoutSeconds), maxTotalChargeUsd }), {
        searchTerms: window.queries.map((query) => `${query} since_time:${window.since} until_time:${window.until}`),
        extractPerTerm: true,
        maxTweetsPerTerm: Math.min(MAX_ITEMS_PER_TERM, maxItems),
        maxItems,
        sort: "Latest",
        enablePremiumAi: false,
      });
    },
    async collect(runId: string, window: TwitterWindow, maxItems: number) {
      const run = await apify.wait(runId);
      const [rows, initialLog] = await Promise.all([apify.dataset(run.defaultDatasetId), apify.logs(runId)]);
      let log = initialLog;
      // The final log can arrive shortly after the Actor reports completion.
      for (const delay of [500, 1000, 2000, 4000]) {
        if (run.status !== "SUCCEEDED" || readRunReport(log)?.total !== undefined) break;
        await sleep(delay, undefined, { signal });
        log = await apify.logs(runId);
      }
      return {
        ...evaluateKnowtenResult(run.status, rows, log, window, maxItems),
        actorDurationMs: run.startedAt && run.finishedAt ? Date.parse(run.finishedAt) - Date.parse(run.startedAt) : null,
      };
    },
  };
}
