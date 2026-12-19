"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveAdminLinkedinPolling } from "@/actions/admin-linkedin-polling";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/use-toast";

export function CampaignLinkedinPollingDialog({ campaignId, postsEnabled, jobsEnabled, postQueries, jobQueries }: {
  campaignId: string; postsEnabled: boolean; jobsEnabled: boolean; postQueries: unknown; jobQueries: unknown;
}) {
  const [open, setOpen] = useState(false);
  const [enabledPosts, setEnabledPosts] = useState(postsEnabled);
  const [enabledJobs, setEnabledJobs] = useState(jobsEnabled);
  const [draft, setDraft] = useState("");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const router = useRouter();
  const { toast } = useToast();
  return <Dialog open={open} onOpenChange={(next) => {
    if (pending) return;
    if (next) {
      setDraft(JSON.stringify({ linkedin_post_queries: postQueries, linkedin_job_queries: jobQueries }, null, 2));
      setEnabledPosts(postsEnabled); setEnabledJobs(jobsEnabled); setError("");
    }
    setOpen(next);
  }}>
    <DialogTrigger asChild><Button variant="secondary" className="h-11 rounded-full border-none bg-[#1f1f1f] px-5 text-[11px] font-bold uppercase tracking-[0.16em] text-white hover:bg-[#292929]">
      <span aria-hidden="true" className="grid h-4 w-4 place-items-center rounded-sm bg-[#0a66c2] text-[11px] font-bold lowercase text-white">in</span>
      LinkedIn settings
    </Button></DialogTrigger>
    <DialogContent className="max-w-2xl">
      <form className="space-y-5 p-6" onSubmit={(event) => {
        event.preventDefault(); setError("");
        startTransition(async () => {
          const result = await saveAdminLinkedinPolling(campaignId, draft, enabledPosts, enabledJobs);
          if (!result.ok) { setError(result.message); return; }
          toast({ title: "LinkedIn settings saved" }); setOpen(false); router.refresh();
        });
      }}>
        <DialogHeader><DialogTitle>LinkedIn scraping</DialogTitle><DialogDescription>Configure post and job searches independently. Jobs require a location.</DialogDescription></DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex items-center gap-3 rounded-xl border border-[#303030] p-3 text-sm text-white"><input type="checkbox" checked={enabledPosts} onChange={(e) => setEnabledPosts(e.target.checked)} disabled={pending} className="accent-[#1ed760]" /> Enable post scraping</label>
          <label className="flex items-center gap-3 rounded-xl border border-[#303030] p-3 text-sm text-white"><input type="checkbox" checked={enabledJobs} onChange={(e) => setEnabledJobs(e.target.checked)} disabled={pending} className="accent-[#1ed760]" /> Enable job scraping</label>
        </div>
        <label className="block text-sm text-[#d4d4d4]" htmlFor="linkedin-queries">Queries (JSON)</label>
        <Textarea id="linkedin-queries" value={draft} onChange={(e) => setDraft(e.target.value)} disabled={pending} className="h-[290px] resize-y font-mono text-xs" />
        <p className="text-xs text-[#a3a3a3]">Jobs use objects containing query and location. Post searches cost $0.002 per returned post and $0.001 for an empty query.</p>
        {error ? <p role="alert" className="text-sm text-red-400">{error}</p> : null}
        <DialogFooter><Button type="submit" disabled={pending} className="rounded-full bg-[#1ed760] text-black hover:bg-[#3be477]">{pending ? "Saving…" : "Save settings"}</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
