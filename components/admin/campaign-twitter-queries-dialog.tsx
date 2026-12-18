"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { LoaderCircle } from "lucide-react";
import { useId, useState, useTransition } from "react";

import { updateAdminTwitterQueries } from "@/actions/admin-twitter-polling";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { parseTwitterQueryInput } from "@/lib/twitter-query-input";

type TwitterQuery = { query: string; last_scraped_at: string | null };

function formatQueries(queries: TwitterQuery[]) {
  return JSON.stringify({ twitter_queries: queries }, null, 2);
}

export function CampaignTwitterQueriesDialog({
  campaignId,
  campaignName,
  initialQueries,
}: {
  campaignId: string;
  campaignName: string;
  initialQueries: TwitterQuery[];
}) {
  const router = useRouter();
  const { toast } = useToast();
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const [savedQueries, setSavedQueries] = useState(initialQueries);
  const [draft, setDraft] = useState(() => formatQueries(initialQueries));
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();

  function changeOpen(next: boolean) {
    if (pending) return;
    setOpen(next);
    if (!next) {
      setDraft(formatQueries(savedQueries));
      setError("");
    }
  }

  function save() {
    const parsed = parseTwitterQueryInput(draft, "json");
    if (!parsed.ok) {
      setError(parsed.message);
      return;
    }
    setError("");
    const formData = new FormData();
    formData.set("campaignId", campaignId);
    formData.set("queries", draft);
    startTransition(async () => {
      try {
        const result = await updateAdminTwitterQueries(formData);
        if (result.status === "error") {
          setError(result.message);
          return;
        }
        setSavedQueries(result.queries);
        setDraft(formatQueries(result.queries));
        setOpen(false);
        toast({ title: "X queries saved", description: `${result.queries.length} quer${result.queries.length === 1 ? "y" : "ies"} ready for ${campaignName}.` });
        router.refresh();
      } catch {
        setError("Could not save Twitter queries. Try again.");
      }
    });
  }

  return (
    <Dialog onOpenChange={changeOpen} open={open}>
      <DialogTrigger asChild>
        <Button
          className="h-11 rounded-full border-none bg-[#1f1f1f] px-5 text-[11px] font-bold uppercase tracking-[0.16em] text-white shadow-[rgb(18,18,18)_0px_1px_0px,rgb(124,124,124)_0px_0px_0px_1px_inset] hover:bg-[#252525]"
          type="button"
          variant="secondary"
        >
          <Image alt="" height={14} src="/x-logo-white.svg" width={14} />
          View/Edit X queries
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <form onSubmit={(event) => { event.preventDefault(); if (!pending) save(); }}>
          <div className="space-y-5 p-6">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-3">
                <Image alt="" height={16} src="/x-logo-white.svg" width={16} />
                Twitter scraping queries
              </DialogTitle>
              <DialogDescription>
                View and edit the JSON search queries for {campaignName}. Each entry needs a query string. Scrape timestamps are shown for reference and kept by the server when you save.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <label className="text-sm font-semibold text-white" htmlFor={fieldId}>Queries JSON</label>
              <Textarea
                aria-describedby={error ? `${fieldId}-error` : `${fieldId}-help`}
                aria-invalid={Boolean(error)}
                className="min-h-72 resize-y font-mono text-xs leading-5"
                disabled={pending}
                id={fieldId}
                onChange={(event) => { setDraft(event.target.value); setError(""); }}
                spellCheck={false}
                value={draft}
              />
              <p className="text-xs text-[#a1a1aa]" id={`${fieldId}-help`}>
                Add or remove objects in twitter_queries. Each query can be up to 440 characters. New queries start with last_scraped_at: null. At least one query is required.
              </p>
              {error ? <p className="text-sm text-[#f7b4bc]" id={`${fieldId}-error`} role="alert">{error}</p> : null}
            </div>
          </div>
          <DialogFooter className="border-t border-[#27272a] p-4">
            <Button className="h-11 rounded-full px-5" disabled={pending} onClick={() => changeOpen(false)} type="button" variant="secondary">Cancel</Button>
            <Button className="h-11 rounded-full bg-[#1ed760] px-5 font-semibold text-[#121212] hover:bg-[#3be477]" disabled={pending} type="submit">
              {pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
              {pending ? "Saving..." : "Save queries"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
