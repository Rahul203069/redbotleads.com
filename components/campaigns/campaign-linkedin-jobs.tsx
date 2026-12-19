import Link from "next/link";
import { BriefcaseBusiness, ExternalLink } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { formatDateTimeInTimeZone } from "@/lib/time-zone";

const PAGE_SIZE = 25;

export async function CampaignLinkedinJobs({ campaignId, enabled, page, timeZone }: { campaignId: string; enabled: boolean; page: number; timeZone: string }) {
  const where = { campaignId, sourceItem: { platform: "LINKEDIN" as const, type: "JOB" as const } };
  const total = await prisma.sourceCandidate.count({ where });
  if (!enabled && total === 0) return null;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const current = Math.min(Math.max(1, page), pages);
  const jobs = await prisma.sourceCandidate.findMany({ where, orderBy: [{ sourceItem: { createdUtc: "desc" } }, { id: "desc" }],
    skip: (current - 1) * PAGE_SIZE, take: PAGE_SIZE,
    select: { id: true, sourceItem: { select: { title: true, companyName: true, author: true, body: true, url: true, createdUtc: true } } },
  });
  return <section id="linkedin-jobs" className="space-y-4 rounded-[28px] bg-[#181818] p-5 lg:p-7">
    <div className="flex items-center justify-between gap-4">
      <div className="flex items-center gap-3"><BriefcaseBusiness className="h-5 w-5 text-[#7aaeea]" /><h2 className="text-xl font-bold text-white">LinkedIn jobs</h2></div>
      <span className="text-sm text-[#a3a3a3]">{total.toLocaleString()} listings</span>
    </div>
    {jobs.length ? <div className="divide-y divide-[#303030]">{jobs.map(({ id, sourceItem: job }) => <article key={id} className="space-y-2 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><h3 className="font-semibold text-white">{job.title ?? "Job listing"}</h3><p className="mt-1 text-sm text-[#a3a3a3]">{job.companyName ?? job.author ?? "Company unavailable"} · {formatDateTimeInTimeZone(job.createdUtc, timeZone)}</p></div>
        {job.url?.startsWith("https://www.linkedin.com/") ? <a href={job.url} target="_blank" rel="noreferrer" className="flex shrink-0 items-center gap-1.5 text-xs font-semibold text-[#8cbeff] hover:underline">View job <ExternalLink className="h-3.5 w-3.5" /></a> : null}</div>
      {job.body ? <details className="text-sm text-[#bdbdbd]"><summary className="cursor-pointer font-medium">Job description</summary><p className="mt-2 whitespace-pre-wrap leading-6">{job.body}</p></details> : null}
    </article>)}</div> : <p className="rounded-xl border border-dashed border-[#444] p-5 text-sm text-[#a3a3a3]">No job listings collected yet.</p>}
    {pages > 1 ? <nav aria-label="LinkedIn jobs pagination" className="flex items-center justify-between text-sm text-[#a3a3a3]">
      {current > 1 ? <Link href={`?jobsPage=${current - 1}#linkedin-jobs`} className="text-white hover:underline">Previous</Link> : <span />}
      <span>Page {current} of {pages}</span>
      {current < pages ? <Link href={`?jobsPage=${current + 1}#linkedin-jobs`} className="text-white hover:underline">Next</Link> : <span />}
    </nav> : null}
  </section>;
}
