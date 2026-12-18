import assert from "node:assert/strict";
import test from "node:test";

import { parseTwitterQueryInput } from "./twitter-query-input";

test("accepts long Twitter queries in JSON and text input", () => {
  const query = `("looking for" OR need) ${"freight ".repeat(80)}`.trim();
  assert.ok(query.length > 512);
  assert.deepEqual(parseTwitterQueryInput(query), { ok: true, queries: [query] });
  assert.deepEqual(parseTwitterQueryInput(JSON.stringify({ twitter_queries: [{ query }] }), "json"), {
    ok: true,
    queries: [query],
  });
});

test("parses a pasted JSON document instead of saving its lines as queries", () => {
  const query = '("looking for" OR need) "freight forwarder"';
  const input = JSON.stringify({ twitter_queries: [{ query, last_scraped_at: null }] }, null, 2);
  assert.deepEqual(parseTwitterQueryInput(input), { ok: true, queries: [query] });
  assert.equal(parseTwitterQueryInput('"query": "freight forwarder"').ok, false);
});
