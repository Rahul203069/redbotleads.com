"use server";

import { revalidatePath } from "next/cache";

import { auth } from "@/lib/auth";
import { canViewAnalytics } from "@/lib/beta-access";
import { prisma } from "@/lib/prisma";
import { hasRunnableTwitterQueries, hasStoredTwitterQueries, isTwitterScrapingConfigured, parseTwitterQueryInput } from "@/lib/twitter-query-input";
import { enqueueManualTwitterCampaignPoll } from "@/worker/queues";

export type EnableTwitterScrapingResult =
  | { status: "success"; isActive: boolean }
  | { status: "needs_queries"; message: string }
  | { status: "error"; message: string };

export async function enableAdminTwitterScraping(formData: FormData): Promise<EnableTwitterScrapingResult> {
  const session = await auth();
  if (!session?.user?.id || !canViewAnalytics(session.user.email)) {
    return { status: "error", message: "You do not have permission to enable Twitter scraping." };
  }

  const id = formData.get("campaignId");
  if (typeof id !== "string" || !id.trim()) {
    return { status: "error", message: "Campaign ID is missing." };
  }
  const campaignId = id.trim();
  const queryText = formData.get("queries");

  try {
    const result = await prisma.$transaction<EnableTwitterScrapingResult>(async (tx) => {
      // The polling worker takes the same lock before updating query checkpoints.
      const [locked] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Campaign" WHERE id = ${campaignId} FOR UPDATE
      `;
      if (!locked) return { status: "error", message: "This campaign could not be found." };

      const campaign = await tx.campaign.findUniqueOrThrow({
        where: { id: campaignId },
        select: { isActive: true, twitter_enabled: true, twitter_queries: true, enabledPlatforms: true },
      });
      if (isTwitterScrapingConfigured(campaign)) {
        return { status: "success", isActive: campaign.isActive };
      }

      let newQueries: { query: string; last_scraped_at: null }[] | undefined;
      if (!hasStoredTwitterQueries(campaign.twitter_queries)) {
        if (queryText === null) {
          return { status: "needs_queries", message: "Add Twitter queries for this campaign." };
        }
        if (typeof queryText !== "string") {
          return { status: "error", message: "Review your queries before saving." };
        }
        const parsed = parseTwitterQueryInput(queryText);
        if (!parsed.ok) return { status: "error", message: parsed.message };
        newQueries = parsed.queries.map((query) => ({ query, last_scraped_at: null }));
      }

      await tx.campaign.update({
        where: { id: campaignId },
        data: {
          twitter_enabled: true,
          enabledPlatforms: campaign.enabledPlatforms.includes("X")
            ? campaign.enabledPlatforms
            : [...campaign.enabledPlatforms, "X"],
          ...(newQueries ? { twitter_queries: newQueries } : {}),
        },
        select: { id: true },
      });
      return { status: "success", isActive: campaign.isActive };
    });

    if (result.status === "success") {
      revalidatePath("/admin/analytics");
      revalidatePath(`/campaigns/${campaignId}`);
    }
    return result;
  } catch (error) {
    console.error("Failed to enable Twitter scraping", { campaignId, error });
    return { status: "error", message: "Could not enable Twitter scraping. Try again." };
  }
}

export type UpdateTwitterQueriesResult =
  | { status: "success"; queries: { query: string; last_scraped_at: string | null }[] }
  | { status: "error"; message: string };

export async function updateAdminTwitterQueries(formData: FormData): Promise<UpdateTwitterQueriesResult> {
  const session = await auth();
  if (!session?.user?.id || !canViewAnalytics(session.user.email)) {
    return { status: "error", message: "You do not have permission to edit Twitter queries." };
  }

  const id = formData.get("campaignId");
  const queryText = formData.get("queries");
  if (typeof id !== "string" || !id.trim()) {
    return { status: "error", message: "Campaign ID is missing." };
  }
  if (typeof queryText !== "string") {
    return { status: "error", message: "Add a JSON list of Twitter queries." };
  }
  const parsed = parseTwitterQueryInput(queryText, "json");
  if (!parsed.ok) return { status: "error", message: parsed.message };

  const campaignId = id.trim();
  try {
    const result = await prisma.$transaction<UpdateTwitterQueriesResult>(async (tx) => {
      // The polling worker uses this lock when it updates scrape checkpoints.
      const [locked] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Campaign" WHERE id = ${campaignId} FOR UPDATE
      `;
      if (!locked) return { status: "error", message: "This campaign could not be found." };

      const campaign = await tx.campaign.findUniqueOrThrow({
        where: { id: campaignId },
        select: { twitter_queries: true },
      });
      const checkpoints = new Map<string, string | null>();
      if (Array.isArray(campaign.twitter_queries)) {
        for (const entry of campaign.twitter_queries) {
          if (entry && typeof entry === "object" && !Array.isArray(entry)
            && typeof entry.query === "string"
            && (typeof entry.last_scraped_at === "string" || entry.last_scraped_at === null)) {
            checkpoints.set(entry.query, entry.last_scraped_at);
          }
        }
      }
      const queries = parsed.queries.map((query) => ({
        query,
        last_scraped_at: checkpoints.get(query) ?? null,
      }));
      await tx.campaign.update({
        where: { id: campaignId },
        data: { twitter_queries: queries },
        select: { id: true },
      });
      return { status: "success", queries };
    });

    if (result.status === "success") {
      revalidatePath("/admin/analytics");
      revalidatePath(`/campaigns/${campaignId}`);
    }
    return result;
  } catch (error) {
    console.error("Failed to update Twitter queries", { campaignId, error });
    return { status: "error", message: "Could not save Twitter queries. Try again." };
  }
}

export type RunTwitterScrapingResult =
  | { status: "queued" | "already_queued" }
  | { status: "error"; message: string };

export async function runAdminTwitterScraping(campaignId: string): Promise<RunTwitterScrapingResult> {
  const session = await auth();
  if (!session?.user?.id || !canViewAnalytics(session.user.email)) {
    return { status: "error", message: "You do not have permission to run Twitter scraping." };
  }
  if (typeof campaignId !== "string" || !campaignId.trim()) {
    return { status: "error", message: "Campaign ID is missing." };
  }

  const id = campaignId.trim();
  try {
    const campaign = await prisma.campaign.findUnique({
      where: { id },
      select: { isActive: true, twitter_enabled: true, twitter_queries: true, enabledPlatforms: true },
    });
    if (!campaign) return { status: "error", message: "This campaign could not be found." };
    if (!campaign.isActive) return { status: "error", message: "Resume this campaign before running Twitter scraping." };
    if (!isTwitterScrapingConfigured(campaign)) {
      return { status: "error", message: "Enable Twitter scraping and add queries for this campaign first." };
    }
    if (!hasRunnableTwitterQueries(campaign.twitter_queries)) {
      return { status: "error", message: "Shorten or split Twitter queries longer than 440 characters before scraping." };
    }

    const result = await enqueueManualTwitterCampaignPoll(id);
    return result;
  } catch (error) {
    console.error("Failed to queue manual Twitter scrape", { campaignId: id, error });
    return { status: "error", message: "Could not queue Twitter scraping. Check that the Twitter worker and Redis are available." };
  }
}
