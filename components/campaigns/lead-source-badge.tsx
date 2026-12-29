import {Bell} from "lucide-react";
import Image from "next/image";

import type { SourcePlatform } from "@/lib/source-item";

export function LeadSourceBadge({ platform }: { platform: SourcePlatform }) {
  if(platform==="GOOGLE_ALERTS") return <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-sky-300/20 bg-sky-300/10 px-2.5 py-1 text-[11px] font-semibold text-sky-200"><Bell size={14} aria-hidden/>Google Alerts</span>;
  const isTwitter = platform === "X";
  const isLinkedin = platform === "LINKEDIN";
  const label = isLinkedin ? "LinkedIn post" : isTwitter ? "X (Twitter)" : "Reddit";

  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-white/[0.08] bg-[#121212] px-2.5 py-1 text-[11px] font-semibold text-[#fdfdfd]">
      <Image
        alt=""
        className="h-4 w-4 shrink-0 object-contain"
        height={16}
        src={isLinkedin ? "/linkedin-mark.svg" : isTwitter ? "/x-logo-white.svg" : "/reddit-mark.png"}
        unoptimized
        width={16}
      />
      {label}
    </span>
  );
}
