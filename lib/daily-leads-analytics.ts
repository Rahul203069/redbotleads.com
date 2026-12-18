import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { summarizeNotificationDeliveries } from "@/lib/notification-delivery-summary";
import { SEMANTIC_CRON_PATHS } from "@/lib/semantic-cron-paths";
import { addDaysToDateKey, getDateKeyInTimeZone, normalizeTimeZone } from "@/lib/time-zone";

export const DAILY_STRONG_LEAD_SCORE = 80;
export const DAILY_LEADS_PAGE_SIZE = 50;
export const DAILY_LEAD_SEMANTIC_STATUS_OPTIONS = ["ALL", "MATCHED", "NO_MATCH"] as const;
const CLASSIFICATION_ERROR_MODEL = "classification-error";

export type DailyLeadDateRange = {
  from: Date;
  to: Date;
  source: "all" | "query" | "server";
};
export type DailyLeadDateRangeValue = {
  from: Date;
  to: Date;
};
export type DailyLeadDateSelection = {
  dateStarts: string[];
  range: DailyLeadDateRange;
  ranges: DailyLeadDateRangeValue[];
  source: DailyLeadDateRange["source"] | "dates";
};

export type DailyLeadSemanticStatusFilter = (typeof DAILY_LEAD_SEMANTIC_STATUS_OPTIONS)[number];
export type DailyLeadAnalytics = Awaited<ReturnType<typeof getDailyLeadAnalytics>>;
export type DailyLeadTrendRow = {
  day: string;
  label: string;
  scanned: number;
  semanticMatches: number;
  strongLeads: number;
  notStrongLeads: number;
  pendingClassifications: number;
  classificationFailures: number;
};

type DailyScanCount = {
  day: string;
  status: "MATCHED" | "NO_MATCH";
  count: number;
};

type MatchedScanForMetrics = { campaignId: string; campaignRunId: string | null; sourceItemId: string; day: string };
type MetricLead = {
  campaignId: string;
  sourceItemId: string;
  score: number;
  ai: { model: string | null } | null;
  notifications: { campaignRunId: string | null; status: string }[];
};

export function parseDailyLeadsPage(value: string | number | undefined) {
  const page = Number(value);

  if (!Number.isInteger(page) || page < 1) {
    return 1;
  }

  return page;
}

export function parseDailyLeadSemanticStatus(value: string | undefined): DailyLeadSemanticStatusFilter {
  const normalized = String(value ?? "ALL").trim().toUpperCase();

  return DAILY_LEAD_SEMANTIC_STATUS_OPTIONS.includes(normalized as DailyLeadSemanticStatusFilter)
    ? normalized as DailyLeadSemanticStatusFilter
    : "ALL";
}

export function getDailyLeadDateRange(input: {
  date?: string | string[];
  from?: string;
  range?: string;
  to?: string;
}): DailyLeadDateRange {
  if (input.range === "all") {
    return {
      from: new Date(0),
      to: new Date(Date.now() + 60 * 1000),
      source: "all",
    };
  }

  const from = input.from ? new Date(input.from) : null;
  const to = input.to ? new Date(input.to) : null;

  if (from && to && !Number.isNaN(from.getTime()) && !Number.isNaN(to.getTime()) && from < to) {
    return {
      from,
      to,
      source: "query",
    };
  }

  const now = new Date();
  const fallbackFrom = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const fallbackTo = new Date(fallbackFrom.getTime() + 24 * 60 * 60 * 1000);

  return {
    from: fallbackFrom,
    to: fallbackTo,
    source: "server",
  };
}

export function getDailyLeadDateSelection(input: {
  date?: string | string[];
  from?: string;
  range?: string;
  to?: string;
}): DailyLeadDateSelection {
  const dateRanges = parseDailyLeadDateRanges(input.date);

  if (dateRanges.length > 0) {
    return {
      dateStarts: dateRanges.map((range) => range.from.toISOString()),
      range: {
        from: dateRanges[0].from,
        to: dateRanges[dateRanges.length - 1].to,
        source: "query",
      },
      ranges: dateRanges,
      source: "dates",
    };
  }

  const range = getDailyLeadDateRange(input);

  return {
    dateStarts: [],
    range,
    ranges: [{ from: range.from, to: range.to }],
    source: range.source,
  };
}

function parseDailyLeadDateRanges(value: string | string[] | undefined) {
  const values = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  const ranges = values
    .flatMap((item) => item.split(","))
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const from = new Date(item);

      if (Number.isNaN(from.getTime())) {
        return null;
      }

      return {
        from,
        to: new Date(from.getTime() + 24 * 60 * 60 * 1000),
      };
    })
    .filter((range): range is DailyLeadDateRangeValue => range !== null)
    .sort((left, right) => left.from.getTime() - right.from.getTime());

  const seen = new Set<string>();

  return ranges.filter((range) => {
    const key = range.from.toISOString();

    if (seen.has(key)) {
      return false;
    }

    seen.add(key);
    return true;
  });
}

export async function getDailyLeadAnalytics({
  campaignId,
  from,
  to,
  userId,
  page = 1,
  pageSize = DAILY_LEADS_PAGE_SIZE,
  semanticStatus = "ALL",
  timeZone = "UTC",
}: {
  campaignId?: string;
  from: Date;
  to: Date;
  userId?: string;
  page?: number;
  pageSize?: number;
  semanticStatus?: DailyLeadSemanticStatusFilter;
  timeZone?: string;
}) {
  const currentPage = Math.max(1, Math.floor(page));
  const effectivePageSize = Math.max(1, Math.min(100, Math.floor(pageSize)));
  const skip = (currentPage - 1) * effectivePageSize;
  const campaignWhere = {
    ...(campaignId ? { id: campaignId } : {}),
    ...(userId ? { userId } : {}),
  };
  const scanWhere = {
    updatedAt: {
      gte: from,
      lt: to,
    },
    ...(semanticStatus === "ALL" ? {} : { status: semanticStatus }),
    ...(campaignId || userId
      ? {
          campaign: campaignWhere,
        }
      : {}),
  };
  const runWhere = {
    trigger: {
      in: ["DAILY_SEMANTIC", "HOURLY_SEMANTIC", "MANUAL_SEMANTIC"],
    },
    createdAt: {
      gte: from,
      lt: to,
    },
    ...(campaignId || userId
      ? {
          campaign: campaignWhere,
        }
      : {}),
  };

  const safeTimeZone = normalizeTimeZone(timeZone);
  const scanScope = Prisma.sql`
    "scan"."updatedAt" >= ${from} AND "scan"."updatedAt" < ${to}
    ${campaignId ? Prisma.sql`AND "scan"."campaignId" = ${campaignId}` : Prisma.empty}
    ${userId ? Prisma.sql`AND EXISTS (SELECT 1 FROM "Campaign" WHERE "id" = "scan"."campaignId" AND "userId" = ${userId})` : Prisma.empty}
  `;
  const [cronRuns, campaignRuns, dailyScanCounts, matchedScansForMetrics, scans, metricLeads] = await Promise.all([
    prisma.cronRun.findMany({
      where: {
        path: {
          in: [...SEMANTIC_CRON_PATHS],
        },
        startedAt: {
          gte: from,
          lt: to,
        },
      },
      orderBy: {
        startedAt: "desc",
      },
      take: 20,
    }),
    prisma.campaignRun.findMany({
      where: runWhere,
      include: {
        campaign: {
          select: {
            id: true,
            name: true,
            user: {
              select: {
                email: true,
                name: true,
              },
            },
          },
        },
      },
      orderBy: {
        createdAt: "desc",
      },
      take: 200,
    }),
    prisma.$queryRaw<DailyScanCount[]>`
      SELECT TO_CHAR(("scan"."updatedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${safeTimeZone}, 'YYYY-MM-DD') AS "day",
        "scan"."status", COUNT(*)::int AS "count"
      FROM "CampaignDailySemanticScan" "scan"
      WHERE ${scanScope}
        ${semanticStatus === "ALL" ? Prisma.empty : Prisma.sql`AND "scan"."status"::text = ${semanticStatus}`}
      GROUP BY "day", "scan"."status"
    `,
    prisma.$queryRaw<MatchedScanForMetrics[]>`
      SELECT "scan"."campaignId", "scan"."campaignRunId", "scan"."redditItemId" AS "sourceItemId",
        TO_CHAR(("scan"."updatedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${safeTimeZone}, 'YYYY-MM-DD') AS "day"
      FROM "CampaignDailySemanticScan" "scan"
      WHERE ${scanScope} AND "scan"."status" = 'MATCHED'
    `,
    prisma.campaignDailySemanticScan.findMany({
      where: scanWhere,
      include: {
        campaign: {
          select: {
            id: true,
            name: true,
            user: {
              select: {
                email: true,
                name: true,
              },
            },
          },
        },
        campaignRun: {
          select: {
            id: true,
            status: true,
            message: true,
            statsJson: true,
          },
        },
        sourceItem: {
          select: {
            platform: true,
            id: true,
            subreddit: true,
            title: true,
            description: true,
            body: true,
            url: true,
            createdUtc: true,
          },
        },
      },
      orderBy: {
        updatedAt: "desc",
      },
      skip,
      take: effectivePageSize,
    }),
    prisma.$queryRaw<MetricLead[]>`
      SELECT "lead"."campaignId", "lead"."redditItemId" AS "sourceItemId", "lead"."score",
        CASE WHEN "ai"."leadId" IS NOT NULL THEN JSONB_BUILD_OBJECT('model', "ai"."model") END AS "ai",
        COALESCE("notifications"."items", '[]'::jsonb) AS "notifications"
      FROM "CampaignDailySemanticScan" "scan"
      JOIN "Lead" "lead" ON "lead"."campaignId" = "scan"."campaignId"
        AND "lead"."redditItemId" = "scan"."redditItemId"
      LEFT JOIN "LeadAI" "ai" ON "ai"."leadId" = "lead"."id"
      LEFT JOIN LATERAL (
        SELECT JSONB_AGG(JSONB_BUILD_OBJECT('campaignRunId', "notification"."campaignRunId", 'status', "notification"."status")) AS "items"
        FROM "Notification" "notification" WHERE "notification"."leadId" = "lead"."id"
      ) "notifications" ON TRUE
      WHERE ${scanScope} AND "scan"."status" = 'MATCHED'
    `,
  ]);

  const pageLeadPairs = scans
    .filter((scan) => scan.status === "MATCHED")
    .map((scan) => ({
      campaignId: scan.campaignId,
      sourceItemId: scan.sourceItemId,
    }));
  const leads = pageLeadPairs.length === 0
    ? []
    : await prisma.lead.findMany({
        where: {
          OR: pageLeadPairs,
        },
        select: {
          id: true,
          campaignId: true,
          sourceItemId: true,
          score: true,
          label: true,
          ai: {
            select: {
              category: true,
              summary: true,
              disqualifier: true,
              model: true,
            },
          },
          notifications: {
            orderBy: {
              createdAt: "desc",
            },
            select: {
              campaignRunId: true,
              channel: true,
              status: true,
              recipientRole: true,
              error: true,
              sentAt: true,
              createdAt: true,
            },
          },
        },
      });
  const leadByPair = new Map(leads.map((lead) => [buildPairKey(lead.campaignId, lead.sourceItemId), lead]));

  const rows = scans.map((scan) => {
    const lead = leadByPair.get(buildPairKey(scan.campaignId, scan.sourceItemId)) ?? null;
    const notification = summarizeNotificationDeliveries(
      selectNotificationsForRun(lead?.notifications ?? [], scan.campaignRunId),
    );
    const classificationFailed = lead?.ai?.model === CLASSIFICATION_ERROR_MODEL;
    const classified = Boolean(lead?.ai && !classificationFailed);
    const strong = classified && (lead?.score ?? 0) >= DAILY_STRONG_LEAD_SCORE;

    return {
      id: scan.id,
      campaignId: scan.campaignId,
      campaignName: scan.campaign.name,
      owner: scan.campaign.user.email ?? scan.campaign.user.name ?? "Unknown user",
      campaignRunId: scan.campaignRunId,
      runStatus: scan.campaignRun?.status ?? "LEGACY",
      runMessage: scan.campaignRun?.message ?? null,
      scannedAt: scan.updatedAt,
      semanticStatus: scan.status,
      semanticScore: scan.bestScore,
      bestQueryText: scan.bestQueryText,
      sourceItem: scan.sourceItem,
      lead: lead
        ? {
            id: lead.id,
            aiModel: lead.ai?.model ?? null,
            classificationFailed,
            score: lead.score,
            label: lead.label,
            classified,
            strong,
            category: lead.ai?.category ?? null,
            summary: lead.ai?.summary ?? null,
            disqualifier: lead.ai?.disqualifier ?? null,
          }
        : null,
      notification,
    };
  });

  const totalScans = dailyScanCounts.reduce((sum, entry) => sum + entry.count, 0);
  const totalSemanticMatches = dailyScanCounts.reduce((sum, entry) => sum + (entry.status === "MATCHED" ? entry.count : 0), 0);
  const totalPages = Math.max(1, Math.ceil(totalScans / effectivePageSize));
  const metricLeadByPair = new Map(metricLeads.map((lead) => [buildPairKey(lead.campaignId, lead.sourceItemId), lead]));
  const trendRows = buildDailyLeadTrendRows({
    from,
    leadByPair: metricLeadByPair,
    scanCounts: dailyScanCounts,
    matchedScans: semanticStatus === "NO_MATCH" ? [] : matchedScansForMetrics,
    timeZone: safeTimeZone,
    to,
  });
  const matchedMetricRows = matchedScansForMetrics.map((scan) => {
    const lead = metricLeadByPair.get(buildPairKey(scan.campaignId, scan.sourceItemId)) ?? null;
    const notificationStatuses = selectNotificationsForRun(
      lead?.notifications ?? [],
      scan.campaignRunId,
    ).map((notification) => notification.status);

    return {
      classificationFailed: lead?.ai?.model === CLASSIFICATION_ERROR_MODEL,
      classified: Boolean(lead?.ai && lead.ai.model !== CLASSIFICATION_ERROR_MODEL),
      notificationStatuses,
      score: lead?.score ?? 0,
    };
  });
  const classifiedMetricRows = matchedMetricRows.filter((row) => row.classified);
  const failedMetricRows = matchedMetricRows.filter((row) => row.classificationFailed);

  return {
    cronRuns,
    campaignRuns,
    rows,
    trendRows,
    pagination: {
      page: currentPage,
      pageSize: effectivePageSize,
      totalRows: totalScans,
      totalPages,
      hasPreviousPage: currentPage > 1,
      hasNextPage: currentPage < totalPages,
    },
    filters: {
      semanticStatus,
    },
    metrics: {
      cronRuns: cronRuns.length,
      campaignsQueued: campaignRuns.length,
      candidatesScanned: totalScans,
      semanticMatches: totalSemanticMatches,
      totalLeadsFound: totalSemanticMatches,
      classifiedLeads: classifiedMetricRows.length,
      classificationFailedLeads: failedMetricRows.length,
      strongLeads: classifiedMetricRows.filter((row) => row.score >= DAILY_STRONG_LEAD_SCORE).length,
      notStrongLeads: classifiedMetricRows.filter((row) => row.score < DAILY_STRONG_LEAD_SCORE).length,
      pendingClassifications: matchedMetricRows.filter((row) => !row.classified && !row.classificationFailed).length,
      notificationsSent: matchedMetricRows.reduce(
        (count, row) => count + row.notificationStatuses.filter((status) => status === "SENT").length,
        0,
      ),
      notificationsFailed: matchedMetricRows.reduce(
        (count, row) => count + row.notificationStatuses.filter((status) => status === "FAILED").length,
        0,
      ),
    },
  };
}

function selectNotificationsForRun<
  T extends {
    campaignRunId: string | null;
  },
>(notifications: T[], campaignRunId: string | null) {
  if (!campaignRunId) {
    return notifications;
  }

  const matchingRun = notifications.filter(
    (notification) => notification.campaignRunId === campaignRunId,
  );

  return matchingRun.length > 0 ? matchingRun : notifications;
}

function buildPairKey(campaignId: string, sourceItemId: string) {
  return `${campaignId}:${sourceItemId}`;
}

const MAX_FILLED_TREND_DAYS = 90;

function buildDailyLeadTrendRows({
  from,
  leadByPair,
  scanCounts,
  matchedScans,
  timeZone,
  to,
}: {
  from: Date;
  leadByPair: Map<string, {
    ai: {
      model: string | null;
    } | null;
    campaignId: string;
    sourceItemId: string;
    score: number;
  }>;
  scanCounts: DailyScanCount[];
  matchedScans: MatchedScanForMetrics[];
  timeZone: string;
  to: Date;
}) {
  const buckets = new Map<string, DailyLeadTrendRow>();
  const safeTimeZone = normalizeTimeZone(timeZone);
  const startKey = getDateKeyInTimeZone(from, safeTimeZone);
  const endKey = getDateKeyInTimeZone(new Date(Math.max(from.getTime(), to.getTime() - 1)), safeTimeZone);
  const dayCount = getCalendarDayDistance(startKey, endKey) + 1;

  if (from.getUTCFullYear() > 2000 && dayCount > 0 && dayCount <= MAX_FILLED_TREND_DAYS) {
    for (let index = 0; index < dayCount; index += 1) {
      const key = addDaysToDateKey(startKey, index);
      buckets.set(key, createTrendBucket(key));
    }
  }

  for (const scan of scanCounts) {
    const bucket = buckets.get(scan.day) ?? createTrendBucket(scan.day);
    bucket.scanned += scan.count;
    if (scan.status === "MATCHED") bucket.semanticMatches += scan.count;
    buckets.set(scan.day, bucket);
  }

  for (const scan of matchedScans) {
    const key = scan.day;
    const bucket = buckets.get(key) ?? createTrendBucket(key);
    const lead = leadByPair.get(buildPairKey(scan.campaignId, scan.sourceItemId));
    const classificationFailed = lead?.ai?.model === CLASSIFICATION_ERROR_MODEL;
    const classified = Boolean(lead?.ai && !classificationFailed);

    if (classificationFailed) {
      bucket.classificationFailures += 1;
    } else if (classified && lead) {
      if (lead.score >= DAILY_STRONG_LEAD_SCORE) {
        bucket.strongLeads += 1;
      } else {
        bucket.notStrongLeads += 1;
      }
    } else {
      bucket.pendingClassifications += 1;
    }

    buckets.set(key, bucket);
  }

  return Array.from(buckets.values()).sort((left, right) => left.day.localeCompare(right.day));
}

function createTrendBucket(day: string): DailyLeadTrendRow {
  return {
    day,
    label: formatTrendLabel(day),
    scanned: 0,
    semanticMatches: 0,
    strongLeads: 0,
    notStrongLeads: 0,
    pendingClassifications: 0,
    classificationFailures: 0,
  };
}

function getCalendarDayDistance(fromKey: string, toKey: string) {
  return Math.round(
    (new Date(`${toKey}T00:00:00.000Z`).getTime() - new Date(`${fromKey}T00:00:00.000Z`).getTime())
      / (24 * 60 * 60 * 1000),
  );
}

function formatTrendLabel(day: string) {
  return new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(`${day}T00:00:00.000Z`));
}
