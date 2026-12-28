BEGIN;
SET LOCAL lock_timeout = '5s';
-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN     "googleAlertsFreshDays" INTEGER NOT NULL DEFAULT 14,
ADD COLUMN     "googleAlertsPolicy" TEXT,
ADD COLUMN     "googleAlertsTenders" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "google_alerts_enabled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "GoogleAlertEntry" ADD COLUMN     "baseline" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "feedDate" TIMESTAMP(3),
ADD COLUMN     "opportunityId" TEXT,
ADD COLUMN     "snippet" TEXT,
ADD COLUMN     "title" TEXT;

-- CreateTable
CREATE TABLE "GoogleAlertFeed" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "query" TEXT NOT NULL,
    "encryptedUrl" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL,
    "minutes" INTEGER NOT NULL DEFAULT 30,
    "nextPoll" TIMESTAMP(3) NOT NULL,
    "lastAttempt" TIMESTAMP(3),
    "lastSuccess" TIMESTAMP(3),
    "baselineAt" TIMESTAMP(3),
    "failures" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "etag" TEXT,
    "modified" TEXT,
    "lease" TEXT,
    "expires" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GoogleAlertFeed_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoogleAlertPollRun" (
    "id" TEXT NOT NULL,
    "feedId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL,
    "entries" INTEGER NOT NULL DEFAULT 0,
    "duplicates" INTEGER NOT NULL DEFAULT 0,
    "quarantine" JSONB,

    CONSTRAINT "GoogleAlertPollRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoogleAlertOpportunity" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "feedId" TEXT NOT NULL,
    "canonical" TEXT NOT NULL,
    "urlHash" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "title" TEXT,
    "snippet" TEXT,
    "published" TIMESTAMP(3),
    "discovered" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "linkedinId" TEXT,
    "state" TEXT NOT NULL,
    "reason" TEXT,
    "extraction" TEXT,
    "method" TEXT,
    "analysis" JSONB,
    "model" TEXT,
    "promptVersion" TEXT,
    "classified" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lease" TEXT,

    CONSTRAINT "GoogleAlertOpportunity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoogleAlertDelivery" (
    "id" TEXT NOT NULL,
    "opportunityId" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'TELEGRAM',
    "recipient" TEXT NOT NULL,
    "epoch" INTEGER NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "messageId" TEXT,

    CONSTRAINT "GoogleAlertDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GoogleAlertFeed_active_nextPoll_idx" ON "GoogleAlertFeed"("active", "nextPoll");

-- CreateIndex
CREATE UNIQUE INDEX "GoogleAlertFeed_campaignId_fingerprint_key" ON "GoogleAlertFeed"("campaignId", "fingerprint");

-- CreateIndex
CREATE INDEX "GoogleAlertPollRun_feedId_at_idx" ON "GoogleAlertPollRun"("feedId", "at");

-- CreateIndex
CREATE INDEX "GoogleAlertOpportunity_state_next_idx" ON "GoogleAlertOpportunity"("state", "next");

-- CreateIndex
CREATE UNIQUE INDEX "GoogleAlertOpportunity_campaignId_urlHash_key" ON "GoogleAlertOpportunity"("campaignId", "urlHash");

-- CreateIndex
CREATE INDEX "GoogleAlertDelivery_state_next_idx" ON "GoogleAlertDelivery"("state", "next");

-- CreateIndex
CREATE UNIQUE INDEX "GoogleAlertDelivery_opportunityId_channel_key" ON "GoogleAlertDelivery"("opportunityId", "channel");

-- CreateIndex
CREATE INDEX "GoogleAlertEntry_opportunityId_idx" ON "GoogleAlertEntry"("opportunityId");

-- AddForeignKey
ALTER TABLE "GoogleAlertEntry" ADD CONSTRAINT "GoogleAlertEntry_opportunityId_fkey" FOREIGN KEY ("opportunityId") REFERENCES "GoogleAlertOpportunity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleAlertFeed" ADD CONSTRAINT "GoogleAlertFeed_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleAlertPollRun" ADD CONSTRAINT "GoogleAlertPollRun_feedId_fkey" FOREIGN KEY ("feedId") REFERENCES "GoogleAlertFeed"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleAlertOpportunity" ADD CONSTRAINT "GoogleAlertOpportunity_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleAlertDelivery" ADD CONSTRAINT "GoogleAlertDelivery_opportunityId_fkey" FOREIGN KEY ("opportunityId") REFERENCES "GoogleAlertOpportunity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
