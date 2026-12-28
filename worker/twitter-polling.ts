import "dotenv/config";

import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { DelayedError, Job, Worker, Queue } from "bullmq";

import { prisma } from "@/lib/prisma";
import type { Prisma } from "../generated/prisma/client";
import { workerEnv, workerRedisConnection } from "./config";
import { workerLogger } from "./logger";
import {
  enqueueTwitterCampaignPoll,
  enqueueTwitterCandidateEmbeddings,
  enqueueSourceItemSemanticMatch,
  pollTwitterQueryJobName,
  pollXOnlyJobName,
  pollLinkedinJobsJobName,
  scheduleTwitterPollsJobName,
  twitterPollingQueue,
  twitterPollingQueueName,
  type TwitterCampaignPollJobData,
  type TwitterPollingJobData,
} from "./queues";
import {
  oldestTwitterCheckpoints,
  planTwitterBatches,
  twitterQueriesSchema,
  type TwitterBatch,
  type TwitterWindow,
  type TwitterScraperProvider,
  type TwitterPollState,
} from "./twitter-poll-state";
import { createXquikClient } from "./xquik";
import { createKaitoClient, KAITO_MAX_ITEMS } from "./kaito";
import { createKnowtenClient, KNOWTEN_MAX_ITEMS } from "./knowten";
import { recoverTwitterWindow, type CollectedTweet } from "./twitter-apify";
import { linkedinJobsFilter, linkedinPostsFilter, scrapeLinkedinCampaign } from "./linkedin-polling";

import { linkedinWorkerQueue, linkedinWorkerSlot } from "./linkedin-worker-routing";

const dedicatedLinkedin = process.env.LINKEDIN_DEDICATED_WORKERS === "true";
const linkedinQueues = new Map<string, Queue>();
async function relayLinkedin(job: Job<TwitterPollingJobData>, jobsOnly = false) {
  if (!("campaignId" in job.data)) return;
  const name = linkedinWorkerQueue(linkedinWorkerSlot(job.data.campaignId));
  let queue = linkedinQueues.get(name);
  if (!queue) { queue = new Queue(name, { connection: workerRedisConnection }); linkedinQueues.set(name, queue); }
  await queue.add(jobsOnly ? "POLL_LINKEDIN_JOBS" : "POLL_LINKEDIN_CAMPAIGN", {
    campaignId: job.data.campaignId, initialSince: job.data.initialSince,
  }, { jobId: `relay-${job.id}`, deduplication: { id: job.data.campaignId }, attempts: 3,
    backoff: { type: "fixed", delay: 900000 }, removeOnComplete: 100, removeOnFail: 50 });
}

const CAMPAIGN_TIMEOUT_MS = 20 * 60_000;
const MAX_ACTOR_STARTS_PER_ATTEMPT = 64;
const OUTBOX_INTERVAL_MS = 5000;
const EMBEDDING_RECHECK_MS = 30_000;
const DB_BATCH_SIZE = 250;
const twitterCampaignFilter = {
  isActive: true,
  twitter_enabled: true,
  enabledPlatforms: { has: "X" },
} satisfies Prisma.CampaignWhereInput;

async function scheduleCampaigns(job: Job<TwitterPollingJobData>) {
  const candidates = await prisma.campaign.findMany({
    where: { OR: dedicatedLinkedin ? [twitterCampaignFilter] : [twitterCampaignFilter, linkedinPostsFilter, linkedinJobsFilter] },
    select: { id: true, twitter_enabled: true, twitter_queries: true, linkedin_posts_enabled: true, linkedin_post_queries: true, linkedin_jobs_enabled: true, linkedin_job_queries: true },
  });
  const scheduledAt = Math.floor(Date.now() / 1000);
  for (const campaign of candidates) {
    const hasQueries = (value: Prisma.JsonValue) => Array.isArray(value) && value.length > 0;
    if (!(campaign.twitter_enabled && hasQueries(campaign.twitter_queries))
      && !(campaign.linkedin_posts_enabled && hasQueries(campaign.linkedin_post_queries))
      && !(campaign.linkedin_jobs_enabled && hasQueries(campaign.linkedin_job_queries))) continue;
    await enqueueTwitterCampaignPoll({
      campaignId: campaign.id,
      initialSince: Math.max(0, scheduledAt - 3600),
    }, `twitter-poll-${job.id?.replaceAll(":", "-")}-${campaign.id}`);
  }
}

async function scrapeCampaign(job: Job<TwitterPollingJobData>, token: string, shutdown: AbortSignal, jobToken?: string) {
  if (!("campaignId" in job.data)) throw new Error("Campaign id is required for Twitter polling");
  const data: TwitterCampaignPollJobData = job.data;
  const started = Date.now();
  const signal = AbortSignal.any([shutdown, AbortSignal.timeout(CAMPAIGN_TIMEOUT_MS)]);
  const campaign = await prisma.campaign.findFirst({
    where: { id: data.campaignId, ...twitterCampaignFilter },
    select: { twitter_queries: true },
  });
  if (!campaign) return;

  const queries = twitterQueriesSchema.parse(campaign.twitter_queries);
  const provider = workerEnv.TWITTER_SCRAPER_PROVIDER;
  const batchSize = provider === "knowten" ? workerEnv.TWITTER_KNOWTEN_QUERY_BATCH_SIZE
    : provider === "kaito" ? 1 : workerEnv.TWITTER_QUERY_BATCH_SIZE;
  const until = data.state?.until ?? Math.floor(started / 1000);
  const oldestCheckpoint = Math.min(until, ...queries.map((entry) => entry.last_scraped_at
    ? Math.floor(Date.parse(entry.last_scraped_at) / 1000)
    : until));
  workerLogger.info({
    campaignId: data.campaignId,
    jobId: job.id,
    provider,
    queueDelayMs: started - job.timestamp,
    oldestCheckpointAgeSeconds: until - oldestCheckpoint,
  }, "Twitter poll started");

  // Saved Actor run IDs belong to their original provider. Re-plan from the
  // persisted checkpoints if a queued or retrying job changes provider.
  const state: TwitterPollState = data.state && (data.state.provider ?? "xquik") === provider ? data.state : {
    provider,
    until,
    batches: planTwitterBatches(queries, until, data.initialSince,
      workerEnv.TWITTER_OVERLAP_SECONDS, batchSize),
    finishedBatches: [],
    runs: {},
  };
  data.state = state;
  const saveState = () => job.updateData(data);
  await saveState();

  const client = provider === "knowten" ? createKnowtenClient(token, signal)
    : provider === "kaito" ? createKaitoClient(token, signal) : createXquikClient(token, signal);
  const maxItems = provider === "knowten" ? Math.min(KNOWTEN_MAX_ITEMS, workerEnv.TWITTER_MAX_ITEMS)
    : provider === "kaito" ? KAITO_MAX_ITEMS : workerEnv.TWITTER_MAX_ITEMS;
  const actorTimeout = provider === "knowten" ? workerEnv.TWITTER_KNOWTEN_TIMEOUT_SECONDS
    : provider === "kaito" ? workerEnv.TWITTER_KAITO_TIMEOUT_SECONDS : workerEnv.TWITTER_ACTOR_TIMEOUT_SECONDS;
  let actorStarts = 0;
  let verifications = 0;
  let deferRemainingBatches = false;
  let providerRetryAt: number | undefined;
  const scrape = async (window: TwitterWindow) => {
    signal.throwIfAborted();
    if (!(await prisma.campaign.findFirst({ where: { id: data.campaignId, ...twitterCampaignFilter }, select: { id: true } }))) {
      deferRemainingBatches = true;
      throw new Error("X scraping paused");
    }
    if (deferRemainingBatches) throw new Error("Twitter provider retry deferred");
    const key = createHash("sha256").update(JSON.stringify([window.since, window.until, window.queries])).digest("hex");
    let savedRun = state.runs[key];
    if (!savedRun || (savedRun.retryAfterAttempt ?? Number.MAX_SAFE_INTEGER) < job.attemptsMade
      || (savedRun.retryAt !== undefined && savedRun.retryAt <= Date.now())) {
      if (++actorStarts > MAX_ACTOR_STARTS_PER_ATTEMPT) throw new Error("Twitter Actor run budget exhausted");
      savedRun = { id: await client.start(window, maxItems, actorTimeout) };
      state.runs[key] = savedRun;
      await saveState();
    }
    const waitingAt = Date.now();
    const result = await client.collect(savedRun.id, window, maxItems);
    if (result.providerBusy || (result.reason === "deadline_reached" && result.tweets.length === 0)
      || result.reason === "missing_or_invalid_run_report" || result.reason === "dataset_report_mismatch") {
      deferRemainingBatches = true;
    }
    if (result.retryAt) providerRetryAt = result.retryAt;
    verifications++;
    workerLogger.info({
      campaignId: data.campaignId, runId: savedRun.id, provider, queries: window.queries.length,
      waitAndDownloadMs: Date.now() - waitingAt, actorDurationMs: result.actorDurationMs, tweets: result.tweets.length,
      capped: result.capped, reason: result.reason, complete: result.complete, providerBusy: result.providerBusy,
    }, "Twitter Actor results checked");

    return { result, retry: async () => {
      if (result.retryAt) savedRun.retryAt = result.retryAt;
      else savedRun.retryAfterAttempt = job.attemptsMade;
      await saveState();
    } };
  };

  let incomplete = false;
  let stored = 0;
  for (const [index, batch] of state.batches.entries()) {
    if (state.finishedBatches.includes(index)) continue;
    if (signal.aborted) { incomplete = true; break; }

    const tweets = new Map<string, CollectedTweet>();
    const complete = await recoverTwitterWindow(batch, tweets, scrape, (error) => {
      workerLogger.warn({ campaignId: data.campaignId, jobId: job.id, error }, "Twitter scrape window could not be completed");
    });
    const saved = await saveCandidates(data.campaignId, batch, tweets, complete, provider);
    stored += saved.created;
    if (saved.pending > 0) {
      incomplete = true;
    } else {
      state.finishedBatches.push(index);
      await saveState();
    }
    if (deferRemainingBatches && state.finishedBatches.length < state.batches.length) {
      incomplete = true;
      break;
    }
  }

  workerLogger.info({
    campaignId: data.campaignId, jobId: job.id, durationMs: Date.now() - started,
    actorStarts, verifiedRuns: verifications, newCandidates: stored, incomplete,
  }, "Twitter poll attempt finished");
  if (incomplete && providerRetryAt) {
    const resumeAt = Math.max(providerRetryAt, Date.now() + 1000);
    workerLogger.info({ campaignId: data.campaignId, jobId: job.id, resumeAt: new Date(resumeAt).toISOString() }, "Kaito free-plan cooldown; Twitter poll deferred");
    await job.moveToDelayed(resumeAt, jobToken);
    throw new DelayedError();
  }
  if (incomplete) throw new Error("Twitter poll left incomplete windows. Previous checkpoints were preserved for those queries.");
}

async function saveCandidates(
  campaignId: string,
  batch: TwitterBatch,
  tweets: Map<string, CollectedTweet>,
  complete: Set<string>,
  provider: TwitterScraperProvider,
) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id = ${campaignId} FOR UPDATE`;
    const campaign = await tx.campaign.findFirst({
      where: { id: campaignId, ...twitterCampaignFilter },
      select: { twitter_queries: true },
    });
    if (!campaign) return { created: 0, pending: 0 };

    const current = twitterQueriesSchema.parse(campaign.twitter_queries);
    const checkpoints = oldestTwitterCheckpoints(current);
    const eligible = batch.queries.filter((query) => checkpoints.has(query)
      && checkpoints.get(query) === batch.checkpoints[query]);
    if (eligible.length === 0) return { created: 0, pending: 0 };

    const eligibleSet = new Set(eligible);
    // Knowten's multi-term dataset lacks per-tweet query attribution. If the
    // campaign changed during the scrape, leave the remaining queries at their
    // checkpoints so the next poll can collect them against the current config.
    if (provider === "knowten" && eligible.length !== batch.queries.length
      && [...tweets.values()].some(({ query }) => !query)) {
      return { created: 0, pending: 0 };
    }
    const eligibleTweets = [...tweets.values()].filter(({ query }) => eligible.length === batch.queries.length
      || (query && eligibleSet.has(query)));
    // Stable insert order avoids deadlocks when campaigns collect the same set concurrently.
    eligibleTweets.sort((left, right) => left.externalId.localeCompare(right.externalId));

    let created = 0;
    for (let index = 0; index < eligibleTweets.length; index += DB_BATCH_SIZE) {
      const chunk = eligibleTweets.slice(index, index + DB_BATCH_SIZE);
      await tx.sourceItem.createMany({
        data: chunk.map((tweet) => ({
          externalId: tweet.externalId,
          type: tweet.type,
          body: tweet.body,
          author: tweet.author,
          url: tweet.url,
          createdUtc: tweet.createdUtc,
          conversationExternalId: tweet.conversationExternalId,
          parentExternalId: tweet.parentExternalId,
          platform: "X",
          collectionProvider: provider,
        })),
        skipDuplicates: true,
      });
      const sourceItems = await tx.sourceItem.findMany({
        where: { platform: "X", externalId: { in: chunk.map((tweet) => tweet.externalId) } },
        select: { id: true },
      });
      const inserted = await tx.sourceCandidate.createMany({
        data: sourceItems.map(({ id }) => ({ campaignId, sourceItemId: id })),
        skipDuplicates: true,
      });
      created += inserted.count;
    }

    const checkpoint = new Date(batch.until * 1000).toISOString();
    if (eligible.some((query) => complete.has(query))) {
      const updated = (campaign.twitter_queries as Prisma.JsonArray).map((entry, index) => {
        const { query, last_scraped_at: previous } = current[index];
        if (!eligibleSet.has(query) || !complete.has(query) || (previous && Date.parse(previous) >= batch.until * 1000)) {
          return entry;
        }
        return { ...entry as Prisma.JsonObject, last_scraped_at: checkpoint };
      });
      await tx.campaign.update({
        where: { id: campaignId },
        data: { twitter_queries: updated as Prisma.InputJsonValue },
      });
    }
    return { created, pending: eligible.filter((query) => !complete.has(query)).length };
  }, { timeout: 60_000 });
}

async function runOutbox(signal: AbortSignal) {
  while (!signal.aborted) {
    try {
      const candidates = await prisma.sourceCandidate.findMany({
        where: { dispatchedAt: null, nextDispatchAt: { lte: new Date() }, OR: [
          { campaign: twitterCampaignFilter, sourceItem: { platform: "X" } },
          ...(!dedicatedLinkedin ? [{ campaign: linkedinPostsFilter, sourceItem: { platform: "LINKEDIN" as const, type: "POST" as const } }] : []),
        ] },
        orderBy: [{ nextDispatchAt: "asc" }, { id: "asc" }],
        take: DB_BATCH_SIZE,
        select: {
          id: true,
          campaignId: true,
          sourceItemId: true,
          sourceItem: { select: { platform: true, embedding: { select: { id: true } } } },
        },
      });
      const awaitingEmbedding = candidates.filter((candidate) => !candidate.sourceItem.embedding);
      if (awaitingEmbedding.length > 0) {
        await enqueueTwitterCandidateEmbeddings(awaitingEmbedding.map(({ sourceItemId }) => sourceItemId));
        await prisma.sourceCandidate.updateMany({
          where: { id: { in: awaitingEmbedding.map(({ id }) => id) }, dispatchedAt: null },
          data: { nextDispatchAt: new Date(Date.now() + EMBEDDING_RECHECK_MS) },
        });
      }
      // Only social posts use the semantic and classification pipeline.
      for (const candidate of candidates) {
        if (!candidate.sourceItem.embedding) continue;
        await enqueueSourceItemSemanticMatch({
          sourceItemId: candidate.sourceItemId, campaignId: candidate.campaignId,
          trigger: candidate.sourceItem.platform === "LINKEDIN" ? "linkedin_poll" : "twitter_poll",
        });
        await prisma.sourceCandidate.updateMany({
          where: { id: candidate.id, dispatchedAt: null },
          data: { dispatchedAt: new Date() },
        });
      }
      if (candidates.length === DB_BATCH_SIZE) continue;
    } catch (error) {
      workerLogger.error({ error }, "Social candidate dispatch failed; pending candidates will be retried");
    }
    await sleep(OUTBOX_INTERVAL_MS, undefined, { signal }).catch(() => undefined);
  }
}

async function main() {
  const token = process.env.APIFY_ACCOUNTS ?? workerEnv.APIFY_TOKEN;
  if (!token) throw new Error("Configure APIFY_ACCOUNTS or APIFY_TOKEN");
  const shutdown = new AbortController();
  const concurrency = workerEnv.TWITTER_WORKER_CONCURRENCY;
  await twitterPollingQueue.setGlobalConcurrency(concurrency);
  await twitterPollingQueue.upsertJobScheduler(
    scheduleTwitterPollsJobName,
    { every: workerEnv.TWITTER_SCRAPE_INTERVAL_MINUTES * 60_000 },
    {
      name: scheduleTwitterPollsJobName,
      data: { scheduled: true },
      opts: { attempts: 3, backoff: { type: "fixed", delay: 30_000 }, removeOnComplete: 20, removeOnFail: 50 },
    },
  );

  const worker = new Worker<TwitterPollingJobData>(twitterPollingQueueName, async (job, jobToken) => {
    if (job.name === scheduleTwitterPollsJobName) await scheduleCampaigns(job);
    if (job.name === pollXOnlyJobName) {
      await scrapeCampaign(job, token, shutdown.signal, jobToken);
      return;
    }
    if (job.name === pollLinkedinJobsJobName) {
      if (dedicatedLinkedin) return relayLinkedin(job, true);
      await scrapeLinkedinCampaign(job, "jobs", token, shutdown.signal, true);
      return;
    }
    if (job.name === pollTwitterQueryJobName) {
      if (dedicatedLinkedin) {
        if (job.id?.startsWith("twitter-manual-")) await relayLinkedin(job);
        return scrapeCampaign(job, token, shutdown.signal, jobToken);
      }
      const failures: unknown[] = [];
      // Execute each enabled ingestion stage in order. An ordinary failure in
      // one source must not prevent the other sources from collecting results.
      for (const execute of [
        () => scrapeCampaign(job, token, shutdown.signal, jobToken),
        () => scrapeLinkedinCampaign(job, "posts", token, shutdown.signal),
        () => scrapeLinkedinCampaign(job, "jobs", token, shutdown.signal),
      ]) {
        shutdown.signal.throwIfAborted();
        try { await execute(); }
        catch (error) {
          if (error instanceof DelayedError) throw error;
          failures.push(error);
        }
      }
      if (failures.length) throw new AggregateError(failures, "Campaign source polling left incomplete stages");
    }
  }, { connection: workerRedisConnection, concurrency });
  worker.on("error", (error) => workerLogger.error({ error }, "Twitter worker error"));
  worker.on("failed", (job, error) => workerLogger.error({ jobId: job?.id, error }, "Twitter polling job failed"));
  const outbox = runOutbox(shutdown.signal);

  const stop = async () => {
    if (shutdown.signal.aborted) return;
    shutdown.abort();
    await Promise.allSettled([worker.close(), outbox]);
    await Promise.allSettled([...linkedinQueues.values()].map(queue => queue.close()));
    await prisma.$disconnect();
    process.exit(0);
  };
  process.once("SIGTERM", () => { void stop(); });
  process.once("SIGINT", () => { void stop(); });
  workerLogger.info({ concurrency, provider: workerEnv.TWITTER_SCRAPER_PROVIDER }, "Twitter and LinkedIn poller started");
}

void main().catch((error) => {
  workerLogger.error({ error }, "Unable to start Twitter poller");
  process.exit(1);
});
