import { CampaignTwitterSpendDialog, type TwitterSpendData } from "@/components/admin/campaign-twitter-spend-dialog";
import { prisma } from "@/lib/prisma";
import { getDateKeyInTimeZone, getDayRangeInTimeZone } from "@/lib/time-zone";

export async function CampaignTwitterSpend({
  campaignId,
  campaignName,
  currentModel,
  timeZone,
}: {
  campaignId: string;
  campaignName: string;
  currentModel: string;
  timeZone: string;
}) {
  const now = new Date();
  const today = getDateKeyInTimeZone(now, timeZone);
  const { from } = getDayRangeInTimeZone(`${today.slice(0, 7)}-01`, timeZone);
  let data: TwitterSpendData | null = null;

  try {
    const [tweets, classifications, usage] = await Promise.all([
      // TwitterCandidate already records each campaign's unique scraped tweets.
      prisma.$queryRaw<TwitterSpendData["tweets"]>`
        SELECT TO_CHAR(("candidate"."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone}, 'YYYY-MM-DD') AS "day",
               "item"."collectionProvider" AS "provider",
               COUNT(*)::int AS "count"
        FROM "TwitterCandidate" "candidate"
        JOIN "RedditItem" "item" ON "item"."id" = "candidate"."sourceItemId"
        WHERE "candidate"."campaignId" = ${campaignId}
          AND "candidate"."createdAt" >= ${from} AND "candidate"."createdAt" < ${now}
        GROUP BY "day", "provider"
      `,
      prisma.$queryRaw<TwitterSpendData["classifications"]>`
        SELECT TO_CHAR(("ai"."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone}, 'YYYY-MM-DD') AS "day",
               "ai"."model", COUNT(*)::int AS "count"
        FROM "LeadAI" "ai"
        JOIN "Lead" "lead" ON "lead"."id" = "ai"."leadId"
        JOIN "RedditItem" "item" ON "item"."id" = "lead"."redditItemId"
        WHERE "lead"."campaignId" = ${campaignId}
          AND "item"."platform" = 'X'
          AND "ai"."model" IS NOT NULL
          AND "ai"."model" NOT IN ('classification-error', 'semantic-threshold-filter')
          AND "ai"."createdAt" >= ${from} AND "ai"."createdAt" < ${now}
        GROUP BY "day", "ai"."model"
      `,
      prisma.aiUsageEvent.groupBy({
        by: ["model"],
        where: {
          campaignId,
          operation: "lead_classification",
          createdAt: { gte: from, lt: now },
          costUsd: { gt: 0 },
        },
        _avg: { costUsd: true },
      }),
    ]);

    data = {
      tweets,
      classifications,
      modelCosts: usage.map((event) => ({ model: event.model, averageCostUsd: event._avg.costUsd })),
    };
  } catch (error) {
    console.error("Could not load campaign Twitter spend", error);
  }

  return (
    <CampaignTwitterSpendDialog
      campaignName={campaignName}
      currentModel={currentModel}
      data={data}
      today={today}
      timeZone={timeZone}
    />
  );
}
