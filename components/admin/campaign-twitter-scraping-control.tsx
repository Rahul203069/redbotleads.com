"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { LoaderCircle } from "lucide-react";
import { useId, useState, useTransition } from "react";

import { enableAdminTwitterScraping } from "@/actions/admin-twitter-polling";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";
import { parseTwitterQueryInput, TWITTER_QUERY_INPUT_MAX_BYTES } from "@/lib/twitter-query-input";

type CampaignTwitterScrapingControlProps = {
  campaignId: string;
  campaignName: string;
  initialEnabled: boolean;
  isActive: boolean;
  presentation?: "compact" | "page";
};

function XLogo() {
  return <Image alt="" className="h-3.5 w-3.5 shrink-0" height={14} src="/x-logo-white.svg" width={14} />;
}

export function CampaignTwitterScrapingControl({
  campaignId,
  campaignName,
  initialEnabled,
  isActive,
  presentation = "compact",
}: CampaignTwitterScrapingControlProps) {
  const router = useRouter();
  const { toast } = useToast();
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const [enabledHere, setEnabledHere] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [isImporting, setIsImporting] = useState(false);
  const [isPending, startTransition] = useTransition();
  const busy = isPending || isImporting;
  const buttonSize = presentation === "page"
    ? "h-11 px-5 text-[11px] tracking-[0.16em]"
    : "h-11 px-3 text-[10px] tracking-[0.12em]";

  function close() {
    setOpen(false);
    setError("");
    setDraft("");
  }

  function submit(queryText?: string) {
    setError("");
    const formData = new FormData();
    formData.set("campaignId", campaignId);
    if (queryText !== undefined) {
      const parsed = parseTwitterQueryInput(queryText);
      if (!parsed.ok) {
        setError(parsed.message);
        return;
      }
      formData.set("queries", parsed.queries.join("\n"));
    }

    startTransition(async () => {
      try {
        const result = await enableAdminTwitterScraping(formData);
        if (result.status === "needs_queries") {
          setOpen(true);
          return;
        }
        if (result.status === "error") {
          if (queryText !== undefined) setError(result.message);
          else toast({ title: "Could not enable Twitter scraping", description: result.message, variant: "destructive" });
          return;
        }
        setEnabledHere(true);
        close();
        toast({
          title: "Twitter scraping enabled",
          description: result.isActive ? "It starts on the next scheduled poll." : "It starts after the campaign is resumed.",
        });
        router.refresh();
      } catch {
        const message = "Could not save your changes. Try again.";
        if (queryText !== undefined) setError(message);
        else toast({ title: "Could not enable Twitter scraping", description: message, variant: "destructive" });
      }
    });
  }

  async function importFile(file: File) {
    setError("");
    const extension = file.name.split(".").at(-1)?.toLowerCase();
    if (file.size > TWITTER_QUERY_INPUT_MAX_BYTES || (extension !== "txt" && extension !== "json")) {
      setError("Choose a .txt or .json file no larger than 64 KB.");
      return;
    }
    setIsImporting(true);
    try {
      const parsed = parseTwitterQueryInput(await file.text(), extension === "json" ? "json" : "text");
      if (!parsed.ok) {
        setError(parsed.message);
        return;
      }
      setDraft((current) => [current.trim(), ...parsed.queries].filter(Boolean).join("\n"));
    } catch {
      setError("Could not read this file. Paste the queries or try another file.");
    } finally {
      setIsImporting(false);
    }
  }

  if (initialEnabled || enabledHere) {
    return (
      <span className={`inline-flex items-center justify-center gap-2 rounded-full bg-[#12331f] font-bold uppercase text-[#73f5a0] ${buttonSize}`}>
        <XLogo />
        {isActive ? "Twitter enabled" : "Twitter enabled · campaign paused"}
      </span>
    );
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) close(); }}>
      <DialogTrigger asChild>
        <Button
          className={`rounded-full border-none bg-[#12331f] font-bold uppercase text-[#73f5a0] shadow-[rgb(30,215,96)_0px_0px_0px_1px_inset] hover:bg-[#184429] ${buttonSize}`}
          disabled={busy}
          onClick={() => submit()}
          type="button"
        >
          {isPending ? <LoaderCircle aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <XLogo />}
          {isPending ? "Enabling..." : "Enable Twitter scraping"}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg">
        <form onSubmit={(event) => { event.preventDefault(); if (!busy) submit(draft); }}>
          <div className="space-y-5 p-6">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-3"><XLogo /> Add Twitter queries</DialogTitle>
              <DialogDescription>
                Add one Boolean search query per line for {campaignName}, or import a .txt or .json file.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <label className="text-sm font-semibold text-white" htmlFor={fieldId}>Search queries</label>
              <Textarea
                aria-describedby={error ? `${fieldId}-error` : undefined}
                aria-invalid={Boolean(error)}
                disabled={busy}
                id={fieldId}
                onChange={(event) => { setDraft(event.target.value); setError(""); }}
                placeholder={'("looking for" OR "recommend") ("SEO agency" OR "SEO expert")'}
                rows={5}
                value={draft}
              />
            </div>
            <div className="space-y-2">
              <label className="text-sm font-semibold text-white" htmlFor={`${fieldId}-file`}>Import query file</label>
              <input
                accept=".txt,.json,text/plain,application/json"
                className="block w-full rounded-xl text-sm text-[#a1a1aa] file:mr-3 file:cursor-pointer file:rounded-full file:border-0 file:bg-[#252525] file:px-4 file:py-2 file:text-sm file:font-semibold file:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1ed760]/70"
                disabled={busy}
                id={`${fieldId}-file`}
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (file) void importFile(file);
                }}
                type="file"
              />
            </div>
            {error ? <p className="text-sm text-[#f7b4bc]" id={`${fieldId}-error`} role="alert">{error}</p> : null}
          </div>
          <DialogFooter className="border-t border-[#27272a] p-4">
            <Button className="h-11 rounded-full px-5" disabled={busy} onClick={close} type="button" variant="secondary">Cancel</Button>
            <Button className="h-11 rounded-full bg-[#1ed760] px-5 font-semibold text-[#121212] hover:bg-[#3be477]" disabled={busy} type="submit">
              {busy ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
              {isPending ? "Saving..." : "Save and enable"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
