import Image from "next/image";
import Link from "next/link";
import { Globe, MessageSquareText } from "lucide-react";
import {
  campaignContentHref,
  type CampaignContentDateFilter,
  type CampaignContentTab,
} from "@/lib/campaign-content-navigation";

export function CampaignContentTabs({
  campaignId,
  tab,
  dateFilter,
  brave,
}: {
  brave: boolean;
  campaignId: string;
  tab: CampaignContentTab;
  dateFilter: CampaignContentDateFilter;
}) {
  return (
    <nav
      aria-label="Campaign content"
      className="inline-flex flex-wrap w-full items-center gap-1 rounded-[20px] border border-white/[0.07] bg-[#121212] p-1.5 sm:w-fit"
    >
      {(brave
        ? (["posts", "jobs", "brave"] as const)
        : (["posts", "jobs"] as const)
      ).map((value) => (
        <Link
          aria-current={tab === value ? "page" : undefined}
          className={`inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-2xl whitespace-nowrap px-3 sm:px-5 text-sm font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1ed760] sm:flex-none ${tab === value ? "bg-[#292929] text-white shadow-sm" : "text-[#a3a3a3] hover:bg-[#202020] hover:text-white"}`}
          href={campaignContentHref(campaignId, value, dateFilter)}
          key={value}
          scroll={false}
        >
          {value === "brave" ? (
            <Globe aria-hidden="true" size={18} />
          ) : value === "jobs" ? (
            <Image
              alt=""
              src="/linkedin-mark.svg"
              width={18}
              height={18}
              unoptimized
            />
          ) : (
            <MessageSquareText
              aria-hidden="true"
              className="h-[18px] w-[18px]"
            />
          )}
          {value === "brave"
            ? "Brave Search"
            : value === "jobs"
              ? "LinkedIn jobs"
              : "Posts & leads"}
        </Link>
      ))}
    </nav>
  );
}
