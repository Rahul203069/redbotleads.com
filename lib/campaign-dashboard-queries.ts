import { Prisma } from "@/generated/prisma/client";

export function buildCampaignLeadCountsQuery(campaignIds: string[], recentSince?: Date) {
  return Prisma.sql`
    SELECT "lead"."campaignId",
      COUNT(*)::int AS "classifiedLeads",
      COUNT(*) FILTER (WHERE "lead"."score" >= 40)::int AS "visibleLeads",
      COUNT(*) FILTER (WHERE "lead"."score" >= 80)::int AS "strongLeads",
      ${recentSince
        ? Prisma.sql`COUNT(*) FILTER (WHERE "lead"."score" >= 80 AND "lead"."createdAt" >= ${recentSince})::int`
        : Prisma.sql`0::int`} AS "newStrongLeads"
    FROM "Lead" "lead"
    JOIN "LeadAI" "ai" ON "ai"."leadId" = "lead"."id"
    WHERE "lead"."campaignId" IN (${Prisma.join(campaignIds)})
    GROUP BY "lead"."campaignId"
  `;
}

export type CampaignTrendQueryInput = {
  campaignId: string;
  from: Date;
  to: Date;
  timeZone: string;
  minVisibleLeadScore: number;
  strongLeadScore: number;
};

// Stored foreign keys retain their Reddit-era names through Prisma mappings.
// The classifiedLeads CTE exposes a logical sourceItemId alias for the join.
export function buildCampaignTrendQuery({
  campaignId, from, to, timeZone, minVisibleLeadScore, strongLeadScore,
}: CampaignTrendQueryInput) {
  return Prisma.sql`
      WITH "classifiedLeads" AS (
        SELECT
          "lead"."campaignId" AS "campaignId",
          "lead"."redditItemId" AS "sourceItemId",
          MAX("lead"."score") AS "score"
        FROM "Lead" "lead"
        INNER JOIN "LeadAI" "ai"
          ON "ai"."leadId" = "lead"."id"
        WHERE "lead"."campaignId" = ${campaignId}
        GROUP BY "lead"."campaignId", "lead"."redditItemId"
      )
      SELECT
        TO_CHAR(
          ("scan"."updatedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone},
          'YYYY-MM-DD'
        ) AS "day",
        COUNT(*)::int AS "scanned",
        COUNT(*) FILTER (
          WHERE "scan"."status" = 'MATCHED'
            AND "lead"."score" >= ${minVisibleLeadScore}
        )::int AS "totalLeads",
        COUNT(*) FILTER (
          WHERE "scan"."status" = 'MATCHED'
            AND "lead"."score" >= ${strongLeadScore}
        )::int AS "strongLeads"
      FROM "CampaignDailySemanticScan" "scan"
      LEFT JOIN "classifiedLeads" "lead"
        ON "lead"."campaignId" = "scan"."campaignId"
       AND "lead"."sourceItemId" = "scan"."redditItemId"
      WHERE "scan"."campaignId" = ${campaignId}
        AND "scan"."updatedAt" >= ${from}
        AND "scan"."updatedAt" < ${to}
      GROUP BY "day"
      ORDER BY "day" ASC
    `;
}
