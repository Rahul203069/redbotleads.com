import type { LinkedInScrapeQuery, LinkedInScrapeResult, LinkedInScrapeRun, LinkedInPostOutcome } from "../generated/prisma/client";

type Run = LinkedInScrapeRun & { queries: LinkedInScrapeQuery[]; results: LinkedInScrapeResult[] };
type Row = LinkedInScrapeResult;
const money = (x: number) => Number(x.toFixed(8));
const ratio = (cost: number, n: number) => n ? money(cost / n) : null;
const unique = (rows: Row[]) => new Set(rows.flatMap(row => row.externalId ? [row.externalId] : []));
function group<T>(items: T[], key: (x: T) => string) {
  const out = new Map<string,T[]>();
  for (const x of items) {
    const k = key(x);
    if (!out.has(k)) out.set(k, []);
    out.get(k)!.push(x);
  }
  return out;
}

export function analyze(runs: Run[], outcomes: LinkedInPostOutcome[], from: Date, to: Date) {
  const data = new Map(outcomes.map(o => [o.externalId,o]));
  const rows = runs.flatMap(r => r.results);
  const valid = rows.filter(r => r.externalId && r.queryKey);
  const first = new Map<string,string>();
  let repeatCost = 0;
  let unpricedRepeats = 0;
  for (const run of runs) {
    let repeats = 0;
    for (const r of run.results) {
      if (!r.externalId || !r.queryKey) continue;
      if (first.has(r.externalId)) repeats++;
      else first.set(r.externalId,r.queryKey);
    }
    // Billing identifies a count, not individual paid positions. Allocate post costs proportionally.
    if (repeats && (run.billedPosts == null || run.costUsd == null)) unpricedRepeats += repeats;
    else if (repeats && run.returned) {
      const events = run.events as Record<string,number> | null;
      const fees = (events?.["no-result"] ?? 0)*0.001 + (events?.["apify-actor-start"] ?? 0)*0.00005;
      const postCost = Math.min((run.billedPosts ?? 0)*0.002,Math.max(0,Number(run.costUsd)-fees));
      repeatCost += postCost * repeats/run.returned;
    }
  }
  const owners = new Map<string,Set<string>>();
  for (const r of valid) {
    if (!owners.has(r.externalId!)) owners.set(r.externalId!,new Set());
    owners.get(r.externalId!)!.add(r.queryKey!);
  }
  function funnel(ids: Set<string>) {
    const posts = [...ids].flatMap(id => data.get(id) ?? []);
    return {
      uniqueIds: ids.size, saved: posts.length,
      matches: posts.filter(p => p.semantic === "MATCHED").length,
      classified: posts.filter(p => p.classification === "CLASSIFIED").length,
      strong: posts.filter(p => p.semantic === "MATCHED" && (p.score ?? 0) >= 80).length,
      qualified: posts.filter(p => p.qualified).length,
    };
  }
  const queries = runs.flatMap(r => r.queries);
  const queryRows = group(valid,r => r.queryKey!);
  const byQuery = [...group(queries,q => q.queryKey)].map(([key, qs]) => {
    const hits = queryRows.get(key) ?? [];
    const ids = unique(hits);
    const exclusive = funnel(new Set([...ids].filter(id => owners.get(id)?.size === 1)));
    const metrics = funnel(ids);
    const attributed = funnel(new Set([...ids].filter(id=>first.get(id)===key)));
    const usd = money(qs.reduce((s,q) => s + Number(q.estimatedUsd),0));
    return { key, firstMatches: attributed.matches, firstStrong: attributed.strong, query: qs[0].text, searches: qs.length, returned: qs.reduce((s,q) => s+(q.returned ?? 0),0),
      empty: qs.filter(q=>q.status==="COMPLETE" && q.returned===0).length,
      capped: qs.filter(q=>q.status==="CAPPED").length, ...metrics, repeats: hits.length-ids.size,
      exclusiveIds: exclusive.uniqueIds, exclusiveQualified: exclusive.qualified, sharedQualified: metrics.qualified-exclusive.qualified,
      estimatedUsd: usd, unpricedSearches: qs.filter(q=>q.estimatedUsd==null).length,
      estimatedPerQualified: ratio(usd,metrics.qualified) };
  }).sort((a,b)=>b.estimatedUsd-a.estimatedUsd);
  const pairs = new Map<string,number>();
  for (const set of owners.values()) {
    const keys = [...set].sort();
    for (let i=0;i<keys.length;i++) for (const b of keys.slice(i+1)) {
      const pair = keys[i]+" "+b;
      pairs.set(pair,(pairs.get(pair)??0)+1);
    }
  }
  const queryPairs = [...pairs].map(([k,sharedIds])=>({ queries:k.split(" "),sharedIds })).sort((a,b)=>b.sharedIds-a.sharedIds);
  const dateKey = (r: Run) => r.startedAt.toISOString();
  const tally = (list: Run[]) => ({
    runs:list.length, returned:list.reduce((s,r)=>s+(r.returned??0),0),
    paidPosts:list.reduce((s,r)=>s+(r.billedPosts??0),0), unconfirmedBilling:list.filter(r=>r.billedPosts==null || r.costUsd==null).length,
    scrapingUsd:money(list.reduce((s,r)=>s+Number(r.costUsd),0)), ...funnel(unique(list.flatMap(r=>r.results))),
  });
  const series = (length: number) => [...group(runs,r=>dateKey(r).slice(0,length))].map(([utc,list])=>({utc,...tally(list)}));
  const times = [from,...runs.map(r=>r.startedAt),to];
  const gaps = times.slice(1).flatMap((t,i)=>t.getTime()-times[i].getTime()>90*60000 ?
    [{from:times[i],to:t,minutes:Math.round((+t - +times[i])/60000)}] : []);
  const overall = tally(runs);
  // Use the candidate creation cohort for cost and lead conversion. Returning
  // an older lead again should never create a new conversion in this period.
  const cohort = outcomes.filter(o=>o.firstSeen>=from && o.firstSeen<to);
  const acquired = funnel(new Set(cohort.map(o=>o.externalId)));
  const knownAiUsd = money(cohort.reduce((s,p)=>s+Number(p.costUsd),0));
  const missingAi = cohort.filter(p=>["CLASSIFIED","FAILED"].includes(p.classification) && p.costUsd==null).length;
  const combined = missingAi || overall.unconfirmedBilling ? null : money(knownAiUsd+overall.scrapingUsd);
  const distinctPairs = [...owners.values()].reduce((n,set)=>n+set.size,0);
  const positions = [...group(valid,r=>r.runId+" "+r.queryKey).values()];
  const caps = [5,10,15,20,25,50].map(maxPosts=>{
    const subset = positions.flatMap(list=>list.slice(0,maxPosts));
    return {maxPosts,returned:subset.length,...funnel(unique(subset))};
  });
  const thresholds = [0.5,0.52,0.55,0.57,0.6].map(threshold=>{
    const passing = cohort.filter(p=>p.similarity!=null && p.similarity>=threshold);
    return {threshold,passing:passing.length,knownQualified:passing.filter(p=>p.qualified).length};
  });
  return {
    from,to,observed:overall, newCandidates:acquired,
    billing:{estimatedRepeatUsd:money(repeatCost),unpricedRepeats,knownAiUsd,unattributedClassifications:missingAi,combinedUsd:combined,
      scrapingPerUnique:ratio(overall.scrapingUsd,overall.uniqueIds),scrapingPerMatch:ratio(overall.scrapingUsd,acquired.matches),
      scrapingPerQualified:ratio(overall.scrapingUsd,acquired.qualified),
      combinedPerQualified:combined==null?null:ratio(combined,acquired.qualified)},
    quality:{repeatSameQuery:valid.length-distinctPairs,crossQuery:distinctPairs-owners.size,
      duplicatePercent:valid.length?Number((100*(valid.length-owners.size)/valid.length).toFixed(2)):null,
      unmappedRows:rows.length-valid.length, emptySearches:byQuery.reduce((s,q)=>s+q.empty,0),
      dispositions:Object.fromEntries([...group(rows,r=>r.disposition)].map(([k,v])=>[k,v.length])),
      attributions:Object.fromEntries([...group(runs,r=>r.attribution)].map(([k,v])=>[k,v.length])),
      problems:runs.filter(r=>r.status!=="SUCCEEDED"||r.errorStage||r.returned==null).map(r=>({run:r.id,status:r.status,error:r.errorStage})),
      pending:cohort.filter(p=>p.classification==="PENDING").length,failed:cohort.filter(p=>p.classification==="FAILED").length},
    dailyIST: [...group(runs,r=>new Date(+r.startedAt+19800000).toISOString().slice(0,10))].map(([day,list])=>{
      const stats = tally(list);
      return {day,...stats,overBudget:stats.scrapingUsd>4};
    }),
    byQuery,queryPairs,hourly:series(13),daily:series(10),gaps,caps,thresholds,
  };
}
