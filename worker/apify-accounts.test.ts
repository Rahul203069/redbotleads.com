import test from "node:test";
import assert from "node:assert/strict";
import { createTwitterApifyClient } from "./twitter-apify";
import { isCreditLimit } from "./apify-accounts";

test("credit exhaustion switches accounts and keeps existing run reads pinned", async () => {
  const calls: string[] = [];
  const client = createTwitterApifyClient(JSON.stringify({ first: "one", second: "two" }),
    new AbortController().signal, async (url, init) => {
      const path = String(url);
      const account = new Headers(init?.headers).get("authorization")?.split(" ")[1];
      calls.push(`${account}:${path}`);
      if (path.includes("/acts/")) {
        if (account === "one") return new Response(JSON.stringify({error:{type:"platform-feature-disabled",message:"Monthly usage limit exceeded"}}),{status:403});
        return Response.json({data:{id:"abc"}});
      }
      if (path.includes("/actor-runs/abc")) return Response.json({data:{id:"abc",status:"SUCCEEDED",defaultDatasetId:"dataset",defaultKeyValueStoreId:"store"}});
      if (path.includes("/datasets/dataset/")) return Response.json([]);
      return new Response("complete");
    });
  const ref = await client.start("actor",new URLSearchParams(),{});
  assert.equal(ref,"second~abc");
  const run = await client.wait(ref);
  await client.dataset(run.defaultDatasetId);
  await client.logs(ref);
  assert.equal(calls.length,5);
  assert.ok(calls.slice(1).every(c => c.startsWith("two:")));
  assert.equal(await client.start("actor",new URLSearchParams(),{}),"second~abc");
  assert.equal(calls.length,6);
});
test("ordinary failures are never treated as exhausted credit",()=>{
  assert.equal(isCreditLimit(403,"Actor access denied"),false);
  assert.equal(isCreditLimit(429,"Too many requests"),false);
  assert.equal(isCreditLimit(500,"Monthly usage limit exceeded"),false);
  assert.equal(isCreditLimit(402,"Payment required"),true);
});


test("a generic 403 rotates only when account limits confirm exhausted credits", async () => {
  const calls: string[] = [];
  const client = createTwitterApifyClient(JSON.stringify({ exhausted: "exhausted-token", funded: "funded-token" }),
    new AbortController().signal, async (url, init) => {
      const path = new URL(String(url)).pathname;
      const account = new Headers(init?.headers).get("authorization")?.split(" ")[1];
      calls.push(`${account}:${path}`);
      if (path.endsWith("/users/me/limits")) {
        return Response.json({ data: { limits: { maxMonthlyUsageUsd: 5 }, current: { monthlyUsageUsd: 5.1012 } } });
      }
      if (account === "exhausted-token") return new Response("Forbidden", { status: 403 });
      return Response.json({ data: { id: "fresh" } });
    });
  assert.equal(await client.start("actor", new URLSearchParams(), {}), "funded~fresh");
  assert.deepEqual(calls, [
    "exhausted-token:/v2/acts/actor/runs",
    "exhausted-token:/v2/users/me/limits",
    "funded-token:/v2/acts/actor/runs",
  ]);
});

test("an account with credits retains its forbidden error", async () => {
  const client = createTwitterApifyClient(JSON.stringify({ denied: "denied-token", other: "other-token" }),
    new AbortController().signal, async (url, init) => {
      const account = new Headers(init?.headers).get("authorization");
      assert.equal(account, "Bearer denied-token");
      if (String(url).endsWith("/users/me/limits")) {
        return Response.json({ data: { limits: { maxMonthlyUsageUsd: 10 }, current: { monthlyUsageUsd: 1 } } });
      }
      return new Response("Permission denied", { status: 403 });
    });
  await assert.rejects(client.start("actor", new URLSearchParams(), {}), /HTTP 403/);
});
