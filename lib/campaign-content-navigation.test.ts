import assert from "node:assert/strict";
import test from "node:test";
import { campaignContentHref } from "./campaign-content-navigation";

test("job pagination and tab changes preserve the chosen date filter", () => {
  const filter = { from: "2026-12-19T18:30:00.000Z", to: "2026-12-20T18:30:00.000Z" };
  const url = new URL(campaignContentHref("c1", "jobs", filter, 3), "https://example.com");
  assert.equal(url.searchParams.get("tab"), "jobs");
  assert.equal(url.searchParams.get("jobsPage"), "3");
  assert.equal(url.searchParams.get("from"), filter.from);
  assert.equal(url.searchParams.get("to"), filter.to);
  const posts = new URL(campaignContentHref("c1", "posts", filter), "https://example.com");
  assert.equal(posts.searchParams.has("tab"), false);
  assert.equal(posts.searchParams.has("jobsPage"), false);
  assert.equal(posts.searchParams.get("from"), filter.from);
});

test("all-time and distinct selected dates stay intact when opening jobs", () => {
  const dates = ["2026-12-18T18:30:00.000Z", "2026-12-20T18:30:00.000Z"];
  const jobs = new URL(campaignContentHref("c1", "jobs", { date: dates }), "https://example.com");
  assert.deepEqual(jobs.searchParams.getAll("date"), dates);
  const all = new URL(campaignContentHref("c1", "jobs", { range: "all" }), "https://example.com");
  assert.equal(all.searchParams.get("range"), "all");
  assert.equal(all.searchParams.has("from"), false);
});
