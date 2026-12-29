import test from "node:test";
import assert from "node:assert/strict";
import {
  changeSchema,
  feedStatus,
  publicFeedFields,
} from "./google-alert-settings";
const url = "https://www.google.com/alerts/feeds/1/2";
const valid = {
  action: "edit",
  id: "id",
  query: "freight",
  category: "Customs",
  minutes: 30,
};
test("Google Alerts settings reject unsafe URLs, invalid intervals and attempts to overwrite feed identity", () => {
  assert.equal(changeSchema.safeParse(valid).success, true);
  for (const minutes of [0, 1.1, 1441])
    assert.equal(changeSchema.safeParse({ ...valid, minutes }).success, false);
  assert.equal(changeSchema.safeParse({ ...valid, url }).success, false);
  assert.equal(
    changeSchema.safeParse({
      action: "create",
      url,
      query: "freight",
      category: "Customs",
      minutes: 30,
    }).success,
    false,
  );
  for (const field of ["query", "category"])
    assert.equal(
      changeSchema.safeParse({ ...valid, [field]: url }).success,
      false,
    );
  for (const action of [
    { action: "source", enabled: true },
    { action: "toggle", id: "id", active: false },
    { action: "remove", id: "id" },
  ])
    assert.equal(changeSchema.safeParse(action).success, true);
  assert.equal(
    changeSchema.safeParse({ action: "remove", id: "id", campaignId: "other" })
      .success,
    false,
  );
});
test("admin projection omits private fields", () => {
  for (const key of ["encryptedUrl", "url", "fingerprint", "etag", "modified"])
    assert.equal(key in publicFeedFields, false);
});
test("health differentiates paused, new, overdue and failed feeds", () => {
  const f = {
    active: true,
    failures: 0,
    baselineAt: new Date(1),
    nextPoll: new Date(100),
  };
  assert.equal(feedStatus(f, true, 10), "Healthy");
  assert.equal(feedStatus(f, true, 400000), "Overdue");
  assert.equal(feedStatus({ ...f, failures: 2 }, true, 10), "Error");
  assert.equal(
    feedStatus({ ...f, baselineAt: null }, true, 10),
    "Awaiting first poll",
  );
  assert.equal(feedStatus(f, false, 10), "Paused");
  assert.equal(feedStatus({ ...f, active: false }, true, 10), "Paused");
});
