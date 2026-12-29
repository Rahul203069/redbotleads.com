export type CampaignContentTab = "posts" | "jobs" | "brave";

export type CampaignContentDateFilter = {
  date?: string[];
  from?: string;
  to?: string;
  range?: string;
};

export function campaignContentHref(campaignId: string, tab: CampaignContentTab, filter: CampaignContentDateFilter, page = 1) {
  const search = new URLSearchParams();
  if (tab !== "posts") search.set("tab", tab);
  if (filter.range === "all") {
    search.set("range", "all");
  } else if (filter.date?.length) {
    for (const date of filter.date) search.append("date", date);
  } else if (filter.from && filter.to) {
    search.set("from", filter.from);
    search.set("to", filter.to);
  }
  if (tab === "jobs" && page > 1) search.set("jobsPage", String(page));
  if (tab === "brave" && page > 1) search.set("bravePage", String(page));
  const query = search.toString();
  return `/campaigns/${encodeURIComponent(campaignId)}${query ? `?${query}` : ""}#campaign-results`;
}
