import { createHash } from "node:crypto";
import { passive, recordBatch, type Batch } from "./linkedin-analytics";
import type { Job } from "bullmq";
import { prisma } from "@/lib/prisma";
import { isLinkedinJobQueryDue, LINKEDIN_JOB_INTERVAL_SECONDS, linkedinJobQueriesSchema, linkedinPostQueriesSchema, linkedinQueryKey, type LinkedinQuery } from "@/lib/linkedin-query-input";
import type { Prisma } from "../generated/prisma/client";
import { workerEnv } from "./config";
import { workerLogger } from "./logger";
import { createHarvestClient, type LinkedinItem, type LinkedinKind } from "./harvest-linkedin";
import { linkedinFailureKind } from "./linkedin-failover";
import type { TwitterPollingJobData } from "./queues";

export const linkedinPostsFilter = { isActive: true, linkedin_posts_enabled: true, enabledPlatforms: { has: "LINKEDIN" } } satisfies Prisma.CampaignWhereInput;
export const linkedinJobsFilter = { isActive: true, linkedin_jobs_enabled: true, enabledPlatforms: { has: "LINKEDIN" } } satisfies Prisma.CampaignWhereInput;

async function claimDailyJobTargets(campaignId: string, until: number, resume: boolean, override: boolean) {
  const attemptedAt = new Date(until * 1000).toISOString();
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id = ${campaignId} FOR UPDATE`;
    const campaign = await tx.campaign.findFirst({
      where: { id: campaignId, ...linkedinJobsFilter },
      select: { linkedin_job_queries: true },
    });
    if (!campaign) return [];
    const current = linkedinJobQueriesSchema.parse(campaign.linkedin_job_queries);
    const updated = current.map((entry) => isLinkedinJobQueryDue(entry, until, override)
      ? { ...entry, last_attempted_at: attemptedAt } : entry);
    if (updated.some((entry, index) => entry.last_attempted_at !== current[index].last_attempted_at)) {
      await tx.campaign.update({ where: { id: campaignId }, data: { linkedin_job_queries: updated } });
    }
    return updated.filter((entry, index) => isLinkedinJobQueryDue(current[index], until, override)
      || (resume && entry.last_attempted_at === attemptedAt));
  });
}

function planBatches(entries: LinkedinQuery[], kind: LinkedinKind, until: number, initialSince: number) {
  const groups = new Map<number, LinkedinQuery[]>();
  const unique = new Map<string, LinkedinQuery>();
  for (const entry of entries) {
    const previous = unique.get(linkedinQueryKey(entry));
    if (!previous || !entry.last_scraped_at || (previous.last_scraped_at && entry.last_scraped_at < previous.last_scraped_at)) {
      unique.set(linkedinQueryKey(entry), entry);
    }
  }
  for (const entry of unique.values()) {
    const checkpoint = entry.last_scraped_at ? Math.floor(Date.parse(entry.last_scraped_at) / 1000) : null;
    if (checkpoint !== null && checkpoint >= until) continue;
    const since = checkpoint === null ? initialSince : Math.max(0, checkpoint - workerEnv.TWITTER_OVERLAP_SECONDS);
    const list = groups.get(since) ?? [];
    list.push(entry);
    groups.set(since, list);
  }
  const size = kind === "posts" ? workerEnv.LINKEDIN_POST_BATCH_SIZE : 1;
  return [...groups].flatMap(([since, list]) => Array.from({ length: Math.ceil(list.length / size) }, (_, index) => ({ since, entries: list.slice(index * size, (index + 1) * size) })));
}

export async function saveLinkedinResults(campaignId: string, kind: LinkedinKind, entries: LinkedinQuery[], items: LinkedinItem[], complete: Set<string>, until: number, commit?: (tx: Prisma.TransactionClient) => Promise<void>) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id = ${campaignId} FOR UPDATE`;
    const campaign = await tx.campaign.findFirst({
      where: { id: campaignId, ...(kind === "posts" ? linkedinPostsFilter : linkedinJobsFilter) },
      select: { linkedin_post_queries: true, linkedin_job_queries: true },
    });
    if (!campaign) return { created: 0, pending: 0, insertion: { fresh: new Set<string>(), eligible: new Set<string>() } };
    const current = kind === "posts" ? linkedinPostQueriesSchema.parse(campaign.linkedin_post_queries) : linkedinJobQueriesSchema.parse(campaign.linkedin_job_queries);
    const eligible = entries.filter((entry) => current.some((value) => linkedinQueryKey(value) === linkedinQueryKey(entry) && value.last_scraped_at === entry.last_scraped_at));
    const queries = new Set(eligible.map((entry) => entry.query));
    const records = [...new Map(items.filter((item) => queries.has(item.query)).map((item) => [item.externalId, item])).values()]
      .sort((one, two) => one.externalId.localeCompare(two.externalId));
    await tx.sourceItem.createMany({ data: records.map(({ query: _query, rawJson, ...item }) => ({
      ...item, rawJson: rawJson as Prisma.InputJsonValue, platform: "LINKEDIN", collectionProvider: "harvestapi",
    })), skipDuplicates: true });
    const sources = await tx.sourceItem.findMany({ where: { platform: "LINKEDIN", externalId: { in: records.map((record) => record.externalId) } }, select: { id: true, externalId: true } });
    const inserted = await tx.sourceCandidate.createManyAndReturn({ select: { sourceItemId: true }, data: sources.map(({ id }) => ({ campaignId, sourceItemId: id,
      ...(kind === "jobs" ? { dispatchedAt: new Date() } : {}),
    })), skipDuplicates: true });
    const completedKeys = new Set(eligible.filter((entry) => complete.has(entry.query)).map(linkedinQueryKey));
    if (completedKeys.size > 0) {
      const updated = current.map((entry) => completedKeys.has(linkedinQueryKey(entry))
        && (!entry.last_scraped_at || Date.parse(entry.last_scraped_at) < until * 1000)
        ? { ...entry, last_scraped_at: new Date(until * 1000).toISOString() } : entry);
      await tx.campaign.update({ where: { id: campaignId }, data: kind === "posts"
        ? { linkedin_post_queries: updated } : { linkedin_job_queries: updated } });
    }
    await commit?.(tx);
    const added = new Set(inserted.map(row => row.sourceItemId));
    return { created: inserted.length, pending: eligible.length - completedKeys.size, insertion: {
      fresh: new Set(sources.filter(row => added.has(row.id)).map(row => row.externalId)), eligible: queries,
    } };
  }, { timeout: 60_000 });
}

export async function scrapeLinkedinCampaign(job: Job<TwitterPollingJobData>, kind: LinkedinKind, token: string, shutdown: AbortSignal, overrideJobSchedule = false) {
  if (!("campaignId" in job.data)) return;
  const data = job.data;
  const campaign = await prisma.campaign.findFirst({
    where: { id: data.campaignId, ...(kind === "posts" ? linkedinPostsFilter : linkedinJobsFilter) },
    select: { linkedin_post_queries: true, linkedin_job_queries: true },
  });
  if (!campaign) return;
  const state = data.linkedinState ??= { runs: {} };
  const stateField = kind === "posts" ? "postsUntil" : "jobsUntil";
  const resume = state[stateField] !== undefined;
  const until = state[stateField] ??= Math.floor(Date.now() / 1000);
  await job.updateData(data);
  const entries = kind === "posts" ? linkedinPostQueriesSchema.parse(campaign.linkedin_post_queries) : await claimDailyJobTargets(data.campaignId, until, resume, overrideJobSchedule);
  if (!entries.length) return;
  const initialSince = kind === "jobs" ? Math.max(0, until - LINKEDIN_JOB_INTERVAL_SECONDS)
    : data.initialSince != null && data.initialSince < until ? data.initialSince : until - 3600;
  const batches = planBatches(entries, kind, until, initialSince);
  if (!batches.length) return;
  const client = createHarvestClient(token, AbortSignal.any([shutdown, AbortSignal.timeout(20 * 60_000)]));
  const maxItems = Math.min(500, (kind === "posts" ? workerEnv.LINKEDIN_POST_MAX_ITEMS : workerEnv.LINKEDIN_JOB_MAX_ITEMS) * 2 ** job.attemptsMade);
  let incomplete = false;
  const failures: unknown[] = [];
  for (const batch of batches) {
    shutdown.throwIfAborted();
    if (!(await prisma.campaign.findFirst({
      where: { id: data.campaignId, ...(kind === "posts" ? linkedinPostsFilter : linkedinJobsFilter) }, select: { id: true },
    }))) return;
    const key = createHash("sha256").update(JSON.stringify([kind, batch.since, until, batch.entries.map(linkedinQueryKey)])).digest("hex");
    let audit: Batch | undefined;
    let collected: Awaited<ReturnType<typeof client.collect>> | undefined;
    try {
      let run = state.runs[key];
      if (!run || (run.retryAfterAttempt !== undefined && run.retryAfterAttempt < job.attemptsMade)) {
        run = { id: await client.start(kind, batch.entries, batch.since, maxItems, until), maxItems };
        state.runs[key] = run;
        await job.updateData(data);
      }
      if (kind === "posts") {
        const batchInfo: Batch = {
          id: run.id, campaignId: data.campaignId, attribution: "LIVE", maxPosts: run.maxItems,
          since: new Date(batch.since * 1000), until: new Date(until * 1000), queries: batch.entries.map(e => e.query),
        };
        audit = batchInfo;
        await passive(run.id, () => recordBatch(prisma, batchInfo));
      }
      const result = collected = await client.collect(run.id, kind, batch.entries, batch.since, until, run.maxItems);
      const saved = await saveLinkedinResults(data.campaignId, kind, batch.entries, result.items, result.complete, until);
      if (audit) {
        const info = audit;
        await passive(run.id, () => recordBatch(prisma, info, result, saved.insertion));
      }
      workerLogger.info({ campaignId: data.campaignId, kind, runId: run.id, queries: batch.entries.length, returned: result.returned,
        created: saved.created, pending: saved.pending, capped: result.capped }, "LinkedIn scrape batch checked");
      if (saved.pending > 0) {
        incomplete = true;
        run.retryAfterAttempt = job.attemptsMade;
        await job.updateData(data);
      }
    } catch (error) {
      incomplete = true;
      failures.push(error);
      if (audit) {
        const info = audit;
        await passive(info.id, async () => {
          if (collected) await recordBatch(prisma, info, collected);
          await prisma.linkedInScrapeRun.updateMany({
            where: { id: info.id, campaignId: data.campaignId },
            data: { errorStage: collected ? "SAVE" : "COLLECT" },
          });
        });
      }
      workerLogger.warn({ campaignId: data.campaignId, kind, runId: audit?.id, error }, "LinkedIn scrape batch failed; checkpoints retained");
      if (linkedinFailureKind(error) === "blocked" || shutdown.aborted) break;
    }
  }
  if (incomplete) {
    if (failures.length) throw new AggregateError(failures, `LinkedIn ${kind} left incomplete windows; previous checkpoints retained`);
    throw new Error(`LinkedIn ${kind} left incomplete windows; previous checkpoints retained`);
  }
}
