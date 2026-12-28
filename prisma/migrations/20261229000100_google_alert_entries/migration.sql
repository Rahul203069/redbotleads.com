BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "GoogleAlertEntry" (
    "source" "SourcePlatform" NOT NULL DEFAULT 'google_alerts' CHECK ("source" = 'google_alerts'),
    "source_url" TEXT NOT NULL,
    "source_domain" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "google_alert_id" TEXT NOT NULL,
    "published_at" TIMESTAMPTZ(6),
    "discovered_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "content_hash" TEXT NOT NULL,
    "source_item_id" TEXT REFERENCES "RedditItem"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    PRIMARY KEY ("google_alert_id", "external_id")
);

CREATE INDEX "GoogleAlertEntry_content_hash_idx" ON "GoogleAlertEntry" ("content_hash");
CREATE INDEX "GoogleAlertEntry_source_item_id_idx" ON "GoogleAlertEntry" ("source_item_id");
CREATE INDEX "GoogleAlertEntry_google_alert_id_discovered_at_idx" ON "GoogleAlertEntry" ("google_alert_id", "discovered_at" DESC);
COMMIT;
