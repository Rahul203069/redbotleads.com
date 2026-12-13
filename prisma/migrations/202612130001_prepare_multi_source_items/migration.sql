-- Prisma model/field renames use mappings; existing data and vector indexes stay in place.
BEGIN;

CREATE TYPE "SourcePlatform" AS ENUM ('REDDIT', 'X');

ALTER TABLE "Campaign"
  ADD COLUMN "enabledPlatforms" "SourcePlatform"[] NOT NULL DEFAULT ARRAY['REDDIT']::"SourcePlatform"[],
  ADD COLUMN "xRepliesEnabled" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "RedditItem"
  ADD COLUMN "platform" "SourcePlatform" NOT NULL DEFAULT 'REDDIT',
  ADD COLUMN "collectionProvider" TEXT,
  ALTER COLUMN "subreddit" DROP NOT NULL;

CREATE UNIQUE INDEX "RedditItem_platform_fullname_key" ON "RedditItem"("platform", "fullname");
DROP INDEX "RedditItem_fullname_key";
CREATE INDEX "RedditItem_platform_createdUtc_idx" ON "RedditItem"("platform", "createdUtc" DESC);

COMMIT;
