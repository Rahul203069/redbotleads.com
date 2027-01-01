# Redbot Leads

A lead discovery platform for finding relevant conversations on Reddit.

Redbot Leads finds buying requests on Reddit, X, LinkedIn and websites indexed by Google Alerts. Campaigns define who to look for. The dashboard shows qualified leads with source links, summaries and discovery dates.

[Local setup](#local-setup) ? [Google Alerts](#google-alerts) ? [Production services](#production-services) ? [Release checklist](#release-checklist) ? [Tests](#tests)

## How a lead reaches the dashboard

| Source | Collection | Processing |
| --- | --- | --- |
| Reddit | Public subreddit RSS feeds | Campaign matching, semantic scans and AI classification |
| X | Campaign searches through the social router | Source candidates, embeddings, semantic matching and classification |
| LinkedIn | Dedicated regional workers for posts and job listings | Posts use per-query checkpoints and semantic matching. Job listings have their own campaign view. |
| Google Alerts | Private RSS or Atom feeds | Campaign-level URL deduplication, LinkedIn reconciliation, snippet classification and optional page extraction |

The Next.js app uses Google sign-in through NextAuth. Prisma connects to PostgreSQL with pgvector. Redis and BullMQ coordinate scheduled jobs and retries. The shared Prisma model is `SourceItem`. Its physical table still uses the legacy name `RedditItem`.

## Local setup

Use Node.js 22, npm, a development PostgreSQL database with pgvector, and a development Redis instance. Keep development queues separate from production. Run commands from the repository root.

1. Run `npm ci`. Copy [.env.docker.example](.env.docker.example) to `.env` for native development.
2. Set `DATABASE_URL`, `REDIS_URL`, `NEXTAUTH_URL=http://localhost:3000`, `NEXTAUTH_SECRET`, `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Configure the Google callback at `/api/auth/callback/google`. AI processing requires `OPENAI_API_KEY`.
3. Generate the Prisma client. For an **empty, disposable local database**, enable the vector extension and create the schema with the commands below. Use the migration workflow for existing databases.

```sh
npm run prisma:generate
psql "$DATABASE_URL" -c 'CREATE EXTENSION IF NOT EXISTS vector'
npx prisma db push
```

The shell must have `DATABASE_URL` set for `psql`. Use a separate terminal for each long-running process.

| Command | Process |
| --- | --- |
| `npm run dev` | Web app at [localhost:3000](http://localhost:3000) |
| `npm run worker:dev` | Combined RSS, ingestion, embedding, semantic, classification and notification workers |
| `npm run worker:twitter-polling` | Social router for X and LinkedIn routing |
| `npm run worker:google-alerts` | Dedicated Google Alerts worker with its own enablement flags |
| `npm run worker:db-maintenance` | Scheduled database cleanup |

For Docker development, copy [.env.docker.example](.env.docker.example) to `.env.docker` and run `docker compose up --build`. [compose.yaml](compose.yaml) starts the web app, combined worker and Redis. Provide a PostgreSQL URL reachable from inside the containers. The dedicated pollers run separately.

## Google Alerts

**Campaign users** can choose **Google Alerts** in the campaign source filters. The selected period shows qualified leads, distinct websites and the share of qualified leads. Each result links to the original website. Missing publication dates are labeled as unknown.

**Admins** can open the Google Alerts dialog to enable or pause the source, edit feed labels and intervals, pause or remove feeds, and inspect polling health, duplicate counts and AI spending. Removing a feed also removes its polling history. Editing the displayed query does not change the underlying search at Google.

**Operators** add private feeds through the worker importer. Keep the private export and policy file outside the repository and Docker build context. Keep `GOOGLE_ALERTS_FEED_KEY` on the worker and importer only. Vercel does not need it.

### Import a campaign

Use the actual campaign and owner IDs. The JSON field `campaign_id` is a label passed through `--label`. Each row also contains `source` set to `google_alerts`, `category`, `query`, `rss_url`, `poll_interval_minutes` and `is_active`. Store campaign-specific buyer instructions in a separate plain-text file.

On a configured worker checkout, set the shell variables below to the intended IDs, label and private file paths. Validate the complete file before writing.

```sh
npm run google-alerts:import -- --file "$FEED_FILE" --campaign-id "$CAMPAIGN_ID" --owner-id "$OWNER_ID" --label "$LABEL" --policy-file "$POLICY_FILE" --dry-run
```

Repeat without `--dry-run` to save. Reimports preserve polling history and manual pauses by default. Enable the source in the campaign after importing. For the deployed image, use the [container importer and configuration guide](deploy/google-alerts/README.md).

- Set both `GOOGLE_ALERTS_ENABLED=true` and `GOOGLE_ALERTS_SCHEDULER_ENABLED=true` on the worker. The dispatcher checks for due feeds once per minute.
- The first successful poll establishes a baseline, even when the feed is empty. Historical entries do not trigger notifications. Later polls retain attribution across multiple feeds while deduplicating opportunities within each campaign.
- The model evaluates snippets first. Optional extraction requires an approved host in `GOOGLE_ALERTS_EXTRACT_ALLOWED_HOSTS`. Ambiguous results stay in analytics. Qualified results enter the dashboard directly.
- Telegram delivery defaults to off. It requires `GOOGLE_ALERTS_TELEGRAM_ENABLED=true`, a bot token, an eligible owner with Telegram selected and unpaused notifications.
- Nuveca currently uses 13 feeds covering 61 search alternatives at 30-minute intervals. That is 624 scheduled polls per day before retries. An empty feed is a successful poll.

## Production services

| Host | Role | Update path |
| --- | --- | --- |
| Vercel | Next.js dashboard and API | GitHub `main` triggers production builds. Other branches trigger previews. |
| Mothership ? 4 GB ? `63.32.87.20` | PostgreSQL, PgBouncer, Redis, TLS proxy, combined worker and maintenance | [Lightsail operations](LIGHTSAIL-MOTHERSHIP.md) and [VM Compose](compose.vm.yaml) |
| Ireland ? 1 GB ? `63.33.84.100` | X router and Google Alerts in separate containers | Update only the affected image. Google Alerts has a 224 MiB container limit. |
| Seoul ? 512 MB ? `54.116.214.125` | LinkedIn worker, slot `seoul` | [LinkedIn worker guide](deploy/linkedin-only/README.md) |
| Tokyo ? 512 MB ? `13.159.38.157` | LinkedIn worker, slot `tokyo` | Same image as Seoul with separate credentials |

The router uses `LINKEDIN_DEDICATED_WORKERS=true`. Nuveca's nine post searches are pinned to Seoul using `LINKEDIN_SEOUL_CAMPAIGN_ID` on the router and both regional workers. Credit exhaustion does not automatically move a campaign to another account. See [LinkedIn analytics](docs/linkedin-analytics.md) for cost and outcome reporting.

For SSH, use the `ubuntu` account and the private key for the host's AWS region. Mothership and Ireland use `eu-west-1`, Seoul uses `ap-northeast-2`, and Tokyo uses `ap-northeast-1`. The Azure inventory in the older operations reference is retired.

## Release checklist

1. Test locally, commit the intended files and push to GitHub first. Check the Vercel deployment against the exact commit SHA. Both preview and production builds require their own database and Redis settings. Use isolated preview credentials.
2. For worker changes, fetch the verified release on Mothership in `/home/ubuntu/redbotleads.com` and fast-forward a clean checkout. Check [the VM environment template](.env.vm.example) and preserve the protected host configuration.
3. For schema changes, back up the database and run the Compose `migrate` service with the owner role. Never enable fresh bootstrap on an existing database. Deploy compatible schema changes before code that depends on them.
4. Rebuild and restart only affected services. A Vercel deployment does not update Docker workers. Build regional images on a larger host and transfer the tagged images to the small hosts.
5. Check container health, restart counts, queue activity and recent successful database records. Verify source attribution and notification settings before enabling delivery. Keep the previous image available for rollback.

```sh
git fetch origin main
git merge --ff-only origin/main
git rev-parse HEAD
docker compose --env-file .env.vm -f compose.vm.yaml ps
docker stats --no-stream
```

## Tests

```sh
npm run typecheck
npm run test:google-alerts
npx tsx --test lib/google-alert-settings.test.ts lib/source-item*.test.ts lib/campaign-access.test.ts worker/linkedin*.test.ts
npm run test:twitter-polling
npm run test:source-migration
npm run build
```

The Google Alerts tests use synthetic inputs. A passing build does not establish that a live provider, worker or notification channel is healthy.

## Further reading

- [Documentation index](docs/README.md) and [architecture](docs/architecture.md)
- [Worker guide](worker/README.md) and [ingestion details](worker/INGESTION.md)
- [Multi-source migration notes](docs/multi-source-migration.md)

## Environment Variables

Frontend auth and database:

```env
DATABASE_URL=
NEXTAUTH_URL=
NEXTAUTH_SECRET=
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
SLACK_CLIENT_ID=
SLACK_CLIENT_SECRET=
SLACK_REDIRECT_URI=
TELEGRAM_BOT_TOKEN=
TELEGRAM_BOT_USERNAME=
TELEGRAM_WEBHOOK_SECRET=
TELEGRAM_NOTIFICATION_INTERVAL_MS=2000
```

App and workers:

```env
REDIS_URL=
OPENAI_API_KEY=
OPENAI_MODEL=
OPENAI_WEB_SEARCH_MODEL=
OPENAI_SUBREDDIT_MODEL=
OPENAI_SUBREDDIT_WEB_SEARCH_CONTEXT_SIZE=high
OPENAI_SUBREDDIT_VALIDATION_TIMEOUT_MS=8000
CRON_SECRET=
RESEND_API_KEY=
EMAIL_FROM=
TELEGRAM_BOT_TOKEN=
TELEGRAM_NOTIFICATION_INTERVAL_MS=2000
```

Telegram webhook setup:

```bash
curl "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook?url=$NEXTAUTH_URL/api/telegram/webhook&secret_token=$TELEGRAM_WEBHOOK_SECRET"
```

## Reddit semantic scheduler

Mothership calls the authenticated `/api/cron/hourly-semantic` endpoint
every 30 minutes. The request only queues work; semantic matching, LLM
classification, and notifications continue in Mothership workers.

- Trigger script: `scripts/trigger-hourly-semantic.sh`
- Timer definitions: `deploy/systemd/redbot-hourly-semantic.service` and `deploy/systemd/redbot-hourly-semantic.timer`
- Compatibility route: `/api/cron/daily-semantic` invokes the same recurring enqueue logic.
- Vercel has no managed cron entry for semantic filtering.

What it does:

- finds active campaigns with semantic queries
- enqueues `DAILY_SEMANTIC_CAMPAIGN` jobs on the existing `daily-semantic` queue
- uses the campaign ID plus UTC half-hour as the job ID, preventing duplicate
  work within 30 minutes while allowing a fresh run in the following half-hour
- respects each campaign's admin-controlled semantic search scope
- `Campaign subreddits` compares against enabled subreddits linked only to that campaign; this is the default for new campaigns
- `Global polling pool` compares against the shared enabled-subreddit pool linked to campaigns with admin-controlled RSS fetching enabled, even when those campaigns are inactive
- records matched and unmatched scan results so each campaign does not rescan the same post
- creates or reuses `Lead` records for semantic matches above the configured threshold
- enqueues existing LLM classification jobs for matched leads that have not already been classified

Frequent subreddit ingestion is handled by a locked 24/7 worker poller loop.
The `/api/cron/rss-poll` and `/api/cron/daily-sync` routes remain available but
are not externally scheduled.

RSS polling defaults:

- refill the global and Nuveca queues from enabled campaign subreddits
- make one RSS request per subreddit; on an error, record the failure and continue with the next queued subreddit
- space request starts by `70–100 seconds` per worker, including after failed requests
- put a subreddit into DB backoff for `1 hour` after a rate-limit failure, or `15 minutes` after another failure

The request slot uses `REDDIT_RSS_REQUEST_INTERVAL_MS=70000` and `REDDIT_RSS_REQUEST_JITTER_MS=30000`. Set `REDDIT_RSS_MAX_RETRIES=0` to skip retries.

Required env on Vercel:

```env
CRON_SECRET=
```

Copy `.env.semantic-cron.example` to `.env.semantic-cron` on Mothership,
set the production endpoint URL, and use the same `CRON_SECRET` value configured
on Vercel. Installation and verification commands are in the [timer definition](deploy/systemd/redbot-hourly-semantic.timer) and [service definition](deploy/systemd/redbot-hourly-semantic.service).

## DB Maintenance Worker

The VM stack includes a dedicated DB maintenance worker. It runs every 4 hours by default and controls PostgreSQL storage use by deleting old non-lead Reddit items, old RSS diagnostics, expired auth/session rows, and old run logs. Lead-linked Reddit items are preserved.

Safety rule:

- `RedditItem` rows are deleted only when they are older than `DB_MAINTENANCE_REDDIT_ITEM_RETENTION_HOURS` and have no related `Lead`.
- The default retention is `48` hours, which is longer than the recurring semantic lookback window.
- Regular `VACUUM (ANALYZE)` runs after cleanup. `VACUUM FULL` is intentionally manual only.

Useful commands:

```bash
npm run db:maintenance:dry-run
npm run db:maintenance
```

## License

Private project.

All rights reserved.
