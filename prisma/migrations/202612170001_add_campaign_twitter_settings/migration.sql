ALTER TABLE "Campaign"
  ADD COLUMN "twitter_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "twitter_queries" JSONB NOT NULL DEFAULT '[]'::jsonb;
