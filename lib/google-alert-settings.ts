import { z } from "zod";
const id = z.string().trim().min(1).max(128);
const label = (limit: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(limit)
    .refine((s) => !/\/alerts\/feeds\//i.test(s));
const fields = {
  category: label(200),
  query: label(5000),
  minutes: z.number().int().min(1).max(1440),
};
export const changeSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("source"), enabled: z.boolean() }),
  z.strictObject({ action: z.literal("edit"), id, ...fields }),
  z.strictObject({ action: z.literal("toggle"), id, active: z.boolean() }),
  z.strictObject({ action: z.literal("remove"), id }),
]);
export type GoogleChange = z.infer<typeof changeSchema>;
export const publicFeedFields = {
  id: true,
  category: true,
  query: true,
  minutes: true,
  active: true,
  lastAttempt: true,
  lastSuccess: true,
  baselineAt: true,
  nextPoll: true,
  failures: true,
  lastError: true,
} as const;
export function feedStatus(
  f: {
    active: boolean;
    failures: number;
    baselineAt: Date | null;
    nextPoll: Date;
  },
  enabled: boolean,
  now = Date.now(),
) {
  if (!enabled || !f.active) return "Paused";
  if (f.failures) return "Error";
  if (f.nextPoll.getTime() < now - 5 * 60000) return "Overdue";
  return f.baselineAt ? "Healthy" : "Awaiting first poll";
}
