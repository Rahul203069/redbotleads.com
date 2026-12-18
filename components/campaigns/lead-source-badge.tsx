import Image from "next/image";

import type { SourcePlatform } from "@/lib/source-item";

export function LeadSourceBadge({ platform }: { platform: SourcePlatform }) {
  const isTwitter = platform === "X";
  const label = isTwitter ? "X (Twitter)" : "Reddit";

  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-white/[0.08] bg-[#121212] px-2.5 py-1 text-[11px] font-semibold text-[#fdfdfd]">
      <Image
        alt=""
        className="h-4 w-4 shrink-0 object-contain"
        height={16}
        src={isTwitter ? "/x-logo-white.svg" : "/reddit-mark.png"}
        unoptimized
        width={16}
      />
      {label}
    </span>
  );
}
