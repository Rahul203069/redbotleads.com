import { createHash } from "node:crypto";
import type { PrismaClient } from "../generated/prisma/client";
import type { Observation } from "./harvest-linkedin";

export type Batch = {
  id: string;
  campaignId: string;
  since?: Date;
  until?: Date;
  queries: string[];
  maxPosts: number;
  attribution: "LIVE" | "QUEUE" | "LOG" | "INFERRED";
};
export type Actor = {
  status: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  defaultDatasetId: string;
  usageTotalUsd?: number;
  chargedEventCounts?: Record<string, number>;
  pricingInfo?: unknown;
};
type Collection = {
  run: Actor;
  observations: Observation[];
  complete: Set<string>;
  completed: Map<string, number>;
  effectiveLimit: number;
};
export type Insertion = { fresh: Set<string>; eligible: Set<string> };

export function queryKey(query: string) {
  return createHash("sha256").update(query).digest("hex");
}

export function describeBatch(batch: Batch, result?: Collection, saved?: Insertion) {
  const run = result?.run;
  const prices = (run?.pricingInfo as {
    pricingPerEvent?: { actorChargeEvents?: Record<string, { eventPriceUsd?: number }> }
  })?.pricingPerEvent?.actorChargeEvents;
  const observed = new Set<string>();
  const counts = new Map<string, number>();
  const keys = new Map(batch.queries.map(q => [q, queryKey(q)]));
  const results = (result?.observations ?? []).map(row => {
    const { query, ...data } = row;
    if (query) counts.set(query, (counts.get(query) ?? 0) + 1);
    if (data.disposition === "ELIGIBLE" && data.externalId && query) {
      if (!saved) data.disposition = "UNKNOWN";
      else if (!saved.eligible.has(query)) data.disposition = "STALE";
      else {
        data.disposition = saved.fresh.has(data.externalId) && !observed.has(data.externalId) ? "STORED" : "DUPLICATE";
        observed.add(data.externalId);
      }
    }
    return { ...data, runId: batch.id, queryKey: query ? keys.get(query) : null };
  });
  const queries = [...keys].map(([text, key]) => {
    const count = counts.get(text) ?? 0;
    const complete = result?.complete.has(text);
    const capped = result && (result.completed.get(text) ?? -1) >= result.effectiveLimit;
    const status = !result ? "PENDING" : complete ? "COMPLETE" : capped ? "CAPPED" : "INCOMPLETE";
    // Per-query estimates exclude the shared actor start charge.
    const price = count ? prices?.post?.eventPriceUsd : prices?.["no-result"]?.eventPriceUsd;
    const estimate = typeof price === "number" && (count || complete) ? price * (count || 1) : null;
    return { runId: batch.id, queryKey: key, text, status, maxPosts: batch.maxPosts,
      returned: result ? count : null, estimatedUsd: estimate };
  });
  return { queries, results };
}

export async function recordBatch(db: PrismaClient, batch: Batch, result?: Collection, saved?: Insertion) {
  const { queries, results } = describeBatch(batch, result, saved);
  const run = result?.run;
  const fields = {
    startedAt: run?.startedAt ? new Date(run.startedAt) : new Date(),
    finishedAt: run?.finishedAt ? new Date(run.finishedAt) : null,
    status: run?.status ?? "STARTED", datasetId: run?.defaultDatasetId,
    returned: result ? results.length : null, billedPosts: run?.chargedEventCounts?.post,
    costUsd: run?.usageTotalUsd, events: run?.chargedEventCounts, errorStage: null,
  };
  await db.$transaction(async tx => {
    const existing = await tx.linkedInScrapeRun.findUnique({ where: { id: batch.id } });
    if (existing && existing.campaignId !== batch.campaignId) throw new Error("LinkedIn run campaign conflict");
    if (existing && (!result || (existing.returned !== null && !(saved && existing.errorStage)))) return;
    if (existing) {
      await tx.linkedInScrapeRun.update({ where: { id: batch.id }, data: fields });
      await tx.linkedInScrapeResult.deleteMany({ where: { runId: batch.id } });
      await tx.linkedInScrapeQuery.deleteMany({ where: { runId: batch.id } });
    } else {
      await tx.linkedInScrapeRun.create({ data: {
        id: batch.id, campaignId: batch.campaignId, since: batch.since, until: batch.until,
        attribution: batch.attribution, ...fields,
      } });
    }
    await tx.linkedInScrapeQuery.createMany({ data: queries });
    if (results.length) await tx.linkedInScrapeResult.createMany({ data: results });
  }, { timeout: 15000 });
}

// Keep analytics exceptions out of BullMQ's paid scrape retry path.
export async function passive(runId: string, write: () => Promise<unknown>) {
  try { await write(); }
  catch (error) {
    console.warn("LinkedIn analytics write failed; reconcile by run ID", runId,
      error instanceof Error ? error.name : "unknown");
  }
}
