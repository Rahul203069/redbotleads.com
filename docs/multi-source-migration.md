# Shared source model migration

`SourceItem` and `SourceItemEmbedding` replace the Reddit-specific Prisma model names.
Prisma mappings keep the physical `RedditItem` / `RedditItemEmbedding` tables,
`redditItemId` foreign keys, `fullname` external IDs, and existing parent/conversation
columns. Existing IDs, embeddings, vector indexes, and relations are retained.

The migration adds platform identity, collector metadata, campaign source settings,
and platform-scoped external-ID uniqueness. Subreddit becomes nullable for X.
Existing campaigns remain Reddit-only, and reply collection defaults to disabled.
X collection and campaign controls are not enabled by this change.

## Local verification

```powershell
npm run prisma:generate
npx prisma validate
npm run typecheck
npm run test:source-migration
$sourceTests = @(rg --files lib -g '*.test.ts')
npx tsx --test @sourceTests
npm run build
```

The migration regression test runs PostgreSQL and pgvector in memory through
PGlite. It does not read `DATABASE_URL` or contact a server. It checks preserved
relationships and vectors, campaign defaults, exact large X IDs, reply context,
nullable subreddits, and uniqueness within each platform.

Also generate, validate, and type-check the separate RSS client from `worker-rss`.

## Coordinated production deployment

The database is PostgreSQL 17 on the Lightsail Mothership, not local Docker. Use the
server inventory and connection/rebuild commands in
[LIGHTSAIL-MOTHERSHIP.md](../LIGHTSAIL-MOTHERSHIP.md). The documented main
connection is:

```powershell
ssh -i "C:\Users\rs329\Downloads\LightsailDefaultKey-eu-west-1.pem" ubuntu@63.32.87.20
```

1. Prepare the matching web, main-worker, maintenance-worker, and any active standalone
   RSS-worker builds. Verify both Prisma clients were regenerated. Take a normal
   database backup before the migration.
2. Put the web application into a maintenance window, stop the semantic trigger,
   let active jobs finish, and stop the main, maintenance, and any active standalone
   RSS worker connected to this backend. Keep the retired Nuveka refiller stopped.
   Retain pending Redis jobs.
3. From `/home/ubuntu/redbotleads.com` on Mothership, deploy the migration using
   the existing migration service:

   ```bash
   docker compose --env-file .env.vm -f compose.vm.yaml build migrate
   docker compose --env-file .env.vm -f compose.vm.yaml run --rm migrate
   ```

4. Deploy the matching web build and restart the newly built main, maintenance,
   and active standalone RSS workers. Re-enable the trigger and end the maintenance window.
5. Confirm existing Reddit leads load, RSS inserts use `(REDDIT, externalId)`,
   embeddings and semantic matches complete, and notifications/outreach still work.

Do not mix old and new application writers after migration: the old global
`fullname` unique index is replaced by `(platform, fullname)`. Old queued item jobs
remain supported by the new consumers; this does not make old worker binaries
compatible with the new producers. Installed Reddit browser extensions retain
their `redditItem` / `redditItemId` / `fullname` response aliases.

A rollback must also restore the old uniqueness and required-subreddit constraints.
Once X records exist, do not roll back to an old binary or migration without first
checking those records against the old constraints.
