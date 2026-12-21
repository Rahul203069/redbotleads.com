# LinkedIn post analytics

Run from the worker checkout with DATABASE_URL configured. On the mothership prefix the command with `sudo docker exec reddit-leads-worker`.

```sh
npm run analytics:linkedin -- --campaign cmrxf5i36000004l16u27gj35 --days 7
npm run --silent analytics:linkedin -- --campaign cmrxf5i36000004l16u27gj35 --from 2026-12-20T07:40:00Z --to 2026-12-21T09:00:00Z --json
```

Reports refresh pending outcome snapshots and mark attributed usage events as counted. They do not issue any scraping requests. Run times and candidate creation times are separate UTC cohorts with an exclusive end. Query numbers follow spend order. Use the query key for comparisons between periods.

- Observed counts use distinct post IDs returned by the provider, including IDs matched on previous days. New candidate totals use the time the campaign stored the post. Dashboard qualification uses score >= 40. A visible post is not necessarily a verified buyer.
- Repeat counts use duplicate occurrences of a post in the same query. Cross-query duplicates count further distinct queries that found the post. Exclusive qualified counts refer to the selected period. Query and hourly counts can overlap.
- Run spend uses Apify charges. Per-query estimates use the recorded event prices and exclude actor starts. Historical dispositions without original insertion evidence are UNKNOWN. Missing AI attribution leaves the combined cost null. AI spending covers recorded classification requests only.
- Cap simulations truncate observed dataset order within each query and run. Threshold simulations count previously classified winners. Neither predicts unseen results. Gaps include periods outside the observed activity.
- The maintenance worker refreshes outcomes before normal cleanup. Run rows, query rows, result positions and outcomes expire after 90 days. The report uses the stored snapshots after original source records expire.

## Recovery

With APIFY_TOKEN, DATABASE_URL and optional REDIS_URL, run `npm run analytics:linkedin:backfill -- --campaign ID --from ISO --to ISO` for a preview. Add `--apply` to persist previously missing runs and `--logs` to read the poller's JSON logs from stdin. The standalone poller image can run `node linkedin-backfill.mjs` with the same flags. This reads existing runs only. Restrict the date range to the incident. By default runs require campaign evidence from live records, the queue or logs. The optional `--infer-unique-batches` also accepts exact five-query batches (including the final partial batch) with limit 50 that match only the specified campaign. These remain labeled INFERRED. Never use this option on an ambiguous history.
