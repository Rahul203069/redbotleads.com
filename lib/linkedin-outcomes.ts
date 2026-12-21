import type { PrismaClient } from "../generated/prisma/client";
import { Prisma } from "../generated/prisma/client";

// Replayable projection. Run before short-lived source records are pruned, and
// before an on-demand report so it includes decisions made since maintenance.
export async function refreshLinkedinOutcomes(db: PrismaClient, campaignId?: string) {
  const filter = campaignId ? Prisma.sql`AND c."campaignId" = ${campaignId}` : Prisma.empty;
  const count = await db.$executeRaw`
    INSERT INTO "LinkedInPostOutcome" AS o
      ("campaignId","externalId","sourceItemId","firstSeen",semantic,similarity,"bestQuery",
        classification,score,qualified,model)
    SELECT c."campaignId",i.fullname,i.id,c."createdAt",s.status::text,s."bestScore",s."bestQueryText",
      CASE WHEN a.model = 'classification-error' THEN 'FAILED'
           WHEN a.model IS NOT NULL THEN 'CLASSIFIED'
           WHEN s.status = 'NO_MATCH' THEN 'FILTERED' ELSE 'PENDING' END,
      CASE WHEN a.model IS NOT NULL AND a.model <> 'classification-error' THEN l.score END,
      CASE WHEN a.model IS NOT NULL AND a.model <> 'classification-error' THEN l.score >= 40 END,
      a.model
    FROM "TwitterCandidate" c
    JOIN "RedditItem" i ON i.id=c."sourceItemId"
    LEFT JOIN "CampaignDailySemanticScan" s ON s."campaignId"=c."campaignId" AND s."redditItemId"=i.id
    LEFT JOIN LATERAL (
      SELECT lead.id, lead.score FROM "Lead" lead
      WHERE lead."campaignId"=c."campaignId" AND lead."redditItemId"=i.id
      ORDER BY lead."updatedAt" DESC LIMIT 1
    ) l ON true
    LEFT JOIN "LeadAI" a ON a."leadId"=l.id
    WHERE i.platform='LINKEDIN' AND i.type='POST'
      AND c."createdAt" >= (now() AT TIME ZONE 'UTC') - interval '90 days' ${filter}
    ON CONFLICT ("campaignId","externalId") DO UPDATE SET
      "sourceItemId"=excluded."sourceItemId", "firstSeen"=excluded."firstSeen",
      semantic=excluded.semantic, similarity=excluded.similarity, "bestQuery"=excluded."bestQuery",
      classification=excluded.classification,score=excluded.score,qualified=excluded.qualified,model=excluded.model
    WHERE (o."sourceItemId",o."firstSeen",o.semantic,o.similarity,o."bestQuery",o.classification,o.score,o.model)
      IS DISTINCT FROM (excluded."sourceItemId",excluded."firstSeen",excluded.semantic,excluded.similarity,
        excluded."bestQuery",excluded.classification,excluded.score,excluded.model)`;

  // Mark and roll up each usage event in one statement. Concurrent refreshes,
  // retries and the eventual expiry of usage events cannot change prior totals.
  await db.$executeRaw`
    WITH claimed AS (
      UPDATE "AiUsageEvent" e SET "metadataJson"=e."metadataJson" || '{"linkedinCounted":true}'::jsonb
      FROM "LinkedInPostOutcome" c
      WHERE e.operation='lead_classification' AND e."metadataJson"->>'platform'='LINKEDIN'
        AND e."metadataJson"->>'linkedinCounted' IS NULL
        AND e."campaignId"=c."campaignId" AND e."metadataJson"->>'sourceItemId'=c."sourceItemId" ${filter}
      RETURNING c."campaignId",c."externalId",e."totalTokens",e."costUsd"
    ), totals AS (
      SELECT "campaignId","externalId",sum("totalTokens") AS tokens,sum("costUsd") AS usd
      FROM claimed GROUP BY 1,2
    )
    UPDATE "LinkedInPostOutcome" o SET tokens=coalesce(o.tokens,0)+t.tokens,
      "costUsd"=coalesce(o."costUsd",0)+t.usd
    FROM totals t WHERE o."campaignId"=t."campaignId" AND o."externalId"=t."externalId"`;
  return count;
}
