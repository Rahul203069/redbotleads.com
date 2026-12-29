"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Bell, RefreshCw, X } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
  DialogClose,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  googleSettings,
  changeGoogleSettings,
  type GoogleSettings,
} from "@/actions/admin-google-alerts";
import type { GoogleChange } from "@/lib/google-alert-settings";

type Feed = GoogleSettings["feeds"][number];
const secondary =
  "rounded-full border border-white/15 bg-white/[0.04] px-3 py-2 text-xs font-semibold text-zinc-100 hover:bg-white/10 disabled:opacity-50";
const primary =
  "rounded-full bg-[#1ed760] px-4 py-2 text-xs font-bold text-black hover:bg-green-400";
const field =
  "mt-1 block w-full rounded-xl border border-white/15 bg-zinc-950 p-3 text-sm text-white";
function date(d: Date | null) {
  return d
    ? d.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "Never";
}
export function GoogleAlertsDialog({
  campaignId,
  enabled,
}: {
  campaignId: string;
  enabled: boolean;
}) {
  const [data, setData] = useState<GoogleSettings | null>(null);
  const [draft, setDraft] = useState<Feed | null>(null);
  const [error, setError] = useState("");
  const [pending, run] = useTransition();
  const router = useRouter();
  function load(change?: GoogleChange) {
    setError("");
    run(async () => {
      try {
        if (change) {
          const reason = await changeGoogleSettings(campaignId, change);
          if (reason) {
            setError(reason);
            return;
          }
          setDraft(null);
          router.refresh();
        }
        const next = await googleSettings(campaignId);
        setData(next);
        if (!next) setError("These settings require administrator access.");
      } catch {
        setError(
          "Could not refresh settings. Check your connection and refresh before retrying.",
        );
      }
    });
  }
  const feeds = data?.feeds ?? [];
  const running = data?.enabled && data.campaignActive;
  return (
    <Dialog
      onOpenChange={(open) => {
        setDraft(null);
        setError("");
        if (open) {
          setData(null);
          load();
        }
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="secondary"
          className="h-11 rounded-full bg-[#1f1f1f] px-5 text-[11px] font-bold uppercase tracking-wider text-white"
        >
          <Bell size={15} />
          Google Alerts
          <span className={enabled ? "text-green-400" : "text-zinc-400"}>
            {enabled ? "On" : "Off"}
          </span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-4xl p-5 text-zinc-100 sm:p-7">
        <div className="flex items-start justify-between gap-3">
          <div>
            <DialogTitle>Google Alerts</DialogTitle>
            <DialogDescription className="mt-1">
              Manage feed polling and see results from the last 24 hours.
            </DialogDescription>
          </div>
          <DialogClose aria-label="Close settings" className={secondary}>
            <X size={16} />
          </DialogClose>
        </div>
        <fieldset
          disabled={pending}
          aria-busy={pending}
          className="mt-5 min-w-0 space-y-5 disabled:opacity-70"
        >
          {draft ? (
            <form
              className="space-y-4 rounded-2xl border border-white/10 bg-zinc-900 p-4 text-sm"
              onSubmit={(e) => {
                e.preventDefault();
                const values = new FormData(e.currentTarget);
                const meta = {
                  category: String(values.get("category")),
                  query: String(values.get("query")),
                  minutes: Number(values.get("minutes")),
                };
                load({ action: "edit", id: draft.id, ...meta });
              }}
            >
              <h3 className="text-lg font-semibold">Edit feed</h3>
              <div className="grid gap-3 sm:grid-cols-[1fr_10rem]">
                <label>
                  Category
                  <input
                    required
                    maxLength={200}
                    name="category"
                    className={field}
                    defaultValue={draft.category}
                  />
                </label>
                <label>
                  Interval in minutes
                  <input
                    required
                    name="minutes"
                    type="number"
                    min={1}
                    max={1440}
                    className={field}
                    defaultValue={draft.minutes}
                  />
                </label>
              </div>
              <label className="block">
                Search query
                <textarea
                  required
                  maxLength={5000}
                  name="query"
                  className={field}
                  defaultValue={draft.query}
                />
              </label>
              <p className="text-xs leading-5 text-zinc-400">
                The query describes the feed here. Change the actual search in
                Google Alerts. Use the worker importer for new feeds.
              </p>
              <div className="flex gap-2">
                <button className={primary}>Save changes</button>
                <button
                  type="button"
                  className={secondary}
                  onClick={() => {
                    setDraft(null);
                    setError("");
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                {data && (
                  <>
                    <button
                      className={data.enabled ? secondary : primary}
                      onClick={() =>
                        load({ action: "source", enabled: !data.enabled })
                      }
                    >
                      {data.enabled
                        ? "Pause Google Alerts"
                        : "Enable Google Alerts"}
                    </button>
                    <span className="text-xs text-zinc-400">
                      {!data.campaignActive
                        ? "Campaign paused"
                        : !data.enabled
                          ? "Source paused"
                          : feeds.filter((f) => f.active).length +
                            " of " +
                            feeds.length +
                            " feeds active"}
                    </span>
                  </>
                )}
                <button
                  aria-label="Refresh feed data"
                  className={secondary + " ml-auto"}
                  onClick={() => load()}
                >
                  <RefreshCw
                    size={14}
                    className={pending ? "animate-spin" : ""}
                  />
                </button>
              </div>
              {data && (
                <>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {[
                      ["Polls", feeds.reduce((n, f) => n + f.polls, 0)],
                      [
                        "Duplicates",
                        feeds.reduce((n, f) => n + f.duplicates, 0),
                      ],
                      [
                        "Qualified",
                        data.states.find((s) => s.state === "qualify")
                          ?._count ?? 0,
                      ],
                      ["AI cost", "$" + data.cost.toFixed(4)],
                    ].map(([label, n]) => (
                      <div key={label} className="rounded-2xl bg-white/5 p-4">
                        <div className="text-xs text-zinc-400">{label}</div>
                        <div className="mt-1 text-xl font-semibold tabular-nums">
                          {n}
                        </div>
                      </div>
                    ))}
                  </div>
                  <p className="text-xs text-zinc-400">
                    {data.calls} AI calls &middot;{" "}
                    {feeds.reduce((n, f) => n + f.entries, 0)} entries &middot;{" "}
                    {data.states.reduce((n, s) => n + s._count, 0)} unique
                    opportunities including historical entries
                  </p>
                  <div className="divide-y divide-white/10">
                    {!feeds.length && (
                      <p className="py-6 text-center text-sm text-zinc-400">
                        Import your first Google Alerts feed through the worker
                        to start collecting leads.
                      </p>
                    )}
                    {feeds.map((f) => (
                      <article key={f.id} className="space-y-2 py-4 text-sm">
                        <div className="flex flex-wrap items-center gap-2">
                          <strong className="min-w-0 break-words">
                            {f.category}
                          </strong>
                          <span
                            className={
                              f.status === "Healthy"
                                ? "text-green-400"
                                : f.status === "Paused"
                                  ? "text-zinc-400"
                                  : "text-amber-300"
                            }
                          >
                            {f.status}
                          </span>
                          <span className="text-xs text-zinc-400">
                            Every {f.minutes} min
                          </span>
                        </div>
                        <p className="break-words text-xs leading-5 text-zinc-300">
                          {f.query}
                        </p>
                        <p className="text-xs leading-5 text-zinc-400">
                          Last success {date(f.lastSuccess)} &middot; Next{" "}
                          {running && f.active ? date(f.nextPoll) : "Paused"}{" "}
                          &middot; {f.polls} polls &middot; {f.entries} entries
                          &middot; {f.duplicates} duplicates &middot; {f.calls}{" "}
                          AI calls &middot; ${f.cost.toFixed(4)}
                        </p>
                        {f.failures > 0 && (
                          <p className="text-xs text-amber-300">
                            {f.failures} consecutive failures &middot;{" "}
                            {f.lastError} &middot; Last attempt{" "}
                            {date(f.lastAttempt)}
                          </p>
                        )}
                        <div className="flex gap-2">
                          <button
                            className={secondary}
                            onClick={() => {
                              setError("");
                              setDraft(f);
                            }}
                          >
                            Edit
                          </button>
                          <button
                            className={secondary}
                            onClick={() =>
                              load({
                                action: "toggle",
                                id: f.id,
                                active: !f.active,
                              })
                            }
                          >
                            {f.active ? "Pause" : "Resume"}
                          </button>
                          <button
                            className={secondary + " text-red-300"}
                            onClick={() => {
                              if (
                                window.confirm(
                                  "Remove " +
                                    f.category +
                                    " and its poll history? Existing leads remain. This cannot be undone.",
                                )
                              )
                                load({ action: "remove", id: f.id });
                            }}
                          >
                            Remove
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                </>
              )}
            </>
          )}
        </fieldset>
        {error && (
          <p
            className="sticky bottom-0 mt-3 rounded-xl bg-red-950 p-3 text-sm text-red-200"
            role="alert"
          >
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
