"use server";
import { auth } from "@/lib/auth";
import { canViewAnalytics } from "@/lib/beta-access";
import { prisma } from "@/lib/prisma";
import {
  changeSchema,
  feedStatus,
  publicFeedFields,
  type GoogleChange,
} from "@/lib/google-alert-settings";
import { revalidatePath } from "next/cache";

async function authorize(id: string) {
  const session = await auth();
  return (
    typeof id === "string" &&
    !!id &&
    !!session?.user?.id &&
    canViewAnalytics(session.user.email)
  );
}
export async function googleSettings(campaignId: string) {
  if (!(await authorize(campaignId))) return null;
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: {
      isActive: true,
      google_alerts_enabled: true,
      googleFeeds: { orderBy: { createdAt: "asc" }, select: publicFeedFields },
    },
  });
  if (!campaign) return null;
  const since = new Date(Date.now() - 86400000);
  const [polls, states, usage] = await Promise.all([
    prisma.googleAlertPollRun.groupBy({
      by: ["feedId"],
      where: { feed: { campaignId }, at: { gte: since } },
      _sum: { entries: true, duplicates: true },
      _count: true,
    }),
    prisma.googleAlertOpportunity.groupBy({
      by: ["state"],
      where: { campaignId, discovered: { gte: since } },
      _count: true,
    }),
    prisma.$queryRaw<
      { id: string | null; cost: number; calls: number }[]
    >`SELECT "metadataJson"->>'feedId' AS id, SUM("costUsd")::float8 AS cost, count(*)::int AS calls FROM "AiUsageEvent" WHERE "campaignId"=${campaignId} AND operation='google_alert_classification' AND "createdAt">=${since} GROUP BY 1`,
  ]);
  const feeds = campaign.googleFeeds.map((f) => {
    const p = polls.find((p) => p.feedId === f.id),
      ai = usage.find((u) => u.id === f.id);
    return {
      ...f,
      lastError:
        f.lastError &&
        /^(network_or_parse|storage|http_\d{3})$/.test(f.lastError)
          ? f.lastError.replaceAll("_", " ")
          : null,
      status: feedStatus(
        f,
        campaign.isActive && campaign.google_alerts_enabled,
      ),
      polls: p?._count ?? 0,
      entries: p?._sum.entries ?? 0,
      duplicates: p?._sum.duplicates ?? 0,
      cost: ai?.cost ?? 0,
      calls: ai?.calls ?? 0,
    };
  });
  return {
    enabled: campaign.google_alerts_enabled,
    campaignActive: campaign.isActive,
    feeds,
    states,
    cost: usage.reduce((n, v) => n + v.cost, 0),
    calls: usage.reduce((n, v) => n + v.calls, 0),
  };
}
export type GoogleSettings = NonNullable<
  Awaited<ReturnType<typeof googleSettings>>
>;
export async function changeGoogleSettings(
  campaignId: string,
  input: GoogleChange,
) {
  if (!(await authorize(campaignId))) return "Administrator access required.";
  const parsed = changeSchema.safeParse(input);
  if (!parsed.success)
    return "Check the category, query and interval (1 to 1440 minutes).";
  const v = parsed.data;
  try {
    const message = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${campaignId} FOR UPDATE`;
      const feeds = tx.googleAlertFeed;
      if (v.action === "source") {
        if (
          v.enabled &&
          !(await feeds.count({ where: { campaignId, active: true } }))
        )
          return "Resume a feed or import one through the worker first.";
        await tx.campaign.update({
          where: { id: campaignId },
          data: { google_alerts_enabled: v.enabled },
        });
      } else {
        const where = { id: v.id, campaignId };
        const current = await feeds.findUniqueOrThrow({
          where,
          select: {
            minutes: true,
            lastSuccess: true,
            expires: true,
            failures: true,
          },
        });
        if (v.action === "remove") {
          if (current.expires && current.expires > new Date())
            return "This feed is polling. Try again shortly.";
          await feeds.delete({ where, select: { id: true } });
        } else if (v.action === "toggle") {
          await feeds.update({
            where,
            select: { id: true },
            data: { active: v.active },
          });
        } else {
          const nextPoll =
            v.minutes !== current.minutes &&
            current.lastSuccess &&
            !current.failures
              ? new Date(current.lastSuccess.getTime() + v.minutes * 60000)
              : undefined;
          await feeds.update({
            where,
            select: { id: true },
            data: {
              category: v.category,
              query: v.query,
              minutes: v.minutes,
              nextPoll,
            },
          });
        }
      }
      return null;
    });
    if (!message) revalidatePath("/campaigns/" + campaignId);
    return message;
  } catch {
    return "Unable to update this campaign. Refresh and try again.";
  }
}
