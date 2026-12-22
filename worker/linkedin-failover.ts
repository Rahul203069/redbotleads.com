export type FailureKind = "blocked" | "transient" | "ordinary";

export function linkedinFailureKind(error: unknown): FailureKind {
  if (error instanceof AggregateError) {
    const kinds = [...error.errors].map(linkedinFailureKind);
    if (kinds.includes("blocked")) return "blocked";
    return kinds.length > 0 && kinds.every(kind => kind === "transient") ? "transient" : "ordinary";
  }
  if (!error || typeof error !== "object") return "ordinary";
  const value = error as { status?: number; creditLimit?: boolean; code?: string; name?: string; cause?: unknown };
  if (value.creditLimit || [401, 402, 403, 429].includes(value.status ?? 0)) return "blocked";
  if ((value.status ?? 0) >= 500 && (value.status ?? 0) < 600) return "transient";
  if (value.name === "TimeoutError" || /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|P1001|P1002|P1017)$/.test(value.code ?? "")) return "transient";
  return value.cause ? linkedinFailureKind(value.cause) : "ordinary";
}

// A remote Actor can outlive a broken poller connection. Actors have a ten-minute
// timeout; leave twenty minutes from the last execution before changing accounts.
export const LINKEDIN_ACCOUNT_DRAIN_MS = 20 * 60_000;
export function accountSwitchDelay(previousSlot: string | undefined, slot: string, startedAt: number | undefined, now: number) {
  return previousSlot && previousSlot !== slot ? Math.max(0, (startedAt ?? now) + LINKEDIN_ACCOUNT_DRAIN_MS - now) : 0;
}
