import { z } from "zod";

const checkpoint = z.iso.datetime({ offset: true }).nullable().default(null);
const postTerm = z.string().trim().min(1).max(500).refine(
  (query) => (query.replace(/"[^"\n]*"/g, "").match(/\b(?:AND|OR|NOT)\b/g) ?? []).length <= 5,
  "LinkedIn post searches support at most five Boolean operators.",
);

export const linkedinPostQueriesSchema = z.array(z.object({ query: postTerm, last_scraped_at: checkpoint }));
export const linkedinJobQueriesSchema = z.array(z.object({
  query: z.string().trim().min(1).max(500),
  location: z.string().trim().min(1),
  last_scraped_at: checkpoint,
  last_attempted_at: checkpoint.optional(),
}));
export type LinkedinPostQuery = z.infer<typeof linkedinPostQueriesSchema>[number];
export type LinkedinJobQuery = z.infer<typeof linkedinJobQueriesSchema>[number];
export type LinkedinQuery = LinkedinPostQuery | LinkedinJobQuery;

export function linkedinQueryKey(entry: LinkedinQuery) {
  return JSON.stringify([entry.query, "location" in entry ? entry.location : null]);
}

export const LINKEDIN_JOB_INTERVAL_SECONDS = 24 * 60 * 60;

export function isLinkedinJobQueryDue(entry: LinkedinJobQuery, until: number, override = false) {
  const previousAttempt = entry.last_attempted_at ?? entry.last_scraped_at;
  if (!previousAttempt) return true;
  const previousSeconds = Math.floor(Date.parse(previousAttempt) / 1000);
  return override ? previousSeconds < until : previousSeconds <= until - LINKEDIN_JOB_INTERVAL_SECONDS;
}
