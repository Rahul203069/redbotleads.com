import { createHash } from "node:crypto";

export const linkedinWorkerSlots = ["seoul", "tokyo"] as const;
export type LinkedinWorkerSlot = typeof linkedinWorkerSlots[number];
export function linkedinWorkerSlot(campaignId: string, seoulCampaignId = process.env.LINKEDIN_SEOUL_CAMPAIGN_ID): LinkedinWorkerSlot {
  if (campaignId && campaignId === seoulCampaignId?.trim()) return "seoul";
  return linkedinWorkerSlots[createHash("sha256").update(campaignId).digest()[0] % linkedinWorkerSlots.length];
}
export function linkedinWorkerQueue(slot: string | undefined) {
  if (slot !== "seoul" && slot !== "tokyo") throw new Error("LINKEDIN_WORKER_SLOT must be seoul or tokyo");
  return `linkedin-polling-${slot}`;
}
