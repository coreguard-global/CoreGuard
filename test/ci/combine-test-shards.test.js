import test from "node:test";
import assert from "node:assert/strict";
import { combine } from "../../scripts/combine-test-shards.mjs";

const shards = (n = 8, total = 2470) => {
  const per = Math.floor(total / n);
  return Array.from({ length: n }, (_, i) => ({
    shard: `${i + 1}/${n}`,
    files: 10,
    tests: i === 0 ? per + (total - per * n) : per,
    pass: (i === 0 ? per + (total - per * n) : per) - 2,
    skipped: 2,
    fail: 0,
    exitCode: 0,
  }));
};

test("combine: eight shards sum to the snapshot total", () => {
  const r = combine(shards(), 8, 2470);
  assert.equal(r.ok, true, r.errors.join("; "));
  assert.equal(r.pass + r.skipped, 2470);
  assert.equal(r.tests, 2470);
});

test("combine: negative controls — a failed shard, a missing shard, a drift, a bad shape all bite", () => {
  const failed = shards(); failed[3].fail = 1; failed[3].exitCode = 1;
  assert.equal(combine(failed, 8, 2470).ok, false);
  assert.equal(combine(shards().slice(0, 7), 8, 2470).ok, false);
  assert.equal(combine(shards(), 8, 2471).ok, false);
  const bad = shards(); bad[0].pass = "many";
  assert.equal(combine(bad, 8, 2470).ok, false);
});
