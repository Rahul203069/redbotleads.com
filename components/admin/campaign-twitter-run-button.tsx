"use client";

import Image from "next/image";
import { LoaderCircle } from "lucide-react";
import { useTransition } from "react";

import { runAdminTwitterScraping } from "@/actions/admin-twitter-polling";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";

export function CampaignTwitterRunButton({
  campaignId,
  configured,
  queriesReady,
  isActive,
}: {
  campaignId: string;
  configured: boolean;
  queriesReady: boolean;
  isActive: boolean;
}) {
  const { toast } = useToast();
  const [pending, startTransition] = useTransition();
  const disabledReason = !configured
    ? "Enable Twitter scraping and add queries first."
    : !isActive
      ? "Resume the campaign to scrape Twitter."
      : !queriesReady
        ? "Shorten or split queries longer than 440 characters before scraping."
      : undefined;

  function run() {
    if (disabledReason) {
      toast({ title: "X scraping is not ready", description: disabledReason, variant: "destructive" });
      return;
    }
    startTransition(async () => {
      try {
        const result = await runAdminTwitterScraping(campaignId);
        if (result.status === "error") {
          toast({ title: "Could not start X scraping", description: result.message, variant: "destructive" });
          return;
        }
        toast({
          title: result.status === "queued" ? "X scrape queued" : "X scrape already queued",
          description: result.status === "queued"
            ? "The Twitter worker will scrape this campaign now. Its hourly schedule stays in place."
            : "This campaign already has a Twitter scrape queued or running.",
        });
      } catch {
        toast({ title: "Could not start X scraping", description: "Try again in a moment.", variant: "destructive" });
      }
    });
  }

  return (
    <Button
      className="h-11 rounded-full border-none bg-[#12331f] px-5 text-[11px] font-bold uppercase tracking-[0.16em] text-[#73f5a0] shadow-[rgb(30,215,96)_0px_0px_0px_1px_inset] hover:bg-[#184429] disabled:opacity-50"
      disabled={pending}
      onClick={run}
      title={disabledReason}
      type="button"
    >
      {pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Image alt="" height={14} src="/x-logo-white.svg" width={14} />}
      {pending ? "Queueing..." : "Scrape X now"}
    </Button>
  );
}
