# Google Alerts worker image

One Node 22 image includes the Google Alerts BullMQ worker and an optional feed administration command. It does not start the web app, run migrations, or launch other source workers.

From the repository root, use an empty sibling directory for the build context.

```powershell
npm run package:google-alerts -- ../google-worker-context
```

The packager bundles the two entry points, checks for unrelated worker code, writes the Dockerfile and generates a runtime-only npm lockfile. Keep the generated lockfile with its context. The Dockerfile uses a non-root account, a 128 MiB V8 old-space limit and a Redis-backed heartbeat in writable /tmp. The heap limit is not a measured container memory requirement.

## Runtime settings

| Variable | Purpose |
|---|---|
| DATABASE_URL, REDIS_URL | Existing PostgreSQL and Redis connections. The new tables, columns and generated Prisma client must match before starting. |
| GOOGLE_ALERTS_ENABLED | Global switch, defaults to false. |
| GOOGLE_ALERTS_SCHEDULER_ENABLED | Set both switches to true to process jobs. Otherwise the process exits without starting BullMQ. Keep replicas configured identically. |
| GOOGLE_ALERTS_FEED_KEY | Stable base64 encoding of 32 random bytes. Keep this key on the worker host for the worker and its importer. The Next.js dashboard never needs it. Add feeds through the importer. Dashboard edits only change labels, query descriptions, schedules and polling state. Changing it without re-encryption makes saved feeds unreadable. |
| GOOGLE_ALERTS_EXTRACT_ALLOWED_HOSTS | Comma-separated approved HTTPS hostnames. Empty by default. Requires readable plain-text robots rules. Same-origin redirects only. |
| OPENAI_API_KEY | Existing model credential for snippet analysis and optional final analysis. |
| GOOGLE_ALERTS_TELEGRAM_ENABLED | False by default. Enables delivery for newly qualified opportunities to the campaign owner with Telegram selected. |
| TELEGRAM_BOT_TOKEN | Required only when delivery is enabled. |

Import through the separate image command with a read-only mounted private file. The default worker command is node /app/google-worker.mjs.

```sh
node /app/google-admin.mjs import --file /private/feeds.json --campaign-id "$CAMPAIGN_ID" --owner-id "$OWNER_ID" --label "$LABEL" --policy-file /private/buyer-policy.txt --dry-run
node /app/google-admin.mjs check-feed --campaign-id "$CAMPAIGN_ID" --owner-id "$OWNER_ID" --feed-id "$FEED_ID"
```

The second command contacts Google once. Omit --dry-run on import to persist. Supply only campaign buyer instructions in the policy file. Import preserves pauses unless --override-active is supplied. It leaves campaign enablement and the legacy enabledPlatforms array unchanged. Do not put private files in the build context.

The worker checks active campaigns and google_alerts_enabled. It checks for due work every minute. First successful polls save baseline entries only. Subsequent new opportunities may create leads. Ambiguous outcomes stay in analytics. A qualified result maps to HIGH with score 100 as a binary qualification, not a model confidence estimate. Telegram delivery checks the campaign notification epoch and pause state. Uncertain sends are held. No automatic outreach.

Use npm run test:google-alerts for synthetic checks. Database transactions, queue recovery, provider behavior, live delivery and container resource use need integration testing before enabling this worker.
