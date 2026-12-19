BEGIN;

CREATE TABLE "TwitterCandidate" (
  "id" TEXT NOT NULL,
  "campaignId" TEXT NOT NULL,
  "sourceItemId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "nextDispatchAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "dispatchedAt" TIMESTAMP(3),
  CONSTRAINT "TwitterCandidate_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TwitterCandidate_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TwitterCandidate_sourceItemId_fkey" FOREIGN KEY ("sourceItemId") REFERENCES "RedditItem"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "TwitterCandidate_campaignId_sourceItemId_key" ON "TwitterCandidate"("campaignId", "sourceItemId");
CREATE INDEX "TwitterCandidate_sourceItemId_idx" ON "TwitterCandidate"("sourceItemId");
CREATE INDEX "TwitterCandidate_dispatchedAt_nextDispatchAt_id_idx" ON "TwitterCandidate"("dispatchedAt", "nextDispatchAt", "id");

COMMIT;
