import { passive } from "./linkedin-analytics";
import { normalizeSourceItemJobData } from "@/lib/source-job-payload";
import "dotenv/config";

import { Prisma } from "../generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { isRedditPostOutsideRecencyWindow } from "@/lib/reddit-post-recency";
import { Worker } from "bullmq";

import { finalizeCampaignLeadProcessing } from "./campaign-finalization";
import { semanticMatchThreshold, workerRedisConnection, workerSemanticConcurrency } from "./config";
import { upsertDailySemanticScan } from "./daily-semantic-scans";
import { workerLogger } from "./logger";
import { enqueueLeadClassification, semanticQueueName, type SemanticJobData } from "./queues";

const SEMANTIC_FILTER_MODEL = "semantic-threshold-filter";
const SEMANTIC_FILTER_PROMPT_VERSION = "semantic-threshold-v1";
const SEMANTIC_RECENCY_PROMPT_VERSION = "semantic-recency-v1";
const SEMANTIC_RECENCY_CATEGORY = "outside_recency_window";
const SEMANTIC_RECENCY_SUMMARY = "Filtered out because the Reddit post is older than 3 days.";

const worker = new Worker<SemanticJobData>(
  semanticQueueName,
  async (job) => {
    job.data = normalizeSourceItemJobData(job.data);
    if (job.name === "SEMANTIC_MATCH_LEAD") {
      if (!("leadId" in job.data) || !("campaignId" in job.data)) {
        workerLogger.warn({ jobId: job.id, name: job.name, data: job.data }, "Semantic lead job payload is missing lead identifiers");
        return;
      }

      return runSemanticMatch(job.data, job.id ?? "unknown");
    }

    if ((job.name === "SEMANTIC_MATCH_SOURCE_ITEM" || job.name === "SEMANTIC_MATCH_REDDIT_ITEM")) {
      if (!("sourceItemId" in job.data) || !("campaignId" in job.data)) {
        workerLogger.warn({ jobId: job.id, name: job.name, data: job.data }, "Semantic Reddit item job payload is missing identifiers");
        return;
      }

      return runSourceItemSemanticMatch(job.data, job.id ?? "unknown");
    }

    workerLogger.warn({ jobId: job.id, name: job.name }, "Ignoring unsupported semantic job");
    return;
  },
  {
    connection: workerRedisConnection,
    concurrency: workerSemanticConcurrency,
  },
);

worker.on("completed", (job) => {
  workerLogger.info({ jobId: job.id, name: job.name }, "Semantic job completed");
});

worker.on("failed", (job, error) => {
  workerLogger.error({ jobId: job?.id, name: job?.name, error }, "Semantic job failed");
});

workerLogger.info("Semantic worker started");

async function runSourceItemSemanticMatch(
  data: Extract<SemanticJobData, { sourceItemId: string }>,
  jobId: string,
) {
  if (!data.campaignId) {
    workerLogger.warn({ jobId, data }, "Skipping RSS semantic match because campaign id is missing");
    return { skipped: true, reason: "campaign_id_missing" };
  }

  const candidate = await prisma.sourceItem.findUnique({
    where: {
      id: data.sourceItemId,
    },
    select: {
      id: true,
      platform: true,
      externalId: true,
      type: true,
      subreddit: true,
      createdUtc: true,
      embedding: {
        select: {
          sourceItemId: true,
        },
      },
    },
  });

  if (!candidate) return { skipped: true, reason: "source_item_missing" };
  if (candidate.type === "JOB") return { skipped: true, reason: "job_listing_direct" };
  if (data.trigger === "rss_poll" && candidate.platform !== "REDDIT") {
    return { skipped: true, reason: "rss_requires_reddit" };
  }
  if (data.trigger === "twitter_poll" && candidate.platform !== "X") {
    return { skipped: true, reason: "twitter_requires_x" };
  }
  if (data.trigger === "linkedin_poll" && candidate.platform !== "LINKEDIN") {
    return { skipped: true, reason: "linkedin_requires_linkedin" };
  }
  if (candidate.platform === "REDDIT" && !candidate.subreddit) {
    return { skipped: true, reason: "reddit_subreddit_required" };
  }

  if (candidate.platform === "REDDIT" && isRedditPostOutsideRecencyWindow(candidate.createdUtc)) {
    workerLogger.info(
      {
        jobId,
        campaignId: data.campaignId,
        sourceItemId: candidate.id,
        createdUtc: candidate.createdUtc,
      },
      "Skipping RSS semantic match because the Reddit post is older than 3 days",
    );
    return { skipped: true, reason: SEMANTIC_RECENCY_CATEGORY };
  }

  if (!candidate?.embedding) {
    workerLogger.warn(
      { jobId, campaignId: data.campaignId, sourceItemId: data.sourceItemId },
      "Skipping semantic match because the source item embedding is missing",
    );
    return { skipped: true, reason: "embedding_missing" };
  }

  const campaign = await prisma.campaign.findFirst({
    where: {
      id: data.campaignId,
      isActive: true,
      enabledPlatforms: { has: candidate.platform },
      ...(data.trigger === "twitter_poll" ? { twitter_enabled: true } : {}),
      ...(data.trigger === "linkedin_poll" ? { linkedin_posts_enabled: true } : {}),
      ...(candidate.platform === "REDDIT" ? { subreddits: { has: candidate.subreddit } } : {}),
    },
    select: {
      id: true,
      userId: true,
    },
  });

  if (!campaign) {
    workerLogger.info(
      { jobId, campaignId: data.campaignId, sourceItemId: data.sourceItemId },
      "Skipping semantic match because the campaign no longer qualifies for this source item",
    );
    return { skipped: true, reason: "campaign_not_eligible" };
  }

  const campaignQueryCount = await prisma.campaignSemanticQuery.count({
    where: {
      campaignId: campaign.id,
    },
  });

  if (campaignQueryCount === 0) {
    workerLogger.info(
      { jobId, campaignId: campaign.id, sourceItemId: candidate.id },
      "Skipping semantic match because campaign has no semantic query embeddings",
    );
    return { skipped: true, reason: "no_campaign_semantic_queries" };
  }

  const bestMatch = await findBestSemanticMatch({
    campaignId: campaign.id,
    sourceItemId: candidate.id,
  });

  if (!bestMatch) {
    workerLogger.info(
      { jobId, campaignId: campaign.id, sourceItemId: candidate.id },
      "Skipping semantic match because usable campaign query embeddings were not found",
    );
    return { skipped: true, reason: "no_usable_campaign_semantic_embeddings" };
  }

  if (candidate.platform === "LINKEDIN") {
    const identity = { campaignId: campaign.id, externalId: candidate.externalId };
    const decision = {
      threshold: semanticMatchThreshold, similarity: bestMatch.similarity, bestQuery: bestMatch.queryText,
      semantic: bestMatch.similarity < semanticMatchThreshold ? "NO_MATCH" : "MATCHED",
    };
    await passive(candidate.id, () => prisma.linkedInPostOutcome.upsert({
      where: { campaignId_externalId: identity },
      create: { ...identity, ...decision, sourceItemId: candidate.id, firstSeen: new Date() },
      update: decision,
    }));
  }
  if (bestMatch.similarity < semanticMatchThreshold) {
    await upsertDailySemanticScan({
      campaignId: campaign.id,
      sourceItemId: candidate.id,
      status: "NO_MATCH",
      bestScore: bestMatch.similarity,
      bestQueryId: bestMatch.queryId,
      bestQueryText: bestMatch.queryText,
    });

    workerLogger.info(
      {
        jobId,
        campaignId: campaign.id,
        sourceItemId: candidate.id,
        similarity: bestMatch.similarity,
      },
      "Source item failed the semantic threshold",
    );

    return {
      sourceItemId: candidate.id,
      similarity: bestMatch.similarity,
      matchedQuery: bestMatch.queryText,
      passed: false,
    };
  }

  const lead = await ensureLead({
    campaignId: campaign.id,
    userId: campaign.userId,
    sourceItemId: candidate.id,
  });

  await upsertDailySemanticScan({
    campaignId: campaign.id,
    sourceItemId: candidate.id,
    status: "MATCHED",
    bestScore: bestMatch.similarity,
    bestQueryId: bestMatch.queryId,
    bestQueryText: bestMatch.queryText,
  });

  await enqueueLeadClassification({
    leadId: lead.id,
    campaignId: campaign.id,
    campaignRunId: data.campaignRunId,
    trigger: data.trigger === "linkedin_poll" ? "linkedin_poll" : data.trigger === "twitter_poll" ? "twitter_poll" : "rss_poll",
  });

  workerLogger.info(
    {
      jobId,
      leadId: lead.id,
      campaignId: campaign.id,
      sourceItemId: candidate.id,
      bestQueryId: bestMatch.queryId,
      bestQueryText: bestMatch.queryText,
      similarity: bestMatch.similarity,
      createdLead: lead.created,
    },
    "RSS candidate passed semantic threshold and was queued for classification",
  );

  return {
    leadId: lead.id,
    sourceItemId: candidate.id,
    similarity: bestMatch.similarity,
    matchedQuery: bestMatch.queryText,
    passed: true,
    createdLead: lead.created,
  };
}

async function runSemanticMatch(data: Extract<SemanticJobData, { leadId: string }>, jobId: string) {
  const lead = await prisma.lead.findFirst({
    where: {
      id: data.leadId,
      campaignId: data.campaignId,
      sourceItemId: data.sourceItemId,
    },
    select: {
      id: true,
      campaignId: true,
      sourceItemId: true,
      ai: {
        select: {
          id: true,
        },
      },
      sourceItem: {
        select: {
          platform: true,
          type: true,
          createdUtc: true,
        },
      },
    },
  });

  if (!lead) {
    workerLogger.warn({ jobId, leadId: data.leadId, campaignId: data.campaignId }, "Lead not found for semantic matching");
    return { skipped: true, reason: "lead_not_found" };
  }
  if (lead.sourceItem.type === "JOB") return { skipped: true, reason: "job_listing_direct" };

  if (lead.sourceItem.platform === "REDDIT" && isRedditPostOutsideRecencyWindow(lead.sourceItem.createdUtc)) {
    if (lead.ai) {
      const semanticCounts = await countSemanticProgress(lead.campaignId);

      await finalizeCampaignLeadProcessing({
        campaignId: lead.campaignId,
        campaignRunId: data.campaignRunId,
        completeMessage: "Lead processing complete for this campaign sync.",
        stats: {
          semanticCheckedLeads: semanticCounts.checked,
          semanticPassedLeads: semanticCounts.passed,
          semanticFilteredLeads: semanticCounts.filtered,
        },
      });

      workerLogger.info(
        {
          jobId,
          leadId: lead.id,
          campaignId: lead.campaignId,
          sourceItemId: lead.sourceItemId,
          createdUtc: lead.sourceItem.createdUtc,
        },
        "Skipping stale semantic lead because it already has an AI result",
      );

      return {
        leadId: lead.id,
        skipped: true,
        reason: "lead_already_processed",
      };
    }

    await recordRecencyFilteredLead({
      campaignId: lead.campaignId,
      campaignRunId: data.campaignRunId,
      createdUtc: lead.sourceItem.createdUtc,
      jobId,
      leadId: lead.id,
      sourceItemId: lead.sourceItemId,
    });

    return {
      leadId: lead.id,
      passed: false,
      skipped: true,
      reason: SEMANTIC_RECENCY_CATEGORY,
    };
  }

  const campaignQueryCount = await prisma.campaignSemanticQuery.count({
    where: {
      campaignId: lead.campaignId,
    },
  });

  if (campaignQueryCount === 0) {
    if (lead.sourceItem.platform === "X") {
      throw new Error("X candidates require campaign semantic query embeddings before classification.");
    }
    await enqueueLeadClassification({
      leadId: lead.id,
      campaignId: lead.campaignId,
      campaignRunId: data.campaignRunId,
    });

    workerLogger.info(
      { jobId, leadId: lead.id, campaignId: lead.campaignId },
      "No semantic queries configured, bypassing semantic filter and enqueueing classification",
    );

    return { bypassed: true, reason: "no_campaign_semantic_queries" };
  }

  const bestMatch = await findBestSemanticMatch({
    campaignId: lead.campaignId,
    sourceItemId: lead.sourceItemId,
  });

  if (!bestMatch) {
    throw new Error("Semantic matching could not find embeddings for the lead or campaign queries.");
  }

  if (bestMatch.similarity >= semanticMatchThreshold) {
    await upsertDailySemanticScan({
      campaignId: lead.campaignId,
      sourceItemId: lead.sourceItemId,
      status: "MATCHED",
      bestScore: bestMatch.similarity,
      bestQueryId: bestMatch.queryId,
      bestQueryText: bestMatch.queryText,
    });

    await enqueueLeadClassification({
      leadId: lead.id,
      campaignId: lead.campaignId,
      campaignRunId: data.campaignRunId,
    });

    workerLogger.info(
      {
        jobId,
        leadId: lead.id,
        campaignId: lead.campaignId,
        bestQueryId: bestMatch.queryId,
        bestQueryText: bestMatch.queryText,
        similarity: bestMatch.similarity,
      },
      "Lead passed semantic threshold and was queued for classification",
    );

    return {
      leadId: lead.id,
      similarity: bestMatch.similarity,
      matchedQuery: bestMatch.queryText,
      passed: true,
    };
  }

  await prisma.leadAI.upsert({
    where: {
      leadId: lead.id,
    },
    update: {
      model: SEMANTIC_FILTER_MODEL,
      promptVersion: SEMANTIC_FILTER_PROMPT_VERSION,
      category: bestMatch.category ?? "semantic_filtered",
      summary: `Filtered out by semantic threshold (${bestMatch.similarity.toFixed(3)} < ${semanticMatchThreshold.toFixed(2)}).`,
      painPoints: [],
    },
    create: {
      leadId: lead.id,
      model: SEMANTIC_FILTER_MODEL,
      promptVersion: SEMANTIC_FILTER_PROMPT_VERSION,
      category: bestMatch.category ?? "semantic_filtered",
      summary: `Filtered out by semantic threshold (${bestMatch.similarity.toFixed(3)} < ${semanticMatchThreshold.toFixed(2)}).`,
      painPoints: [],
    },
  });

  await upsertDailySemanticScan({
    campaignId: lead.campaignId,
    sourceItemId: lead.sourceItemId,
    status: "NO_MATCH",
    bestScore: bestMatch.similarity,
    bestQueryId: bestMatch.queryId,
    bestQueryText: bestMatch.queryText,
  });

  const semanticCounts = await countSemanticProgress(lead.campaignId);

  await finalizeCampaignLeadProcessing({
    campaignId: lead.campaignId,
    campaignRunId: data.campaignRunId,
    completeMessage: "Lead processing complete for this campaign sync.",
    stats: {
      semanticCheckedLeads: semanticCounts.checked,
      semanticPassedLeads: semanticCounts.passed,
      semanticFilteredLeads: semanticCounts.filtered,
    },
  });

  workerLogger.info(
    {
      jobId,
      leadId: lead.id,
      campaignId: lead.campaignId,
      bestQueryId: bestMatch.queryId,
      bestQueryText: bestMatch.queryText,
      similarity: bestMatch.similarity,
    },
    "Lead failed semantic threshold and was filtered before classification",
  );

  return {
    leadId: lead.id,
    similarity: bestMatch.similarity,
    matchedQuery: bestMatch.queryText,
    passed: false,
  };
}

async function recordRecencyFilteredLead({
  campaignId,
  campaignRunId,
  createdUtc,
  jobId,
  leadId,
  sourceItemId,
}: {
  campaignId: string;
  campaignRunId?: string;
  createdUtc: Date;
  jobId: string;
  leadId: string;
  sourceItemId: string;
}) {
  await prisma.leadAI.upsert({
    where: {
      leadId,
    },
    update: {
      model: SEMANTIC_FILTER_MODEL,
      promptVersion: SEMANTIC_RECENCY_PROMPT_VERSION,
      category: SEMANTIC_RECENCY_CATEGORY,
      summary: SEMANTIC_RECENCY_SUMMARY,
      painPoints: [],
    },
    create: {
      leadId,
      model: SEMANTIC_FILTER_MODEL,
      promptVersion: SEMANTIC_RECENCY_PROMPT_VERSION,
      category: SEMANTIC_RECENCY_CATEGORY,
      summary: SEMANTIC_RECENCY_SUMMARY,
      painPoints: [],
    },
  });

  await upsertDailySemanticScan({
    campaignId,
    campaignRunId,
    sourceItemId,
    status: "NO_MATCH",
  });

  const semanticCounts = await countSemanticProgress(campaignId);

  await finalizeCampaignLeadProcessing({
    campaignId,
    campaignRunId,
    completeMessage: "Lead processing complete for this campaign sync.",
    stats: {
      semanticCheckedLeads: semanticCounts.checked,
      semanticPassedLeads: semanticCounts.passed,
      semanticFilteredLeads: semanticCounts.filtered,
    },
  });

  workerLogger.info(
    {
      jobId,
      leadId,
      campaignId,
      sourceItemId,
      createdUtc,
    },
    "Lead was filtered before semantic matching because the Reddit post is older than 3 days",
  );
}

async function findBestSemanticMatch({
  campaignId,
  sourceItemId,
}: {
  campaignId: string;
  sourceItemId: string;
}) {
  const [bestMatch] = await prisma.$queryRaw<Array<{
    queryId: string;
    queryText: string;
    category: string | null;
    similarity: number;
  }>>(
    Prisma.sql`
      SELECT
        "csq"."id" AS "queryId",
        "csq"."queryText" AS "queryText",
        "csq"."category" AS "category",
        1 - ("rie"."embedding" <=> "csq"."embedding") AS "similarity"
      FROM "CampaignSemanticQuery" "csq"
      JOIN "RedditItemEmbedding" "rie"
        ON "rie"."redditItemId" = ${sourceItemId}
      WHERE "csq"."campaignId" = ${campaignId}
        AND "csq"."embedding" IS NOT NULL
        AND "rie"."embedding" IS NOT NULL
      ORDER BY "rie"."embedding" <=> "csq"."embedding" ASC
      LIMIT 1
    `,
  );

  return bestMatch ?? null;
}

async function ensureLead({
  campaignId,
  userId,
  sourceItemId,
}: {
  campaignId: string;
  userId: string;
  sourceItemId: string;
}) {
  try {
    const lead = await prisma.lead.create({
      data: {
        campaignId,
        userId,
        sourceItemId,
      },
      select: {
        id: true,
      },
    });

    return {
      id: lead.id,
      created: true,
    };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const existing = await prisma.lead.findFirst({
        where: {
          campaignId,
          userId,
          sourceItemId,
        },
        select: {
          id: true,
        },
      });

      if (existing) {
        return {
          id: existing.id,
          created: false,
        };
      }
    }

    throw error;
  }
}

async function countSemanticProgress(campaignId: string) {
  const embedded = await prisma.lead.count({
    where: {
      campaignId,
      sourceItem: {
        embedding: {
          isNot: null,
        },
      },
    },
  });
  const filtered = await prisma.lead.count({
    where: {
      campaignId,
      ai: {
        model: SEMANTIC_FILTER_MODEL,
      },
    },
  });
  const passed = Math.max(0, embedded - filtered);

  return {
    checked: embedded,
    passed,
    filtered,
  };
}
