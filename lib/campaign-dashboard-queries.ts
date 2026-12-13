import { Prisma } from "@/generated/prisma/client";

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
