import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { deriveObservationViews } from "../../packages/x402/two-authorities-observations.mjs";
const PYTHON3 = process.platform === "win32" ? "python" : "python3";
process.env.PYTHONIOENCODING = process.env.PYTHONIOENCODING || "utf-8";
const normNL = (s) => (typeof s === 'string' ? s.replace(/\r\n/g, '\n') : s);

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PACKET = join(REPO, "spec", "x402-two-authorities-observations-v0.1.json");
const V01_PACKET = join(REPO, "spec", "x402-two-authorities-v0.1.json");
const V02_PACKET = join(REPO, "spec", "x402-two-authorities-v0.2.json");
const NODE_LEG = join(REPO, "packages", "x402", "two-authorities-observations.mjs");
const PY_LEG = join(REPO, "implementations", "python", "x402_two_authorities_observations.py");
const SYNC = join(REPO, "scripts", "x402-two-authorities-observations-sync.mjs");
const PACKET_SHA = "45d8e7a3c963e7c3c76dac9c236352c9670b412af38e9dbda6b5cb7b17066a73";
const REPORT_SHA = "5aae1e7cff00fa87482ede4c3468532c458599e48aa7d56265d397721520d748";
const work = mkdtempSync(join(tmpdir(), "cg-x402-two-authorities-observations-"));

test.after(() => rmSync(work, { recursive: true, force: true }));

function run(cmd, args) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(cmd, args, { cwd: REPO, encoding: "utf8", env });
}

test("x402 two authorities observations v0.1: frozen packet runs 17/17 with byte-identical Node and Python output", () => {
  const raw = readFileSync(PACKET);
  const packet = JSON.parse(raw.toString("utf8"));
  const normalized = Buffer.from(JSON.stringify(packet, null, 2) + "\n", "utf8");
  assert.equal(normalized.length, 53737);
  assert.equal(createHash("sha256").update(normalized).digest("hex"), PACKET_SHA);
  assert.equal(packet.packetId, "x402-two-authorities-observations-v0.1");
  assert.equal(packet.spec, "CG-X402-TWO-AUTHORITIES-OBSERVATIONS/1");
  assert.equal(packet.status, "DRAFT_FROZEN_FOR_REVIEW");
  assert.equal(packet.preRegistered, true);
  assert.equal(packet.vectors.length, 17);
  assert.equal(packet.precedence.length, 10);
  assert.equal(packet.rules.length, 14);
  assert.match(packet.claimBoundary, /asserted, not observed/);
  assert.match(packet.claimBoundary, /does not change x402-two-authorities-v0\.1, x402-two-authorities-v0\.2/);
  assert.match(packet.claimBoundary, /VERIFIED != SAFE, PASS != SAFE/);

  const nodeRun = run(process.execPath, [NODE_LEG, "--packet", PACKET]);
  const pyRun = run(PYTHON3, [PY_LEG, "--packet", PACKET]);
  assert.equal(nodeRun.status, 0, nodeRun.stdout + nodeRun.stderr);
  assert.equal(pyRun.status, 0, pyRun.stdout + pyRun.stderr);
  assert.equal(normNL(nodeRun.stdout), normNL(pyRun.stdout), "Node and Python must print identical bytes");
  assert.equal(nodeRun.stdout.split("\n").filter(Boolean).length, 1, "one canonical JSON line");
  assert.equal(Buffer.byteLength(nodeRun.stdout, "utf8"), 11715);
  assert.equal(createHash("sha256").update(nodeRun.stdout, "utf8").digest("hex"), REPORT_SHA);
  const report = JSON.parse(nodeRun.stdout);
  assert.equal(report.packet, "x402-two-authorities-observations-v0.1");
  assert.equal(report.spec, "CG-X402-TWO-AUTHORITIES-OBSERVATIONS/1");
  assert.equal(report.passed, 17);
  assert.equal(report.failed, 0);
  assert.ok(report.cases.every((c) => c.ok));
  const byId = new Map(report.cases.map((c) => [c.id, c.rows]));
  assert.ok([...byId.values()].flat().every((v) => v.railBinding === "caller_asserted_not_observed"));

  const disagreeResult = byId.get("two-bound-observations-disagree-success-vs-failed")[0];
  assert.equal(disagreeResult.verdict, "settlement_conflict");
  assert.equal(disagreeResult.reason, "rail_observations_disagree");
  assert.equal(disagreeResult.railObservationCount, 2);
  assert.equal(disagreeResult.railDistinctObservations, 2);
  assert.equal(disagreeResult.railResult, null);
  assert.deepEqual(disagreeResult.railResults, ["FAILED", "SUCCESS"]);
  assert.equal(disagreeResult.railTransactionId, "0.0.1234@1766188800.000000000");
  assert.deepEqual(disagreeResult.railTransactionIds, ["0.0.1234@1766188800.000000000"]);
  assert.deepEqual(disagreeResult.railFeesCharged, [100]);
  assert.deepEqual(disagreeResult.railTransactionClaimants, ["purchase-0001"]);

  const disagreeFee = byId.get("two-bound-observations-disagree-fee")[0];
  assert.equal(disagreeFee.verdict, "settlement_conflict");
  assert.equal(disagreeFee.reason, "rail_observations_disagree");
  assert.equal(disagreeFee.railResult, "SUCCESS");
  assert.equal(disagreeFee.railFeeCharged, null);
  assert.deepEqual(disagreeFee.railFeesCharged, [100, 101]);

  const agreeControl = byId.get("two-bound-observations-agree-control")[0];
  assert.equal(agreeControl.verdict, "settlement_observed");
  assert.equal(agreeControl.reason, "records_agree");
  assert.equal(agreeControl.railObservationCount, 2);
  assert.equal(agreeControl.railDistinctObservations, 1);
  assert.equal(agreeControl.railResult, "SUCCESS");
  assert.equal(agreeControl.railFeeCharged, 100);
  assert.deepEqual(agreeControl.railTransactionClaimants, ["purchase-0001"]);

  const disagreeSwapped = byId.get("two-bound-observations-disagree-order-swapped")[0];
  assert.deepEqual(disagreeSwapped, disagreeResult, "swapping observation order must give the same view");

  const shared = byId.get("one-transaction-two-purchase-ids");
  assert.equal(shared.length, 2);
  assert.deepEqual(shared.map((r) => r.storePurchaseId), ["purchase-0001", "purchase-0002"]);
  for (const row of shared) {
    assert.equal(row.verdict, "settlement_conflict");
    assert.equal(row.reason, "rail_transaction_claimed_by_multiple_purchases");
    assert.equal(row.railResult, "SUCCESS");
    assert.equal(row.railDistinctObservations, 1);
    assert.deepEqual(row.railTransactionClaimants, ["purchase-0001", "purchase-0002"]);
  }
  assert.deepEqual(shared[0].railTransactionClaimants, shared[1].railTransactionClaimants);
  assert.notEqual(shared[0].storePurchaseId, shared[1].storePurchaseId, "rows are not merged");

  const sharedSwapped = byId.get("one-transaction-two-purchase-ids-order-swapped");
  const byPurchase = (rows) => new Map(rows.map((r) => [r.storePurchaseId, r]));
  const originalByPurchase = byPurchase(shared);
  for (const [purchaseId, view] of byPurchase(sharedSwapped)) {
    assert.deepEqual(view, originalByPurchase.get(purchaseId), "swapping row order must give the same per-row view");
  }

  const singleControl = byId.get("one-transaction-single-purchase-control")[0];
  assert.equal(singleControl.verdict, "settlement_observed");
  assert.equal(singleControl.reason, "records_agree");
  assert.deepEqual(singleControl.railTransactionClaimants, ["purchase-0001"]);

  const malformed = byId.get("multi-fault-malformed-beats-unbound-and-failed")[0];
  assert.equal(malformed.verdict, "settlement_pending");
  assert.equal(malformed.reason, "rail_malformed");
  assert.equal(malformed.railObservationCount, 3);
  assert.equal(malformed.railDistinctObservations, null);
  assert.equal(malformed.railResult, null);
  assert.equal(malformed.railFeeCharged, null);
  assert.deepEqual(malformed.railResults, ["FAILED", "SUCCESS"]);

  const unbound = byId.get("multi-fault-unbound-beats-disagree")[0];
  assert.equal(unbound.verdict, "settlement_conflict");
  assert.equal(unbound.reason, "rail_unbound");
  assert.equal(unbound.railDistinctObservations, 2);
  assert.deepEqual(unbound.railFeesCharged, [100, 101]);

  const receiptMissing = byId.get("multi-fault-receipt-missing-beats-disagree")[0];
  assert.equal(receiptMissing.verdict, "settlement_pending");
  assert.equal(receiptMissing.reason, "store_receipt_missing");
  assert.equal(receiptMissing.storeTransactionId, null);
  assert.equal(receiptMissing.railDistinctObservations, 2);
  assert.deepEqual(receiptMissing.railTransactionClaimants, []);

  const mismatch = byId.get("multi-fault-transaction-mismatch-beats-disagree")[0];
  assert.equal(mismatch.verdict, "settlement_conflict");
  assert.equal(mismatch.reason, "rail_transaction_mismatch");
  assert.deepEqual(mismatch.railTransactionIds, [
    "0.0.1234@1766188800.000000000",
    "0.0.1234@1766189999.000000000",
  ]);
  assert.equal(mismatch.railTransactionId, null);

  const mixed = byId.get("multi-fault-disagree-beats-multiple-purchases");
  assert.equal(mixed[0].reason, "rail_observations_disagree");
  assert.equal(mixed[1].reason, "rail_transaction_claimed_by_multiple_purchases");
  assert.deepEqual(mixed[0].railTransactionClaimants, ["purchase-0001", "purchase-0002"]);
  assert.deepEqual(mixed[1].railTransactionClaimants, ["purchase-0001", "purchase-0002"]);

  const absent = byId.get("rail-absent-empty-observation-list")[0];
  assert.equal(absent.verdict, "settlement_pending");
  assert.equal(absent.reason, "rail_absent");
  assert.equal(absent.railObservationCount, 0);
  assert.equal(absent.railDistinctObservations, null);
  assert.equal(absent.railTransactionId, null);
  assert.deepEqual(absent.railTransactionIds, []);

  const nonList = byId.get("rail-observations-not-list-malformed")[0];
  assert.equal(nonList.verdict, "settlement_pending");
  assert.equal(nonList.reason, "rail_malformed");
  assert.equal(nonList.railObservationCount, null);
  assert.equal(nonList.railDistinctObservations, null);
  assert.equal(nonList.railResult, null);
  assert.deepEqual(nonList.railResults, []);
  assert.deepEqual(nonList.railTransactionIds, []);

  const signed = byId.get("store-signed-two-agreeing-success-observations")[0];
  assert.equal(signed.verdict, "settlement_conflict");
  assert.equal(signed.reason, "store_not_settled");
  assert.equal(signed.storeState, "SIGNED");
  assert.equal(signed.railDistinctObservations, 1);
  assert.deepEqual(signed.railTransactionClaimants, []);

  const consensusDisagree = byId.get("identical-success-observations-different-consensus-timestamp-disagree")[0];
  assert.equal(consensusDisagree.verdict, "settlement_conflict");
  assert.equal(consensusDisagree.reason, "rail_observations_disagree");
  assert.equal(consensusDisagree.railResult, "SUCCESS");
  assert.equal(consensusDisagree.railFeeCharged, 100);
  assert.equal(consensusDisagree.railDistinctObservations, 2);

  const noStore = byId.get("no-store-with-bound-observation")[0];
  assert.equal(noStore.verdict, "no_purchase");
  assert.equal(noStore.reason, "no_store");
  assert.equal(noStore.storeState, null);
  assert.equal(noStore.railObservationCount, 1);
  assert.equal(noStore.railTransactionId, "0.0.1234@1766188800.000000000");
  assert.equal(noStore.railResult, "SUCCESS");
  assert.deepEqual(noStore.railTransactionClaimants, []);

  const sync = run(process.execPath, [SYNC]);
  assert.equal(sync.status, 0, sync.stdout + sync.stderr);
  assert.match(sync.stdout, /existing_packets_untouched\s+v0\.1 17709 bytes/);
  assert.match(sync.stdout, /v0\.2 58967 bytes/);
  assert.match(sync.stdout, /17\/17 vectors · node and python byte-identical \(11715 bytes\)/);
  assert.match(sync.stdout, /4\/4 checks agreed/);
  assert.match(sync.stdout, /TWO-AUTHORITIES-OBSERVATIONS-SYNC OK/);
  assert.ok(raw.equals(readFileSync(PACKET)), "the new packet bytes must not change when read");

  const v01Raw = readFileSync(V01_PACKET);
  const v01Normalized = Buffer.from(JSON.stringify(JSON.parse(v01Raw.toString("utf8")), null, 2) + "\n", "utf8");
  assert.equal(v01Normalized.length, 17709);
  assert.equal(createHash("sha256").update(v01Normalized).digest("hex"), "553b5e64a0832dfc75a0b187ed124eaa50e9fd16f777137fb494a20f5bc4619b");
  const v02Raw = readFileSync(V02_PACKET);
  const v02Normalized = Buffer.from(JSON.stringify(JSON.parse(v02Raw.toString("utf8")), null, 2) + "\n", "utf8");
  assert.equal(v02Normalized.length, 58967);
  assert.equal(createHash("sha256").update(v02Normalized).digest("hex"), "26d445e23c37e7ba6019015dc4c5330b3534ec5fce53249ff1649fe0825ce1fe");
});

test("x402 two authorities observations v0.1: mutated expectation fails identically and negative controls hold", () => {
  const base = JSON.parse(readFileSync(PACKET, "utf8"));
  const mutated = structuredClone(base);
  mutated.vectors[0].expected[0].verdict = "settlement_pending";
  const badPath = join(work, "mutated-expectation.json");
  writeFileSync(badPath, JSON.stringify(mutated, null, 2) + "\n");

  const nodeRun = run(process.execPath, [NODE_LEG, "--packet", badPath]);
  const pyRun = run(PYTHON3, [PY_LEG, "--packet", badPath]);
  assert.equal(nodeRun.status, 1);
  assert.equal(pyRun.status, 1);
  assert.equal(normNL(nodeRun.stdout), normNL(pyRun.stdout), "both legs must report the same mismatch bytes");
  const report = JSON.parse(nodeRun.stdout);
  assert.equal(report.failed, 1);
  assert.equal(report.passed, 16);
  const failed = report.cases.filter((c) => !c.ok);
  assert.deepEqual(failed.map((c) => c.id), ["two-bound-observations-disagree-success-vs-failed"]);
  assert.equal(failed[0].rows[0].verdict, "settlement_conflict");
  assert.equal(failed[0].rows[0].reason, "rail_observations_disagree");

  const disagreeVector = base.vectors[0];
  const rows = structuredClone(disagreeVector.rows);
  const rowsBefore = JSON.stringify(rows);
  rows[0].railObservations.reverse();
  assert.deepEqual(
    deriveObservationViews({ rows }),
    deriveObservationViews({ rows: disagreeVector.rows }),
    "reversing observations must give the same view",
  );
  assert.equal(JSON.stringify(disagreeVector.rows), rowsBefore, "derivation must not mutate input rows");

  const sharedVector = base.vectors[4];
  const sharedRows = sharedVector.rows;
  const sharedBefore = JSON.stringify(sharedRows);
  deriveObservationViews({ rows: sharedRows });
  assert.equal(JSON.stringify(sharedRows), sharedBefore, "derivation must not mutate store rows");
  const forward = deriveObservationViews({ rows: sharedRows });
  const backward = deriveObservationViews({ rows: [...sharedRows].reverse() });
  const forwardByPurchase = new Map(forward.map((r) => [r.storePurchaseId, r]));
  for (const row of backward) {
    assert.deepEqual(row, forwardByPurchase.get(row.storePurchaseId));
  }

  const tx = "0.0.1234@1766188800.000000000";
  const owner = "buyer-A";
  const intent = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const store = (purchaseId, over = {}) => ({
    owner,
    intentDigest: intent,
    purchaseId,
    state: "SETTLED",
    receipt: { id: `receipt-${purchaseId}`, transactionId: tx },
    ...over,
  });
  const obs = (purchaseId, over = {}) => ({
    transactionId: tx,
    consumed: true,
    result: "SUCCESS",
    feeCharged: 100,
    consensusTimestamp: "2026-12-20T17:00:00.000000000Z",
    owner,
    intentDigest: intent,
    purchaseId,
    ...over,
  });

  const duplicateRows = deriveObservationViews({
    rows: [
      { store: store("purchase-0001"), railObservations: [obs("purchase-0001")] },
      { store: store("purchase-0001"), railObservations: [obs("purchase-0001")] },
    ],
  });
  assert.ok(duplicateRows.every((r) => r.verdict === "settlement_observed" && r.reason === "records_agree"));
  assert.ok(duplicateRows.every((r) => r.railTransactionClaimants.length === 1));

  const differentIntent = deriveObservationViews({
    rows: [
      { store: store("purchase-0001"), railObservations: [obs("purchase-0001")] },
      {
        store: store("purchase-0002", { intentDigest: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }),
        railObservations: [obs("purchase-0002", { intentDigest: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" })],
      },
    ],
  });
  assert.ok(differentIntent.every((r) => r.verdict === "settlement_observed" && r.reason === "records_agree"));
  assert.deepEqual(differentIntent[0].railTransactionClaimants, ["purchase-0001"]);
  assert.deepEqual(differentIntent[1].railTransactionClaimants, ["purchase-0002"]);

  const differentOwner = deriveObservationViews({
    rows: [
      { store: store("purchase-0001"), railObservations: [obs("purchase-0001")] },
      { store: store("purchase-0002", { owner: "buyer-B" }), railObservations: [obs("purchase-0002", { owner: "buyer-B" })] },
    ],
  });
  assert.ok(differentOwner.every((r) => r.verdict === "settlement_observed" && r.reason === "records_agree"));

  const signedDoesNotClaim = deriveObservationViews({
    rows: [
      { store: store("purchase-0001"), railObservations: [obs("purchase-0001")] },
      {
        store: store("purchase-0002", { state: "SIGNED", receipt: undefined }),
        railObservations: [obs("purchase-0002")],
      },
    ],
  });
  assert.equal(signedDoesNotClaim[0].verdict, "settlement_observed");
  assert.equal(signedDoesNotClaim[0].reason, "records_agree");
  assert.deepEqual(signedDoesNotClaim[0].railTransactionClaimants, ["purchase-0001"]);
  assert.equal(signedDoesNotClaim[1].verdict, "settlement_conflict");
  assert.equal(signedDoesNotClaim[1].reason, "store_not_settled");
  assert.deepEqual(signedDoesNotClaim[1].railTransactionClaimants, []);

  const threePurchases = deriveObservationViews({
    rows: ["purchase-0003", "purchase-0001", "purchase-0002"].map((purchaseId) => ({
      store: store(purchaseId),
      railObservations: [obs(purchaseId)],
    })),
  });
  assert.ok(threePurchases.every((r) => r.verdict === "settlement_conflict"));
  assert.ok(threePurchases.every((r) => r.reason === "rail_transaction_claimed_by_multiple_purchases"));
  assert.ok(threePurchases.every((r) => JSON.stringify(r.railTransactionClaimants) === JSON.stringify(["purchase-0001", "purchase-0002", "purchase-0003"])));
  assert.deepEqual(threePurchases.map((r) => r.storePurchaseId), ["purchase-0003", "purchase-0001", "purchase-0002"]);

  const threeWithDisagree = deriveObservationViews({
    rows: [
      {
        store: store("purchase-0001"),
        railObservations: [obs("purchase-0001"), obs("purchase-0001"), obs("purchase-0001", { result: "FAILED" })],
      },
    ],
  });
  assert.equal(threeWithDisagree[0].reason, "rail_observations_disagree");
  assert.equal(threeWithDisagree[0].railObservationCount, 3);
  assert.equal(threeWithDisagree[0].railDistinctObservations, 2);

  const unboundTwo = deriveObservationViews({
    rows: [
      {
        store: store("purchase-0001"),
        railObservations: [obs("purchase-0001"), obs("purchase-0002", { result: "FAILED" })],
      },
    ],
  });
  assert.equal(unboundTwo[0].reason, "rail_unbound");
  assert.equal(unboundTwo[0].railDistinctObservations, 2);

  for (const state of ["RESERVED", "SIGNED"]) {
    const failed = deriveObservationViews({
      rows: [{ store: store("purchase-0001", { state }), railObservations: [obs("purchase-0001", { result: "FAILED" })] }],
    })[0];
    assert.equal(failed.verdict, "settlement_pending");
    assert.equal(failed.reason, "rail_failed");
  }

  const signedDisagree = deriveObservationViews({
    rows: [{ store: store("purchase-0001", { state: "SIGNED" }), railObservations: [obs("purchase-0001"), obs("purchase-0001", { result: "FAILED" })] }],
  })[0];
  assert.equal(signedDisagree.reason, "rail_observations_disagree");

  for (const [cmd, args] of [
    [process.execPath, [NODE_LEG, "--packet"]],
    [PYTHON3, [PY_LEG, "--packet"]],
    [process.execPath, [NODE_LEG, "--bogus"]],
    [PYTHON3, [PY_LEG, "--bogus"]],
    [process.execPath, [NODE_LEG, "--packet", join(work, "missing.json")]],
    [PYTHON3, [PY_LEG, "--packet", join(work, "missing.json")]],
  ]) {
    const result = run(cmd, args);
    assert.equal(result.status, 2, `${cmd} ${args.join(" ")}: ${result.stdout}${result.stderr}`);
    assert.equal(result.stdout, "");
  }
});

test("x402 two authorities observations v0.1: malformed and edge shapes stay alive and byte-identical in both legs", () => {
  const base = JSON.parse(readFileSync(PACKET, "utf8"));
  const tx = "0.0.1234@1766188800.000000000";
  const otherTx = "0.0.1234@1766189999.000000000";
  const owner = "buyer-A";
  const intent = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const store = (purchaseId = "purchase-0001", over = {}) => ({
    owner,
    intentDigest: intent,
    purchaseId,
    state: "SETTLED",
    receipt: { id: `receipt-${purchaseId}`, transactionId: tx },
    ...over,
  });
  const obs = (purchaseId = "purchase-0001", over = {}) => ({
    transactionId: tx,
    consumed: true,
    result: "SUCCESS",
    feeCharged: 100,
    consensusTimestamp: "2026-12-20T17:00:00.000000000Z",
    owner,
    intentDigest: intent,
    purchaseId,
    ...over,
  });
  const row = (s, railObservations) => ({ store: s, railObservations });
  const rows = (...items) => items;

  const shapes = [
    { id: "rows-missing" },
    { id: "rows-null", rows: null },
    { id: "rows-object", rows: { store: store(), railObservations: [obs()] } },
    { id: "rows-string", rows: "rows" },
    { id: "rows-number", rows: 7 },
    { id: "rows-empty", rows: [] },
    { id: "row-null", rows: [null] },
    { id: "row-string", rows: ["row"] },
    { id: "row-number", rows: [7] },
    { id: "row-array", rows: [[]] },
    { id: "row-empty-object", rows: [{}] },
    { id: "store-state-array", rows: rows(row({ ...store(), state: ["SETTLED"] }, [obs()])) },
    { id: "store-state-object", rows: rows(row({ ...store(), state: { value: "SETTLED" } }, [obs()])) },
    { id: "store-string", rows: rows(row("SETTLED", [obs()])) },
    { id: "store-array", rows: rows(row([], [obs()])) },
    { id: "store-number", rows: rows(row(7, [obs()])) },
    { id: "store-state-reserved", rows: rows(row(store("purchase-0001", { state: "RESERVED" }), [obs()])) },
    { id: "store-state-signed", rows: rows(row(store("purchase-0001", { state: "SIGNED" }), [obs()])) },
    { id: "store-missing-keys", rows: rows(row({ state: "SETTLED" }, [obs()])) },
    { id: "store-non-string-keys", rows: rows(row({ owner: 7, intentDigest: [], purchaseId: {}, state: "SETTLED", receipt: { transactionId: tx } }, [obs()])) },
    { id: "rail-missing", rows: rows({ store: store() }) },
    { id: "rail-null", rows: rows(row(store(), null)) },
    { id: "rail-empty-array", rows: rows(row(store(), [])) },
    { id: "rail-string", rows: rows(row(store(), "SUCCESS")) },
    { id: "rail-number", rows: rows(row(store(), 7)) },
    { id: "rail-bool", rows: rows(row(store(), false)) },
    { id: "rail-single-object", rows: rows(row(store(), obs())) },
    { id: "rail-nested-array", rows: rows(row(store(), [[obs()]])) },
    { id: "rail-item-null", rows: rows(row(store(), [null])) },
    { id: "rail-item-string", rows: rows(row(store(), ["observation"])) },
    { id: "rail-item-number", rows: rows(row(store(), [7])) },
    { id: "rail-valid-plus-null", rows: rows(row(store(), [obs(), null])) },
    { id: "obs-missing-fee", rows: rows(row(store(), [obs("purchase-0001", { feeCharged: undefined })])) },
    { id: "obs-fee-negative", rows: rows(row(store(), [obs("purchase-0001", { feeCharged: -1 })])) },
    { id: "obs-fee-string", rows: rows(row(store(), [obs("purchase-0001", { feeCharged: "100" })])) },
    { id: "obs-fee-bool", rows: rows(row(store(), [obs("purchase-0001", { feeCharged: true })])) },
    { id: "obs-fee-big", rows: rows(row(store(), [obs("purchase-0001", { feeCharged: 9007199254740992 })])) },
    { id: "obs-fee-float", rows: rows(row(store(), [obs("purchase-0001", { feeCharged: 424242 })])) },
    { id: "obs-result-other", rows: rows(row(store(), [obs("purchase-0001", { result: "PENDING" })])) },
    { id: "obs-result-missing", rows: rows(row(store(), [obs("purchase-0001", { result: undefined })])) },
    { id: "obs-result-array", rows: rows(row(store(), [obs("purchase-0001", { result: ["SUCCESS"] })])) },
    { id: "obs-consumed-false", rows: rows(row(store(), [obs("purchase-0001", { consumed: false })])) },
    { id: "obs-consumed-one", rows: rows(row(store(), [obs("purchase-0001", { consumed: 1 })])) },
    { id: "obs-consumed-string", rows: rows(row(store(), [obs("purchase-0001", { consumed: "true" })])) },
    { id: "obs-tx-empty", rows: rows(row(store(), [obs("purchase-0001", { transactionId: "" })])) },
    { id: "obs-tx-number", rows: rows(row(store(), [obs("purchase-0001", { transactionId: 1234 })])) },
    { id: "obs-consensus-missing", rows: rows(row(store(), [obs("purchase-0001", { consensusTimestamp: undefined })])) },
    { id: "obs-owner-missing", rows: rows(row(store(), [obs("purchase-0001", { owner: undefined })])) },
    { id: "obs-intent-missing", rows: rows(row(store(), [obs("purchase-0001", { intentDigest: undefined })])) },
    { id: "obs-purchase-missing", rows: rows(row(store(), [obs("purchase-0001", { purchaseId: undefined })])) },
    { id: "obs-extra-field", rows: rows(row(store(), [obs("purchase-0001", { extra: "ignored" })])) },
    { id: "obs-owner-mismatch", rows: rows(row(store(), [obs("purchase-0001", { owner: "buyer-B" })])) },
    { id: "obs-intent-mismatch", rows: rows(row(store(), [obs("purchase-0001", { intentDigest: "sha256:cccc" })])) },
    { id: "obs-purchase-mismatch", rows: rows(row(store(), [obs("purchase-0002")])) },
    { id: "store-receipt-null", rows: rows(row({ ...store(), receipt: null }, [obs()])) },
    { id: "store-receipt-array", rows: rows(row({ ...store(), receipt: [tx] }, [obs()])) },
    { id: "store-receipt-string", rows: rows(row({ ...store(), receipt: tx }, [obs()])) },
    { id: "store-receipt-tx-number", rows: rows(row({ ...store(), receipt: { transactionId: 1234 } }, [obs()])) },
    { id: "store-receipt-tx-empty", rows: rows(row({ ...store(), receipt: { transactionId: "" } }, [obs()])) },
    { id: "settled-failed-observation", rows: rows(row(store(), [obs("purchase-0001", { result: "FAILED" })])) },
    { id: "settled-success-plus-other-tx", rows: rows(row(store(), [obs(), obs("purchase-0001", { transactionId: otherTx })])) },
    { id: "settled-success-plus-unbound", rows: rows(row(store(), [obs(), obs("purchase-0002", { result: "FAILED" })])) },
    { id: "batch-null-row-plus-valid", rows: [null, row(store(), [obs()])] },
    { id: "batch-signed-does-not-claim", rows: [row(store("purchase-0001"), [obs("purchase-0001")]), row(store("purchase-0002", { state: "SIGNED" }), [obs("purchase-0002")])] },
    { id: "batch-same-tx-different-intent", rows: [row(store("purchase-0001"), [obs("purchase-0001")]), row(store("purchase-0002", { intentDigest: "sha256:bbbb" }), [obs("purchase-0002", { intentDigest: "sha256:bbbb" })])] },
    { id: "batch-same-tx-different-owner", rows: [row(store("purchase-0001"), [obs("purchase-0001")]), row(store("purchase-0002", { owner: "buyer-B" }), [obs("purchase-0002", { owner: "buyer-B" })])] },
    { id: "batch-duplicate-purchase-id", rows: [row(store("purchase-0001"), [obs("purchase-0001")]), row(store("purchase-0001"), [obs("purchase-0001")])] },
    { id: "batch-three-purchases-same-tx", rows: ["purchase-0003", "purchase-0001", "purchase-0002"].map((purchaseId) => row(store(purchaseId), [obs(purchaseId)])) },
    { id: "batch-one-disagrees-one-single", rows: [row(store("purchase-0001"), [obs("purchase-0001"), obs("purchase-0001", { result: "FAILED" })]), row(store("purchase-0002"), [obs("purchase-0002")])] },
  ];
  const placeholder = { __placeholder__: true };
  const packet = {
    ...base,
    vectors: shapes.map((s) => ({
      id: s.id,
      ...(Object.hasOwn(s, "rows") ? { rows: s.rows } : {}),
      expected: placeholder,
    })),
  };
  const placeholderPath = join(work, "edge-placeholder.json");
  writeFileSync(placeholderPath, JSON.stringify(packet, null, 2) + "\n");
  const placeholderNode = run(process.execPath, [NODE_LEG, "--packet", placeholderPath]);
  const placeholderPy = run(PYTHON3, [PY_LEG, "--packet", placeholderPath]);
  assert.equal(placeholderNode.status, 1);
  assert.equal(placeholderPy.status, 1);
  assert.equal(normNL(placeholderNode.stdout), normNL(placeholderPy.stdout), "placeholder pass must print identical bytes");
  const first = JSON.parse(placeholderNode.stdout);
  assert.equal(first.cases.length, shapes.length);
  assert.equal(first.failed, shapes.length);

  const filled = {
    ...base,
    vectors: shapes.map((s, i) => ({
      id: s.id,
      ...(Object.hasOwn(s, "rows") ? { rows: s.rows } : {}),
      expected: first.cases[i].rows,
    })),
  };
  let filledText = JSON.stringify(filled, null, 2) + "\n";
  const floatOccurrence = '"feeCharged": 424242';
  assert.equal(filledText.split(floatOccurrence).length - 1, 1, "the float-control fee must occur once");
  filledText = filledText.replace(floatOccurrence, '"feeCharged": 424242.0');
  const filledPath = join(work, "edge-filled.json");
  writeFileSync(filledPath, filledText);
  const nodeRun = run(process.execPath, [NODE_LEG, "--packet", filledPath]);
  const pyRun = run(PYTHON3, [PY_LEG, "--packet", filledPath]);
  assert.equal(nodeRun.signal, null);
  assert.equal(pyRun.signal, null);
  assert.doesNotMatch(nodeRun.stderr, /Error/);
  assert.doesNotMatch(pyRun.stderr, /Traceback|Error/);
  assert.equal(nodeRun.status, 0, nodeRun.stdout + nodeRun.stderr);
  assert.equal(pyRun.status, 0, pyRun.stdout + pyRun.stderr);
  assert.equal(normNL(nodeRun.stdout), normNL(pyRun.stdout), "both legs must print identical bytes on all edge shapes");
  const report = JSON.parse(nodeRun.stdout);
  assert.equal(report.passed, shapes.length);
  assert.equal(report.failed, 0);
  assert.ok(report.cases.every((c) => c.ok));
  const views = new Map(report.cases.map((c) => [c.id, c.rows[0]]));

  for (const id of ["rows-missing", "rows-null", "rows-object", "rows-string", "rows-number", "rows-empty"]) {
    assert.deepEqual(report.cases.find((c) => c.id === id).rows, [], id);
  }
  assert.equal(views.get("row-null").reason, "no_store");
  assert.equal(views.get("row-string").reason, "no_store");
  assert.equal(views.get("row-number").reason, "no_store");
  assert.equal(views.get("row-array").reason, "no_store");
  assert.equal(views.get("row-empty-object").reason, "no_store");
  assert.equal(views.get("store-state-array").reason, "no_store");
  assert.equal(views.get("store-state-object").reason, "no_store");
  assert.equal(views.get("store-string").reason, "no_store");
  assert.equal(views.get("store-array").reason, "no_store");
  assert.equal(views.get("store-number").reason, "no_store");
  assert.equal(views.get("store-missing-keys").reason, "rail_unbound");
  assert.equal(views.get("store-non-string-keys").reason, "rail_unbound");
  assert.equal(views.get("store-state-reserved").reason, "store_not_settled");
  assert.equal(views.get("store-state-signed").reason, "store_not_settled");
  assert.equal(views.get("rail-missing").reason, "rail_absent");
  assert.equal(views.get("rail-null").reason, "rail_absent");
  assert.equal(views.get("rail-empty-array").reason, "rail_absent");
  for (const id of ["rail-string", "rail-number", "rail-bool", "rail-single-object", "rail-nested-array", "rail-item-null", "rail-item-string", "rail-item-number", "rail-valid-plus-null"]) {
    assert.equal(views.get(id).verdict, "settlement_pending", id);
    assert.equal(views.get(id).reason, "rail_malformed", id);
  }
  for (const id of ["obs-missing-fee", "obs-fee-negative", "obs-fee-string", "obs-fee-bool", "obs-fee-big", "obs-result-other", "obs-result-missing", "obs-result-array", "obs-consumed-false", "obs-consumed-one", "obs-consumed-string", "obs-tx-empty", "obs-tx-number", "obs-consensus-missing", "obs-owner-missing", "obs-intent-missing", "obs-purchase-missing"]) {
    assert.equal(views.get(id).verdict, "settlement_pending", id);
    assert.equal(views.get(id).reason, "rail_malformed", id);
    assert.equal(views.get(id).railDistinctObservations, null, id);
  }
  assert.equal(views.get("obs-fee-float").verdict, "settlement_observed");
  assert.equal(views.get("obs-fee-float").railFeeCharged, 424242);
  assert.deepEqual(views.get("obs-fee-float").railFeesCharged, [424242]);
  assert.equal(views.get("obs-extra-field").verdict, "settlement_observed");
  for (const id of ["obs-owner-mismatch", "obs-intent-mismatch", "obs-purchase-mismatch"]) {
    assert.equal(views.get(id).verdict, "settlement_conflict", id);
    assert.equal(views.get(id).reason, "rail_unbound", id);
  }
  for (const id of ["store-receipt-null", "store-receipt-array", "store-receipt-string", "store-receipt-tx-number", "store-receipt-tx-empty"]) {
    assert.equal(views.get(id).verdict, "settlement_pending", id);
    assert.equal(views.get(id).reason, "store_receipt_missing", id);
    assert.equal(views.get(id).storeTransactionId, null, id);
  }
  assert.equal(views.get("settled-failed-observation").verdict, "settlement_conflict");
  assert.equal(views.get("settled-failed-observation").reason, "rail_failed");
  assert.equal(views.get("settled-success-plus-other-tx").reason, "rail_transaction_mismatch");
  assert.equal(views.get("settled-success-plus-unbound").reason, "rail_unbound");

  const batch = (id) => report.cases.find((c) => c.id === id).rows;
  const batchNullRow = batch("batch-null-row-plus-valid");
  assert.equal(batchNullRow[0].verdict, "no_purchase");
  assert.equal(batchNullRow[1].verdict, "settlement_observed");
  assert.deepEqual(batchNullRow[1].railTransactionClaimants, ["purchase-0001"]);
  const signedBatch = batch("batch-signed-does-not-claim");
  assert.equal(signedBatch[0].verdict, "settlement_observed");
  assert.equal(signedBatch[1].reason, "store_not_settled");
  assert.deepEqual(signedBatch[1].railTransactionClaimants, []);
  for (const id of ["batch-same-tx-different-intent", "batch-same-tx-different-owner", "batch-duplicate-purchase-id"]) {
    const rows = batch(id);
    assert.equal(rows.length, 2, id);
    assert.ok(rows.every((r) => r.verdict === "settlement_observed"), id);
    assert.ok(rows.every((r) => r.railTransactionClaimants.length === 1), id);
  }
  const three = batch("batch-three-purchases-same-tx");
  assert.deepEqual(three.map((r) => r.storePurchaseId), ["purchase-0003", "purchase-0001", "purchase-0002"]);
  assert.ok(three.every((r) => r.reason === "rail_transaction_claimed_by_multiple_purchases"));
  assert.ok(three.every((r) => JSON.stringify(r.railTransactionClaimants) === JSON.stringify(["purchase-0001", "purchase-0002", "purchase-0003"])));
  const mixedBatch = batch("batch-one-disagrees-one-single");
  assert.equal(mixedBatch[0].reason, "rail_observations_disagree");
  assert.equal(mixedBatch[1].reason, "rail_transaction_claimed_by_multiple_purchases");
});
