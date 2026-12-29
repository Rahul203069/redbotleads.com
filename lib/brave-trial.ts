import { gunzipSync } from "node:zlib";
import Redis from "ioredis";
import { z } from "zod";

const nullableNumber = z.number().nullable();
const request = z.object({
  runId: z.string(),
  round: z.number(),
  queryId: z.number(),
  query: z.string(),
  country: z.string(),
  startedAt: z.iso.datetime({ offset: true }),
  receivedAt: z.iso.datetime({ offset: true }),
  durationSeconds: nullableNumber,
  secondsSincePreviousSameQuery: nullableNumber,
  secondsSincePreviousRequest: nullableNumber,
  costUsd: nullableNumber,
  results: z.number(),
  newToTrial: z.number(),
  previouslySeen: z.number(),
});
const trial = z.object({
  campaignId: z.string(),
  requests: z.array(request),
  rows: z.array(
    z.object({
      runId: z.string(),
      rank: z.number(),
      resultIndex: z.number(),
      title: z.string().nullable(),
      snippet: z.string().nullable(),
      domain: z.string().nullable(),
      resolvedUrl: z.string().nullable(),
      canonical: z.string().nullable(),
      publishedAt: z.string().nullable(),
      previouslySeen: z.boolean().nullable(),
      observationCount: nullableNumber,
      firstDiscoveredAt: z.string().nullable(),
    }),
  ),
});
export type BraveTrial = z.infer<typeof trial>;

export function decodeTrial(bytes: Buffer, campaignId: string) {
  const data = trial.parse(
    JSON.parse(
      gunzipSync(bytes, { maxOutputLength: 8388608 }).toString("utf8"),
    ),
  );
  if (data.campaignId !== campaignId) throw Error("Campaign mismatch");
  return data;
}
export function safeDestination(url: string | null, domain: string | null) {
  if (!url || !domain) return null;
  try {
    const parsed = new URL(url);
    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      parsed.hostname.replace(/^www\./, "") !==
        domain.toLowerCase().replace(/^www\./, "")
    )
      return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export async function getBraveTrial(
  campaignId: string,
  full: boolean,
): Promise<{ data: BraveTrial | null } | null> {
  if (!process.env.REDIS_URL) return null;
  const client = new Redis(process.env.REDIS_URL, {
    lazyConnect: true,
    retryStrategy: () => null,
    maxRetriesPerRequest: 0,
    connectTimeout: 2500,
    commandTimeout: 3500,
  });
  client.on("error", () => {});
  const key = "redbot:brave:v1:" + campaignId;
  try {
    if (!full) return (await client.exists(key)) ? { data: null } : null;
    const bytes = await client.getBuffer(key);
    return bytes ? { data: decodeTrial(bytes, campaignId) } : null;
  } catch {
    console.warn("Brave trial snapshot unavailable");
    return full ? { data: null } : null;
  } finally {
    client.disconnect();
  }
}
