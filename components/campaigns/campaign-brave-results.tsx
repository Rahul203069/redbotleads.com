import Link from "next/link";
import { ExternalLink, Globe, ChevronDown } from "lucide-react";
import { safeDestination, type BraveTrial } from "@/lib/brave-trial";
import {
  campaignContentHref,
  type CampaignContentDateFilter,
} from "@/lib/campaign-content-navigation";
import type { DailyLeadDateSelection } from "@/lib/daily-leads-analytics";
import { formatDateTimeInTimeZone } from "@/lib/time-zone";

function duration(seconds: number | null) {
  if (seconds === null) return "?";
  if (seconds < 60) return seconds.toFixed(1) + "s";
  if (seconds < 3600)
    return Math.floor(seconds / 60) + "m " + Math.floor(seconds % 60) + "s";
  return (
    Math.floor(seconds / 3600) + "h " + Math.floor((seconds % 3600) / 60) + "m"
  );
}

export function CampaignBraveResults({
  trial,
  campaignId,
  dateSelection,
  dateFilter,
  timeZone,
  page,
  query,
}: {
  trial: BraveTrial | null;
  campaignId: string;
  dateSelection: DailyLeadDateSelection;
  dateFilter: CampaignContentDateFilter;
  timeZone: string;
  page: number;
  query?: string;
}) {
  if (!trial)
    return (
      <p
        role="status"
        className="rounded-2xl bg-[#181818] p-6 text-sm text-zinc-300"
      >
        Brave results are temporarily unavailable. Refresh to try again.
      </p>
    );
  const queries = new Map(
    trial.requests.map((r) => [String(r.queryId), r.query]),
  );
  const selected = query && queries.has(query) ? query : "";
  const requests = trial.requests
    .filter((r) => {
      const time = new Date(r.receivedAt);
      return (
        (!selected || String(r.queryId) === selected) &&
        (dateSelection.source === "all" ||
          dateSelection.ranges.some(
            ({ from, to }) => time >= from && time < to,
          ))
      );
    })
    .reverse();
  const runs = new Map(requests.map((r) => [r.runId, r]));
  const rows = trial.rows
    .filter((r) => runs.has(r.runId))
    .sort(
      (a, b) =>
        Date.parse(runs.get(b.runId)!.receivedAt) -
          Date.parse(runs.get(a.runId)!.receivedAt) || a.rank - b.rank,
    );
  const pages = Math.max(1, Math.ceil(rows.length / 20));
  const current = Math.min(Math.max(page, 1), pages);
  const href = (q: string, p = 1) =>
    campaignContentHref(campaignId, "brave", dateFilter, p).replace(
      "#campaign-results",
      (q ? "&braveQuery=" + encodeURIComponent(q) : "") + "#campaign-results",
    );
  const fmt = (date: string) => formatDateTimeInTimeZone(date, timeZone);
  const unique = new Set(rows.map((r) => r.canonical).filter(Boolean)).size;
  const missing = rows.filter((r) => !r.resolvedUrl).length;
  const cost = requests.every((r) => r.costUsd !== null)
    ? "$" + requests.reduce((s, r) => s + (r.costUsd ?? 0), 0).toFixed(4)
    : "?";
  return (
    <section
      aria-labelledby="brave-heading"
      className="min-w-0 space-y-5 rounded-[28px] bg-[#181818] p-4 text-sm text-zinc-400 sm:p-7"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Globe className="text-[#fa8f63]" size={28} aria-hidden />
          <div>
            <h2 id="brave-heading" className="text-xl font-bold text-white">
              Brave Search
            </h2>
            <p>Raw search results ? Filtered by collection date</p>
          </div>
        </div>
        <Link
          href={campaignContentHref(campaignId, "brave", { range: "all" })}
          className="font-semibold text-[#1ed760] hover:underline"
        >
          View full trial
        </Link>
      </div>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {[
          ["Observations", rows.length],
          ["Unique URLs", unique],
          ["Repeats in view", rows.length - missing - unique],
          ["Search cost", cost],
        ].map(([label, value]) => (
          <div
            key={label}
            className="rounded-2xl border border-white/[.07] bg-[#121212] p-4"
          >
            <div>{label}</div>
            <div className="mt-1 text-xl font-semibold tabular-nums text-white">
              {value}
            </div>
          </div>
        ))}
      </div>
      {missing > 0 && (
        <p>{missing} unresolved links excluded from URL counts.</p>
      )}
      <nav
        aria-label="Filter Brave results by query"
        className="flex flex-wrap gap-1.5"
      >
        {["", ...queries.keys()].map((q) => (
          <Link
            key={q}
            aria-current={selected === q ? "page" : undefined}
            title={queries.get(q)}
            href={href(q)}
            className={`rounded-full px-3 py-2 font-medium ${selected === q ? "bg-[#1ed760] text-black" : "bg-[#292929] text-zinc-200 hover:bg-[#383838]"}`}
          >
            {q ? "Q" + q : "All queries"}
          </Link>
        ))}
      </nav>
      {selected && (
        <p className="break-words text-white">{queries.get(selected)}</p>
      )}
      {requests.length > 0 && (
        <details className="group rounded-2xl border border-white/10 px-4 py-3">
          <summary className="flex cursor-pointer list-none items-center justify-between font-semibold text-white">
            Request history ({requests.length})
            <ChevronDown size={16} className="group-open:rotate-180" />
          </summary>
          <div className="mt-3 max-h-96 overflow-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead>
                <tr>
                  {[
                    "Query",
                    "Round",
                    "Started",
                    "Since previous",
                    "Same query gap",
                    "Duration",
                    "Results",
                    "New to trial",
                    "Seen before",
                    "Cost",
                  ].map((h) => (
                    <th key={h} className="whitespace-nowrap p-2">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {requests.map((r) => (
                  <tr
                    key={r.runId}
                    className="border-t border-white/10 text-zinc-200"
                  >
                    <td className="min-w-56 p-2">
                      <Link
                        href={href(String(r.queryId))}
                        className="hover:underline"
                      >
                        Q{r.queryId} ? {r.query}
                      </Link>
                    </td>
                    {[
                      r.round,
                      fmt(r.startedAt),
                      duration(r.secondsSincePreviousRequest),
                      duration(r.secondsSincePreviousSameQuery),
                      duration(r.durationSeconds),
                      r.results,
                      r.newToTrial,
                      r.previouslySeen,
                      r.costUsd == null ? "?" : "$" + r.costUsd.toFixed(5),
                    ].map((v, i) => (
                      <td key={i} className="whitespace-nowrap p-2">
                        {v}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
      {!rows.length && (
        <p className="rounded-2xl border border-dashed border-white/15 p-8 text-center">
          No observations for this selection. Try another query or view the full
          trial.
        </p>
      )}
      <div className="grid gap-3">
        {rows.slice((current - 1) * 20, current * 20).map((r) => {
          const run = runs.get(r.runId)!;
          const url = safeDestination(r.resolvedUrl, r.domain);
          const title = r.title || r.domain || "Untitled result";
          return (
            <article
              key={r.runId + "-" + r.resultIndex}
              className="min-w-0 space-y-3 rounded-2xl border border-white/[.07] bg-[#121212] p-4 [overflow-wrap:anywhere] sm:p-5"
            >
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-medium text-zinc-200">{r.domain}</span> ?
                Rank {r.rank} ? Round {run.round} ? Collected{" "}
                {fmt(run.receivedAt)}
                <span className="rounded-full bg-white/[.07] px-2.5 py-1">
                  {!url
                    ? "Unresolved"
                    : r.previouslySeen
                      ? "Seen before"
                      : "First seen"}
                </span>
                {(r.observationCount ?? 0) > 1 && (
                  <span>{r.observationCount} appearances in trial</span>
                )}
              </div>
              <h3 className="text-base font-semibold text-white">
                {url ? (
                  <a
                    className="hover:text-[#1ed760] hover:underline"
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {title}{" "}
                    <ExternalLink aria-hidden className="inline" size={15} />
                  </a>
                ) : (
                  title
                )}
              </h3>
              {r.snippet && (
                <p className="whitespace-pre-wrap leading-relaxed text-zinc-300">
                  {r.snippet}
                </p>
              )}
              <div className="flex flex-wrap justify-between gap-2 text-xs">
                <Link
                  className="hover:text-white"
                  href={href(String(run.queryId))}
                >
                  Q{run.queryId} ?{" "}
                  {run.country === "all" ? "Global" : run.country.toUpperCase()}{" "}
                  ? {run.query}
                </Link>
                {r.publishedAt &&
                  Number.isFinite(Date.parse(r.publishedAt)) && (
                    <span>Published {fmt(r.publishedAt)}</span>
                  )}
              </div>
            </article>
          );
        })}
      </div>
      {pages > 1 && (
        <nav
          aria-label="Brave results pages"
          className="flex justify-between text-white"
        >
          {current > 1 ? (
            <Link href={href(selected, current - 1)}>Previous</Link>
          ) : (
            <span />
          )}
          <span>
            Page {current} of {pages}
          </span>
          {current < pages ? (
            <Link href={href(selected, current + 1)}>Next</Link>
          ) : (
            <span />
          )}
        </nav>
      )}
    </section>
  );
}
