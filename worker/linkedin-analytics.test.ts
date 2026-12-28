import assert from "node:assert/strict";
import test from "node:test";
import { analyze } from "../lib/linkedin-report";
import { evaluateHarvestRun } from "./harvest-linkedin";
import { describeBatch, passive, queryKey, type Batch } from "./linkedin-analytics";

const batch: Batch = { id:"r",campaignId:"c",queries:["freight","cargo","customs"],maxPosts:50,attribution:"LIVE" };
const run = { status:"SUCCEEDED",defaultDatasetId:"d",pricingInfo:{pricingPerEvent:{actorChargeEvents:{
  post:{eventPriceUsd:0.002},"no-result":{eventPriceUsd:0.001},
}}}};
const row = {id:"7540134771620978688",content:"example",linkedinUrl:"https://www.linkedin.com/posts/test",
  postedAt:{date:new Date(30000).toISOString()},query:{search:"freight"}};
const entries = batch.queries.map(query=>({query,last_scraped_at:null}));
const rows = [row,row,{...row,query:{search:"cargo"}}];
const log = entries.map(({query},i)=>'Scraped posts for '+JSON.stringify({search:query})+'. Posts found '+[2,1,0][i]+'. Progress: 1/3').join("\n");
const result = {...evaluateHarvestRun("posts",run.status,rows,log,entries,1,40,50),run};
const id = "urn:li:activity:"+row.id;
const saved = {fresh:new Set([id]),eligible:new Set(batch.queries)};
const sample = describeBatch(batch,result,saved);

test("preserves paid positions and query identity even for duplicate content",()=>{
  assert.deepEqual(sample.results.map(r=>r.disposition),["STORED","DUPLICATE","DUPLICATE"]);
  assert.deepEqual(sample.results.map(r=>r.position),[1,2,3]);
  assert.equal(sample.results[2].queryKey,queryKey("cargo"));
  assert.deepEqual(sample.queries.map(q=>q.estimatedUsd),[0.004,0.002,0.001]);
  assert.ok(sample.queries.every(q=>q.status==="COMPLETE"));
  assert.equal(JSON.stringify(sample).includes("linkedin.com"),false);
  assert.deepEqual(describeBatch(batch,result,saved),sample);
});
test("invalid and out-of-window rows survive observation, not ingestion",()=>{
  const check=evaluateHarvestRun("posts","FAILED",[null,row],log,entries,1,30,50);
  assert.equal(check.items.length,0);
  assert.deepEqual(check.observations.map(r=>r.disposition),["INVALID","OUTSIDE_WINDOW"]);
  assert.equal(check.complete.size,0);
  assert.equal(describeBatch(batch,{...check,run}).queries[2].estimatedUsd,null);
});
test("caps and pending searches are distinct from successful zero results",()=>{
  assert.equal(describeBatch(batch).queries[0].status,"PENDING");
  const check=evaluateHarvestRun("posts",run.status,rows,log,entries,1,40,2);
  assert.equal(describeBatch({...batch,maxPosts:2},{...check,run}).queries[0].status,"CAPPED");
  assert.equal(sample.queries[2].returned,0);
});
test("overlapping query credit never doubles campaign conversions or AI costs",()=>{
  const inputs = [{...sample,startedAt:new Date(10000),returned:3,billedPosts:3,status:"SUCCEEDED",costUsd:0.00705}];
  const outcome = {externalId:id,qualified:true,score:85,firstSeen:new Date(15000),similarity:0.53,semantic:"MATCHED",classification:"CLASSIFIED"};
  const report = (costUsd:number|null)=>analyze(inputs as unknown as Parameters<typeof analyze>[0],
    [{...outcome,costUsd}] as unknown as Parameters<typeof analyze>[1],new Date(0),new Date(50000));
  const r=report(null);
  assert.equal(r.observed.qualified,1);
  assert.equal(r.byQuery.reduce((n,q)=>n+q.firstStrong,0),1);
  assert.equal(r.byQuery.reduce((n,q)=>n+q.firstMatches,0),1);
  assert.equal(r.billing.estimatedRepeatUsd,0.004);
  assert.equal(r.quality.crossQuery,1);
  assert.equal(r.quality.repeatSameQuery,1);
  assert.equal(r.byQuery[0].exclusiveQualified,0);
  assert.equal(r.queryPairs[0].sharedIds,1);
  assert.equal(r.billing.combinedUsd,null);
  assert.equal(report(0.01).billing.combinedUsd,0.01705);
  assert.equal(r.thresholds.find(t=>t.threshold===0.55)?.knownQualified,0);
});
test("analytics errors never trigger a poller retry",async()=>{
  await assert.doesNotReject(passive("test",async()=>{throw new Error("offline");}));
});
