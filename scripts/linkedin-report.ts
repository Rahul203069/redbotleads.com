import "dotenv/config";
import { parseArgs } from "node:util";
import { prisma } from "../lib/prisma";
import { analyze } from "../lib/linkedin-report";
import { refreshLinkedinOutcomes } from "../lib/linkedin-outcomes";

async function main() {
  const { values } = parseArgs({options:{
    campaign:{type:"string"},days:{type:"string",default:"7"},json:{type:"boolean"},
    from:{type:"string"},to:{type:"string"},
  }});
  const campaignId = values.campaign;
  const to = values.to ? new Date(values.to) : new Date();
  const from = values.from ? new Date(values.from) : new Date(+to-Number(values.days)*86400000);
  if (!campaignId || !(from<to) || +to- +from > 90*86400000) {
    throw new Error("Supply --campaign ID and a valid range of up to 90 days (--days N or --from ISO --to ISO)");
  }
  await prisma.campaign.findUniqueOrThrow({where:{id:campaignId},select:{id:true}});
  await refreshLinkedinOutcomes(prisma,campaignId);
  const runs = await prisma.linkedInScrapeRun.findMany({
    where:{campaignId,startedAt:{gte:from,lt:to}},orderBy:[{startedAt:"asc"},{id:"asc"}],
    include:{queries:true,results:{orderBy:{position:"asc"}}},
  });
  const outcomes = await prisma.linkedInPostOutcome.findMany({where:{campaignId}});
  const report = {campaignId,...analyze(runs,outcomes,from,to)};
  if (values.json) return console.log(JSON.stringify(report,null,2));
  console.log("LinkedIn posts",campaignId,from.toISOString(),"to",to.toISOString(),"(UTC)");
  console.table([report.observed]);
  console.log("New candidates in period",report.newCandidates);
  console.log("Billing (null means incomplete)",report.billing);
  console.log("Data quality",report.quality);
  const labels = new Map(report.byQuery.map((q,i)=>[q.key,i+1]));
  console.log("Query coverage overlaps. Per-query USD is estimated and excludes actor starts.");
  console.table(report.byQuery.map(({key,query,...stats})=>({number:labels.get(key),...stats})));
  for (const q of report.byQuery) console.log(labels.get(q.key),q.query);
  console.log("Top query overlaps");
  console.table(report.queryPairs.slice(0,25).map(p=>({queries:p.queries.map(k=>labels.get(k)).join(" + "),shared:p.sharedIds})));
  console.log("Daily and hourly observations (UTC)");
  console.table(report.daily);
  console.table(report.hourly);
  console.log("Gaps over 90 minutes, including period boundaries");
  console.table(report.gaps);
  console.log("Historical simulations using dataset order and known decisions only");
  console.table(report.caps);
  console.table(report.thresholds);
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>prisma.$disconnect());
