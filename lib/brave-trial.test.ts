import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { decodeTrial, safeDestination } from "./brave-trial";
import { campaignContentHref } from "./campaign-content-navigation";

test("trial snapshots are scoped and checked before rendering", () => {
  const data = gzipSync(
    JSON.stringify({ campaignId: "abc", rows: [], requests: [] }),
  );
  assert.equal(decodeTrial(data, "abc").rows.length, 0);
  assert.throws(() => decodeTrial(data, "xyz"));
  assert.throws(() => decodeTrial(gzipSync("{}"), "abc"));
});
test("only matching public search destinations become links", () => {
  assert.equal(
    safeDestination("https://www.example.org/a", "example.org"),
    "https://www.example.org/a",
  );
  for (const link of [
    "javascript:alert(1)",
    "https://example.org.bad.com",
    "https://x@example.org",
    "/go/1",
    null,
  ])
    assert.equal(safeDestination(link, "example.org"), null);
});
test("Brave pagination preserves dates and stays separate from job pages", () => {
  assert.equal(
    campaignContentHref("a", "brave", { range: "all" }, 2),
    "/campaigns/a?tab=brave&range=all&bravePage=2#campaign-results",
  );
});
