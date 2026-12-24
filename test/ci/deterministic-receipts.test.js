/**
 * Receipt/corpus determinism guard.
 *
 * Implements the C40 rule: every input to a byte-equality claim is pinned,
 * including time. `createReceipt` accepts an injectable clock (`now`, epoch
 * milliseconds like Date.now); the pinned example demos pass a fixed clock, so
 * `npm run corpus` and every pinned example receipt regenerate byte-identically
 * and never dirty the committed reference receipts.
 *
 * This test fails if:
 *   - createReceipt stops honoring the injected clock, or
 *   - corpus generation / benchmark / the pinned demos change any committed
 *     benchmark or reference receipt byte.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { createReceipt } from "../../packages/evidence/index.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const PINNED_FILES = [
  "examples/transfer/receipt-valid.json",
  "examples/transfer/receipt-invalid.json",
  "examples/swap/receipt-valid.json",
  "examples/multistep/receipt-valid.json",
  "examples/stellar-dex-integration/receipt-valid.json",
  "examples/agent-commerce-approval-binding/artifacts.json",
  "examples/state-pinning-v2/receipt-valid.json",
  "examples/state-pinning-v2/verify-bundle.json",
];

const PINNED_DEMOS = [
  ["examples/transfer/run-demo.js"],
  ["examples/swap/run-demo.js"],
  ["examples/multistep/run-demo.js"],
  ["examples/stellar-dex-integration/run-dex-swap.mjs"],
  ["examples/agent-commerce-approval-binding/run-demo.js"],
];

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p));
    else if (entry.isFile()) out.push(p);
  }
  return out.sort();
}

function snapshot() {
  const files = [
    ...PINNED_FILES.map((f) => join(REPO, f)),
    ...walk(join(REPO, "benchmarks")),
  ];
  return new Map(files.map((p) => [relative(REPO, p), readFileSync(p)]));
}

function digest(map) {
  const h = createHash("sha256");
  for (const [name, bytes] of map) h.update(name).update("\0").update(bytes);
  return h.digest("hex");
}

function run(args) {
  const r = spawnSync(process.execPath, args, { cwd: REPO, encoding: "utf8", timeout: 180_000 });
  assert.equal(
    r.status,
    0,
    `${args.join(" ")} must exit 0\n${(r.stdout || "").slice(-400)}${(r.stderr || "").slice(-400)}`
  );
}

function assertUnchanged(before, label) {
  const now = snapshot();
  const changed = [];
  for (const [rel, bytes] of before) {
    const cur = now.get(rel);
    if (!cur || !cur.equals(bytes)) changed.push(rel);
  }
  for (const rel of now.keys()) {
    if (!before.has(rel)) changed.push(`${rel} (new file)`);
  }
  // Restore any drifted bytes so a failing guard does not leave the tree dirty.
  for (const rel of changed) {
    const bytes = before.get(rel);
    if (bytes) writeFileSync(join(REPO, rel), bytes);
  }
  assert.deepEqual(changed, [], `${label} must not change pinned bytes`);
}

test("createReceipt: an injected clock pins the timestamp and receiptId", async () => {
  const base = {
    chainId: "1114",
    txHash: "0x" + "ab".repeat(32),
    blockHash: "0x" + "cd".repeat(32),
    blockNumber: "7",
    intentHash: "0x" + "01".repeat(32),
    policyHash: "0x" + "02".repeat(32),
    executionTraceHash: "0x" + "03".repeat(32),
    stateDeltaHash: "0x" + "04".repeat(32),
    evidenceRoot: "0x" + "05".repeat(32),
    simulation: { blockNumber: "5", blockHash: "0x" + "cc".repeat(32) },
    execution: { blockNumber: "6", blockHash: "0x" + "dd".repeat(32) },
    verifierVersion: "0.1.0",
    verificationLevel: "L2",
    result: "VALID",
    checks: [],
  };

  const a = await createReceipt({ ...base, now: () => 1789017669 * 1000 });
  const b = await createReceipt({ ...base, now: () => 1789017669 * 1000 + 999 });
  const c = await createReceipt({ ...base, now: () => 1789017670 * 1000 });

  assert.equal(a.receipt.timestamp, "1789017669");
  assert.equal(a.receiptId, b.receiptId, "same pinned second ⇒ same receipt bytes and id");
  assert.notEqual(a.receiptId, c.receiptId, "a different second ⇒ a different commitment");

  await assert.rejects(
    () => createReceipt({ ...base, now: 123 }),
    /now must be a clock function/
  );
  await assert.rejects(
    () => createReceipt({ ...base, now: () => NaN }),
    /clock must return/
  );
  await assert.rejects(
    () => createReceipt({ ...base, now: () => -1000 }),
    /clock must return/
  );
});

test("npm run corpus and the pinned example receipts are byte-deterministic", () => {
  const before = snapshot();
  const beforeDigest = digest(before);

  run(["benchmarks/generate-corpus.js"]);
  assertUnchanged(before, "corpus generation");
  run(["test/adversarial/benchmark-runner.js"]);
  assertUnchanged(before, "benchmark runner");
  assert.equal(digest(snapshot()), beforeDigest, "corpus must be byte-stable across runs");

  for (const args of PINNED_DEMOS) {
    run(args);
    assertUnchanged(before, args.join(" "));
  }
  assert.equal(digest(snapshot()), beforeDigest, "pinned demos must be byte-stable");
});

test("state-pinning v2 golden builder is byte-deterministic and preserves the anchored v1 receipt", () => {
  const before = snapshot();
  run(["scripts/build-state-pinning-v2-golden.mjs"]);
  assertUnchanged(before, "state-pinning v2 golden builder (run 1)");
  run(["scripts/build-state-pinning-v2-golden.mjs"]);
  assertUnchanged(before, "state-pinning v2 golden builder (run 2)");
});
