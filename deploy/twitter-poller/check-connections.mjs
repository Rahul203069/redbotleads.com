import { isIP } from "node:net";
import tls from "node:tls";
import pg from "pg";
import { default as Redis } from "ioredis";

const database = new URL(process.env.DATABASE_URL);
const verifyIp = database.searchParams.get("sslmode") === "verify-full" && isIP(database.hostname);
if (verifyIp) database.searchParams.delete("sslmode");
const client = new pg.Client({
  connectionString: database.toString(),
  connectionTimeoutMillis: 8000,
  ...(verifyIp ? {
    ssl: { rejectUnauthorized: true, checkServerIdentity: (_, cert) => tls.checkServerIdentity(database.hostname, cert) },
  } : {}),
});
const redis = new Redis(process.env.REDIS_URL, {
  connectTimeout: 8000, commandTimeout: 8000, maxRetriesPerRequest: 0, retryStrategy: () => null, lazyConnect: true,
});
redis.on("error", () => {});

try {
  await client.connect();
  const { rows: [status] } = await client.query(`
    SELECT count(*)::int AS eligible FROM "Campaign"
    WHERE "isActive" AND "twitter_enabled" AND 'X' = ANY("enabledPlatforms")
      AND CASE WHEN jsonb_typeof("twitter_queries") = 'array'
        THEN jsonb_array_length("twitter_queries") > 0 ELSE false END
  `);
  await client.query('SELECT 1 FROM "TwitterCandidate" LIMIT 1');
  console.log(`PostgreSQL verified. Eligible campaigns: ${status.eligible}.`);
  await redis.connect();
  if (await redis.ping() !== "PONG") throw new Error("Redis PING did not return PONG.");
  console.log("Redis TLS connection verified.");
  const apify = await fetch("https://api.apify.com/v2/users/me", {
    headers: { Authorization: `Bearer ${process.env.APIFY_TOKEN}` },
    signal: AbortSignal.timeout(8000),
  });
  if (!apify.ok) throw new Error(`Apify authentication returned HTTP ${apify.status}.`);
  console.log("Apify authentication verified.");
} catch (error) {
  console.error(error.code ?? error.message);
  process.exitCode = 1;
} finally {
  redis.disconnect();
  await client.end();
}
