"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { canViewAnalytics } from "@/lib/beta-access";
import { prisma } from "@/lib/prisma";
import { linkedinPostQueriesSchema, linkedinJobQueriesSchema, linkedinQueryKey, type LinkedinQuery } from "@/lib/linkedin-query-input";

function retainCheckpoints<T extends LinkedinQuery>(entries: T[], existing: LinkedinQuery[]) {
  const checkpoints = new Map(existing.map((entry) => [linkedinQueryKey(entry), entry.last_scraped_at]));
  return [...new Map(entries.map((entry) => [linkedinQueryKey(entry), {
    ...entry, last_scraped_at: checkpoints.get(linkedinQueryKey(entry)) ?? null,
  }])).values()];
}

export async function saveAdminLinkedinPolling(campaignId: string, payload: string, postsEnabled: boolean, jobsEnabled: boolean) {
  const session = await auth();
  if (!session?.user?.id || !canViewAnalytics(session.user.email)) return { ok: false, message: "Admin access is required." };
  if (!campaignId || typeof postsEnabled !== "boolean" || typeof jobsEnabled !== "boolean") return { ok: false, message: "Invalid campaign settings." };
  let input;
  try { input = JSON.parse(payload); } catch { return { ok: false, message: "Enter valid JSON." }; }
  const posts = linkedinPostQueriesSchema.safeParse(input?.linkedin_post_queries ?? input?.linkedin_queries);
  const jobs = linkedinJobQueriesSchema.safeParse(input?.linkedin_job_queries ?? []);
  if (!posts.success || !jobs.success) return { ok: false, message: "Post queries need valid Boolean syntax (up to five operators and 500 characters). Job queries need a location." };
  if (postsEnabled && posts.data.length === 0 || jobsEnabled && jobs.data.length === 0) return { ok: false, message: "Add queries before enabling scraping." };
  try {
    await prisma.$transaction(async (tx) => {
      const [lock] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Campaign" WHERE id = ${campaignId} FOR UPDATE`;
      if (!lock) throw new Error("Campaign missing");
      const campaign = await tx.campaign.findUniqueOrThrow({ where: { id: campaignId }, select: {
        enabledPlatforms: true, linkedin_post_queries: true, linkedin_job_queries: true,
      } });
      const savedPosts = retainCheckpoints(posts.data, linkedinPostQueriesSchema.parse(campaign.linkedin_post_queries));
      const savedJobs = retainCheckpoints(jobs.data, linkedinJobQueriesSchema.parse(campaign.linkedin_job_queries));
      await tx.campaign.update({ where: { id: campaignId }, data: {
        linkedin_posts_enabled: postsEnabled, linkedin_jobs_enabled: jobsEnabled,
        linkedin_post_queries: savedPosts, linkedin_job_queries: savedJobs,
        ...(postsEnabled || jobsEnabled ? { enabledPlatforms: [...new Set([...campaign.enabledPlatforms, "LINKEDIN" as const])] } : {}),
      } });
    });
    revalidatePath(`/campaigns/${campaignId}`);
    return { ok: true, message: "LinkedIn scraping settings saved." };
  } catch (error) {
    console.error("Could not save LinkedIn settings", { campaignId, error });
    return { ok: false, message: "Could not save LinkedIn settings." };
  }
}
