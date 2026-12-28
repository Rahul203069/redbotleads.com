import type { PrismaClient } from "../generated/prisma/client";
import { randomUUID } from "node:crypto";
import { requestFeed } from "../lib/google-feed";

export const activeCampaign = {
  isActive: true,
  google_alerts_enabled: true,
  // Older regional clients cannot decode new members of the shared platform array.
};
export const after = (seconds: number) => new Date(Date.now() + seconds * 1000);
export function retryDelay(
  status: number,
  failures: number,
  retry?: string | null,
) {
  if ([401, 403, 404].includes(status)) return 86400;
  const delay = retry
    ? Number(retry) || (Date.parse(retry) - Date.now()) / 1000
    : 0;
  return Math.max(
    Number.isFinite(delay) ? Math.min(delay, 604800) : 0,
    Math.min(21600, 60 * 2 ** Math.min(9, failures)) + Math.random() * 30,
  );
}
export async function poll(db: PrismaClient, id: string, http = fetch) {
  const lease = randomUUID(),
    now = new Date();
  const where = { id, active: true, campaign: activeCampaign };
  const claimed = await db.googleAlertFeed.updateMany({
    where: {
      ...where,
      nextPoll: { lte: now },
      OR: [{ expires: null }, { expires: { lte: now } }],
    },
    data: { lease, expires: after(180), lastAttempt: now },
  });
  if (!claimed.count) return;
  const f = await db.googleAlertFeed.findFirstOrThrow({ where: { id, lease } });
  let status = "network_or_parse",
    delay = retryDelay(0, f.failures);
  try {
    const response = await requestFeed(f, http);
    if (response.status !== 200 || !response.items) {
      status = "http_" + response.status;
      if (response.status === 304 && f.baselineAt) {
        await db.googleAlertFeed.update({
          where: { id, lease },
          data: {
            lastSuccess: now,
            failures: 0,
            lastError: null,
            lease: null,
            expires: null,
            nextPoll: after(f.minutes * 60),
            runs: { create: { status } },
          },
        });
        return;
      }
      delay = retryDelay(response.status, f.failures, response.retry);
      throw Error();
    }
    status = "storage";
    const { items, bad, etag, modified } = response;
    const campaignId = f.campaignId,
      baseline = !f.baselineAt;
    await db.$transaction(
      async (tx) => {
        let duplicates = 0;
        for (const item of items) {
          const {
            externalId,
            contentHash,
            title,
            snippet,
            feedDate,
            published,
            original,
            domain,
            canonical,
            urlHash,
            linkedinId,
          } = item;
          const entryKey = {
            googleAlertId_externalId: { googleAlertId: id, externalId },
          };
          if (await tx.googleAlertEntry.findUnique({ where: entryKey })) {
            duplicates++;
            continue;
          }
          const linked =
            linkedinId &&
            (await tx.linkedInPostOutcome.findUnique({
              where: {
                campaignId_externalId: { campaignId, externalId: linkedinId },
              },
            }));
          const createdId = randomUUID();
          const opportunity = await tx.googleAlertOpportunity.upsert({
            where: { campaignId_urlHash: { campaignId, urlHash } },
            create: {
              id: createdId,
              campaignId,
              feedId: id,
              domain,
              canonical,
              urlHash,
              title,
              snippet,
              published,
              linkedinId,
              state: linked
                ? "linkedin"
                : baseline
                  ? "baseline"
                  : title || snippet
                    ? "pending"
                    : "empty",
            },
            update: { domain },
          });
          if (opportunity.id !== createdId || linked) duplicates++;
          const source =
            opportunity.state === "qualify"
              ? await tx.sourceItem.findUnique({
                  where: {
                    platform_externalId: {
                      platform: "GOOGLE_ALERTS",
                      externalId: opportunity.id,
                    },
                  },
                  select: { id: true },
                })
              : null;
          await tx.googleAlertEntry.create({
            data: {
              googleAlertId: id,
              externalId,
              contentHash,
              title,
              snippet,
              feedDate,
              publishedAt: published,
              sourceUrl: original,
              sourceDomain: domain,
              baseline,
              opportunityId: opportunity.id,
              sourceItemId: source?.id,
            },
          });
        }
        const ok = await tx.googleAlertFeed.updateMany({
          where: { ...where, lease },
          data: {
            lease: null,
            expires: null,
            etag,
            modified,
            lastError: null,
            lastSuccess: now,
            failures: 0,
            baselineAt: f.baselineAt ?? now,
            nextPoll: after(f.minutes * 60),
          },
        });
        if (!ok.count) throw Error();
        await tx.googleAlertPollRun.create({
          data: {
            feedId: id,
            status: items.length || bad.length ? "parsed" : "empty",
            entries: items.length,
            duplicates,
            quarantine: bad,
          },
        });
      },
      { timeout: 110000 },
    );
  } catch {
    await db.googleAlertFeed.update({
      where: { id, lease },
      data: {
        lease: null,
        expires: null,
        failures: { increment: 1 },
        lastError: status,
        nextPoll: after(delay),
        runs: { create: { status } },
      },
    });
  }
}
