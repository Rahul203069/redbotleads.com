import { createHash } from "node:crypto";

export const linkedinWorkerSlots = ["seoul", "tokyo"] as const;
export type LinkedinWorkerSlot = typeof linkedinWorkerSlots[number];
export function linkedinWorkerSlot(campaignId: string): LinkedinWorkerSlot {
  return linkedinWorkerSlots[createHash("sha256").update(campaignId).digest()[0] % linkedinWorkerSlots.length];
}
export function linkedinWorkerQueue(slot: string | undefined) {
  if (slot !== "seoul" && slot !== "tokyo") throw new Error("LINKEDIN_WORKER_SLOT must be seoul or tokyo");
  return `linkedin-polling-${slot}`;
}
