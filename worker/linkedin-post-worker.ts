import type { Prisma } from "../generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { linkedinPostQueriesSchema, type LinkedinPostQuery } from "@/lib/linkedin-query-input";
import { createHarvestClient } from "./harvest-linkedin";
import { passive, recordBatch, type Batch } from "./linkedin-analytics";
import { cadence, windowStart, type Pending, type PollState } from "./linkedin-cadence";
import { linkedinFailureKind } from "./linkedin-failover";
import { linkedinPostsFilter, saveLinkedinResults } from "./linkedin-polling";
import { workerEnv } from "./config";
import { workerLogger } from "./logger";

type Entry = LinkedinPostQuery & { intervalMinutes: number; state: PollState };
type Stored = Pick<Entry, "query" | "intervalMinutes" | "state">;
const clock = () => Math.floor(Date.now() / 1000);

// Compare the entire previous state so a stale lease holder cannot commit over a successor.
async function persist(tx: Prisma.TransactionClient, campaign: string, entry: Entry, next: PollState) {
  const updated = await tx.$executeRaw`UPDATE "LinkedInPollState" SET state=${JSON.stringify(next)}::jsonb
    WHERE "campaignId"=${campaign} AND query=${entry.query} AND state=${JSON.stringify(entry.state)}::jsonb`;
  if (!updated) throw new Error("LinkedIn poll ownership changed");
}

async function gap(
  tx: Prisma.TransactionClient,
  campaign: string,
  query: string,
  since: number,
  until: number,
  reason: string,
  run?: string,
) {
  await tx.$executeRaw`INSERT INTO "LinkedInPollGap" ("campaignId",query,since,until_at,reason,"runId")
    VALUES (${campaign},${query},to_timestamp(${since}),to_timestamp(${until}),${reason},${run ?? null})
    ON CONFLICT DO NOTHING`;
}

async function pendingState(id: string, entries: Entry[], pending: Pending) {
  await prisma.$transaction(async (tx) => {
    for (const e of entries) {
      await tx.$executeRaw`INSERT INTO "LinkedInPollState" ("campaignId",query)
        VALUES (${id},${e.query}) ON CONFLICT DO NOTHING`;
      await persist(tx, id, e, { ...e.state, attempted: pending.started, pending });
    }
  });
  for (const e of entries) e.state = { ...e.state, attempted: pending.started, pending };
}

async function abandon(id: string, entries: Entry[], pending: Pending, reason: string) {
  await prisma.$transaction(async (tx) => {
    for (const e of entries) {
      const previous =
        e.state.cursor ?? (e.last_scraped_at ? Date.parse(e.last_scraped_at) / 1000 : pending.since);
      await gap(tx, id, e.query, Math.min(previous, pending.since), pending.until, reason, pending.runId);
      await persist(tx, id, e, cadence(e.state, e.intervalMinutes, 0, false, pending.until));
    }
  });
  workerLogger.warn({ campaignId: id, reason, runId: pending.runId }, "LinkedIn coverage gap recorded");
}

export async function pollPosts(id: string, owner: string, token: string, signal: AbortSignal) {
  const campaign = await prisma.campaign.findFirst({
    where: { id, ...linkedinPostsFilter },
    select: { linkedin_post_queries: true },
  });
  if (!campaign) return;
  const stored = await prisma.$queryRaw<
    Stored[]
  >`SELECT query,"intervalMinutes",state FROM "LinkedInPollState" WHERE "campaignId"=${id}`;
  const byQuery = new Map(stored.map((row) => [row.query, row]));
  const groups = new Map<string, Entry[]>();
  const now = clock();
  const unique = new Map(
    linkedinPostQueriesSchema.parse(campaign.linkedin_post_queries).map((e) => [e.query, e]),
  );
  for (const entry of unique.values()) {
    const e: Entry = { intervalMinutes: 60, state: {}, ...entry, ...byQuery.get(entry.query) };
    const p = e.state.pending;
    if (!p && (e.state.next ?? 0) > now) continue;
    const key = p
      ? JSON.stringify(p)
      : String(windowStart(e.state, e.last_scraped_at, e.intervalMinutes, now).since);
    const list = groups.get(key) ?? [];
    list.push(e);
    groups.set(key, list);
  }
  const client = createHarvestClient(token, AbortSignal.any([signal, AbortSignal.timeout(20 * 60_000)]));
  const size = workerEnv.LINKEDIN_POST_BATCH_SIZE;
  for (const group of groups.values()) {
    const step = group[0].state.pending ? group.length : size;
    for (let i = 0; i < group.length; i += step) {
      signal.throwIfAborted();
      const entries = group.slice(i, i + step);
      const current = await prisma.campaign.findFirst({
        where: { id, ...linkedinPostsFilter },
        select: { linkedin_post_queries: true },
      });
      if (!current) return;
      const active = linkedinPostQueriesSchema.parse(current.linkedin_post_queries);
      if (
        !entries.every((e) =>
          active.some((a) => a.query === e.query && a.last_scraped_at === e.last_scraped_at),
        )
      )
        continue;
      let p = entries[0].state.pending;
      if (p) {
        if (!p.runId && p.owner === owner && clock() - p.started >= 120) {
          const recovered = await client
            .recoverStart(p.started, p.since, p.queries, p.limit)
            .catch((error) => {
              if (linkedinFailureKind(error) === "blocked") throw error;
              return undefined;
            });
          if (recovered) {
            p = { ...p, runId: recovered };
            await pendingState(id, entries, p);
          }
        }
        if (p.owner !== owner || !p.runId) {
          if (clock() - p.started >= 1200)
            await abandon(id, entries, p, p.runId ? "OWNER_UNAVAILABLE" : "START_UNCONFIRMED");
          continue;
        }
      } else {
        const first = entries[0];
        const { since } = windowStart(first.state, first.last_scraped_at, first.intervalMinutes, now);
        p = {
          since,
          until: now,
          started: clock(),
          owner,
          queries: entries.map((e) => e.query),
          attempts: 0,
          limit: Math.min(50, workerEnv.LINKEDIN_POST_MAX_ITEMS),
        };
        // Reserve before the network call. A lost start response must never cause a blind restart.
        await pendingState(id, entries, p);
        const runId = await client.start("posts", entries, since, p.limit, now);
        p = { ...p, runId };
        await pendingState(id, entries, p);
      }

      const pending = p;
      const run: Batch = {
        id: pending.runId!,
        campaignId: id,
        queries: pending.queries,
        since: new Date(pending.since * 1000),
        until: new Date(pending.until * 1000),
        maxPosts: pending.limit,
        attribution: "LIVE",
      };
      await passive(run.id, () => recordBatch(prisma, run));
      let result: Awaited<ReturnType<typeof client.collect>> | undefined;
      try {
        const collected = (result = await client.collect(
          run.id,
          "posts",
          pending.queries.map((query) => ({ query, last_scraped_at: null })),
          pending.since,
          pending.until,
          pending.limit,
        ));
        const saved = await saveLinkedinResults(
          id,
          "posts",
          entries,
          collected.items,
          collected.complete,
          pending.until,
          async (tx) => {
            for (const e of entries) {
              const complete = collected.complete.has(e.query);
              const count = collected.observations.filter((row) => row.query === e.query).length;
              const previous =
                e.state.cursor ?? (e.last_scraped_at ? Date.parse(e.last_scraped_at) / 1000 : pending.since);
              if (previous < pending.since)
                await gap(tx, id, e.query, previous, pending.since, "STALE_CHECKPOINT", run.id);
              if (!complete)
                await gap(
                  tx,
                  id,
                  e.query,
                  pending.since,
                  pending.until,
                  count >= collected.effectiveLimit ? "CAPPED" : "INCOMPLETE",
                  run.id,
                );
              await persist(tx, id, e, cadence(e.state, e.intervalMinutes, count, complete, pending.until));
            }
          },
        );
        await passive(run.id, () => recordBatch(prisma, run, collected, saved.insertion));
        workerLogger.info(
          {
            campaignId: id,
            runId: run.id,
            created: saved.created,
            pending: saved.pending,
            returned: collected.returned,
          },
          "LinkedIn post batch saved",
        );
      } catch (error) {
        if (signal.aborted) throw error;
        await passive(run.id, async () => {
          if (result) await recordBatch(prisma, run, result);
          await prisma.linkedInScrapeRun.updateMany({
            where: { id: run.id },
            data: { errorStage: result ? "SAVE" : "COLLECT" },
          });
        });
        if (linkedinFailureKind(error) === "blocked") throw error;
        if (pending.attempts >= 2) await abandon(id, entries, pending, result ? "SAVE" : "COLLECT");
        else await pendingState(id, entries, { ...pending, attempts: pending.attempts + 1 });
        workerLogger.warn({ campaignId: id, runId: run.id }, "LinkedIn batch deferred for recovery");
      }
    }
  }
}
