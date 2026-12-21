import "dotenv/config";
import { parseArgs } from "node:util";
import { createInterface } from "node:readline";
import { Queue } from "bullmq";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { refreshLinkedinOutcomes } from "../lib/linkedin-outcomes";
import { createTwitterApifyClient } from "../worker/twitter-apify";
import { evaluateHarvestRun } from "../worker/harvest-linkedin";
import { recordBatch, type Batch } from "../worker/linkedin-analytics";
import type { TwitterPollingJobData } from "../worker/queues";

const input = z.object({searchQueries:z.array(z.string()).min(1),maxPosts:z.number(),postedLimitDate:z.string()});
const list = z.object({data:z.object({items:z.array(z.object({
  id:z.string(),startedAt:z.string(),defaultKeyValueStoreId:z.string(),status:z.string(),
}))})});

async function main() {
  const { values } = parseArgs({options:{
    campaign:{type:"string"}, from:{type:"string"},to:{type:"string"},
    logs:{type:"boolean"},apply:{type:"boolean"},"infer-unique-batches":{type:"boolean"},
  }});
  const campaignId = values.campaign;
  const from = new Date(values.from ?? "");
  const to = values.to ? new Date(values.to) : new Date();
  const token = process.env.APIFY_TOKEN;
  if (!token || !campaignId || !(from < to) || +from < Date.now()-90*86400000) {
    throw new Error("Provide APIFY_TOKEN, --campaign ID and --from ISO within retention");
  }
  const campaigns = await prisma.campaign.findMany({select:{id:true,linkedin_post_queries:true}});
  const terms = new Map(campaigns.map(c=>[c.id,z.array(z.object({query:z.string()})).catch([]).parse(c.linkedin_post_queries).map(x=>x.query)]));
  const configured = terms.get(campaignId);
  if (!configured) throw new Error("Unknown campaign");
  const other = new Set([...terms].filter(([id])=>id!==campaignId).flatMap(([,queries])=>queries));
  const attribution = new Map<string,{owner:string;until?:number;via:Batch["attribution"]}>();
  if (values.logs) {
    for await (const line of createInterface({input:process.stdin})) {
      try {
        const x = JSON.parse(line);
        if (x.msg==="LinkedIn scrape batch checked" && x.kind==="posts" && x.runId) {
          attribution.set(x.runId,{owner:x.campaignId,via:"LOG"});
        }
      } catch { /* non-JSON worker output */ }
    }
  }
  if (process.env.REDIS_URL) {
    const connection = {url:process.env.REDIS_URL,maxRetriesPerRequest:1,retryStrategy:()=>null};
    const queue = new Queue<TwitterPollingJobData>("twitter-polling",{connection,skipMetasUpdate:true,skipVersionCheck:true});
    try {
      for (const job of await queue.getJobs(["completed","failed","active","delayed","waiting"],0,1199)) {
        if (!("campaignId" in job.data)) continue;
        for (const r of Object.values(job.data.linkedinState?.runs ?? {})) {
          attribution.set(r.id,{owner:job.data.campaignId,until:job.data.linkedinState?.postsUntil,via:"QUEUE"});
        }
      }
    } finally { await queue.close(); }
  }
  const known = await prisma.linkedInScrapeRun.findMany({where:{startedAt:{gte:from,lt:to}}});
  const recorded = new Set(known.filter(x=>x.returned!=null).map(x=>x.id));
  for (const x of known) attribution.set(x.id,{owner:x.campaignId,until:x.until?+x.until/1000:undefined,via:x.attribution as Batch["attribution"]});
  const api = createTwitterApifyClient(token,AbortSignal.timeout(30*60_000));
  const runs: z.infer<typeof list>["data"]["items"] = [];
  for(let offset=0;;offset+=100) {
    const page = list.parse(await api.request("/acts/harvestapi~linkedin-post-search/runs?desc=true&limit=100&offset="+offset)).data.items;
    runs.push(...page.filter(x=>new Date(x.startedAt)>=from && new Date(x.startedAt)<to));
    if (page.length<100 || new Date(page[page.length-1].startedAt)<from) break;
  }
  const counts:Record<string,number> = {};
  const count=(name:string)=>{counts[name]=(counts[name]??0)+1;};
  let returned=0, usd=0;
  async function importRun(r:typeof runs[number]) {
    if (recorded.has(r.id)) return count("alreadyStored");
    if (!["SUCCEEDED","FAILED","ABORTED","TIMED-OUT"].includes(r.status)) return count("active");
    const link=attribution.get(r.id);
    if (link && link.owner!==campaignId) return count("otherCampaign");
    const source=input.safeParse(await api.request("/key-value-stores/"+r.defaultKeyValueStoreId+"/records/INPUT"));
    if (!source.success) return count("otherInput");
    const {searchQueries:queries,maxPosts,postedLimitDate}=source.data;
    const offset=configured!.indexOf(queries[0]);
    const uniquelyMatches=offset>=0 && offset%5===0 && maxPosts===50 &&
      JSON.stringify(configured!.slice(offset,offset+5))===JSON.stringify(queries) && queries.every(q=>!other.has(q));
    if (!link && !(values["infer-unique-batches"] && uniquelyMatches)) return count("unverified");
    const since=new Date(postedLimitDate);
    const until=link?.until ? new Date(link.until*1000) : undefined;
    const batch:Batch={id:r.id,campaignId:campaignId!,queries,maxPosts,since,until,attribution:link?.via??"INFERRED"};
    const run=await api.wait(r.id);
    const [rows,log]=await Promise.all([api.dataset(run.defaultDatasetId),api.logs(r.id).catch(()=>"")]);
    const result=evaluateHarvestRun("posts",run.status,rows,log,queries.map(query=>({query,last_scraped_at:null})),
      +since/1000,link?.until??Infinity,maxPosts);
    if (values.apply) await recordBatch(prisma,batch,{...result,run});
    count(batch.attribution);
    returned+=rows.length;
    usd+=run.usageTotalUsd??0;
  }
  for(let i=0;i<runs.length;i+=3) {
    await Promise.all(runs.slice(i,i+3).map(r=>importRun(r).catch(error=>{
      console.error("Unable to recover",r.id,error instanceof Error?error.message:"unknown");
      count("errors");
    })));
  }
  if(values.apply) await refreshLinkedinOutcomes(prisma,campaignId);
  console.log({applied:!!values.apply,scanned:runs.length,counts,returned,usd});
  if(counts.errors) process.exitCode=1;
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>prisma.$disconnect());
