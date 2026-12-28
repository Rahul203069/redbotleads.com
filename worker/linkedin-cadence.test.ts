import assert from "node:assert/strict";
import { createHarvestClient } from "./harvest-linkedin";
import test from "node:test";
import { cadence, windowStart } from "./linkedin-cadence";

test("busy searches speed up, then recover only after three quiet complete polls", () => {
  let s = cadence({}, 20, 40, true, 10000);
  assert.equal(s.minutes, 10);
  s = cadence(s, 20, 50, false, 10600);
  assert.equal(s.minutes, 10);
  assert.equal(s.failures, 1);
  assert.equal(windowStart(s, null, 20, 11200).since, 10480);
  for (const t of [11200, 11800]) s = cadence(s, 20, 0, true, t);
  assert.equal(s.minutes, 10);
  assert.equal(cadence(s, 20, 19, true, 12400).minutes, 20);
});

test("old outages leave an explicit gap instead of repeating a multi-day search", () => {
  const { previous, since } = windowStart({ cursor: 5000 }, null, 60, 100000);
  assert.equal(previous, 5000);
  assert.equal(since, 95980);
  assert.equal(windowStart({}, null, 60, 100000).since, 96280);
});

test("unknown starts recover only a single matching provider input without paying again", async () => {
  const runs = [{id:"one",startedAt:new Date(1000000).toISOString(),defaultKeyValueStoreId:"store"}];
  const client = createHarvestClient("test", new AbortController().signal, async (url,options)=>{
    assert.equal(options?.method ?? "GET","GET");
    if (String(url).includes("/runs?")) return Response.json({data:{items:runs}});
    return Response.json({searchQueries:["shipping"],postedLimitDate:new Date(500000).toISOString(),maxPosts:50});
  });
  assert.equal(await client.recoverStart(1000,500,["shipping"],50),"one");
  assert.equal(await client.recoverStart(1000,500,["other"],50),undefined);
  runs.push({...runs[0],id:"two"});
  assert.equal(await client.recoverStart(1000,500,["shipping"],50),undefined);
});
