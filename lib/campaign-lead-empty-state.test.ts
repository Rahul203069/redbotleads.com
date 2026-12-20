import assert from "node:assert/strict";
import test from "node:test";

import { resolveCampaignLeadEmptyState } from "./campaign-lead-empty-state";

test("shows no results for a historical selection regardless of today's processing status", () => {
  assert.equal(
    resolveCampaignLeadEmptyState({ leadCount: 0, mode: "NO_RESULTS", syncStatus: "PROCESSING" }),
    "NO_RESULTS",
  );
  assert.equal(
    resolveCampaignLeadEmptyState({ leadCount: 0, mode: "NO_RESULTS", syncStatus: "QUEUED" }),
    "NO_RESULTS",
  );
});

test("waits when the selected current day has not completed its semantic run", () => {
  assert.equal(
    resolveCampaignLeadEmptyState({ leadCount: 0, mode: "WAITING", syncStatus: "IDLE" }),
    "WAITING",
  );
});

test("shows no results after a completed run finds zero qualified leads", () => {
  assert.equal(
    resolveCampaignLeadEmptyState({ leadCount: 0, mode: "AUTO", syncStatus: "COMPLETED" }),
    "NO_RESULTS",
  );
});

test("preserves automatic processing and failure states for legacy callers", () => {
  assert.equal(
    resolveCampaignLeadEmptyState({ leadCount: 0, mode: "AUTO", syncStatus: "PROCESSING" }),
    "WAITING",
  );
  assert.equal(
    resolveCampaignLeadEmptyState({ leadCount: 0, mode: "AUTO", syncStatus: "FAILED" }),
    "FAILED",
  );
});

test("keeps the legacy idle state waiting when no explicit date context is supplied", () => {
  assert.equal(
    resolveCampaignLeadEmptyState({ leadCount: 0, mode: "AUTO", syncStatus: "IDLE" }),
    "WAITING",
  );
});

test("shows existing classified leads for every source filter even while another scan is pending", () => {
  for (const mode of ["WAITING", "AUTO", "NO_RESULTS"] as const) {
    for (const syncStatus of ["IDLE", "QUEUED", "PROCESSING", "COMPLETED", "FAILED"] as const) {
      assert.equal(resolveCampaignLeadEmptyState({ leadCount: 3, mode, syncStatus }), null);
    }
  }
});
