BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TYPE "SourcePlatform" ADD VALUE 'LINKEDIN';
ALTER TYPE "RedditItemType" ADD VALUE 'JOB';

ALTER TABLE "Campaign"
  ADD COLUMN "linkedin_posts_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "linkedin_post_queries" JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN "linkedin_jobs_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "linkedin_job_queries" JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE "RedditItem"
  ADD COLUMN "authorProfileUrl" TEXT,
  ADD COLUMN "authorEmail" TEXT,
  ADD COLUMN "companyName" TEXT,
  ADD COLUMN "companyLinkedinUrl" TEXT,
  ADD COLUMN "companyWebsite" TEXT,
  ADD COLUMN "companyEmail" TEXT;

COMMIT;
