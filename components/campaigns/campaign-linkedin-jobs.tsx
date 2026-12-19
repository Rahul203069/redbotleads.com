import Link from "next/link";
import Image from "next/image";
import { BriefcaseBusiness, ChevronDown, ExternalLink } from "lucide-react";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { campaignContentHref, type CampaignContentDateFilter } from "@/lib/campaign-content-navigation";
import type { DailyLeadDateSelection } from "@/lib/daily-leads-analytics";
import { formatDateTimeInTimeZone } from "@/lib/time-zone";

const PAGE_SIZE = 25;

export async function CampaignLinkedinJobs({ campaignId, enabled, page, timeZone, dateSelection, dateFilter, dateLabel }: {
  campaignId: string; enabled: boolean; page: number; timeZone: string;
  dateSelection: DailyLeadDateSelection; dateFilter: CampaignContentDateFilter; dateLabel: string;
}) {
  const where: Prisma.SourceCandidateWhereInput = {
    campaignId,
    sourceItem: {
      platform: "LINKEDIN",
      type: "JOB",
      ...(dateSelection.source === "all" ? {} : {
        OR: dateSelection.ranges.map(({ from, to }) => ({ createdUtc: { gte: from, lt: to } })),
      }),
    },
  };
  const total = await prisma.sourceCandidate.count({ where });
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const current = Math.min(Math.max(1, page), pages);
  const jobs = total > 0 ? await prisma.sourceCandidate.findMany({ where, orderBy: [{ sourceItem: { createdUtc: "desc" } }, { id: "desc" }],
    skip: (current - 1) * PAGE_SIZE, take: PAGE_SIZE,
    select: { id: true, sourceItem: { select: { title: true, companyName: true, author: true, body: true, url: true, createdUtc: true } } },
  }) : [];

  return (
    <section aria-labelledby="linkedin-jobs-heading" className="space-y-5 rounded-[28px] bg-[#181818] p-5 shadow-[rgba(0,0,0,0.35)_0px_8px_24px] lg:p-7">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Image alt="" src="/linkedin-mark.svg" width={30} height={30} unoptimized />
          <div><h2 className="text-xl font-bold text-white" id="linkedin-jobs-heading">LinkedIn jobs</h2><p className="mt-0.5 text-sm text-[#a3a3a3]">{dateLabel === "All time" ? "All posting dates" : `Posted ${dateLabel === "Today" || dateLabel === "Yesterday" ? dateLabel.toLowerCase() : dateLabel}`}</p></div>
        </div>
        <span className="rounded-full bg-[#242424] px-3.5 py-1.5 text-sm font-semibold tabular-nums text-white">{total.toLocaleString()} {total === 1 ? "listing" : "listings"}</span>
      </div>
      {jobs.length > 0 ? <div className="grid gap-3">{jobs.map(({ id, sourceItem: job }) => (
        <article key={id} className="space-y-3 rounded-2xl border border-white/[0.07] bg-[#121212] p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold text-[#a3a3a3]"><Image alt="" src="/linkedin-mark.svg" width={15} height={15} unoptimized /> LinkedIn job</p>
              <h3 className="text-base font-semibold leading-snug text-white">{job.title ?? "Job listing"}</h3>
              <p className="mt-1.5 text-sm font-medium text-[#c3c3c3]">{job.companyName ?? job.author ?? "Company unavailable"}</p>
              <p className="mt-1 text-xs text-[#999]">Posted {formatDateTimeInTimeZone(job.createdUtc, timeZone)}</p>
            </div>
            {job.url?.startsWith("https://www.linkedin.com/") ? <a href={job.url} target="_blank" rel="noreferrer" className="inline-flex min-h-9 shrink-0 items-center gap-2 rounded-full border border-[#424242] px-3.5 text-xs font-semibold text-white hover:bg-[#252525] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#1ed760]">View job <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" /></a> : null}
          </div>
          {job.body ? <details className="group border-t border-white/[0.06] pt-3 text-sm text-[#bdbdbd]"><summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium text-[#d4d4d4] [&::-webkit-details-marker]:hidden">Job description <ChevronDown aria-hidden="true" className="h-4 w-4 transition-transform group-open:rotate-180" /></summary><p className="mt-3 whitespace-pre-wrap break-words leading-6">{job.body}</p></details> : null}
        </article>
      ))}</div> : (
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-[#3b3b3b] bg-[#141414] px-5 py-11 text-center">
          <BriefcaseBusiness aria-hidden="true" className="h-8 w-8 text-[#8cbeff]" />
          <p className="font-semibold text-white">{dateLabel === "Today" ? "No jobs posted today yet" : "No jobs in this period"}</p>
          <p className="max-w-md text-sm leading-6 text-[#a3a3a3]">{enabled ? "New matching job listings will appear after the next hourly scrape." : "LinkedIn job scraping is currently disabled for this campaign."}</p>
        </div>
      )}
      {pages > 1 ? <nav aria-label="LinkedIn jobs pagination" className="flex items-center justify-between text-sm text-[#a3a3a3]">
        {current > 1 ? <Link href={campaignContentHref(campaignId, "jobs", dateFilter, current - 1)} className="rounded-full border border-[#424242] px-3.5 py-2 text-white hover:bg-[#252525]">Previous</Link> : <span />}
        <span>Page {current} of {pages}</span>
        {current < pages ? <Link href={campaignContentHref(campaignId, "jobs", dateFilter, current + 1)} className="rounded-full border border-[#424242] px-3.5 py-2 text-white hover:bg-[#252525]">Next</Link> : <span />}
      </nav> : null}
    </section>
  );
}
