import { buildCampaignLeadCountsQuery } from "@/lib/campaign-dashboard-queries";
import { prisma } from "@/lib/prisma";

export const EMPTY_CAMPAIGN_LEAD_COUNTS = {
  classifiedLeads: 0,
  visibleLeads: 0,
  strongLeads: 0,
  newStrongLeads: 0,
};

type CampaignLeadCounts = typeof EMPTY_CAMPAIGN_LEAD_COUNTS & { campaignId: string };

export async function getCampaignLeadCountsById(campaignIds: string[], recentSince?: Date) {
  if (campaignIds.length === 0) return new Map<string, CampaignLeadCounts>();

  const rows = await prisma.$queryRaw<CampaignLeadCounts[]>(buildCampaignLeadCountsQuery(campaignIds, recentSince));
  return new Map(rows.map((row) => [row.campaignId, row]));
}
