import "dotenv/config";
import { pollPosts } from "./linkedin-post-worker";
import { setTimeout as sleep } from "node:timers/promises";
import { writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { DelayedError, Queue, Worker, type Job } from "bullmq";
import { prisma } from "@/lib/prisma";
import { workerRedisConnection } from "./config";
import { workerLogger } from "./logger";
import { linkedinJobsFilter, linkedinPostsFilter, scrapeLinkedinCampaign } from "./linkedin-polling";
import type { TwitterPollingJobData } from "./queues";
import { linkedinWorkerQueue, linkedinWorkerSlot } from "./linkedin-worker-routing";
import { accountSwitchDelay, linkedinFailureKind } from "./linkedin-failover";

const slot = process.env.LINKEDIN_WORKER_SLOT;
const queueName = linkedinWorkerQueue(slot);
const scheduleName = "SCHEDULE_LINKEDIN_POLLS";
const pollName = "POLL_LINKEDIN_CAMPAIGN";
const queue = new Queue<TwitterPollingJobData>(queueName, { connection: workerRedisConnection });
const peerSlot = slot === "seoul" ? "tokyo" : "seoul";
const peerQueue = new Queue<TwitterPollingJobData>(linkedinWorkerQueue(peerSlot), { connection: workerRedisConnection });
const startedAt = Date.now();
let takingOver = false;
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

async function schedule(job: Job<TwitterPollingJobData>, owner: string, target: Queue<TwitterPollingJobData>) {
  if (!(await accountReady())) return;
  const campaigns = await prisma.campaign.findMany({
    where: { OR: [linkedinPostsFilter, linkedinJobsFilter] }, select: { id: true },
  });
  const initialSince = Math.floor(Date.now() / 1000) - 3600;
  for (const campaign of campaigns.filter(c => linkedinWorkerSlot(c.id) === owner)) await target.add(pollName, { campaignId: campaign.id, initialSince }, {
    jobId: `linkedin-${job.id?.replaceAll(":", "-")}-${campaign.id}`, deduplication: { id: campaign.id },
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
        ownedCampaigns = campaigns.filter(c => takingOver || linkedinWorkerSlot(c.id) === slot).map(c => c.id);
        refreshAt = Date.now() + 60_000;
      }
      const candidates = await prisma.sourceCandidate.findMany({
        where: { campaignId: { in: ownedCampaigns }, dispatchedAt: null, nextDispatchAt: { lte: new Date() }, campaign: linkedinPostsFilter,
          sourceItem: { platform: "LINKEDIN", type: "POST" } },
        select: { id: true, campaignId: true, sourceItemId: true, sourceItem: { select: { embedding: { select: { id: true } } } } },
        orderBy: [{ nextDispatchAt: "asc" }, { id: "asc" }], take: 25,
      });
      for (const candidate of candidates) {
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
  const redis = await queue.client;
  let gate = Promise.resolve();
  const processJob = async (job: Job<TwitterPollingJobData>, token: string | undefined, owner: string, target: Queue<TwitterPollingJobData>) => {
    if (job.name === scheduleName) return schedule(job, owner, target);
    if (job.name !== pollName && job.name !== "POLL_LINKEDIN_JOBS") throw new Error("Unsupported LinkedIn job");
    const defer = async (delay: number): Promise<never> => {
      await job.moveToDelayed(Date.now() + delay, token);
      throw new DelayedError();
    };
    if (!(await accountReady())) {
      return defer(15 * 60_000);
    }
    if (!("campaignId" in job.data)) throw new Error("Missing LinkedIn campaign");
    const data = job.data as typeof job.data & { executionSlot?: string; executionStartedAt?: number; failoverCount?: number };
    const delay = accountSwitchDelay(data.executionSlot, slot!, data.executionStartedAt, Date.now());
    if (delay) return defer(delay);
    const lease = `linkedin-campaign-lease-${data.campaignId}`;
    const leaseToken = randomUUID();
    if (!(await redis.set(lease, leaseToken, "PX", 25 * 60_000, "NX"))) return defer(60_000);
    const execution = new AbortController();
    const signal = AbortSignal.any([shutdown.signal, execution.signal]);
    const renew = setInterval(() => {
      void redis.eval("if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('pexpire',KEYS[1],ARGV[2]) else return 0 end", 1, lease, leaseToken, String(25 * 60_000))
        .then(ok => { if (!ok) execution.abort(); }).catch(() => execution.abort());
    }, 30_000);
    try {
      if (data.executionSlot && data.executionSlot !== slot && data.linkedinState) data.linkedinState.runs = {};
      data.executionSlot = slot; data.executionStartedAt = Date.now();
      await job.updateData(data);
      const key = process.env.APIFY_TOKEN!.trim();
      const failures: unknown[] = [];
      for (const kind of (job.name === "POLL_LINKEDIN_JOBS" ? ["jobs"] : ["posts", "jobs"]) as ("posts" | "jobs")[]) {
        try {
          if (kind === "posts") await pollPosts(data.campaignId, slot!, key, signal);
          else await scrapeLinkedinCampaign(job, kind, key, signal, job.name === "POLL_LINKEDIN_JOBS");
        }
        catch (error) { failures.push(error); if (linkedinFailureKind(error) === "blocked" || signal.aborted) break; }
      }
      if (failures.length) throw new AggregateError(failures, "LinkedIn collection incomplete");
    } catch (error) {
      data.executionStartedAt = Date.now();
      await job.updateData(data);
      const kind = linkedinFailureKind(error);
      if (kind === "blocked") {
        apiReady = false; apiCheckUntil = Date.now() + 15 * 60_000;
        await redis.set(`linkedin-account-blocked-${slot}`, "1");
        await redis.set(`linkedin-heartbeat-${slot}`, "blocked", "EX", 90);
        return defer(15 * 60_000);
      }
      // A transient failure may move once; authorization/quota failures never do.
      if (kind === "transient" && !signal.aborted && !data.failoverCount && await redis.get(`linkedin-heartbeat-${peerSlot}`) === "ready") {
        await peerQueue.add(job.name, { ...data, failoverCount: 1 } as TwitterPollingJobData, {
          jobId: `handoff-${owner}-${job.id}`, delay: 20 * 60_000, attempts: 3,
          backoff: { type: "fixed", delay: 15 * 60_000 }, removeOnComplete: 100, removeOnFail: 50,
        });
        workerLogger.warn({ jobId: job.id, targetSlot: peerSlot }, "Transient LinkedIn failure handed to peer after Actor drain");
        return;
      }
      throw error;
    } finally {
      clearInterval(renew);
      await redis.eval("if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end", 1, lease, leaseToken).catch(() => undefined);
    }
  };
  const makeWorker = (owner: string, target: Queue<TwitterPollingJobData>, autorun: boolean) => {
    const result = new Worker<TwitterPollingJobData>(linkedinWorkerQueue(owner), async (job, token) => {
      const previous = gate;
      let release!: () => void;
      gate = new Promise<void>(resolve => { release = resolve; });
      await previous;
      try { return await processJob(job, token, owner, target); } finally { release(); }
    }, { connection: workerRedisConnection, concurrency: 1, autorun });
    result.on("error", () => workerLogger.error("LinkedIn queue connection error"));
    result.on("failed", job => workerLogger.warn({ jobId: job?.id }, "LinkedIn job failed; checkpoint retained"));
    return result;
  };
  const worker = makeWorker(slot!, queue, true);
  const standby = makeWorker(peerSlot, peerQueue, false);
  let standbyStarted = false;
  await queue.upsertJobScheduler(scheduleName, { every: 5 * 60_000 }, {
    name: scheduleName, data: { scheduled: true }, opts: { removeOnComplete: 10, removeOnFail: 10 },
  });
  await accountReady();
  const dispatch = outbox();
  let monitoring = false;
  const monitor = async () => {
    if (monitoring || shutdown.signal.aborted) return;
    monitoring = true;
    try {
      await accountReady();
      if (apiReady) await redis.del(`linkedin-account-blocked-${slot}`);
      else await redis.set(`linkedin-account-blocked-${slot}`, "1");
      await redis.set(`linkedin-heartbeat-${slot}`, apiReady ? "ready" : "blocked", "EX", 90);
      const peer = await redis.get(`linkedin-heartbeat-${peerSlot}`);
      const peerBlocked = await redis.get(`linkedin-account-blocked-${peerSlot}`);
      const takeover = !peer && !peerBlocked && apiReady && Date.now() - startedAt > 120_000;
      if (takeover !== takingOver) {
        takingOver = takeover;
        workerLogger.info({ peerSlot, takingOver }, "LinkedIn standby ownership changed");
        if (takeover) {
          if (!standbyStarted) { standbyStarted = true; void standby.run().catch(() => workerLogger.error("LinkedIn standby stopped")); }
          else standby.resume();
        } else if (standbyStarted) await standby.pause(true);
      }
      await writeFile("/tmp/linkedin-worker-heartbeat", String(Date.now()));
    } catch { workerLogger.warn("LinkedIn heartbeat unavailable"); }
    finally { monitoring = false; }
  };
  const heartbeat = setInterval(() => { void monitor(); }, 15000);
  await monitor();
  const stop = async () => {
    if (shutdown.signal.aborted) return;
    shutdown.abort(); clearInterval(heartbeat);
    await Promise.allSettled([worker.close(), standby.close(), dispatch]);
    await Promise.allSettled([queue.close(), peerQueue.close(), embeddings.close(), semantics.close()]);
    await prisma.$disconnect(); process.exit(0);
  };
  process.once("SIGTERM", () => { void stop(); }); process.once("SIGINT", () => { void stop(); });
  workerLogger.info({ queue: queueName, concurrency: 1, scrapingReady: apiReady }, "LinkedIn-only worker started");
}

void main().catch(() => { workerLogger.error("LinkedIn-only startup failed; verify PostgreSQL and Redis configuration"); process.exit(1); });
