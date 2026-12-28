-- Compare the first seven completed IST days with scraping against the original full days.
-- Run with psql on Mothership. Refreshing this view requires no provider requests.
CREATE OR REPLACE VIEW "NuvecaLinkedInReview" AS
WITH runs AS (
 SELECT r.*, (r."startedAt" + interval '5 hours 30 minutes')::date AS day
 FROM "LinkedInScrapeRun" r
 WHERE r."campaignId"='cmrxf5i36000004l16u27gj35'
), active AS (
 SELECT DISTINCT day FROM runs
 WHERE day >= DATE '2026-12-29' AND day < (now() AT TIME ZONE 'Asia/Kolkata')::date
   AND returned IS NOT NULL
 ORDER BY day LIMIT 7
), spend AS (
 SELECT day, count(*) AS runs, sum(returned) AS returned, sum("costUsd") AS usd,
   count(*) FILTER (WHERE "costUsd" IS NULL) AS unknown_cost_runs,
   count(*) FILTER (WHERE "errorStage" IS NOT NULL) AS errors
 FROM runs GROUP BY day
), hits AS (
 SELECT r.day, x."externalId", x."queryKey",
   row_number() OVER (PARTITION BY x."externalId" ORDER BY r."startedAt",r.id,x.position) AS seen,
   row_number() OVER (PARTITION BY x."externalId",x."queryKey" ORDER BY r."startedAt",r.id,x.position) AS seen_query
 FROM runs r JOIN "LinkedInScrapeResult" x ON x."runId"=r.id WHERE x."externalId" IS NOT NULL
), leads AS (
 SELECT h.day, count(*) FILTER (WHERE seen=1) AS new_posts,
   count(*) FILTER (WHERE seen_query>1) AS same_query_repeats,
   count(*) FILTER (WHERE seen>1 AND seen_query=1) AS cross_query_repeats,
   count(*) FILTER (WHERE seen=1 AND o.semantic='MATCHED') AS matches,
   count(*) FILTER (WHERE seen=1 AND o.semantic='MATCHED' AND o.score>=80) AS strong
 FROM hits h LEFT JOIN "LinkedInPostOutcome" o ON o."externalId"=h."externalId" AND o."campaignId"='cmrxf5i36000004l16u27gj35'
 GROUP BY h.day
), incomplete AS (
 SELECT day,count(*) FILTER (WHERE q.status<>'COMPLETE') AS incomplete_queries
 FROM runs r JOIN "LinkedInScrapeQuery" q ON q."runId"=r.id GROUP BY day
)
SELECT s.day, CASE WHEN a.day IS NULL THEN 'baseline' ELSE 'trial' END AS period,
 s.runs,s.returned,s.usd,s.unknown_cost_runs,s.usd>4 AS over_four_usd,s.errors,
 coalesce(i.incomplete_queries,0) AS incomplete_queries, coalesce(l.new_posts,0) AS new_posts,
 coalesce(l.same_query_repeats,0) AS same_query_repeats,coalesce(l.cross_query_repeats,0) AS cross_query_repeats,
 coalesce(l.matches,0) AS matches,coalesce(l.strong,0) AS strong,
 CASE WHEN s.unknown_cost_runs=0 THEN round(s.usd/nullif(l.strong,0),4) END AS usd_per_strong
FROM spend s LEFT JOIN active a USING(day) LEFT JOIN leads l USING(day) LEFT JOIN incomplete i USING(day)
WHERE a.day IS NOT NULL OR s.day IN (DATE '2026-12-21',DATE '2026-12-22')
ORDER BY s.day;
