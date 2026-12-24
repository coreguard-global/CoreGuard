import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { deriveSettlementView } from "../../packages/x402/two-authorities.mjs";
const PYTHON3 = process.platform === "win32" ? "python" : "python3";
process.env.PYTHONIOENCODING = process.env.PYTHONIOENCODING || "utf-8";
const normNL = (s) => (typeof s === 'string' ? s.replace(/\r\n/g, '\n') : s);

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
  const pyRun = run(PYTHON3, [PY_LEG, "--packet", PACKET]);
  assert.equal(nodeRun.status, 0, nodeRun.stdout + nodeRun.stderr);
  assert.equal(pyRun.status, 0, pyRun.stdout + pyRun.stderr);
  assert.equal(normNL(nodeRun.stdout), normNL(pyRun.stdout), "Node and Python must print identical bytes");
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
  const pyRun = run(PYTHON3, [PY_LEG, "--packet", badPath]);
  assert.equal(nodeRun.status, 1);
  assert.equal(pyRun.status, 1);
  assert.equal(normNL(nodeRun.stdout), normNL(pyRun.stdout), "both legs must report the same mismatch bytes");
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
  const shapePy = run(PYTHON3, [PY_LEG, "--packet", shapePath]);
  assert.equal(shapeNode.status, 0, shapeNode.stdout + shapeNode.stderr);
  assert.equal(shapePy.status, 0, shapePy.stdout + shapePy.stderr);
  assert.equal(normNL(shapeNode.stdout), normNL(shapePy.stdout), "both legs must agree byte for byte on non-string shapes");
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
  const missing = run(PYTHON3, [PY_LEG, "--packet", join(work, "missing.json")]);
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
  const pyRun = run(PYTHON3, [PY_LEG, "--packet", shapePath]);
  assert.equal(nodeRun.signal, null, "Node leg must not be killed by a signal");
  assert.equal(pyRun.signal, null, "Python leg must not be killed by a signal");
  assert.doesNotMatch(nodeRun.stderr, /Error|Traceback/);
  assert.doesNotMatch(pyRun.stderr, /Traceback|Error/);
  assert.equal(nodeRun.status, 0, nodeRun.stdout + nodeRun.stderr);
  assert.equal(pyRun.status, 0, pyRun.stdout + pyRun.stderr);
  assert.equal(normNL(nodeRun.stdout), normNL(pyRun.stdout), "both legs must print identical bytes on malformed JSON shapes");
  const report = JSON.parse(nodeRun.stdout);
  assert.equal(report.passed, vectors.length);
  assert.equal(report.failed, 0);
  assert.ok(report.cases.every((c) => c.ok));
  assert.deepEqual(report.cases.map((c) => c.id), vectors.map((v) => v.id));
});

test("x402 two authorities: seeded differential fuzz on malformed shapes and numeric edges keeps both legs alive and byte-identical", () => {
  const RAW_NUMBER = Symbol("rawNumber");
  const rawNumber = (text) => ({ [RAW_NUMBER]: text });
  const toJson = (value) => {
    if (value !== null && typeof value === "object" && Object.prototype.hasOwnProperty.call(value, RAW_NUMBER)) return value[RAW_NUMBER];
    if (value === null) return "null";
    if (Array.isArray(value)) return "[" + value.map(toJson).join(",") + "]";
    if (typeof value === "string") return JSON.stringify(value);
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw new Error("non-finite number in fuzz value");
      return JSON.stringify(value);
    }
    if (typeof value === "boolean") return value ? "true" : "false";
    if (typeof value === "object") {
      return "{" + Object.keys(value).map((k) => JSON.stringify(k) + ":" + toJson(value[k])).join(",") + "}";
    }
    throw new Error("unsupported fuzz value: " + typeof value);
  };
  const makeRng = (seed) => {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  const base = JSON.parse(readFileSync(PACKET, "utf8"));
  const tx = base.vectors[0].rail.transactionId;
  const baseStore = base.vectors[0].store;
  const baseRail = base.vectors[0].rail;
  const rng = makeRng(0x5eed2026);
  const pick = (list) => list[Math.floor(rng() * list.length)];
  const chance = (p) => rng() < p;
  const rawNumbers = [
    rawNumber("100.0"),
    rawNumber("1e2"),
    rawNumber("-0.0"),
    rawNumber("9007199254740992"),
    rawNumber("9007199254740993"),
    rawNumber("1e30"),
    rawNumber("1e400"),
  ];
  const scalar = () => {
    const r = rng();
    if (r < 0.15) return null;
    if (r < 0.3) return pick([true, false]);
    if (r < 0.45) return pick([0, 7, -1, 1.5, 100, 100.5]);
    if (r < 0.65) return pick(rawNumbers);
    if (r < 0.85) return pick(["", "SETTLED", "SUCCESS", "FAILED", "purchase-0001", "buyer-A", tx]);
    return pick([[], ["SETTLED"], [1, "SUCCESS"], {}, { x: 1 }, { value: "SUCCESS" }]);
  };
  const anyValue = () => {
    const r = rng();
    if (r < 0.55) return scalar();
    if (r < 0.75) return [scalar(), scalar()];
    if (r < 0.9) return { state: scalar(), receipt: scalar() };
    return { nested: { value: scalar() } };
  };
  const randomStore = () => {
    const r = rng();
    if (r < 0.12) return anyValue();
    if (r < 0.2) return null;
    const store = structuredClone(baseStore);
    if (chance(0.35)) store.state = pick(["SETTLED", "SETTLED", "SIGNED", "RESERVED", anyValue()]);
    if (chance(0.35)) store.owner = chance(0.5) ? baseStore.owner : anyValue();
    if (chance(0.35)) store.intentDigest = chance(0.5) ? baseStore.intentDigest : anyValue();
    if (chance(0.35)) store.purchaseId = chance(0.5) ? baseStore.purchaseId : anyValue();
    if (chance(0.5)) {
      const rr = rng();
      if (rr < 0.25) store.receipt = anyValue();
      else if (rr < 0.5) store.receipt = { id: "receipt-fuzz" };
      else if (rr < 0.75) store.receipt = { id: "receipt-fuzz", transactionId: chance(0.5) ? tx : anyValue() };
      else delete store.receipt;
    }
    if (chance(0.1)) store["extra_" + Math.floor(rng() * 5)] = anyValue();
    return store;
  };
  const randomRail = () => {
    const r = rng();
    if (r < 0.12) return null;
    if (r < 0.22) return anyValue();
    const rail = { ...structuredClone(baseRail) };
    if (chance(0.35)) rail.transactionId = chance(0.5) ? tx : anyValue();
    if (chance(0.35)) rail.consumed = chance(0.65) ? true : anyValue();
    if (chance(0.35)) rail.result = chance(0.65) ? pick(["SUCCESS", "FAILED"]) : anyValue();
    if (chance(0.45)) {
      rail.feeCharged = chance(0.55)
        ? pick([0, 100, 100, 9007199254740991, rawNumber("100.0"), rawNumber("1e2"), rawNumber("-0.0")])
        : pick([
            -1,
            1.5,
            100.5,
            "100",
            true,
            null,
            [],
            {},
            rawNumber("9007199254740992"),
            rawNumber("9007199254740993"),
            rawNumber("1e30"),
            rawNumber("1e400"),
          ]);
    }
    if (chance(0.35)) rail.consensusTimestamp = chance(0.5) ? baseRail.consensusTimestamp : anyValue();
    if (chance(0.35)) rail.owner = chance(0.5) ? baseRail.owner : anyValue();
    if (chance(0.35)) rail.intentDigest = chance(0.5) ? baseRail.intentDigest : anyValue();
    if (chance(0.35)) rail.purchaseId = chance(0.5) ? baseRail.purchaseId : anyValue();
    if (chance(0.08)) {
      delete rail[pick(["owner", "intentDigest", "purchaseId", "feeCharged", "result", "consumed", "consensusTimestamp", "transactionId"])];
    }
    return rail;
  };

  const withFee = (id, feeCharged) => ({
    id,
    store: structuredClone(baseStore),
    rail: { ...structuredClone(baseRail), feeCharged },
  });
  const edgeVectors = [
    withFee("edge-fee-100.0", rawNumber("100.0")),
    withFee("edge-fee-1e2", rawNumber("1e2")),
    withFee("edge-fee-neg-zero", rawNumber("-0.0")),
    withFee("edge-fee-fraction", 100.5),
    withFee("edge-fee-max-safe", 9007199254740991),
    withFee("edge-fee-above-safe", rawNumber("9007199254740992")),
    withFee("edge-fee-large-int", rawNumber("9007199254740993")),
    withFee("edge-fee-1e30", rawNumber("1e30")),
    withFee("edge-fee-overflow", rawNumber("1e400")),
    {
      id: "edge-tx-large-int",
      store: structuredClone(baseStore),
      rail: { ...structuredClone(baseRail), transactionId: rawNumber("9007199254740993") },
    },
    {
      id: "edge-consensus-large-int",
      store: structuredClone(baseStore),
      rail: { ...structuredClone(baseRail), consensusTimestamp: rawNumber("9007199254740993") },
    },
    {
      id: "edge-state-large-int",
      store: { ...structuredClone(baseStore), state: rawNumber("9007199254740993") },
      rail: structuredClone(baseRail),
    },
  ];
  const fuzzVectors = [];
  for (let i = 0; i < 120; i += 1) {
    fuzzVectors.push({ id: "fuzz-" + String(i).padStart(3, "0"), store: randomStore(), rail: randomRail() });
  }
  const vectors = [...edgeVectors, ...fuzzVectors].map((v) => ({ ...v, expected: { __fuzz_placeholder__: true } }));
  const placeholderPath = join(work, "fuzz-placeholder.json");
  writeFileSync(placeholderPath, toJson({ ...base, vectors }) + "\n");

  const firstNode = run(process.execPath, [NODE_LEG, "--packet", placeholderPath]);
  const firstPy = run(PYTHON3, [PY_LEG, "--packet", placeholderPath]);
  assert.equal(firstNode.signal, null, "Node leg must not be killed by a signal");
  assert.equal(firstPy.signal, null, "Python leg must not be killed by a signal");
  assert.doesNotMatch(firstNode.stderr, /Error|Traceback/);
  assert.doesNotMatch(firstPy.stderr, /Traceback|Error/);
  assert.equal(firstNode.status, 1);
  assert.equal(firstPy.status, 1);
  assert.equal(normNL(firstNode.stdout), normNL(firstPy.stdout), "placeholder pass must print identical bytes");
  const firstReport = JSON.parse(firstNode.stdout);
  assert.equal(firstReport.cases.length, vectors.length);
  assert.equal(firstReport.failed, vectors.length);
  assert.deepEqual(firstReport.cases.map((c) => c.id), vectors.map((v) => v.id));

  const filled = vectors.map((v, i) => ({ ...v, expected: firstReport.cases[i].view }));
  const filledPath = join(work, "fuzz-filled.json");
  writeFileSync(filledPath, toJson({ ...base, vectors: filled }) + "\n");
  const nodeRun = run(process.execPath, [NODE_LEG, "--packet", filledPath]);
  const pyRun = run(PYTHON3, [PY_LEG, "--packet", filledPath]);
  assert.equal(nodeRun.signal, null);
  assert.equal(pyRun.signal, null);
  assert.doesNotMatch(nodeRun.stderr, /Error|Traceback/);
  assert.doesNotMatch(pyRun.stderr, /Traceback|Error/);
  assert.equal(nodeRun.status, 0, nodeRun.stdout + nodeRun.stderr);
  assert.equal(pyRun.status, 0, pyRun.stdout + pyRun.stderr);
  assert.equal(normNL(nodeRun.stdout), normNL(pyRun.stdout), "both legs must print identical bytes on all fuzz cases");
  const report = JSON.parse(nodeRun.stdout);
  assert.equal(report.passed, vectors.length);
  assert.equal(report.failed, 0);
  assert.ok(report.cases.every((c) => c.ok));

  const views = new Map(report.cases.map((c) => [c.id, c.view]));
  const observed = (fee) => ({
    verdict: "settlement_observed",
    reason: "records_agree",
    storeState: "SETTLED",
    storeTransactionId: tx,
    railTransactionId: tx,
    railResult: "SUCCESS",
    railFeeCharged: fee,
  });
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
  assert.deepEqual(views.get("edge-fee-100.0"), observed(100));
  assert.deepEqual(views.get("edge-fee-1e2"), observed(100));
  assert.deepEqual(views.get("edge-fee-neg-zero"), observed(0));
  assert.deepEqual(views.get("edge-fee-max-safe"), observed(9007199254740991));
  for (const id of [
    "edge-fee-fraction",
    "edge-fee-above-safe",
    "edge-fee-large-int",
    "edge-fee-1e30",
    "edge-fee-overflow",
  ]) {
    assert.deepEqual(views.get(id), malformed({ railFeeCharged: null }), id);
  }
  assert.deepEqual(views.get("edge-tx-large-int"), malformed({ railTransactionId: null }));
  assert.deepEqual(views.get("edge-consensus-large-int"), malformed());
  assert.deepEqual(views.get("edge-state-large-int"), {
    verdict: "no_purchase",
    reason: "no_store",
    storeState: null,
    storeTransactionId: null,
    railTransactionId: tx,
    railResult: "SUCCESS",
    railFeeCharged: 100,
  });
});
