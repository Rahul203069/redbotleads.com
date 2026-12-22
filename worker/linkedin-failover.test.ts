import assert from "node:assert/strict";
import test from "node:test";
import { accountSwitchDelay, linkedinFailureKind, LINKEDIN_ACCOUNT_DRAIN_MS } from "./linkedin-failover";

test("authorization, credits and rate limits never qualify for failover", () => {
  for (const status of [401, 402, 403, 429]) {
    assert.equal(linkedinFailureKind({ status }), "blocked");
    assert.equal(linkedinFailureKind(new AggregateError([{ status: 503 }, { status }])), "blocked");
  }
  assert.equal(linkedinFailureKind({ creditLimit: true }), "blocked");
});
test("only known transient failures qualify", () => {
  for (const error of [{ status: 503 }, { code: "ECONNRESET" }, { cause: { code: "ETIMEDOUT" } }]) {
    assert.equal(linkedinFailureKind(error), "transient");
  }
  assert.equal(linkedinFailureKind(new AggregateError([{ status: 502 }, { code: "ECONNREFUSED" }])), "transient");
  assert.equal(linkedinFailureKind(new AggregateError([{ status: 502 }, new Error("capped results")])), "ordinary");
  assert.equal(linkedinFailureKind({ status: 400 }), "ordinary");
});
test("account changes wait for remote Actors to drain; same-account retries do not", () => {
  const start = 1000;
  assert.equal(accountSwitchDelay("seoul", "tokyo", start, start + 500), LINKEDIN_ACCOUNT_DRAIN_MS - 500);
  assert.equal(accountSwitchDelay("seoul", "tokyo", start, start + LINKEDIN_ACCOUNT_DRAIN_MS), 0);
  assert.equal(accountSwitchDelay("seoul", "seoul", start, start + 500), 0);
  assert.equal(accountSwitchDelay(undefined, "tokyo", undefined, start), 0);
});
