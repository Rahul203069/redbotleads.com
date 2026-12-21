"use client";

import Image from "next/image";
import { LoaderCircle, Pause, Play } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { setAdminSourcePolling } from "@/actions/admin-source-polling";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";

const sources = [
  { id: "reddit", label: "Reddit RSS" },
  { id: "x", label: "X posts", logo: "/x-logo-white.svg" },
  { id: "linkedin-posts", label: "LinkedIn posts", logo: "/linkedin-mark.svg" },
  { id: "linkedin-jobs", label: "LinkedIn jobs", logo: "/linkedin-mark.svg" },
] as const;

export function CampaignSourcePolling({ campaignId, enabled }: {
  campaignId: string;
  enabled: Record<(typeof sources)[number]["id"], boolean>;
}) {
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const { toast } = useToast();

  return <div className="flex flex-wrap gap-2" aria-label="Scraping controls">
    {sources.map(source => {
      const active = enabled[source.id];
      return <Button key={source.id} variant="secondary" type="button" disabled={pending}
        className={`h-11 rounded-full border-none px-4 text-[11px] font-bold uppercase tracking-[0.12em] ${active ? "bg-[#2a1014] text-[#f3727f] hover:bg-[#3a151b]" : "bg-[#12331f] text-[#73f5a0] hover:bg-[#184429]"}`}
        onClick={() => startTransition(async () => {
          try {
            const result = await setAdminSourcePolling(campaignId, source.id, !active);
            toast({ title: result.ok ? source.label + (active ? " paused" : " enabled") : "Could not update scraping", description: result.message, variant: result.ok ? "default" : "destructive" });
            router.refresh();
          } catch {
            toast({ title: "Could not update scraping", variant: "destructive" });
          }
        })}>
        {pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : active ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
        {"logo" in source && <Image src={source.logo} alt="" height={14} width={14} />}
        {active ? "Stop" : "Start"} {source.label}
      </Button>;
    })}
  </div>;
}
