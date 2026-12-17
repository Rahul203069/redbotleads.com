"use server";

import { revalidatePath } from "next/cache";

import { auth } from "@/lib/auth";
import { canViewAnalytics } from "@/lib/beta-access";
import { prisma } from "@/lib/prisma";
import { hasStoredTwitterQueries, isTwitterScrapingConfigured, parseTwitterQueryInput } from "@/lib/twitter-query-input";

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
