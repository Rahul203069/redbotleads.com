CREATE TABLE IF NOT EXISTS "LinkedInPollState" (
 "campaignId" text NOT NULL REFERENCES "Campaign"(id) ON DELETE CASCADE,
 query text NOT NULL,
 "intervalMinutes" integer NOT NULL DEFAULT 60,
 "state" jsonb NOT NULL DEFAULT '{}',
 PRIMARY KEY ("campaignId",query)
);
CREATE TABLE IF NOT EXISTS "LinkedInPollGap" (
 "campaignId" text NOT NULL REFERENCES "Campaign"(id) ON DELETE CASCADE,
 query text NOT NULL, since timestamptz NOT NULL, until_at timestamptz NOT NULL,
 reason text NOT NULL, "runId" text,
 PRIMARY KEY ("campaignId",query,since,until_at)
);
