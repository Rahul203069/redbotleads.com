"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { canViewAnalytics } from "@/lib/beta-access";
import { prisma } from "@/lib/prisma";
import { ingestionQueue, nuvecaRssPollingQueue, rssPollingQueue, twitterPollingQueue } from "@/worker/queues";

type Source = "reddit" | "x" | "linkedin-posts" | "linkedin-jobs";

export async function setAdminSourcePolling(campaignId: string, source: Source, enabled: boolean) {
  const session = await auth();
  if (!session?.user?.id || !canViewAnalytics(session.user.email)) return { ok: false, message: "Admin access is required." };
  if (!["reddit", "x", "linkedin-posts", "linkedin-jobs"].includes(source) || typeof enabled !== "boolean") {
    return { ok: false, message: "Invalid source settings." };
  }
  try {
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id = ${campaignId} FOR UPDATE`;
      const campaign = await tx.campaign.findUniqueOrThrow({ where: { id: campaignId } });
      const queries = source === "reddit" ? campaign.subreddits : source === "x" ? campaign.twitter_queries :
        source === "linkedin-posts" ? campaign.linkedin_post_queries : campaign.linkedin_job_queries;
      if (enabled && (!Array.isArray(queries) || !queries.length)) throw new Error("Add search queries or targets before starting this source.");
      const platform: "REDDIT" | "X" | "LINKEDIN" = source === "reddit" ? "REDDIT" : source === "x" ? "X" : "LINKEDIN";
      const field = source === "reddit" ? "rssPollingEnabled" : source === "x" ? "twitter_enabled" :
        source === "linkedin-posts" ? "linkedin_posts_enabled" : "linkedin_jobs_enabled";
      await tx.campaign.update({
        where: { id: campaignId },
        data: { [field]: enabled, ...(enabled ? { enabledPlatforms: [...new Set([...campaign.enabledPlatforms, platform])] } : {}) },
      });
    });
    if (enabled) {
      if (source === "reddit") {
        await Promise.all([rssPollingQueue.resume(), nuvecaRssPollingQueue.resume(), ingestionQueue.resume()]);
      } else await twitterPollingQueue.resume();
    }
    revalidatePath(`/campaigns/${campaignId}`);
    revalidatePath("/admin/analytics");
    return { ok: true, message: enabled ? "Scraping enabled for this source. It starts on its next schedule." : "Scraping paused for this source." };
  } catch (error) {
    return { ok: false, message: error instanceof Error && error.message.startsWith("Add search") ? error.message : "Could not update scraping. Try again." };
  }
}
