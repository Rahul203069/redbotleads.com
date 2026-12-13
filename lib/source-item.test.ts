import assert from "node:assert/strict";
import test from "node:test";
import { formatSourceLocation, requireRedditSubreddit } from "./source-item";
import { normalizeSourceItemJobData } from "./source-job-payload";

test("renders X posts without inventing a subreddit", () => {
  assert.equal(formatSourceLocation({ platform: "X", subreddit: null, author: "@buyer" }), "@buyer");
  assert.equal(formatSourceLocation({ platform: "X", subreddit: null }), "X");
  assert.equal(formatSourceLocation({ platform: "REDDIT", subreddit: "saas" }), "r/saas");
});

test("Reddit boundaries reject X records and missing subreddits", () => {
  assert.throws(() => requireRedditSubreddit({ platform: "X", subreddit: "saas" }));
  assert.throws(() => requireRedditSubreddit({ platform: "REDDIT", subreddit: null }));
  assert.equal(requireRedditSubreddit({ platform: "REDDIT", subreddit: "saas" }), "saas");
});

test("normalizes old single and batch jobs without changing item identities", () => {
  const legacy = { campaignId: "campaign", items: [{ leadId: "lead", redditItemId: "item" }] };
  const normalized = normalizeSourceItemJobData(legacy) as unknown as {
    campaignId: string; items: Array<{ leadId: string; sourceItemId: string }>;
  };
  assert.equal(normalized.items[0].sourceItemId, "item");
  assert.equal(normalized.items[0].leadId, "lead");
  assert.equal("sourceItemId" in legacy.items[0], false);
  assert.equal((normalizeSourceItemJobData({ redditItemId: "item" }) as Record<string, unknown>).sourceItemId, "item");
  assert.deepEqual(normalizeSourceItemJobData({ sourceItemId: "new" }), { sourceItemId: "new" });
  assert.throws(() => normalizeSourceItemJobData({ sourceItemId: "new", redditItemId: "old" }));
});
