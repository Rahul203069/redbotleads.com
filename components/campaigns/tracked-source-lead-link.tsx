"use client";

import { sendCampaignClientActivity } from "@/components/campaigns/client-activity-tracker";
import { sourcePlatformName, type SourcePlatform } from "@/lib/source-item";

export function TrackedSourceLeadLink({
  campaignId,
  className,
  leadId,
  platform,
  trackActivity,
  url,
}: {
  campaignId: string;
  className: string;
  leadId: string | null;
  platform: SourcePlatform;
  trackActivity: boolean;
  url: string;
}) {
  return (
    <a
      className={className}
      href={url}
      onClick={() => {
        if (trackActivity && leadId && platform === "REDDIT") {
          sendCampaignClientActivity({
            campaignId,
            eventType: "REDDIT_LINK_CLICKED",
            leadId,
          });
        }
      }}
      rel="noreferrer"
      target="_blank"
    >
      View on {sourcePlatformName(platform)}
    </a>
  );
}
