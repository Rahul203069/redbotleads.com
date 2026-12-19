import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";

// In-memory PostgreSQL only: this test never reads DATABASE_URL or connects to Mothership.
test("multi-source migration preserves Reddit relationships and vectors and accepts X replies", async () => {
  const db = new PGlite({ extensions: { vector } });
  try {
    await db.exec(`
      CREATE EXTENSION vector;
      CREATE TYPE "RedditItemType" AS ENUM ('POST', 'COMMENT');
      CREATE TABLE "Campaign" (id TEXT PRIMARY KEY);
      CREATE TABLE "RedditItem" (
        id TEXT PRIMARY KEY, fullname TEXT NOT NULL, type "RedditItemType" NOT NULL,
        subreddit TEXT NOT NULL, "postFullname" TEXT, "parentFullname" TEXT,
        "createdUtc" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE UNIQUE INDEX "RedditItem_fullname_key" ON "RedditItem" (fullname);
      CREATE TABLE "RedditItemEmbedding" (
        id TEXT PRIMARY KEY, "redditItemId" TEXT UNIQUE REFERENCES "RedditItem"(id), embedding vector(1536)
      );
      CREATE INDEX "preserved_vector_index" ON "RedditItemEmbedding" USING hnsw (embedding vector_cosine_ops);
      CREATE TABLE "Lead" (id TEXT PRIMARY KEY, "campaignId" TEXT REFERENCES "Campaign"(id), "redditItemId" TEXT REFERENCES "RedditItem"(id));
      CREATE TABLE "CampaignDailySemanticScan" (id TEXT PRIMARY KEY, "redditItemId" TEXT REFERENCES "RedditItem"(id));
      CREATE TABLE "CampaignSemanticPlaygroundResult" (id TEXT PRIMARY KEY, "redditItemId" TEXT REFERENCES "RedditItem"(id));
      CREATE TABLE "OutreachRunPost" (id TEXT PRIMARY KEY, "redditItemId" TEXT REFERENCES "RedditItem"(id));
      CREATE TABLE "OutreachAttempt" (id TEXT PRIMARY KEY, "sourceRedditItemId" TEXT REFERENCES "RedditItem"(id));
      INSERT INTO "Campaign" VALUES ('campaign');
      INSERT INTO "RedditItem" (id, fullname, type, subreddit) VALUES ('existing', 't3_existing', 'POST', 'saas');
      INSERT INTO "Lead" VALUES ('lead', 'campaign', 'existing');
      INSERT INTO "CampaignDailySemanticScan" VALUES ('scan', 'existing');
      INSERT INTO "CampaignSemanticPlaygroundResult" VALUES ('result', 'existing');
      INSERT INTO "OutreachRunPost" VALUES ('outreach', 'existing');
      INSERT INTO "OutreachAttempt" VALUES ('attempt', 'existing');
    `);
    const embedding = `[${Array(1536).fill(0.5).join(",")}]`;
    await db.query('INSERT INTO "RedditItemEmbedding" VALUES ($1, $2, $3::vector)', ["embedding", "existing", embedding]);
    const sql = await readFile(new URL("../prisma/migrations/202612130001_prepare_multi_source_items/migration.sql", import.meta.url), "utf8");
    await db.exec(sql);

    const { rows: campaigns } = await db.query('SELECT "enabledPlatforms"::text[] AS "enabledPlatforms", "xRepliesEnabled" FROM "Campaign"');
    assert.deepEqual(campaigns, [{ enabledPlatforms: ["REDDIT"], xRepliesEnabled: false }]);
    const { rows: preserved } = await db.query(`
      SELECT r.id, r.fullname, r.platform, l.id AS "leadId", vector_dims(e.embedding) AS dimensions, e.embedding::text AS embedding
      FROM "RedditItem" r JOIN "Lead" l ON l."redditItemId" = r.id
      JOIN "RedditItemEmbedding" e ON e."redditItemId" = r.id
    `);
    assert.equal(preserved[0].id, "existing");
    assert.equal(preserved[0].leadId, "lead");
    assert.equal(preserved[0].platform, "REDDIT");
    assert.equal(preserved[0].dimensions, 1536);
    assert.equal(preserved[0].embedding, embedding);
    for (const table of ["CampaignDailySemanticScan", "CampaignSemanticPlaygroundResult", "OutreachRunPost", "OutreachAttempt"]) {
      const { rows } = await db.query(`SELECT count(*)::int AS count FROM "${table}"`);
      assert.equal(rows[0].count, 1);
    }
    const { rows: indexes } = await db.query("SELECT indexname FROM pg_indexes WHERE indexname = 'preserved_vector_index'");
    assert.equal(indexes.length, 1);

    // A newly deployed Reddit writer and a second platform can reuse the shared storage.
    await db.exec(`INSERT INTO "RedditItem" (id, fullname, type, subreddit, platform) VALUES ('new-reddit', 't3_new', 'POST', 'saas', 'REDDIT')`);
    await db.exec(`INSERT INTO "RedditItem" (id, fullname, type, platform) VALUES ('cross-platform', 't3_existing', 'POST', 'X')`);
    const tweetId = "2082577277246972301";
    await db.query(`INSERT INTO "RedditItem" (id, fullname, type, platform, "parentFullname", "postFullname") VALUES ('reply', $1, 'COMMENT', 'X', $2, $2)`, [tweetId, "2082577277246972300"]);
    const { rows: replies } = await db.query(`SELECT fullname, subreddit, "parentFullname", "postFullname" FROM "RedditItem" WHERE id = 'reply'`);
    assert.deepEqual(replies, [{ fullname: tweetId, subreddit: null, parentFullname: "2082577277246972300", postFullname: "2082577277246972300" }]);
    await assert.rejects(db.exec(`INSERT INTO "RedditItem" (id, fullname, type, platform) VALUES ('duplicate', '${tweetId}', 'POST', 'X')`), /duplicate key/);
    await assert.rejects(db.exec(`INSERT INTO "RedditItem" (id, fullname, type, platform) VALUES ('duplicate-reddit', 't3_existing', 'POST', 'REDDIT')`), /duplicate key/);
    for (const migration of ["202612170001_add_campaign_twitter_settings", "202612170002_add_twitter_candidates"]) {
      const migrationSql = await readFile(new URL(`../prisma/migrations/${migration}/migration.sql`, import.meta.url), "utf8");
      await db.exec(migrationSql);
    }
    const settings = await db.query('SELECT "twitter_enabled", "twitter_queries" FROM "Campaign"');
    assert.deepEqual(settings.rows, [{ twitter_enabled: false, twitter_queries: [] }]);

    await db.exec(`
      INSERT INTO "Campaign" (id) VALUES ('another-campaign');
      INSERT INTO "TwitterCandidate" (id, "campaignId", "sourceItemId")
        VALUES ('first-candidate', 'campaign', 'reply'), ('second-candidate', 'another-campaign', 'reply');
    `);
    await assert.rejects(db.exec(`
      INSERT INTO "TwitterCandidate" (id, "campaignId", "sourceItemId")
        VALUES ('duplicate-candidate', 'campaign', 'reply')
    `), /duplicate key/);
    const pending = await db.query('SELECT count(*)::int AS count FROM "TwitterCandidate" WHERE "dispatchedAt" IS NULL');
    assert.equal(pending.rows[0].count, 2);

    const linkedinMigration = await readFile(new URL("../prisma/migrations/202612200001_add_linkedin_sources/migration.sql", import.meta.url), "utf8");
    await db.exec(linkedinMigration);
    const linkedinSettings = await db.query('SELECT linkedin_posts_enabled, linkedin_post_queries, linkedin_jobs_enabled, linkedin_job_queries FROM "Campaign" ORDER BY id');
    assert.deepEqual(linkedinSettings.rows, Array.from({ length: 2 }, () => ({
      linkedin_posts_enabled: false, linkedin_post_queries: [], linkedin_jobs_enabled: false, linkedin_job_queries: [],
    })));
    await db.exec(`
      INSERT INTO "RedditItem" (id, fullname, type, platform, "authorProfileUrl", "companyName", "companyEmail")
        VALUES ('linkedin-post', 'urn:li:activity:123', 'POST', 'LINKEDIN', 'https://www.linkedin.com/in/example', NULL, NULL),
               ('linkedin-job', 'urn:li:jobPosting:123', 'JOB', 'LINKEDIN', NULL, 'Example Company', 'jobs@example.com');
      INSERT INTO "TwitterCandidate" (id, "campaignId", "sourceItemId")
        VALUES ('linkedin-job-candidate', 'campaign', 'linkedin-job');
    `);
    const existingCandidates = await db.query('SELECT count(*)::int AS count FROM "TwitterCandidate"');
    assert.equal(existingCandidates.rows[0].count, 3);
    const job = await db.query('SELECT type, "companyEmail" FROM "RedditItem" WHERE id = $1', ['linkedin-job']);
    assert.deepEqual(job.rows, [{ type: 'JOB', companyEmail: 'jobs@example.com' }]);
  } finally {
    await db.close();
  }
});
