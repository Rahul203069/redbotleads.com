import assert from "node:assert/strict";
import test from "node:test";
import { linkedinWorkerQueue, linkedinWorkerSlot } from "./linkedin-worker-routing";

test("campaign routing keeps retries with a single regional API account", () => {
  const queues = new Set<string>();
  for (let i = 0; i < 100; i++) {
    const id = `campaign-${i}`;
    const slot = linkedinWorkerSlot(id);
    queues.add(linkedinWorkerQueue(slot));
    assert.equal(linkedinWorkerSlot(id), slot);
    assert.match(linkedinWorkerQueue(slot), /^linkedin-polling-(seoul|tokyo)$/);
  }
  assert.equal(queues.size, 2);
  assert.throws(() => linkedinWorkerQueue(undefined));
  assert.throws(() => linkedinWorkerQueue("twitter"));
});

test("temporary Seoul assignment only overrides the selected campaign", () => {
  const id = "cmrxf5i36000004l16u27gj35";
  assert.equal(linkedinWorkerSlot(id, ""), "tokyo");
  assert.equal(linkedinWorkerSlot(id, "another"), "tokyo");
  assert.equal(linkedinWorkerSlot(id, " " + id + " "), "seoul");
});
