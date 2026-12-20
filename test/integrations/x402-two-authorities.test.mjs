import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { deriveSettlementView } from "../../packages/x402/two-authorities.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PACKET = join(REPO, "spec", "x402-two-authorities-v0.1.json");
const NODE_LEG = join(REPO, "packages", "x402", "two-authorities.mjs");
const PY_LEG = join(REPO, "implementations", "python", "x402_two_authorities.py");
const SYNC = join(REPO, "scripts", "x402-two-authorities-sync.mjs");
const work = mkdtempSync(join(tmpdir(), "cg-x402-two-authorities-"));

test.after(() => rmSync(work, { recursive: true, force: true }));

function run(cmd, args) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(cmd, args, { cwd: REPO, encoding: "utf8", env });
}

test("x402 two authorities: the frozen packet runs 11/11 with byte-identical Node and Python output", () => {
  const raw = readFileSync(PACKET);
  const packet = JSON.parse(raw.toString("utf8"));
  const normalized = Buffer.from(JSON.stringify(packet, null, 2) + "\n", "utf8");
  assert.equal(normalized.length, 17709);
  assert.equal(createHash("sha256").update(normalized).digest("hex"), "553b5e64a0832dfc75a0b187ed124eaa50e9fd16f777137fb494a20f5bc4619b");
  assert.equal(packet.packetId, "x402-two-authorities-v0.1");
  assert.equal(packet.spec, "CG-X402-TWO-AUTHORITIES/1");
  assert.equal(packet.vectors.length, 11);
  assert.equal(packet.precedence.length, 9);

  const nodeRun = run(process.execPath, [NODE_LEG, "--packet", PACKET]);
  const pyRun = run("python3", [PY_LEG, "--packet", PACKET]);
  assert.equal(nodeRun.status, 0, nodeRun.stdout + nodeRun.stderr);
  assert.equal(pyRun.status, 0, pyRun.stdout + pyRun.stderr);
  assert.equal(nodeRun.stdout, pyRun.stdout, "Node and Python must print identical bytes");
  assert.equal(nodeRun.stdout.split("\n").filter(Boolean).length, 1, "one canonical JSON line");
  const report = JSON.parse(nodeRun.stdout);
  assert.equal(report.packet, "x402-two-authorities-v0.1");
  assert.equal(report.spec, "CG-X402-TWO-AUTHORITIES/1");
  assert.equal(report.passed, 11);
  assert.equal(report.failed, 0);
  assert.ok(report.cases.every((c) => c.ok));
  const byId = new Map(report.cases.map((c) => [c.id, c.view]));
  assert.equal(byId.get("store-settled-rail-observed").verdict, "settlement_observed");
  assert.equal(byId.get("store-settled-rail-absent").verdict, "settlement_pending");
  assert.equal(byId.get("store-settled-rail-absent").reason, "rail_absent");
  assert.equal(byId.get("rail-success-store-signed").reason, "store_not_settled");
  assert.equal(byId.get("multi-fault-malformed-beats-unbound-and-mismatch").reason, "rail_malformed");
  assert.equal(byId.get("multi-fault-transaction-mismatch-beats-rail-failed").reason, "rail_transaction_mismatch");
  assert.equal(byId.get("rail-success-without-store-row").verdict, "no_purchase");

  const sync = run(process.execPath, [SYNC]);
  assert.equal(sync.status, 0, sync.stdout + sync.stderr);
  assert.match(sync.stdout, /11\/11 vectors · node and python byte-identical/);
  assert.match(sync.stdout, /3\/3 checks agreed/);
  assert.match(sync.stdout, /TWO-AUTHORITIES-SYNC OK/);
  assert.ok(raw.equals(readFileSync(PACKET)), "the packet bytes must not change");
});

test("x402 two authorities: a mutated expectation fails identically in both legs and the derivation does not mutate inputs", () => {
  const base = JSON.parse(readFileSync(PACKET, "utf8"));
  const mutated = structuredClone(base);
  mutated.vectors[0].expected.verdict = "settlement_pending";
  const badPath = join(work, "mutated-expectation.json");
  writeFileSync(badPath, JSON.stringify(mutated, null, 2) + "\n");

  const nodeRun = run(process.execPath, [NODE_LEG, "--packet", badPath]);
  const pyRun = run("python3", [PY_LEG, "--packet", badPath]);
  assert.equal(nodeRun.status, 1);
  assert.equal(pyRun.status, 1);
  assert.equal(nodeRun.stdout, pyRun.stdout, "both legs must report the same mismatch bytes");
  const report = JSON.parse(nodeRun.stdout);
  assert.equal(report.failed, 1);
  assert.equal(report.passed, 10);
  const failed = report.cases.filter((c) => !c.ok);
  assert.deepEqual(failed.map((c) => c.id), ["store-settled-rail-observed"]);
  assert.equal(failed[0].view.verdict, "settlement_observed");

  // Negative control: non-string store state and rail result shapes must not crash
  // either leg; both must return the same malformed / no_store views byte for byte.
  const tx = "0.0.1234@1766188800.000000000";
  const storeBase = base.vectors[0].store;
  const railBase = base.vectors[0].rail;
  const malformedRailView = {
    verdict: "settlement_pending",
    reason: "rail_malformed",
    storeState: "SETTLED",
    storeTransactionId: tx,
    railTransactionId: tx,
    railResult: null,
    railFeeCharged: 100,
  };
  const shapePacket = {
    ...base,
    vectors: [
      {
        id: "non-string-store-state-list",
        store: { ...structuredClone(storeBase), state: ["SETTLED"] },
        rail: structuredClone(railBase),
        expected: {
          verdict: "no_purchase",
          reason: "no_store",
          storeState: null,
          storeTransactionId: null,
          railTransactionId: tx,
          railResult: "SUCCESS",
          railFeeCharged: 100,
        },
      },
      {
        id: "non-string-store-state-object",
        store: { ...structuredClone(storeBase), state: { value: "SETTLED" } },
        rail: null,
        expected: {
          verdict: "no_purchase",
          reason: "no_store",
          storeState: null,
          storeTransactionId: null,
          railTransactionId: null,
          railResult: null,
          railFeeCharged: null,
        },
      },
      {
        id: "non-string-rail-result-list",
        store: structuredClone(storeBase),
        rail: { ...structuredClone(railBase), result: ["SUCCESS"] },
        expected: malformedRailView,
      },
      {
        id: "non-string-rail-result-object",
        store: structuredClone(storeBase),
        rail: { ...structuredClone(railBase), result: { value: "SUCCESS" } },
        expected: malformedRailView,
      },
      {
        id: "non-string-rail-result-number",
        store: structuredClone(storeBase),
        rail: { ...structuredClone(railBase), result: 7 },
        expected: malformedRailView,
      },
    ],
  };
  const shapePath = join(work, "non-string-shapes.json");
  writeFileSync(shapePath, JSON.stringify(shapePacket, null, 2) + "\n");
  const shapeNode = run(process.execPath, [NODE_LEG, "--packet", shapePath]);
  const shapePy = run("python3", [PY_LEG, "--packet", shapePath]);
  assert.equal(shapeNode.status, 0, shapeNode.stdout + shapeNode.stderr);
  assert.equal(shapePy.status, 0, shapePy.stdout + shapePy.stderr);
  assert.equal(shapeNode.stdout, shapePy.stdout, "both legs must agree byte for byte on non-string shapes");
  const shapeReport = JSON.parse(shapeNode.stdout);
  assert.equal(shapeReport.passed, 5);
  assert.equal(shapeReport.failed, 0);
  assert.ok(shapeReport.cases.every((c) => c.ok));
  assert.equal(shapeReport.cases[0].view.reason, "no_store");
  assert.equal(shapeReport.cases[1].view.reason, "no_store");
  assert.deepEqual(shapeReport.cases.slice(2).map((c) => c.view.reason), ["rail_malformed", "rail_malformed", "rail_malformed"]);
  assert.ok(shapeReport.cases.slice(2).every((c) => c.view.railResult === null));

  // Negative controls on the derivation itself.
  const store = structuredClone(base.vectors[0].store);
  const rail = structuredClone(base.vectors[0].rail);
  const storeBefore = JSON.stringify(store);
  const railBefore = JSON.stringify(rail);
  assert.equal(deriveSettlementView({ store, rail }).verdict, "settlement_observed");
  assert.equal(deriveSettlementView({ store, rail: null }).verdict, "settlement_pending");
  assert.equal(deriveSettlementView({ store: null, rail }).verdict, "no_purchase");
  assert.equal(deriveSettlementView({ store, rail: { ...rail, feeCharged: "100" } }).reason, "rail_malformed");
  assert.equal(deriveSettlementView({ store, rail: { ...rail, feeCharged: -1 } }).reason, "rail_malformed");
  assert.equal(deriveSettlementView({ store, rail: { ...rail, result: "MAYBE" } }).reason, "rail_malformed");
  assert.equal(JSON.stringify(store), storeBefore, "the store row must not be mutated");
  assert.equal(JSON.stringify(rail), railBefore, "the rail observation must not be mutated");

  const usage = run(process.execPath, [NODE_LEG, "--packet"]);
  assert.equal(usage.status, 2);
  const missing = run("python3", [PY_LEG, "--packet", join(work, "missing.json")]);
  assert.equal(missing.status, 2);
});

test("x402 two authorities: malformed JSON shapes do not crash either leg and both print identical bytes", () => {
  const base = JSON.parse(readFileSync(PACKET, "utf8"));
  const tx = "0.0.1234@1766188800.000000000";
  const storeBase = base.vectors[0].store;
  const railBase = base.vectors[0].rail;
  const noRail = { railTransactionId: null, railResult: null, railFeeCharged: null };
  const noStoreNoRail = { verdict: "no_purchase", reason: "no_store", storeState: null, storeTransactionId: null, ...noRail };
  const noStoreWithRail = {
    verdict: "no_purchase",
    reason: "no_store",
    storeState: null,
    storeTransactionId: null,
    railTransactionId: tx,
    railResult: "SUCCESS",
    railFeeCharged: 100,
  };
  const receiptMissing = {
    verdict: "settlement_pending",
    reason: "store_receipt_missing",
    storeState: "SETTLED",
    storeTransactionId: null,
    railTransactionId: tx,
    railResult: "SUCCESS",
    railFeeCharged: 100,
  };
  const malformed = (over = {}) => ({
    verdict: "settlement_pending",
    reason: "rail_malformed",
    storeState: "SETTLED",
    storeTransactionId: tx,
    railTransactionId: tx,
    railResult: "SUCCESS",
    railFeeCharged: 100,
    ...over,
  });
  const shape = (id, store, rail, expected) => ({ id, store, rail, expected });
  const vectors = [
    shape("store-array", [], structuredClone(railBase), noStoreWithRail),
    shape("store-string", "SETTLED", null, noStoreNoRail),
    shape("store-number-state", { ...structuredClone(storeBase), state: 7 }, structuredClone(railBase), noStoreWithRail),
    shape("store-bool-state", { ...structuredClone(storeBase), state: true }, null, noStoreNoRail),
    shape("store-receipt-array", { ...structuredClone(storeBase), receipt: [tx] }, structuredClone(railBase), receiptMissing),
    shape("rail-string", structuredClone(storeBase), "SUCCESS", malformed(noRail)),
    shape("rail-array", structuredClone(storeBase), [], malformed(noRail)),
    shape("rail-number", structuredClone(storeBase), 7, malformed(noRail)),
    shape("rail-bool", structuredClone(storeBase), true, malformed(noRail)),
    shape("rail-result-bool", structuredClone(storeBase), { ...structuredClone(railBase), result: true }, malformed({ railResult: null })),
    shape("rail-result-null", structuredClone(storeBase), { ...structuredClone(railBase), result: null }, malformed({ railResult: null })),
    shape("rail-result-number", structuredClone(storeBase), { ...structuredClone(railBase), result: 7 }, malformed({ railResult: null })),
    shape("rail-consumed-string", structuredClone(storeBase), { ...structuredClone(railBase), consumed: "true" }, malformed()),
    shape("rail-consumed-number", structuredClone(storeBase), { ...structuredClone(railBase), consumed: 1 }, malformed()),
    shape("rail-fee-fraction", structuredClone(storeBase), { ...structuredClone(railBase), feeCharged: 1.5 }, malformed({ railFeeCharged: null })),
    shape("rail-fee-negative", structuredClone(storeBase), { ...structuredClone(railBase), feeCharged: -1 }, malformed({ railFeeCharged: null })),
    shape("rail-fee-string", structuredClone(storeBase), { ...structuredClone(railBase), feeCharged: "100" }, malformed({ railFeeCharged: null })),
    shape("rail-fee-bool", structuredClone(storeBase), { ...structuredClone(railBase), feeCharged: true }, malformed({ railFeeCharged: null })),
    shape("rail-tx-number", structuredClone(storeBase), { ...structuredClone(railBase), transactionId: 7 }, malformed({ railTransactionId: null })),
    shape("rail-tx-array", structuredClone(storeBase), { ...structuredClone(railBase), transactionId: [] }, malformed({ railTransactionId: null })),
    shape("rail-consensus-number", structuredClone(storeBase), { ...structuredClone(railBase), consensusTimestamp: 7 }, malformed()),
    shape("rail-owner-number", structuredClone(storeBase), { ...structuredClone(railBase), owner: 7 }, malformed()),
    shape("rail-intent-array", structuredClone(storeBase), { ...structuredClone(railBase), intentDigest: [] }, malformed()),
    shape("rail-purchase-object", structuredClone(storeBase), { ...structuredClone(railBase), purchaseId: {} }, malformed()),
    { id: "missing-store-key", rail: structuredClone(railBase), expected: noStoreWithRail },
    { id: "missing-both-keys", expected: noStoreNoRail },
  ];
  const shapePath = join(work, "malformed-shapes.json");
  writeFileSync(shapePath, JSON.stringify({ ...base, vectors }, null, 2) + "\n");

  const nodeRun = run(process.execPath, [NODE_LEG, "--packet", shapePath]);
  const pyRun = run("python3", [PY_LEG, "--packet", shapePath]);
  assert.equal(nodeRun.signal, null, "Node leg must not be killed by a signal");
  assert.equal(pyRun.signal, null, "Python leg must not be killed by a signal");
  assert.doesNotMatch(nodeRun.stderr, /Error|Traceback/);
  assert.doesNotMatch(pyRun.stderr, /Traceback|Error/);
  assert.equal(nodeRun.status, 0, nodeRun.stdout + nodeRun.stderr);
  assert.equal(pyRun.status, 0, pyRun.stdout + pyRun.stderr);
  assert.equal(nodeRun.stdout, pyRun.stdout, "both legs must print identical bytes on malformed JSON shapes");
  const report = JSON.parse(nodeRun.stdout);
  assert.equal(report.passed, vectors.length);
  assert.equal(report.failed, 0);
  assert.ok(report.cases.every((c) => c.ok));
  assert.deepEqual(report.cases.map((c) => c.id), vectors.map((v) => v.id));
});
