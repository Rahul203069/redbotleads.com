"use client";

import Image from "next/image";
import { LoaderCircle } from "lucide-react";
import { useTransition } from "react";
import { runLinkedinJobScraping } from "@/actions/admin-linkedin-polling";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/use-toast";

export function CampaignLinkedinJobRunButton({ campaignId, configured, isActive }: {
  campaignId: string;
  configured: boolean;
  isActive: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const { toast } = useToast();
  const disabledReason = !configured ? "Enable LinkedIn job scraping and add targets first."
    : !isActive ? "Resume the campaign to scrape jobs." : undefined;

  function run() {
    if (disabledReason) {
      toast({ title: "LinkedIn job scraping is unavailable", description: disabledReason, variant: "destructive" });
      return;
    }

    startTransition(async () => {
      try {
        const result = await runLinkedinJobScraping(campaignId);
        if (result.status === "error") {
          toast({ title: "Could not start job scraping", description: result.message, variant: "destructive" });
          return;
        }
        toast({
          title: result.status === "queued" ? "LinkedIn job scrape queued" : "Campaign scrape already queued",
          description: result.status === "queued"
            ? "The worker will scrape LinkedIn jobs early and restart their 24-hour interval."
            : "A scrape is already queued or running for this campaign. Try again after it finishes.",
        });
      } catch {
        toast({ title: "Could not start job scraping", description: "Try again in a moment.", variant: "destructive" });
      }
    });
  }

  return (
    <Button type="button" onClick={run} disabled={pending} title={disabledReason}
      className="h-10 rounded-full border-none bg-[#12331f] px-4 text-xs font-semibold text-[#73f5a0] shadow-[rgb(30,215,96)_0px_0px_0px_1px_inset] hover:bg-[#184429] disabled:opacity-50">
      {pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Image alt="" src="/linkedin-mark.svg" width={16} height={16} unoptimized />}
      {pending ? "Queueing..." : "Scrape jobs now"}
    </Button>
  );
}
