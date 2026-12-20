"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { canViewAnalytics } from "@/lib/beta-access";
import { buildManageableCampaignWhere } from "@/lib/campaign-access";
import { prisma } from "@/lib/prisma";
import { linkedinPostQueriesSchema, linkedinJobQueriesSchema, linkedinQueryKey, type LinkedinQuery } from "@/lib/linkedin-query-input";

function retainCheckpoints<T extends LinkedinQuery>(entries: T[], existing: LinkedinQuery[]) {
  const checkpoints = new Map(existing.map((entry) => [linkedinQueryKey(entry), entry.last_scraped_at]));
  return [...new Map(entries.map((entry) => [linkedinQueryKey(entry), {
    ...entry, last_scraped_at: checkpoints.get(linkedinQueryKey(entry)) ?? null,
  }])).values()];
}

export async function saveAdminLinkedinPolling(campaignId: string, payload: string, postsEnabled: boolean) {
  const session = await auth();
  if (!session?.user?.id || !canViewAnalytics(session.user.email)) return { ok: false, message: "Admin access is required." };
  if (!campaignId || typeof postsEnabled !== "boolean") return { ok: false, message: "Invalid campaign settings." };
  let input;
  try { input = JSON.parse(payload); } catch { return { ok: false, message: "Enter valid JSON." }; }
  const posts = linkedinPostQueriesSchema.safeParse(input?.linkedin_post_queries ?? input?.linkedin_queries);
  if (!posts.success) return { ok: false, message: "Post queries need valid Boolean syntax (up to five operators and 500 characters)." };
  if (postsEnabled && posts.data.length === 0) return { ok: false, message: "Add queries before enabling scraping." };
  try {
    await prisma.$transaction(async (tx) => {
      const [lock] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Campaign" WHERE id = ${campaignId} FOR UPDATE`;
      if (!lock) throw new Error("Campaign missing");
      const campaign = await tx.campaign.findUniqueOrThrow({ where: { id: campaignId }, select: {
        enabledPlatforms: true, linkedin_post_queries: true,
      } });
      const savedPosts = retainCheckpoints(posts.data, linkedinPostQueriesSchema.parse(campaign.linkedin_post_queries));
      await tx.campaign.update({ where: { id: campaignId }, data: {
        linkedin_posts_enabled: postsEnabled,
        linkedin_post_queries: savedPosts,
        ...(postsEnabled ? { enabledPlatforms: [...new Set([...campaign.enabledPlatforms, "LINKEDIN" as const])] } : {}),
      } });
    });
    revalidatePath(`/campaigns/${campaignId}`);
    return { ok: true, message: "LinkedIn scraping settings saved." };
  } catch (error) {
    console.error("Could not save LinkedIn settings", { campaignId, error });
    return { ok: false, message: "Could not save LinkedIn settings." };
  }
}

export async function saveLinkedinJobTargets(campaignId: string, targets: unknown, enabled: boolean) {
  const session = await auth();
  if (!session?.user?.id) return { ok: false, message: "Sign in to update job targets." };
  if (!campaignId || typeof enabled !== "boolean") return { ok: false, message: "Invalid campaign settings." };
  const parsed = linkedinJobQueriesSchema.safeParse(targets);
  if (!parsed.success) return { ok: false, message: "Enter a job title and location for every target." };
  if (enabled && parsed.data.length === 0) return { ok: false, message: "Add a job target before enabling scraping." };
  const where = buildManageableCampaignWhere({ campaignId, email: session.user.email, userId: session.user.id });

  try {
    const saved = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id = ${campaignId} FOR UPDATE`;
      const campaign = await tx.campaign.findFirst({ where, select: { enabledPlatforms: true, linkedin_job_queries: true } });
      if (!campaign) return false;
      const existing = new Map(linkedinJobQueriesSchema.parse(campaign.linkedin_job_queries).map((entry) => [linkedinQueryKey(entry), entry]));
      const entries = [...new Map(parsed.data.map((entry) => {
        const key = linkedinQueryKey(entry);
        const previous = existing.get(key);
        return [key, { query: entry.query, location: entry.location, last_scraped_at: previous?.last_scraped_at ?? null, last_attempted_at: previous?.last_attempted_at ?? null }];
      })).values()];
      await tx.campaign.update({ where: { id: campaignId }, data: {
        linkedin_jobs_enabled: enabled,
        linkedin_job_queries: entries,
        ...(enabled ? { enabledPlatforms: [...new Set([...campaign.enabledPlatforms, "LINKEDIN" as const])] } : {}),
      } });
      return true;
    });
    if (!saved) return { ok: false, message: "You do not have permission to manage this campaign." };
    revalidatePath(`/campaigns/${campaignId}`);
    return { ok: true, message: "LinkedIn job targets saved." };
  } catch (error) {
    console.error("Could not save LinkedIn job targets", { campaignId, error });
    return { ok: false, message: "Could not save LinkedIn job targets." };
  }
}
