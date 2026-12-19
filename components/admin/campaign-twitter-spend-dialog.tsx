"use client";

import Image from "next/image";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { addDaysToDateKey } from "@/lib/time-zone";

// Estimated result rates for the current Apify Free–Silver tier.
const SCRAPE_COST_PER_TWEET = { knowten: 0.0003, kaito: 0.00014, xquik: 0.00015 };

type DailyCount = { day: string; count: number };

export type TwitterSpendData = {
  tweets: (DailyCount & { provider: string | null })[];
  classifications: (DailyCount & { model: string })[];
  modelCosts: { model: string; averageCostUsd: number | null }[];
};

type Spend = {
  tweets: number;
  classified: number;
  unpriced: number;
  scraping: number;
  ai: number;
};

const emptySpend: Spend = { tweets: 0, classified: 0, unpriced: 0, scraping: 0, ai: 0 };

function formatSpend(value: number) {
  if (value > 0 && value < 0.0001) return "<$0.0001";
  return value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 });
}

function summarizeSpend(data: TwitterSpendData, today: string) {
  const modelCosts = new Map(data.modelCosts.map(({ model, averageCostUsd }) => [model, averageCostUsd]));
  const days: (Spend & { day: string })[] = [];

  for (let day = `${today.slice(0, 7)}-01`; day <= today; day = addDaysToDateKey(day, 1)) {
    const spend = { ...emptySpend, day };
    for (const entry of data.tweets.filter((entry) => entry.day === day)) {
      spend.tweets += entry.count;
      const provider = entry.provider === "knowten" || entry.provider === "kaito" ? entry.provider : "xquik";
      spend.scraping += entry.count * SCRAPE_COST_PER_TWEET[provider];
    }
    for (const classification of data.classifications.filter((entry) => entry.day === day)) {
      spend.classified += classification.count;
      const averageCost = modelCosts.get(classification.model);
      if (averageCost == null) spend.unpriced += classification.count;
      else spend.ai += classification.count * averageCost;
    }
    days.push(spend);
  }

  const month = days.reduce<Spend>((total, day) => ({
    tweets: total.tweets + day.tweets,
    classified: total.classified + day.classified,
    unpriced: total.unpriced + day.unpriced,
    scraping: total.scraping + day.scraping,
    ai: total.ai + day.ai,
  }), emptySpend);

  const todaySpend = days.at(-1) ?? emptySpend;
  return { days: days.reverse(), month, today: todaySpend };
}

function SpendCard({ label, spend }: { label: string; spend: Spend }) {
  return (
    <div className="rounded-2xl border border-[#27272a] bg-[#151515] p-4 sm:p-5">
      <p className="text-sm font-medium text-[#a1a1aa]">{label}</p>
      <p className="mt-2 text-3xl font-semibold tabular-nums tracking-tight text-[#7cf5a3]">
        {formatSpend(spend.scraping + spend.ai)}
      </p>
      <dl className="mt-4 space-y-2 text-sm">
        <div className="flex justify-between gap-3">
          <dt className="text-[#a1a1aa]">Scraping · {spend.tweets.toLocaleString("en-US")} tweets</dt>
          <dd className="font-medium tabular-nums">{formatSpend(spend.scraping)}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-[#a1a1aa]">AI · {spend.classified.toLocaleString("en-US")} classified</dt>
          <dd className="font-medium tabular-nums">{formatSpend(spend.ai)}</dd>
        </div>
      </dl>
      {spend.unpriced > 0 ? (
        <p className="mt-3 text-xs text-[#fbbf24]">{spend.unpriced.toLocaleString("en-US")} classifications have no recorded cost sample.</p>
      ) : null}
    </div>
  );
}

export function CampaignTwitterSpendDialog({
  campaignName,
  currentModel,
  data,
  today,
  timeZone,
}: {
  campaignName: string;
  currentModel: string;
  data: TwitterSpendData | null;
  today: string;
  timeZone: string;
}) {
  const summary = data ? summarizeSpend(data, today) : null;
  const classifiedModels = [...new Set(data?.classifications.map(({ model }) => model))];
  const monthLabel = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${today}T00:00:00Z`));

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button className="rounded-full border-none bg-[#1f1f1f] px-5 text-[11px] font-bold uppercase tracking-[0.16em] text-white shadow-[rgb(18,18,18)_0px_1px_0px,rgb(124,124,124)_0px_0px_0px_1px_inset] hover:bg-[#252525]" variant="secondary">
          <Image alt="" className="h-3.5 w-3.5 shrink-0" height={14} src="/x-logo-white.svg" width={14} />
          Twitter spend
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-3xl text-[#f8fafc]">
        <div className="space-y-5 p-5 sm:p-6">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-3">
              <Image alt="" className="h-5 w-5 shrink-0" height={20} src="/x-logo-white.svg" width={20} />
              Twitter spend
            </DialogTitle>
            <DialogDescription>{campaignName} · {monthLabel} · Estimated USD</DialogDescription>
          </DialogHeader>

          {summary ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <SpendCard label="Today" spend={summary.today} />
                <SpendCard label="Month to date" spend={summary.month} />
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="text-sm font-semibold">Daily spend</h3>
                  <span className="text-xs text-[#a1a1aa]">{timeZone}</span>
                </div>
                <div className="max-h-72 overflow-auto rounded-2xl border border-[#27272a]">
                  <table className="w-full whitespace-nowrap text-left text-xs tabular-nums sm:text-sm">
                    <thead className="sticky top-0 bg-[#181818] text-[#a1a1aa]">
                      <tr>
                        <th scope="col" className="p-3 font-medium">Date</th>
                        <th scope="col" className="p-3 text-right font-medium">Tweets</th>
                        <th scope="col" className="p-3 text-right font-medium">Classified</th>
                        <th scope="col" className="p-3 text-right font-medium">Scraping</th>
                        <th scope="col" className="p-3 text-right font-medium">AI</th>
                        <th scope="col" className="p-3 text-right font-medium">Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary.days.map((day) => (
                        <tr className="border-t border-[#27272a]" key={day.day}>
                          <th scope="row" className="p-3 font-medium">{day.day === today ? "Today" : day.day}</th>
                          <td className="p-3 text-right text-[#a1a1aa]">{day.tweets.toLocaleString("en-US")}</td>
                          <td className="p-3 text-right text-[#a1a1aa]">{day.classified.toLocaleString("en-US")}</td>
                          <td className="p-3 text-right">{formatSpend(day.scraping)}</td>
                          <td className="p-3 text-right">{formatSpend(day.ai)}{day.unpriced > 0 ? "*" : ""}</td>
                          <td className="p-3 text-right font-semibold">{formatSpend(day.scraping + day.ai)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {summary.month.unpriced > 0 ? <p className="text-xs text-[#fbbf24]">* Partial AI estimate. Some classifications have no recorded cost sample.</p> : null}
              </div>

              <div className="space-y-2 rounded-xl border border-[#27272a] p-3 text-xs leading-5 text-[#a1a1aa]">
                <p>Scraping rates <span className="font-medium text-white">Knowten $0.30, Kaito $0.14 and Xquik $0.15 / 1,000 tweets</span> · Current classifier <span className="font-medium text-white">{currentModel}</span></p>
                {classifiedModels.length > 0 ? <p>Models used this month <span className="font-medium text-white">{classifiedModels.join(", ")}</span></p> : null}
                <p>Based on retained campaign tweets and completed Twitter classifications, using the recorded source provider and average classification cost for each model. Estimates may undercount duplicate deliveries, retries and deleted records. Run fees, platform fees and embeddings are excluded.</p>
              </div>
            </>
          ) : (
            <p className="rounded-xl border border-[#27272a] p-4 text-sm text-[#a1a1aa]" role="status">Spend data is temporarily unavailable. Refresh the campaign page to try again.</p>
          )}
          <div className="flex justify-end">
            <DialogClose asChild><Button className="rounded-full px-5" variant="secondary">Close</Button></DialogClose>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
