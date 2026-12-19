import { z } from "zod";

import type { TwitterWindow } from "./twitter-poll-state";
import { createTwitterApifyClient, normalizeTwitterRows, type TwitterScrapeResult } from "./twitter-apify";
const reportSchema = z.looseObject({
  outcome: z.string(),
  completionReason: z.string(),
  realRows: z.number().int().nonnegative(),
  failedSubtargets: z.number().int().nonnegative().default(0),
});
const knownLimitReasons = new Set([
  "requested_limit_reached", "result_limit", "result_limit_reached",
  "max_items", "max_items_reached", "pagination_safety_limit",
]);
type RecordData = Record<string, unknown>;

function record(value: unknown): RecordData | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as RecordData : undefined;
}

function parseRunReport(value: unknown) {
  const outer = record(value);
  const parsed = reportSchema.safeParse({ ...record(outer?.results), ...outer });
  return parsed.success ? parsed.data : undefined;
}

function findFailedQueries(report: RecordData, diagnostics: unknown[], queries: string[]) {
  const failed = new Set<string>();
  const entries = [report.failedTargets, report.unavailableTargets];
  for (const row of diagnostics) {
    const item = record(row);
    if (!item) continue;
    entries.push(item.failedTargets, item.unavailableTargets);
    if (["read_failed", "not_read", "invalid_target", "search_unavailable"].includes(String(item.reason))) {
      entries.push([item]);
    }
  }
  for (const targets of entries) {
    if (!Array.isArray(targets)) continue;
    for (const target of targets) {
      const item = record(target);
      const name = typeof target === "string" ? target : item?.target ?? item?.input ?? item?.searchTerm;
      if (typeof name === "string" && queries.includes(name)) failed.add(name);
    }
  }
  return [...failed];
}

export function evaluateXquikResult(
  status: string,
  reportRecord: unknown,
  rows: unknown[],
  diagnostics: unknown[],
  window: TwitterWindow,
  maxItems: number,
): TwitterScrapeResult {
  const report = parseRunReport(reportRecord);
  const { tweets, tweetRows, invalidTweetRows } = normalizeTwitterRows(rows, window);

  const reason = report?.completionReason ?? "missing_or_invalid_run_report";
  const evidence = [...diagnostics, ...rows];
  const limitDiagnostic = evidence.some((row) => record(row)?.reason === "result_limit");
  const capped = tweetRows >= maxItems || (report?.realRows ?? 0) >= maxItems || limitDiagnostic
    || knownLimitReasons.has(reason);
  const datasetMatches = Boolean(report && report.realRows === tweetRows && invalidTweetRows === 0);
  const failedQueries = report ? findFailedQueries(report, evidence, window.queries) : [];
  // Live Xquik runs report a separate zero-output outcome. Require an explicit
  // no-results status for every input so failed or unread targets cannot advance.
  const emptyInputs = new Set(evidence.map(record)
    .filter((item) => item?.reason === "no_results")
    .map((item) => item?.input));
  const verifiedEmpty = report?.outcome === "zero-output" && reason === "zero_output" && tweetRows === 0
    && window.queries.every((query) => emptyInputs.has(query));
  // Only treat the other targets as complete if the report accounts for every failed target.
  const knownPartial = status === "SUCCEEDED" && datasetMatches && !capped && reason === "partial_failure"
    && report?.failedSubtargets === failedQueries.length && failedQueries.length > 0;
  return {
    tweets,
    capped,
    complete: status === "SUCCEEDED" && datasetMatches && !capped
      && ((report?.outcome === "complete" && reason === "source_exhausted") || verifiedEmpty)
      && report?.failedSubtargets === 0 && failedQueries.length === 0,
    reason: status !== "SUCCEEDED" ? status : (!datasetMatches && report ? "dataset_report_mismatch" : reason),
    failedQueries: knownPartial ? failedQueries : [],
  };
}

export function createXquikClient(token: string, signal: AbortSignal, fetcher = fetch) {
  const apify = createTwitterApifyClient(token, signal, fetcher);

  return {
    async start(window: TwitterWindow, maxItems: number, timeoutSeconds = 600) {
      return apify.start("xquik~x-tweet-scraper", new URLSearchParams({ timeout: String(timeoutSeconds) }), {
          mode: "search",
          searchTerms: window.queries,
          queryType: "Latest",
          since_time: String(window.since),
          until_time: String(window.until),
          maxItems,
          includeSearchTerms: true,
          alwaysSaveRunRecords: true,
          tweetTypes: { excludeRetweets: true, excludeReplies: false },
      });
    },

    async collect(runId: string, window: TwitterWindow, maxItems: number) {
      const run = await apify.wait(runId);

      const keys = `/key-value-stores/${encodeURIComponent(run.defaultKeyValueStoreId)}/records`;
      const [report, inputStatus, diagnostics, partial, rows] = await Promise.all([
        apify.request(`${keys}/run-report`, undefined, true),
        apify.request(`${keys}/input-status`, undefined, true),
        apify.request(`${keys}/diagnostics`, undefined, true),
        apify.request(`${keys}/partial`, undefined, true),
        apify.dataset(run.defaultDatasetId),
      ]);

      const records = [inputStatus, diagnostics, partial].flatMap((value) => Array.isArray(value)
        ? value
        : [value, ...Object.values(record(value) ?? {}).flatMap((entry) => Array.isArray(entry) ? entry : [])]);
      const embeddedReport = rows.find((row) => record(row)?.outcome && parseRunReport(row));
      return {
        ...evaluateXquikResult(run.status, report ?? embeddedReport, rows, records, window, maxItems),
        providerBusy: /\bXquik was busy\b/i.test(run.statusMessage ?? ""),
        actorDurationMs: run.startedAt && run.finishedAt ? Date.parse(run.finishedAt) - Date.parse(run.startedAt) : null,
      };
    },
  };
}
