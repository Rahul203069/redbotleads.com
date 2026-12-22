import "dotenv/config";
import { setTimeout as sleep } from "node:timers/promises";
import { writeFile } from "node:fs/promises";
import { DelayedError, Queue, Worker, type Job } from "bullmq";
import { prisma } from "@/lib/prisma";
import { workerRedisConnection } from "./config";
import { workerLogger } from "./logger";
import { linkedinJobsFilter, linkedinPostsFilter, scrapeLinkedinCampaign } from "./linkedin-polling";
import type { TwitterPollingJobData } from "./queues";
import { linkedinWorkerQueue, linkedinWorkerSlot } from "./linkedin-worker-routing";

const slot = process.env.LINKEDIN_WORKER_SLOT;
const queueName = linkedinWorkerQueue(slot);
const scheduleName = "SCHEDULE_LINKEDIN_POLLS";
const pollName = "POLL_LINKEDIN_CAMPAIGN";
const queue = new Queue<TwitterPollingJobData>(queueName, { connection: workerRedisConnection });
const embeddings = new Queue("embedding", { connection: workerRedisConnection });
const semantics = new Queue("semantic", { connection: workerRedisConnection });
const shutdown = new AbortController();
let apiCheckUntil = 0;
let apiReady = false;

// One account per server. Never rotate through disabled accounts or exhausted credits.
async function accountReady() {
  if (Date.now() < apiCheckUntil) return apiReady;
  apiCheckUntil = Date.now() + 15 * 60_000;
  apiReady = false;
  const token = process.env.APIFY_TOKEN?.trim();
  if (token && !token.startsWith("{")) {
    try {
      const response = await fetch("https://api.apify.com/v2/users/me/limits", {
        headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000),
      });
      if (response.ok) {
        const result = await response.json();
        const used = result.data?.current?.monthlyUsageUsd;
        const limit = result.data?.limits?.maxMonthlyUsageUsd;
        apiReady = typeof used === "number" && typeof limit === "number" && used < limit;
      }
      workerLogger.info({ account: process.env.APIFY_ACCOUNT_NAME ?? "unassigned", httpStatus: response.status, scrapingReady: apiReady }, "LinkedIn account preflight");
    } catch { workerLogger.warn("LinkedIn account preflight unavailable; scraping deferred"); }
  } else workerLogger.warn("LinkedIn scraping awaits a configured, authorized single-account APIFY_TOKEN");
  return apiReady;
}

async function schedule(job: Job<TwitterPollingJobData>) {
  if (!(await accountReady())) return;
  const campaigns = await prisma.campaign.findMany({
    where: { OR: [linkedinPostsFilter, linkedinJobsFilter] }, select: { id: true },
  });
  const initialSince = Math.floor(Date.now() / 1000) - 3600;
  for (const campaign of campaigns.filter(c => linkedinWorkerSlot(c.id) === slot)) await queue.add(pollName, { campaignId: campaign.id, initialSince }, {
    jobId: `linkedin-${job.id}-${campaign.id}`, deduplication: { id: campaign.id },
    attempts: 3, backoff: { type: "fixed", delay: 15 * 60_000 }, removeOnComplete: 100, removeOnFail: 50,
  });
}

async function outbox() {
  let ownedCampaigns: string[] = [];
  let refreshAt = 0;
  while (!shutdown.signal.aborted) {
    try {
      if (Date.now() >= refreshAt) {
        const campaigns = await prisma.campaign.findMany({ where: linkedinPostsFilter, select: { id: true } });
        ownedCampaigns = campaigns.filter(c => linkedinWorkerSlot(c.id) === slot).map(c => c.id);
        refreshAt = Date.now() + 60_000;
      }
      const candidates = await prisma.sourceCandidate.findMany({
        where: { campaignId: { in: ownedCampaigns }, dispatchedAt: null, nextDispatchAt: { lte: new Date() }, campaign: linkedinPostsFilter,
          sourceItem: { platform: "LINKEDIN", type: "POST" } },
        select: { id: true, campaignId: true, sourceItemId: true, sourceItem: { select: { embedding: { select: { id: true } } } } },
        orderBy: [{ nextDispatchAt: "asc" }, { id: "asc" }], take: 25,
      });
      for (const candidate of candidates.filter(c => linkedinWorkerSlot(c.campaignId) === slot)) {
        if (!candidate.sourceItem.embedding) {
          await embeddings.add("EMBED_SOURCE_ITEM", { sourceItemId: candidate.sourceItemId }, {
            jobId: `embed-twitter-item-${candidate.sourceItemId}`, attempts: 3, removeOnComplete: true, removeOnFail: true,
          });
          await prisma.sourceCandidate.updateMany({ where: { id: candidate.id, dispatchedAt: null }, data: { nextDispatchAt: new Date(Date.now() + 30_000) } });
        } else {
          await semantics.add("SEMANTIC_MATCH_SOURCE_ITEM", { sourceItemId: candidate.sourceItemId, campaignId: candidate.campaignId, trigger: "linkedin_poll" }, {
            jobId: `semantic-item-linkedin_poll-${candidate.campaignId}-${candidate.sourceItemId}`, attempts: 3, removeOnComplete: true, removeOnFail: 100,
          });
          await prisma.sourceCandidate.updateMany({ where: { id: candidate.id, dispatchedAt: null }, data: { dispatchedAt: new Date() } });
        }
      }
    } catch { workerLogger.warn("LinkedIn candidate handoff deferred; database records retained"); }
    await sleep(10000, undefined, { signal: shutdown.signal }).catch(() => undefined);
  }
}

async function main() {
  await prisma.$queryRaw`SELECT 1`;
  await queue.waitUntilReady();
  await queue.setGlobalConcurrency(1);
  const worker = new Worker<TwitterPollingJobData>(queueName, async (job, token) => {
    if (job.name === scheduleName) return schedule(job);
    if (job.name !== pollName && job.name !== "POLL_LINKEDIN_JOBS") throw new Error("Unsupported LinkedIn job");
    if (!(await accountReady())) {
      await job.moveToDelayed(Date.now() + 15 * 60_000, token);
      throw new DelayedError();
    }
    const key = process.env.APIFY_TOKEN!.trim();
    if (job.name === "POLL_LINKEDIN_JOBS") return scrapeLinkedinCampaign(job, "jobs", key, shutdown.signal, true);
    const failures: unknown[] = [];
    for (const kind of ["posts", "jobs"] as const) {
      try { await scrapeLinkedinCampaign(job, kind, key, shutdown.signal); }
      catch (error) { failures.push(error); }
    }
    if (failures.length) { apiCheckUntil = 0; throw new Error("LinkedIn collection incomplete; checkpoints retained"); }
  }, { connection: workerRedisConnection, concurrency: 1 });
  worker.on("error", () => workerLogger.error("LinkedIn queue connection error"));
  worker.on("failed", (job) => workerLogger.warn({ jobId: job?.id }, "LinkedIn job failed; retry scheduled"));
  await queue.upsertJobScheduler(scheduleName, { every: 60 * 60_000 }, {
    name: scheduleName, data: { scheduled: true }, opts: { removeOnComplete: 10, removeOnFail: 10 },
  });
  await accountReady();
  const dispatch = outbox();
  const heartbeat = setInterval(() => { void writeFile("/tmp/linkedin-worker-heartbeat", String(Date.now())).catch(() => undefined); }, 15000);
  await writeFile("/tmp/linkedin-worker-heartbeat", String(Date.now()));
  const stop = async () => {
    if (shutdown.signal.aborted) return;
    shutdown.abort(); clearInterval(heartbeat);
    await Promise.allSettled([worker.close(), dispatch]);
    await Promise.allSettled([queue.close(), embeddings.close(), semantics.close()]);
    await prisma.$disconnect(); process.exit(0);
  };
  process.once("SIGTERM", () => { void stop(); }); process.once("SIGINT", () => { void stop(); });
  workerLogger.info({ queue: queueName, concurrency: 1, scrapingReady: apiReady }, "LinkedIn-only worker started");
}

void main().catch(() => { workerLogger.error("LinkedIn-only startup failed; verify PostgreSQL and Redis configuration"); process.exit(1); });
