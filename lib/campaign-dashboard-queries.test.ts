import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { buildCampaignTrendQuery } from "./campaign-dashboard-queries";

test("dashboard trends join mapped source IDs, preserve scoring, and isolate campaigns", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE TABLE "Lead" (id text PRIMARY KEY, "campaignId" text, "redditItemId" text, score int);
      CREATE TABLE "LeadAI" ("leadId" text PRIMARY KEY);
      CREATE TABLE "CampaignDailySemanticScan" ("campaignId" text, "redditItemId" text, status text, "updatedAt" timestamp);
      INSERT INTO "Lead" VALUES
        ('visible', 'campaign', 'item-visible', 60),
        ('strong', 'campaign', 'item-strong', 90),
        ('unclassified', 'campaign', 'item-unclassified', 100),
        ('low', 'campaign', 'item-low', 20),
        ('no-match', 'campaign', 'item-no-match', 90),
        ('duplicate-1', 'campaign', 'item-duplicate', 60),
        ('duplicate-2', 'campaign', 'item-duplicate', 85),
        ('other-campaign', 'other', 'item-low', 100);
      INSERT INTO "LeadAI" SELECT id FROM "Lead" WHERE id <> 'unclassified';
      INSERT INTO "CampaignDailySemanticScan"
        SELECT DISTINCT 'campaign', "redditItemId", CASE WHEN id = 'no-match' THEN 'NO_MATCH' ELSE 'MATCHED' END,
          '2026-12-12 20:00:00'::timestamp FROM "Lead" WHERE "campaignId" = 'campaign';
    `);

    const input = {
      campaignId: "campaign", from: new Date("2026-12-12T00:00:00Z"),
      to: new Date("2026-12-14T00:00:00Z"), timeZone: "UTC",
      minVisibleLeadScore: 40, strongLeadScore: 80,
    };
    const query = buildCampaignTrendQuery(input);
    const { rows } = await db.query(query.text, query.values);
    assert.deepEqual(rows, [{ day: "2026-12-12", scanned: 6, totalLeads: 3, strongLeads: 2 }]);

    const localQuery = buildCampaignTrendQuery({ ...input, timeZone: "Asia/Calcutta" });
    const { rows: localRows } = await db.query(localQuery.text, localQuery.values);
    assert.equal((localRows[0] as { day: string }).day, "2026-12-13");

    const endExclusive = buildCampaignTrendQuery({ ...input, to: new Date("2026-12-12T20:00:00Z") });
    assert.deepEqual((await db.query(endExclusive.text, endExclusive.values)).rows, []);
    const empty = buildCampaignTrendQuery({ ...input, campaignId: "missing" });
    assert.deepEqual((await db.query(empty.text, empty.values)).rows, []);
  } finally {
    await db.close();
  }
});
