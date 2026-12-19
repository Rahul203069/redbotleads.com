import { normalizeSourceItemJobData } from "@/lib/source-job-payload";
import "dotenv/config";

import { Prisma } from "../generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { Worker } from "bullmq";

import { generateEmbeddings } from "@/lib/openai";
import { updateCampaignProgress } from "./campaign-sync";
import {
  workerEmbeddingBatchMaxChars,
  workerEmbeddingBatchSize,
  workerEmbeddingConcurrency,
  workerRedisConnection,
} from "./config";
import { workerLogger } from "./logger";
import {
  embeddingQueueName,
  enqueueLeadSemanticMatchBatch,
  type EmbeddingJobData,
  type LeadEmbeddingBatchItem,
  type SourceItemEmbeddingSource,
  type SemanticJobData,
} from "./queues";

type LeadSemanticData = Extract<SemanticJobData, { leadId: string }>;

type SourceItemForEmbedding = {
  id: string;
  title: string | null;
  body: string | null;
  description: string | null;
  subreddit: string | null;
  type: string;
  embedding: {
    model: string | null;
    dimensions: number;
    sourceText: string | null;
  } | null;
};

type EmbeddingInputRecord = {
  item: LeadEmbeddingBatchItem;
  sourceItem: SourceItemForEmbedding;
  sourceText: string;
};

const worker = new Worker<EmbeddingJobData>(
  embeddingQueueName,
  async (job) => {
    job.data = normalizeSourceItemJobData(job.data);
    if (job.name === "EMBED_LEAD_BATCH") {
      if (!("items" in job.data)) {
        workerLogger.warn({ jobId: job.id, name: job.name, data: job.data }, "Embedding batch job payload is missing items");
        return;
      }

      return runLeadEmbeddingBatch(job.data, job.id ?? "unknown");
    }

    if (job.name === "EMBED_LEAD") {
      if (!("leadId" in job.data) || !("campaignId" in job.data)) {
        workerLogger.warn({ jobId: job.id, name: job.name, data: job.data }, "Embedding lead job payload is missing lead identifiers");
        return;
      }

      return runLeadEmbeddingBatch(
        {
          campaignId: job.data.campaignId,
          campaignRunId: job.data.campaignRunId,
          items: [
            {
              leadId: job.data.leadId,
              sourceItemId: job.data.sourceItemId,
            },
          ],
        },
        job.id ?? "unknown",
      );
    }

    if ((job.name === "EMBED_SOURCE_ITEM" || job.name === "EMBED_REDDIT_ITEM")) {
      if (!("sourceItemId" in job.data)) {
        workerLogger.warn({ jobId: job.id, name: job.name, data: job.data }, "Embedding Reddit item job payload is missing item identifier");
        return;
      }

      const source = "source" in job.data ? job.data.source : undefined;
      return runSourceItemEmbedding(job.data.sourceItemId, job.id ?? "unknown", source);
    }

    workerLogger.warn({ jobId: job.id, name: job.name }, "Ignoring unsupported embedding job");
  },
  {
    connection: workerRedisConnection,
    concurrency: workerEmbeddingConcurrency,
  },
);

worker.on("completed", (job) => {
  workerLogger.info({ jobId: job.id, name: job.name }, "Embedding job completed");
});

worker.on("failed", (job, error) => {
  workerLogger.error({ jobId: job?.id, name: job?.name, error }, "Embedding job failed");
});

workerLogger.info("Embedding worker started");

async function runLeadEmbeddingBatch(
  data: Extract<EmbeddingJobData, { items: LeadEmbeddingBatchItem[] }>,
  jobId: string,
) {
  const items = dedupeLeadEmbeddingItems(data.items);

  if (items.length === 0) {
    workerLogger.warn({ jobId, campaignId: data.campaignId }, "Skipping empty lead embedding batch");
    return { skipped: true, reason: "empty_embedding_batch" };
  }

  const sourceItems = await loadSourceItems(items.map((item) => item.sourceItemId));
  const sourceItemsById = new Map(sourceItems.map((item) => [item.id, item]));
  const semanticItems: LeadSemanticData[] = [];
  const embeddingInputs: EmbeddingInputRecord[] = [];
  let missingItems = 0;
  let emptySourceTexts = 0;
  let reusedEmbeddings = 0;
  let generatedEmbeddings = 0;

  for (const item of items) {
    const sourceItem = sourceItemsById.get(item.sourceItemId);

    if (!sourceItem) {
      missingItems += 1;
      workerLogger.warn({ jobId, sourceItemId: item.sourceItemId, leadId: item.leadId }, "Reddit item not found for embedding");
      continue;
    }
    if (sourceItem.type === "JOB") continue;

    const sourceText = buildEmbeddingText({
      body: sourceItem.body,
      description: sourceItem.description,
      title: sourceItem.title,
    });

    if (!sourceText) {
      emptySourceTexts += 1;
      workerLogger.warn({ jobId, sourceItemId: item.sourceItemId, leadId: item.leadId }, "Skipping embedding because there is no usable source text");
      continue;
    }

    if (sourceItem.embedding?.sourceText === sourceText) {
      reusedEmbeddings += 1;
      semanticItems.push({
        leadId: item.leadId,
        campaignId: data.campaignId,
        campaignRunId: data.campaignRunId,
        sourceItemId: item.sourceItemId,
      });
      continue;
    }

    embeddingInputs.push({
      item,
      sourceItem,
      sourceText,
    });
  }

  for (const chunk of chunkEmbeddingInputs(embeddingInputs)) {
    const campaignUserId = await getCampaignUserId(data.campaignId);
    const result = await generateEmbeddings({
      input: chunk.map((record) => record.sourceText),
      usage: {
        userId: campaignUserId,
        campaignId: data.campaignId,
        campaignRunId: data.campaignRunId,
        operation: "lead_embedding",
        metadata: {
          jobId,
          itemCount: chunk.length,
        },
      },
    });

    for (let index = 0; index < chunk.length; index += 1) {
      const record = chunk[index];
      const embedding = result.embeddings[index];

      await upsertSourceItemEmbedding({
        sourceItemId: record.sourceItem.id,
        sourceText: record.sourceText,
        model: result.model,
        dimensions: result.dimensions,
        embedding,
      });

      generatedEmbeddings += 1;
      semanticItems.push({
        leadId: record.item.leadId,
        campaignId: data.campaignId,
        campaignRunId: data.campaignRunId,
        sourceItemId: record.item.sourceItemId,
      });
    }
  }

  if (semanticItems.length > 0) {
    await continueLeadSemanticBatchFlow(data.campaignId, semanticItems);
  }

  workerLogger.info(
    {
      jobId,
      campaignId: data.campaignId,
      requestedItems: data.items.length,
      uniqueItems: items.length,
      reusedEmbeddings,
      generatedEmbeddings,
      missingItems,
      emptySourceTexts,
      semanticQueued: semanticItems.length,
    },
    "Lead embedding batch completed",
  );

  return {
    requestedItems: data.items.length,
    uniqueItems: items.length,
    reusedEmbeddings,
    generatedEmbeddings,
    missingItems,
    emptySourceTexts,
    semanticQueued: semanticItems.length,
  };
}

async function runSourceItemEmbedding(
  sourceItemId: string,
  jobId: string,
  source?: SourceItemEmbeddingSource,
) {
  const [sourceItem] = await loadSourceItems([sourceItemId]);

  if (!sourceItem) {
    workerLogger.warn({ jobId, sourceItemId }, "Reddit item not found for embedding");
    return { skipped: true, reason: "reddit_item_not_found" };
  }
  if (sourceItem.type === "JOB") return { skipped: true, reason: "job_listing_direct" };

  const sourceText = buildEmbeddingText({
    body: sourceItem.body,
    description: sourceItem.description,
    title: sourceItem.title,
  });

  if (!sourceText) {
    workerLogger.warn({ jobId, sourceItemId }, "Skipping embedding because there is no usable source text");
    return { skipped: true, reason: "empty_source_text" };
  }

  if (sourceItem.embedding?.sourceText === sourceText) {
    workerLogger.info(
      {
        jobId,
        sourceItemId: sourceItem.id,
        type: sourceItem.type,
        subreddit: sourceItem.subreddit,
        dimensions: sourceItem.embedding.dimensions,
        model: sourceItem.embedding.model,
        sourceLength: sourceText.length,
      },
      "Reusing existing Reddit item embedding",
    );

    return {
      sourceItemId: sourceItem.id,
      dimensions: sourceItem.embedding.dimensions,
      model: sourceItem.embedding.model,
      sourceLength: sourceText.length,
      reused: true,
    };
  }

  const result = await generateEmbeddings({
    input: [sourceText],
    usage: source === "subreddit_daily_ingest"
      ? {
          operation: "daily_reddit_item_embedding",
          metadata: {
            jobId,
            sourceItemId: sourceItem.id,
            source,
            subreddit: sourceItem.subreddit,
          },
        }
      : undefined,
  });

  await upsertSourceItemEmbedding({
    sourceItemId: sourceItem.id,
    sourceText,
    model: result.model,
    dimensions: result.dimensions,
    embedding: result.embeddings[0],
  });

  workerLogger.info(
    {
      jobId,
      sourceItemId: sourceItem.id,
      type: sourceItem.type,
      subreddit: sourceItem.subreddit,
      dimensions: result.dimensions,
      model: result.model,
      sourceLength: sourceText.length,
    },
    "Reddit item embedded with OpenAI",
  );

  return {
    sourceItemId: sourceItem.id,
    dimensions: result.dimensions,
    model: result.model,
    sourceLength: sourceText.length,
  };
}

async function loadSourceItems(sourceItemIds: string[]) {
  const uniqueIds = [...new Set(sourceItemIds)];

  if (uniqueIds.length === 0) {
    return [];
  }

  return prisma.sourceItem.findMany({
    where: {
      id: {
        in: uniqueIds,
      },
    },
    select: {
      id: true,
      title: true,
      body: true,
      description: true,
      subreddit: true,
      type: true,
      embedding: {
        select: {
          model: true,
          dimensions: true,
          sourceText: true,
        },
      },
    },
  });
}

async function upsertSourceItemEmbedding({
  sourceItemId,
  sourceText,
  model,
  dimensions,
  embedding,
}: {
  sourceItemId: string;
  sourceText: string;
  model: string;
  dimensions: number;
  embedding: number[];
}) {
  const vectorLiteral = `[${embedding.join(",")}]`;

  await prisma.$executeRaw(
    Prisma.sql`
      INSERT INTO "RedditItemEmbedding" (
        "id",
        "redditItemId",
        "provider",
        "model",
        "sourceText",
        "dimensions",
        "embedding",
        "createdAt",
        "updatedAt"
      )
      VALUES (
        ${crypto.randomUUID()},
        ${sourceItemId},
        ${"openai"},
        ${model},
        ${sourceText},
        ${dimensions},
        CAST(${vectorLiteral} AS vector),
        CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP
      )
      ON CONFLICT ("redditItemId")
      DO UPDATE SET
        "provider" = EXCLUDED."provider",
        "model" = EXCLUDED."model",
        "sourceText" = EXCLUDED."sourceText",
        "dimensions" = EXCLUDED."dimensions",
        "embedding" = EXCLUDED."embedding",
        "updatedAt" = CURRENT_TIMESTAMP
    `,
  );
}

async function continueLeadSemanticBatchFlow(campaignId: string, items: LeadSemanticData[]) {
  const embeddedLeads = await countEmbeddedLeads(campaignId);

  await updateCampaignProgress(
    campaignId,
    "CLASSIFYING",
    `Embeddings prepared for ${embeddedLeads} total lead${embeddedLeads === 1 ? "" : "s"}. Moving ${items.length} lead${items.length === 1 ? "" : "s"} into semantic filtering.`,
    {
      embeddedLeads,
    },
  );

  await enqueueLeadSemanticMatchBatch(items);
}

function dedupeLeadEmbeddingItems(items: LeadEmbeddingBatchItem[]) {
  const seenLeadIds = new Set<string>();
  const dedupedItems: LeadEmbeddingBatchItem[] = [];

  for (const item of items) {
    if (seenLeadIds.has(item.leadId)) {
      continue;
    }

    seenLeadIds.add(item.leadId);
    dedupedItems.push(item);
  }

  return dedupedItems;
}

function chunkEmbeddingInputs(records: EmbeddingInputRecord[]) {
  const chunks: EmbeddingInputRecord[][] = [];
  let currentChunk: EmbeddingInputRecord[] = [];
  let currentChars = 0;

  for (const record of records) {
    const nextChars = currentChars + record.sourceText.length;
    const shouldStartNextChunk =
      currentChunk.length >= workerEmbeddingBatchSize ||
      (currentChunk.length > 0 && nextChars > workerEmbeddingBatchMaxChars);

    if (shouldStartNextChunk) {
      chunks.push(currentChunk);
      currentChunk = [];
      currentChars = 0;
    }

    currentChunk.push(record);
    currentChars += record.sourceText.length;
  }

  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }

  return chunks;
}

function buildEmbeddingText(input: {
  title: string | null;
  body: string | null;
  description: string | null;
}) {
  const title = normalizeText(input.title);
  const body = normalizeText(input.body);
  const description = normalizeText(input.description);

  let primaryContent = "";

  if (body && !description) {
    primaryContent = body;
  } else if (description && !body) {
    primaryContent = description;
  } else if (body && description) {
    primaryContent = body.length >= description.length ? body : description;
  }

  return [title ? `Title: ${title}` : "", primaryContent ? `Content: ${primaryContent}` : ""]
    .filter(Boolean)
    .join("\n")
    .trim();
}

function normalizeText(value: string | null | undefined) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

async function countEmbeddedLeads(campaignId: string) {
  return prisma.lead.count({
    where: {
      campaignId,
      sourceItem: {
        embedding: {
          isNot: null,
        },
      },
    },
  });
}

async function getCampaignUserId(campaignId: string) {
  const campaign = await prisma.campaign.findUnique({
    where: {
      id: campaignId,
    },
    select: {
      userId: true,
    },
  });

  return campaign?.userId ?? null;
}
