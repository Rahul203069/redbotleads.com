import type { SubredditAnalyticsChartRow } from "@/components/campaigns/campaign-subreddit-analytics-charts";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

export const MIN_VISIBLE_LEAD_SCORE = 40;

type SubredditLeadGroup = {
  campaignId: string;
  subreddit: string;
  totalLeads: number;
  highLeads: number;
  medLeads: number;
  lowLeads: number;
  scoreTotal: number;
  latestLeadAt: Date;
};

export async function getSubredditLeadGroups(campaignIds: string[]) {
  if (campaignIds.length === 0) return [];

  return prisma.$queryRaw<SubredditLeadGroup[]>`
    SELECT "lead"."campaignId", "item"."subreddit",
      COUNT(*)::int AS "totalLeads",
      COUNT(*) FILTER (WHERE "lead"."score" >= 80)::int AS "highLeads",
      COUNT(*) FILTER (WHERE "lead"."score" < 80 AND "lead"."label" = 'MED')::int AS "medLeads",
      COUNT(*) FILTER (WHERE "lead"."label" = 'LOW')::int AS "lowLeads",
      SUM("lead"."score")::double precision AS "scoreTotal",
      MAX("lead"."createdAt") AS "latestLeadAt"
    FROM "Lead" "lead"
    JOIN "LeadAI" "ai" ON "ai"."leadId" = "lead"."id"
    JOIN "RedditItem" "item" ON "item"."id" = "lead"."redditItemId"
    WHERE "lead"."campaignId" IN (${Prisma.join(campaignIds)})
      AND "lead"."score" >= ${MIN_VISIBLE_LEAD_SCORE}
      AND "item"."platform" = 'REDDIT' AND "item"."subreddit" IS NOT NULL
    GROUP BY "lead"."campaignId", "item"."subreddit"
  `;
}

export type SubredditAnalyticsRow = SubredditAnalyticsChartRow & {
  averageScore: number | null;
  latestLeadAt: Date | null;
  shareOfLeads: number;
  status: "Strong" | "Useful" | "Quiet";
};

export type SubredditAnalyticsSummary = {
  totalLeads: number;
  highIntentLeads: number;
  zeroLeadSubreddits: number;
  activeSubreddits: number;
  averageScore: number | null;
  topSubreddit: SubredditAnalyticsRow | null;
};

export function buildSubredditRows(
  subreddits: string[],
  leadGroups: SubredditLeadGroup[],
): SubredditAnalyticsRow[] {
  const trackedSubreddits = Array.from(new Set(subreddits.map(normalizeSubreddit).filter(Boolean)));
  const rows = new Map<string, {
    totalLeads: number;
    highLeads: number;
    medLeads: number;
    lowLeads: number;
    scoreTotal: number;
    latestLeadAt: Date | null;
  }>();

  for (const subreddit of trackedSubreddits) {
    rows.set(subreddit, {
      totalLeads: 0,
      highLeads: 0,
      medLeads: 0,
      lowLeads: 0,
      scoreTotal: 0,
      latestLeadAt: null,
    });
  }

  for (const group of leadGroups) {
    const subreddit = normalizeSubreddit(group.subreddit);

    if (!subreddit) {
      continue;
    }

    const row = rows.get(subreddit) ?? {
      totalLeads: 0,
      highLeads: 0,
      medLeads: 0,
      lowLeads: 0,
      scoreTotal: 0,
      latestLeadAt: null,
    };

    row.totalLeads += group.totalLeads;
    row.scoreTotal += group.scoreTotal;
    row.highLeads += group.highLeads;
    row.medLeads += group.medLeads;
    row.lowLeads += group.lowLeads;
    row.latestLeadAt =
      !row.latestLeadAt || group.latestLeadAt.getTime() > row.latestLeadAt.getTime()
        ? group.latestLeadAt
        : row.latestLeadAt;

    rows.set(subreddit, row);
  }

  const totalLeads = Array.from(rows.values()).reduce((sum, row) => sum + row.totalLeads, 0);

  return Array.from(rows.entries())
    .map(([subreddit, row]) => ({
      subreddit,
      totalLeads: row.totalLeads,
      highLeads: row.highLeads,
      medLeads: row.medLeads,
      lowLeads: row.lowLeads,
      averageScore: row.totalLeads > 0 ? Math.round(row.scoreTotal / row.totalLeads) : null,
      latestLeadAt: row.latestLeadAt,
      shareOfLeads: totalLeads > 0 ? row.totalLeads / totalLeads : 0,
      status: getSubredditStatus(row.totalLeads, row.highLeads),
    }))
    .sort((left, right) =>
      right.totalLeads - left.totalLeads ||
      right.highLeads - left.highLeads ||
      (right.averageScore ?? 0) - (left.averageScore ?? 0) ||
      left.subreddit.localeCompare(right.subreddit),
    );
}

export function summarizeSubredditRows(rows: SubredditAnalyticsRow[]): SubredditAnalyticsSummary {
  const totalLeads = rows.reduce((sum, row) => sum + row.totalLeads, 0);
  const highIntentLeads = rows.reduce((sum, row) => sum + row.highLeads, 0);
  const zeroLeadSubreddits = rows.filter((row) => row.totalLeads === 0).length;

  return {
    totalLeads,
    highIntentLeads,
    zeroLeadSubreddits,
    activeSubreddits: rows.length - zeroLeadSubreddits,
    averageScore:
      totalLeads > 0
        ? Math.round(rows.reduce((sum, row) => sum + (row.averageScore ?? 0) * row.totalLeads, 0) / totalLeads)
        : null,
    topSubreddit: rows.find((row) => row.totalLeads > 0) ?? null,
  };
}

function getSubredditStatus(totalLeads: number, highLeads: number): SubredditAnalyticsRow["status"] {
  if (highLeads > 0) {
    return "Strong";
  }

  if (totalLeads > 0) {
    return "Useful";
  }

  return "Quiet";
}

function normalizeSubreddit(value: string) {
  return value.trim().toLowerCase().replace(/^r\//, "");
}
