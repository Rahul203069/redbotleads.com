"use client";

import { useRef, useState, useTransition } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { Plus, Trash2 } from "lucide-react";
import { saveLinkedinJobTargets } from "@/actions/admin-linkedin-polling";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/use-toast";

type Target = { query: string; location: string };
type TargetRow = Target & { id: number };

export function CampaignLinkedinJobTargetsDialog({ campaignId, enabled, targets }: {
  campaignId: string;
  enabled: boolean;
  targets: Target[];
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(enabled);
  const [rows, setRows] = useState<TargetRow[]>([]);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const nextRowId = useRef(0);
  const router = useRouter();
  const { toast } = useToast();

  function updateRow(id: number, field: keyof Target, value: string) {
    setRows((current) => current.map((row) => row.id === id ? { ...row, [field]: value } : row));
  }

  return (
    <Dialog open={open} onOpenChange={(next) => {
      if (pending) return;
      if (next) {
        setRows((targets.length ? targets : [{ query: "", location: "" }]).map((target) => ({ ...target, id: nextRowId.current++ })));
        setActive(enabled || targets.length === 0);
        setError("");
      }
      setOpen(next);
    }}>
      <DialogTrigger asChild>
        <Button variant="secondary" className="h-10 rounded-full border border-white/[0.09] bg-[#1f1f1f] px-4 text-xs font-semibold text-white hover:bg-[#292929]">
          <Image alt="" src="/linkedin-mark.svg" width={17} height={17} unoptimized />
          {targets.length ? "Edit job targets" : "Add job targets"}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
        <form className="space-y-5 p-6" onSubmit={(event) => {
          event.preventDefault();
          setError("");
          const entries = rows.map(({ query, location }) => ({ query: query.trim(), location: location.trim() }));
          startTransition(async () => {
            const result = await saveLinkedinJobTargets(campaignId, entries, active);
            if (!result.ok) { setError(result.message); return; }
            toast({ title: "LinkedIn job targets saved", description: active ? "Job searches run once every 24 hours." : "Job scraping is paused." });
            setOpen(false);
            router.refresh();
          });
        }}>
          <DialogHeader>
            <DialogTitle>LinkedIn job targets</DialogTitle>
            <DialogDescription>Add the job titles and locations you want to monitor. Each target is searched once every 24 hours.</DialogDescription>
          </DialogHeader>
          <label className="flex items-center gap-3 rounded-xl border border-[#303030] p-3 text-sm text-white">
            <input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} disabled={pending} className="accent-[#1ed760]" />
            Enable LinkedIn job scraping
          </label>
          <div className="space-y-3">
            {rows.map((row) => (
              <div key={row.id} className="grid grid-cols-[1fr_auto] items-end gap-2 rounded-xl border border-white/[0.08] bg-[#151515] p-3 sm:grid-cols-[1fr_1fr_auto]">
                <label className="col-span-2 space-y-1.5 text-xs font-medium text-[#c4c4c4] sm:col-span-1">
                  Job title
                  <Input value={row.query} onChange={(event) => updateRow(row.id, "query", event.target.value)} placeholder="e.g. Freight coordinator" maxLength={500} required disabled={pending} />
                </label>
                <label className="space-y-1.5 text-xs font-medium text-[#c4c4c4]">
                  Location
                  <Input value={row.location} onChange={(event) => updateRow(row.id, "location", event.target.value)} placeholder="e.g. United Kingdom" required disabled={pending} />
                </label>
                <Button type="button" variant="ghost" size="sm" className="h-10 w-10 p-0" aria-label={`Remove target ${row.query || "row"}`} disabled={pending} onClick={() => setRows((current) => current.filter((entry) => entry.id !== row.id))}>
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
            ))}
            <Button type="button" variant="secondary" className="rounded-full border border-white/10" disabled={pending} onClick={() => {
              const id = nextRowId.current++;
              setRows((current) => [...current, { id, query: "", location: "" }]);
            }}>
              <Plus aria-hidden="true" className="h-4 w-4" /> Add target
            </Button>
          </div>
          {error ? <p role="alert" className="text-sm text-red-400">{error}</p> : null}
          <DialogFooter>
            <Button type="submit" disabled={pending} className="rounded-full bg-[#1ed760] text-black hover:bg-[#3be477]">{pending ? "Saving..." : "Save job targets"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
