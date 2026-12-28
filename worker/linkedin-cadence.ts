export type Pending = {
  owner: string;
  since: number;
  until: number;
  queries: string[];
  limit: number;
  runId?: string;
  attempts: number;
  started: number;
};
export type PollState = {
  cursor?: number;
  next?: number;
  minutes?: number;
  quiet?: number;
  failures?: number;
  attempted?: number;
  pending?: Pending;
};

export function cadence(
  state: PollState,
  baseline: number,
  count: number,
  complete: boolean,
  until: number,
): PollState {
  let minutes = Math.min(state.minutes ?? baseline, baseline);
  let quiet = complete && count < 20 ? (state.quiet ?? 0) + 1 : 0;
  if (count >= 40) minutes = Math.max(10, Math.floor(minutes / 10) * 5);
  if (quiet >= 3) {
    minutes = Math.min(baseline, minutes * 2);
    quiet = 0;
  }
  return {
    minutes,
    quiet,
    attempted: until,
    cursor: until,
    next: until + minutes * 60,
    failures: complete ? 0 : (state.failures ?? 0) + 1,
  };
}

export function windowStart(state: PollState, checkpoint: string | null, baseline: number, now: number) {
  const previous = state.cursor ?? (checkpoint ? Date.parse(checkpoint) / 1000 : now - baseline * 60);
  const start = Math.max(previous, now - baseline * 60 - 300);
  return { previous, since: start - 120 };
}
