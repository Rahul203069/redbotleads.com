BEGIN;
SET LOCAL lock_timeout = '5s';

-- CreateTable
CREATE TABLE "LinkedInScrapeRun" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),
    "since" TIMESTAMP(3),
    "until" TIMESTAMP(3),
    "status" TEXT NOT NULL,
    "attribution" TEXT NOT NULL,
    "datasetId" TEXT,
    "returned" INTEGER,
    "billedPosts" INTEGER,
    "costUsd" DECIMAL(14,8),
    "events" JSONB,
    "errorStage" TEXT,

    CONSTRAINT "LinkedInScrapeRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LinkedInScrapeQuery" (
    "runId" TEXT NOT NULL,
    "queryKey" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "maxPosts" INTEGER NOT NULL,
    "returned" INTEGER,
    "status" TEXT NOT NULL,
    "estimatedUsd" DECIMAL(14,8),

    CONSTRAINT "LinkedInScrapeQuery_pkey" PRIMARY KEY ("runId","queryKey")
);

-- CreateTable
CREATE TABLE "LinkedInScrapeResult" (
    "runId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "queryKey" TEXT,
    "externalId" TEXT,
    "publishedAt" TIMESTAMP(3),
    "disposition" TEXT NOT NULL,

    CONSTRAINT "LinkedInScrapeResult_pkey" PRIMARY KEY ("runId","position")
);

-- CreateTable
CREATE TABLE "LinkedInPostOutcome" (
    "campaignId" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "sourceItemId" TEXT NOT NULL,
    "firstSeen" TIMESTAMP(3) NOT NULL,
    "semantic" TEXT,
    "similarity" DOUBLE PRECISION,
    "threshold" DOUBLE PRECISION,
    "bestQuery" TEXT,
    "classification" TEXT NOT NULL DEFAULT 'PENDING',
    "score" INTEGER,
    "qualified" BOOLEAN,
    "model" TEXT,
    "tokens" INTEGER,
    "costUsd" DECIMAL(14,8),

    CONSTRAINT "LinkedInPostOutcome_pkey" PRIMARY KEY ("campaignId","externalId")
);

-- CreateIndex
CREATE INDEX "LinkedInScrapeRun_campaignId_startedAt_idx" ON "LinkedInScrapeRun"("campaignId", "startedAt");

-- CreateIndex
CREATE INDEX "LinkedInScrapeRun_startedAt_idx" ON "LinkedInScrapeRun"("startedAt");

-- CreateIndex
CREATE INDEX "LinkedInScrapeQuery_queryKey_idx" ON "LinkedInScrapeQuery"("queryKey");

-- CreateIndex
CREATE INDEX "LinkedInScrapeResult_externalId_idx" ON "LinkedInScrapeResult"("externalId");

-- CreateIndex
CREATE INDEX "LinkedInPostOutcome_firstSeen_idx" ON "LinkedInPostOutcome"("firstSeen");

-- CreateIndex
CREATE INDEX "LinkedInPostOutcome_campaignId_sourceItemId_idx" ON "LinkedInPostOutcome"("campaignId", "sourceItemId");

-- AddForeignKey
ALTER TABLE "LinkedInScrapeRun" ADD CONSTRAINT "LinkedInScrapeRun_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LinkedInScrapeQuery" ADD CONSTRAINT "LinkedInScrapeQuery_runId_fkey" FOREIGN KEY ("runId") REFERENCES "LinkedInScrapeRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LinkedInScrapeResult" ADD CONSTRAINT "LinkedInScrapeResult_runId_fkey" FOREIGN KEY ("runId") REFERENCES "LinkedInScrapeRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LinkedInPostOutcome" ADD CONSTRAINT "LinkedInPostOutcome_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
COMMIT;
