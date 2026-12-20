import assert from "node:assert/strict";
import test from "node:test";
import { planTwitterBatches, type TwitterWindow } from "./twitter-poll-state";
import { createXquikClient, evaluateXquikResult } from "./xquik";
import { recoverTwitterWindow } from "./twitter-apify";
import { buildKaitoSearchTerm, createKaitoClient, evaluateKaitoResult, KAITO_MAX_ITEMS } from "./kaito";
import { createKnowtenClient, evaluateKnowtenResult, KNOWTEN_MAX_ITEMS } from "./knowten";
import { createHarvestClient, evaluateHarvestRun, getLinkedinJobDateFilter } from "./harvest-linkedin";
import { isLinkedinJobQueryDue, linkedinJobQueriesSchema, LINKEDIN_JOB_INTERVAL_SECONDS } from "../lib/linkedin-query-input";

const until = 1797505200;
const window = { since: until - 3600, until, queries: ["seo", "web design"] };
const completeReport = { outcome: "complete", completionReason: "source_exhausted", realRows: 0 };

test("HarvestAPI post reports validate each search including empty results and keep exact timestamps", () => {
  const entries = [{ query: '"freight forwarder" AND "looking for"', last_scraped_at: null }, { query: '"documentation error"', last_scraped_at: null }];
  const search = entries[0].query.replaceAll('"', '\\"');
  const row = { id: "7540134771620978688", linkedinUrl: "https://www.linkedin.com/posts/example", content: "Looking for a freight forwarder", postedAt: { date: new Date((window.since + 60) * 1000).toISOString() }, query: { search }, author: { name: "Example" } };
  const report = `Scraped posts for ${JSON.stringify({ search })}. Posts found 1. Progress: 1/2\nScraped posts for ${JSON.stringify({ search: entries[1].query })}. Posts found 0. Progress: 2/2`;
  const result = evaluateHarvestRun("posts", "SUCCEEDED", [row], report, entries, window.since, window.until, 50);
  assert.equal(result.items[0].externalId, "urn:li:activity:7540134771620978688");
  assert.equal(result.complete.size, 2);
  assert.equal(evaluateHarvestRun("posts", "SUCCEEDED", [row], report, entries, window.since, window.until, 1).complete.has(entries[0].query), false);
  assert.equal(evaluateHarvestRun("posts", "SUCCEEDED", [], report, entries, window.since, window.until, 50).complete.has(entries[0].query), false);
  assert.equal(evaluateHarvestRun("posts", "SUCCEEDED", [{ ...row, postedAt: { date: new Date(window.until * 1000).toISOString() } }], report, entries, window.since, window.until, 50).items.length, 0);
});

test("HarvestAPI job listings normalize title and company, and reject unsupported or capped search reports", () => {
  const entries = [{ query: "freight forwarder", location: "United Kingdom", last_scraped_at: null }];
  const row = { id: "4504351617", linkedinUrl: "https://www.linkedin.com/jobs/view/4504351617/", title: "Freight coordinator", postedDate: new Date((window.since + 60) * 1000).toISOString(), descriptionText: "Job description", company: { name: "Example company", website: "https://example.com" }, query: { search: entries[0].query, location: entries[0].location } };
  const report = "Finished scraping jobs. Scraped pages: 1. Scraped items: 1. Total requests: 2.";
  const result = evaluateHarvestRun("jobs", "SUCCEEDED", [row], report, entries, window.since, window.until, 100);
  assert.equal(result.items[0].type, "JOB");
  assert.equal(result.items[0].companyName, "Example company");
  assert.equal(result.complete.size, 1);
  assert.equal(evaluateHarvestRun("jobs", "SUCCEEDED", [row], report, entries, window.since, window.until, 1).complete.size, 0);
  assert.equal(evaluateHarvestRun("jobs", "SUCCEEDED", [], "[ERROR] Unsupported input", entries, window.since, window.until, 100).complete.size, 0);
  assert.equal(getLinkedinJobDateFilter(window.since, window.until), "24h");
  assert.equal(getLinkedinJobDateFilter(window.until - 2 * 86400, window.until), "week");
});

test("job targets are eligible once per 24 hours, including after a failed attempt", () => {
  const [entry] = linkedinJobQueriesSchema.parse([{ query: "Freight coordinator", location: "United Kingdom" }]);
  assert.equal(isLinkedinJobQueryDue(entry, until), true);
  const attempted = { ...entry, last_attempted_at: new Date(until * 1000).toISOString() };
  assert.equal(isLinkedinJobQueryDue(attempted, until + 3600), false);
  assert.equal(isLinkedinJobQueryDue(attempted, until + 3600, true), true);
  assert.equal(isLinkedinJobQueryDue(attempted, until - 1, true), false);
  assert.equal(isLinkedinJobQueryDue(attempted, until + LINKEDIN_JOB_INTERVAL_SECONDS - 1), false);
  assert.equal(isLinkedinJobQueryDue(attempted, until + LINKEDIN_JOB_INTERVAL_SECONDS), true);
  assert.equal(isLinkedinJobQueryDue({ ...entry, last_scraped_at: attempted.last_attempted_at }, until + 3600), false);
});

test("job targets use HarvestAPI's current title and location parameters with a 24-hour initial window", async () => {
  const [entry] = linkedinJobQueriesSchema.parse([{ query: "Freight coordinator", location: "United Kingdom" }]);
  const client = createHarvestClient("test", new AbortController().signal, async (input, init) => {
    assert.match(String(input), /harvestapi~linkedin-job-search\/runs/);
    assert.deepEqual(JSON.parse(String(init?.body)), {
      searchQueries: ["Freight coordinator"], locations: ["United Kingdom"], postedLimit: "24h", maxItems: 100,
    });
    return Response.json({ data: { id: "job-run" } });
  });
  assert.equal(await client.start("jobs", [entry], until - LINKEDIN_JOB_INTERVAL_SECONDS, 100, until), "job-run");
});

test("new queries use the initial window, and checkpointed queries catch up with overlap", () => {
  const checkpoint = new Date((until - 3 * 3600) * 1000).toISOString();
  const queries = [
    ...Array.from({ length: 25 }, (_, index) => ({ query: `query ${index}`, last_scraped_at: null })),
    { query: "older query", last_scraped_at: checkpoint },
    { query: "older query", last_scraped_at: new Date(until * 1000).toISOString() },
  ];
  const batches = planTwitterBatches(queries, until, undefined, 120, 10);
  assert.deepEqual(batches.map((batch) => batch.queries.length), [10, 10, 5, 1]);
  assert.deepEqual(batches.map((batch) => batch.since), [until - 3600, until - 3600, until - 3600, until - 10800 - 120]);
  assert.equal(planTwitterBatches(queries, until, until - 8000, 120, 10)[0].since, until - 8000);
});

test("a verified empty scan completes, while failed, missing and inconsistent reports do not", () => {
  assert.equal(evaluateXquikResult("SUCCEEDED", completeReport, [], [], window, 500).complete, true);
  assert.equal(evaluateXquikResult("FAILED", completeReport, [], [], window, 500).complete, false);
  assert.equal(evaluateXquikResult("SUCCEEDED", undefined, [], [], window, 500).complete, false);
  assert.equal(evaluateXquikResult("SUCCEEDED", { ...completeReport, realRows: 1 }, [], [], window, 500).complete, false);
  const partial = evaluateXquikResult("SUCCEEDED", {
    ...completeReport, outcome: "partial", completionReason: "partial_failure",
    failedSubtargets: 1, failedTargets: [{ target: "seo" }],
  }, [], [], window, 500);
  assert.deepEqual(partial.failedQueries, ["seo"]);
  assert.equal(partial.complete, false);
});

test("live Xquik report structure distinguishes empty scans from capped and unread queries", () => {
  const empty = {
    schemaVersion: 1,
    outcome: "zero-output",
    results: { realRows: 0, diagnosticRows: 1, completionReason: "zero_output", failedSubtargets: 0 },
  };
  const diagnostics = [
    { input: "seo", reason: "no_results" },
    { input: "web design", reason: "no_results" },
  ];
  assert.equal(evaluateXquikResult("SUCCEEDED", empty, [], diagnostics, window, 500).complete, true);
  assert.equal(evaluateXquikResult("SUCCEEDED", empty, [], diagnostics.slice(1), window, 500).complete, false);
  const capped = {
    outcome: "complete",
    results: { realRows: 1, diagnosticRows: 0, completionReason: "requested_limit_reached", failedSubtargets: 0 },
  };
  assert.equal(evaluateXquikResult("SUCCEEDED", capped, [], [], window, 500).capped, true);
});

test("recovery splits capped windows, isolates known failures, and requires both halves", async () => {
  const calls: TwitterWindow[] = [];
  const retries: string[][] = [];
  const result = await recoverTwitterWindow(window, new Map(), async (part) => {
    calls.push(part);
    const root = part.since === window.since && part.until === window.until;
    const incompleteHalf = part.until === window.until && !root;
    return {
      result: {
        tweets: [], capped: root,
        complete: !root && !incompleteHalf,
        reason: "test",
        failedQueries: incompleteHalf && part.queries.length === 2 ? ["seo"] : [],
      },
      retry: async () => { retries.push(part.queries); },
    };
  }, (error) => assert.fail(String(error)));
  assert.equal(calls.length, 4);
  assert.equal(calls[1].until, calls[2].since);
  assert.deepEqual(calls[3].queries, ["seo"]);
  assert.deepEqual([...result], ["web design"]);
  assert.deepEqual(retries, [["seo"]]);
});

test("provider overload and an empty deadline defer recovery to the next attempt", async () => {
  for (const failure of [
    { reason: "partial_failure", providerBusy: true },
    { reason: "deadline_reached", providerBusy: false },
  ]) {
    let calls = 0;
    let retries = 0;
    const completed = await recoverTwitterWindow(window, new Map(), async () => {
      calls++;
      return {
        result: { ...failure, tweets: [], capped: false, complete: false, failedQueries: [] },
        retry: async () => { retries++; },
      };
    }, (error) => assert.fail(String(error)));
    assert.equal(calls, 1);
    assert.equal(retries, 1);
    assert.equal(completed.size, 0);
  }
});

test("Apify client waits on one run and paginates without losing tweet ID precision", async () => {
  const pollPaths: string[] = [];
  let polls = 0;
  const rows = Array.from({ length: 251 }, (_, index) => ({
    id: String(BigInt("1987654321098765432") + BigInt(index)),
    text: "Anyone recommend an SEO agency?",
    createdAt: new Date((window.since + 60) * 1000).toISOString(),
    author: { username: "example_user" },
    searchTerm: "seo",
    isReply: true,
    inReplyToId: "1987654321098765431",
  }));
  const client = createXquikClient("test", new AbortController().signal, async (input, init) => {
    const url = new URL(String(input));
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer test");
    if (url.pathname.includes("/acts/")) {
      assert.equal(url.searchParams.get("timeout"), "600");
      const body = JSON.parse(String(init?.body));
      assert.deepEqual(body.searchTerms, window.queries);
      assert.deepEqual(body.tweetTypes, { excludeRetweets: true, excludeReplies: false });
      return Response.json({ data: { id: "run-1" } });
    }
    if (url.pathname === "/v2/actor-runs/run-1") {
      assert.equal(url.searchParams.get("waitForFinish"), "30");
      return Response.json({
        data: {
          id: "run-1", status: polls++ === 0 ? "RUNNING" : "SUCCEEDED",
          defaultDatasetId: "dataset-1", defaultKeyValueStoreId: "store-1",
        },
      });
    }
    if (url.pathname.endsWith("/run-report")) return Response.json({ ...completeReport, realRows: rows.length });
    if (url.pathname.endsWith("/items")) {
      const offset = Number(url.searchParams.get("offset"));
      pollPaths.push(String(offset));
      return Response.json(rows.slice(offset, offset + 250));
    }
    return new Response(null, { status: 404 });
  });
  const runId = await client.start(window, 500);
  const result = await client.collect(runId, window, 500);
  assert.equal(polls, 2);
  assert.deepEqual(pollPaths, ["0", "250"]);
  assert.equal(result.complete, true);
  assert.equal(result.tweets.length, 251);
  assert.equal(result.tweets[0].externalId, "1987654321098765432");
  assert.equal(result.tweets[0].type, "COMMENT");
});

const kaitoWindow = { ...window, queries: ['("looking for" OR need) "freight forwarder" -filter:nativeretweets'] };
const kaitoTweet = {
  id: "1987654321098765432", text: "Need a freight forwarder", author: { userName: "example_user" },
  createdAt: new Date((window.since + 60) * 1000).toUTCString(), isRetweet: false, searchTermIndex: 0,
};
const kaitoSummary = (count: number) => `[RunSummary] status=${count ? "SUCCEEDED" : "CLEAN_EMPTY"} real=${count} mock=0 gw_calls=1 gw_fails=0 r1_calls=0 r1_fails=0 r2_calls=0 r2_fails=0 r3_calls=0 capped=0 unrec_pages=0 c_start=gateway c_end=gateway sec=1 ms=1000`;

test("Kaito requires the actual successful or empty run summary and rejects incomplete or mock data", () => {
  const evaluate = (rows: unknown[], log: string) => evaluateKaitoResult("SUCCEEDED", rows, log, kaitoWindow, KAITO_MAX_ITEMS);
  const ok = evaluate([kaitoTweet], kaitoSummary(1));
  assert.equal(ok.complete, true);
  assert.equal(ok.tweets[0].author, "example_user");
  assert.equal(ok.tweets[0].query, kaitoWindow.queries[0]);
  assert.equal(ok.tweets[0].externalId, kaitoTweet.id);
  assert.equal(evaluate([], kaitoSummary(0)).complete, true);
  assert.equal(evaluate([], kaitoSummary(0).replace("r3_calls=0", "r3_calls=1")).complete, false);
  const quota = evaluate([], kaitoSummary(0).replace("CLEAN_EMPTY", "FREE_QUEUE_BUSY_SKIP").replace("gw_calls=1", "gw_calls=0"));
  assert.equal(quota.reason, "kaito_free_plan_limit");
  assert.equal(quota.complete, false);
  assert.equal(evaluate([], "").complete, false);
  assert.equal(evaluate([], "[UpstreamRouter] Gateway guardrail/fatal stop reached; stopping remaining terms early.\n" + kaitoSummary(0).replace("capped=0", "capped=2")).complete, false);
  assert.equal(evaluate([kaitoTweet], kaitoSummary(1).replace("mock=0", "mock=1")).tweets.length, 0);
  assert.equal(evaluate([kaitoTweet], kaitoSummary(2)).complete, false);
  assert.equal(evaluate([{ ...kaitoTweet, createdAt: new Date(window.until * 1000).toUTCString() }], kaitoSummary(1)).complete, false);
  const cappedRows = Array.from({ length: KAITO_MAX_ITEMS }, (_, index) => ({ ...kaitoTweet, id: String(BigInt(kaitoTweet.id) + BigInt(index)) }));
  const capped = evaluate(cappedRows, kaitoSummary(KAITO_MAX_ITEMS));
  assert.equal(capped.capped, true);
  assert.equal(capped.complete, false);
});

test("Kaito client uses one term with embedded Unix bounds, a bounded Actor run and checks its logs", async () => {
  let logsRead = 0;
  const client = createKaitoClient("test", new AbortController().signal, async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.includes("/acts/")) {
      assert.match(url.pathname, /kaitoeasyapi~twitter-x-data-tweet-scraper-pay-per-result-cheapest/);
      assert.equal(url.searchParams.get("timeout"), "120");
      assert.equal(url.searchParams.get("maxTotalChargeUsd"), "0.01");
      assert.equal(url.searchParams.get("maxItems"), "20");
      assert.deepEqual(JSON.parse(String(init?.body)), { searchTerms: [buildKaitoSearchTerm(kaitoWindow)], queryType: "Latest", maxItems: 20 });
      return Response.json({ data: { id: "kaito-run" } });
    }
    if (url.pathname.includes("/actor-runs/")) return Response.json({ data: { id: "kaito-run", status: "SUCCEEDED", defaultDatasetId: "data", defaultKeyValueStoreId: "store" } });
    if (url.pathname.includes("/datasets/")) return Response.json([kaitoTweet]);
    if (url.pathname.includes("/logs/")) {
      logsRead++;
      return new Response(logsRead === 1 ? "Actor finishing" : kaitoSummary(1));
    }
    return new Response(null, { status: 404 });
  });
  const runId = await client.start(kaitoWindow, KAITO_MAX_ITEMS);
  const result = await client.collect(runId, kaitoWindow, KAITO_MAX_ITEMS);
  assert.equal(logsRead, 2);
  assert.equal(result.complete, true);
  assert.throws(() => buildKaitoSearchTerm(window));
});

const knowtenReport = (terms: { query: string; count: number; status?: string }[]) => [
  ...terms.flatMap(({ query, count, status = "NO_MORE_RESULTS" }) => [
    `INFO  [Search] Per-term: "${query}" | max per term: 20 | global remaining: 200`,
    `INFO  Search completed: ${count} tweets extracted.`,
    `INFO  Search '${query}' completed with ${count} records (status: ${status}).`,
  ]),
  `INFO  Process completed. Total extracted: ${terms.reduce((total, term) => total + term.count, 0)}`,
].join("\n");

test("Knowten verifies each query, validates the dataset and preserves unread checkpoints", () => {
  const evaluate = (rows: unknown[], log: string, status = "SUCCEEDED") =>
    evaluateKnowtenResult(status, rows, log, window, KNOWTEN_MAX_ITEMS);
  const tweet = { ...kaitoTweet, fullText: "A longer complete tweet" };
  const report = knowtenReport([{ query: "seo", count: 1 }, { query: "web design", count: 0 }]);
  const result = evaluate([tweet], report);
  assert.equal(result.complete, true);
  assert.equal(result.tweets[0].body, tweet.fullText);
  assert.equal(evaluate([], knowtenReport(window.queries.map((query) => ({ query, count: 0 })))).complete, true);
  const partial = evaluate([tweet], knowtenReport([{ query: "seo", count: 1 }]));
  assert.deepEqual(partial.failedQueries, ["web design"]);
  assert.equal(partial.complete, false);
  assert.equal(evaluate([tweet], report, "FAILED").complete, false);
  assert.equal(evaluate([], report).reason, "dataset_report_mismatch");
  assert.equal(evaluate([tweet], "").reason, "missing_or_invalid_run_report");
  assert.equal(evaluate([{ ...tweet, createdAt: new Date(window.until * 1000).toISOString() }], report).complete, false);
  const cappedRows = Array.from({ length: 20 }, (_, index) => ({ ...tweet, id: String(BigInt(tweet.id) + BigInt(index)) }));
  assert.equal(evaluate(cappedRows, knowtenReport([{ query: "seo", count: 20 }, { query: "web design", count: 0 }])).capped, true);
  const failed = evaluate([], knowtenReport([{ query: "seo", count: 0, status: "ERROR" }, { query: "web design", count: 0 }]));
  assert.deepEqual(failed.failedQueries, ["seo"]);
});

test("Knowten batches 40 terms with precise bounds, capped output and no AI enrichment", async () => {
  const batch = { ...window, queries: Array.from({ length: 40 }, (_, index) => `query ${index}`) };
  let logsRead = 0;
  const client = createKnowtenClient("test", new AbortController().signal, async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.includes("/acts/")) {
      assert.match(url.pathname, /knowten~twitter-scraper-ultra/);
      assert.equal(url.searchParams.get("timeout"), "900");
      assert.equal(url.searchParams.get("maxTotalChargeUsd"), "0.06100");
      assert.deepEqual(JSON.parse(String(init?.body)), {
        searchTerms: batch.queries.map((query) => `${query} since_time:${batch.since} until_time:${batch.until}`),
        extractPerTerm: true, maxTweetsPerTerm: 20, maxItems: 200, sort: "Latest", enablePremiumAi: false,
      });
      return Response.json({ data: { id: "knowten-run" } });
    }
    if (url.pathname.includes("/actor-runs/")) return Response.json({ data: { id: "knowten-run", status: "SUCCEEDED", defaultDatasetId: "data", defaultKeyValueStoreId: "store" } });
    if (url.pathname.includes("/datasets/")) return Response.json([]);
    if (url.pathname.includes("/logs/")) return new Response(++logsRead === 1 ? "Actor finishing" : knowtenReport(batch.queries.map((query) => ({ query, count: 0 }))));
    return new Response(null, { status: 404 });
  });
  const runId = await client.start(batch, KNOWTEN_MAX_ITEMS);
  const result = await client.collect(runId, batch, KNOWTEN_MAX_ITEMS);
  assert.equal(logsRead, 2);
  assert.equal(result.complete, true);
});
