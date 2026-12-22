# LinkedIn-only small workers

One image serves Seoul (`54.116.214.125`, slot `seoul`) and Tokyo
(`13.159.38.157`, slot `tokyo`). A stable campaign hash assigns a primary region.
Each host also monitors the other queue as standby. After a 90-second missing
heartbeat (and a two-minute startup grace), the healthy host consumes both queues,
with one scrape at a time and a shared campaign lease. Recovery pauses standby.
Known transient network/provider errors can hand a job to the other account once.
Account changes wait twenty minutes for remote Actors to drain, discard old-account
Actor IDs, and retain query windows and database checkpoints. Authorization,
credit and rate-limit failures defer on the original account and never trigger
cross-account handoff. A blocked heartbeat never activates standby.

The image collects LinkedIn posts and job listings through the existing HarvestAPI
Actors, saves source candidates/checkpoints, and hands post candidates to the
central embedding/semantic queues. No Reddit, X, embedding, classification, or
notification worker runs in this image. Packaging rejects unrelated worker imports.

Build a context with `node scripts/package-linkedin-worker.mjs <output-directory>`.
Generate its npm lockfile, then build on a larger host and distribute the same
saved Docker image to both small hosts. Do not build dependencies on the 512 MB VMs.

Required protected environment settings:

- `DATABASE_URL`: external TLS PgBouncer connection to Mothership.
- `REDIS_URL`: external verified Redis TLS connection.
- `DATABASE_POOL_MAX=1`.
- `LINKEDIN_WORKER_SLOT=seoul` or `tokyo`.
- `APIFY_ACCOUNT_NAME`: operator-assigned account name.
- `APIFY_TOKEN`: one authorized token belonging to that account. Account pools
  and token rotation are deliberately unsupported by this worker.

The operator assigned `r41` to Seoul and `college` to Tokyo. Configure their
credentials privately; never put tokens in this README or image layers.
Without valid credentials and an available monthly allowance, the process stays
online for handoff/health checks but defers paid collection and preserves checkpoints.

Suggested container limits: `--memory 256m --memory-swap 512m --cpus 0.75
--pids-limit 96 --init --read-only --tmpfs /tmp:rw,nosuid,noexec,size=16m
--cap-drop ALL --security-opt no-new-privileges --restart unless-stopped`.
The image enforces a 128 MB Node heap and includes a heartbeat health check.
Keep the existing 1 GB host swap enabled.

After verifying connections and image health, stop/disable the existing
`redbot-nuveca-rss.service` on each small VM. Preserve its files for rollback.
Set `LINKEDIN_DEDICATED_WORKERS=true` on the updated mixed social poller: this
removes scheduled LinkedIn scraping there and forwards manual LinkedIn requests
to the regional queues. The default mixed-poller behavior is unchanged until
that flag is enabled. Do not run both collection paths without this routing flag.
