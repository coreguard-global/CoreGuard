import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { deriveSettlementView } from "../../packages/x402/two-authorities-v0.2.mjs";
const PYTHON3 = process.platform === "win32" ? "python" : "python3";
process.env.PYTHONIOENCODING = process.env.PYTHONIOENCODING || "utf-8";
const normNL = (s) => (typeof s === 'string' ? s.replace(/\r\n/g, '\n') : s);

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PACKET = join(REPO, "spec", "x402-two-authorities-v0.2.json");
const V01_PACKET = join(REPO, "spec", "x402-two-authorities-v0.1.json");
const NODE_LEG = join(REPO, "packages", "x402", "two-authorities-v0.2.mjs");
const PY_LEG = join(REPO, "implementations", "python", "x402_two_authorities_v02.py");
const SYNC = join(REPO, "scripts", "x402-two-authorities-v02-sync.mjs");
const PACKET_SHA = "26d445e23c37e7ba6019015dc4c5330b3534ec5fce53249ff1649fe0825ce1fe";
const REPORT_SHA = "445168a4ceebbaaa83fe13a8789414fc77c0a0c0c6722dec26cb8fb3aedf2b7f";
const work = mkdtempSync(join(tmpdir(), "cg-x402-two-authorities-v02-"));

test.after(() => rmSync(work, { recursive: true, force: true }));

function run(cmd, args) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(cmd, args, { cwd: REPO, encoding: "utf8", env });
}

test("x402 two authorities v0.2: frozen packet runs 18/18 with byte-identical Node and Python output", () => {
  const raw = readFileSync(PACKET);
  const packet = JSON.parse(raw.toString("utf8"));
  const normalized = Buffer.from(JSON.stringify(packet, null, 2) + "\n", "utf8");
  assert.equal(normalized.length, 58967);
  assert.equal(createHash("sha256").update(normalized).digest("hex"), PACKET_SHA);
  assert.equal(packet.packetId, "x402-two-authorities-v0.2");
  assert.equal(packet.spec, "CG-X402-TWO-AUTHORITIES/2");
  assert.equal(packet.vectors.length, 18);
  assert.equal(packet.precedence.length, 13);
  assert.match(packet.claimBoundary, /asserted, not observed/);
  assert.match(packet.claimBoundary, /railBinding=caller_asserted_not_observed/);

  const nodeRun = run(process.execPath, [NODE_LEG, "--packet", PACKET]);
  const pyRun = run(PYTHON3, [PY_LEG, "--packet", PACKET]);
  assert.equal(nodeRun.status, 0, nodeRun.stdout + nodeRun.stderr);
  assert.equal(pyRun.status, 0, pyRun.stdout + pyRun.stderr);
  assert.equal(normNL(nodeRun.stdout), normNL(pyRun.stdout), "Node and Python must print identical bytes");
  assert.equal(nodeRun.stdout.split("\n").filter(Boolean).length, 1, "one canonical JSON line");
  assert.equal(Buffer.byteLength(nodeRun.stdout, "utf8"), 10829);
  assert.equal(createHash("sha256").update(nodeRun.stdout, "utf8").digest("hex"), REPORT_SHA);
  const report = JSON.parse(nodeRun.stdout);
  assert.equal(report.packet, "x402-two-authorities-v0.2");
  assert.equal(report.spec, "CG-X402-TWO-AUTHORITIES/2");
  assert.equal(report.passed, 18);
  assert.equal(report.failed, 0);
  assert.ok(report.cases.every((c) => c.ok));
  const byId = new Map(report.cases.map((c) => [c.id, c.view]));
  assert.ok([...byId.values()].every((v) => v.railBinding === "caller_asserted_not_observed"));

  const observed = byId.get("store-settled-top-level-split-observed");
  assert.equal(observed.verdict, "settlement_observed");
  assert.equal(observed.reason, "records_agree");
  assert.equal(observed.railFeeCharged, "216695");
  assert.equal(observed.railSplitCheck, "matched");
  assert.equal(observed.railSellerTinybars, "980000");
  assert.equal(observed.railPlatformTinybars, "20001");
  assert.equal(observed.railEntryNonce, 0);
  assert.equal(observed.railEntryCount, 1);
  assert.equal(observed.railMatchedEntries, 1);

  const child = byId.get("store-settled-child-entry-split-observed");
  assert.equal(child.verdict, "settlement_observed");
  assert.equal(child.railEntryNonce, 1);
  assert.equal(child.railEntryCount, 2);
  assert.equal(child.railMatchedEntries, 1);
  assert.equal(child.railFeeCharged, "0");

  const ambiguous = byId.get("store-settled-duplicate-entries-ambiguous");
  assert.equal(ambiguous.verdict, "settlement_pending");
  assert.equal(ambiguous.reason, "rail_ambiguous");
  assert.equal(ambiguous.railEntryCount, 2);
  assert.equal(ambiguous.railMatchedEntries, 2);
  assert.equal(ambiguous.railTransactionId, null);
  assert.equal(ambiguous.railResult, null);
  assert.equal(ambiguous.railFeeCharged, null);
  assert.equal(ambiguous.railEntryNonce, null);

  const within = byId.get("store-settled-rail-absent-within-window");
  assert.equal(within.verdict, "settlement_pending");
  assert.equal(within.reason, "rail_absent");
  assert.equal(within.railAbsentCoveragePassed, false);
  assert.equal(within.railAbsentValidUntil, "1766188920.000000000");
  assert.equal(within.railAbsentCoveredThrough, "1766188900.000000000");
  assert.equal(within.railFeeCharged, null);

  const provenSettled = byId.get("store-settled-rail-absent-after-coverage");
  assert.equal(provenSettled.verdict, "settlement_conflict");
  assert.equal(provenSettled.reason, "rail_absent_after_coverage");
  assert.equal(provenSettled.railAbsentCoveragePassed, true);
  assert.equal(provenSettled.railAbsentValidUntil, "1766188920.000000000");
  assert.equal(provenSettled.railAbsentCoveredThrough, "1766188920.000000001");

  const provenSigned = byId.get("store-signed-rail-absent-after-coverage");
  assert.equal(provenSigned.verdict, "settlement_pending");
  assert.equal(provenSigned.reason, "rail_absent_after_coverage");
  assert.equal(provenSigned.railAbsentCoveragePassed, true);

  const floorEdge = byId.get("store-settled-payee-mismatch-floor-edge");
  assert.equal(floorEdge.verdict, "settlement_conflict");
  assert.equal(floorEdge.reason, "rail_payee_mismatch");
  assert.equal(floorEdge.railResult, "SUCCESS");
  assert.equal(floorEdge.railSplitCheck, "mismatch");
  assert.equal(floorEdge.railSellerTinybars, "980001");
  assert.equal(floorEdge.railPlatformTinybars, "20000");

  const wrongPayee = byId.get("store-settled-payee-wrong-account");
  assert.equal(wrongPayee.reason, "rail_payee_mismatch");
  assert.equal(wrongPayee.railSellerTinybars, "0");
  assert.equal(wrongPayee.railPlatformTinybars, "20001");

  const failedSettled = byId.get("store-settled-rail-failed-consensus-fee");
  assert.equal(failedSettled.verdict, "settlement_conflict");
  assert.equal(failedSettled.reason, "rail_failed");
  assert.equal(failedSettled.railResult, "INSUFFICIENT_ACCOUNT_BALANCE");
  assert.equal(failedSettled.railFeeCharged, "216695");
  assert.equal(failedSettled.railSplitCheck, null);

  const failedSigned = byId.get("store-signed-rail-failed-pending");
  assert.equal(failedSigned.verdict, "settlement_pending");
  assert.equal(failedSigned.reason, "rail_failed");
  assert.equal(failedSigned.railFeeCharged, "216695");

  const large = byId.get("store-settled-large-amount-exact-split");
  assert.equal(large.verdict, "settlement_observed");
  assert.equal(large.railSellerTinybars, "8827055269646173");
  assert.equal(large.railPlatformTinybars, "180143985094820");
  assert.equal(large.railSplitCheck, "matched");

  const unbound = byId.get("rail-unbound-other-intent");
  assert.equal(unbound.verdict, "settlement_conflict");
  assert.equal(unbound.reason, "rail_unbound");
  assert.equal(unbound.railFeeCharged, "216695");

  const missingFee = byId.get("rail-malformed-fee-missing");
  assert.equal(missingFee.verdict, "settlement_pending");
  assert.equal(missingFee.reason, "rail_malformed");
  assert.equal(missingFee.railFeeCharged, null);
  assert.equal(missingFee.railResult, "SUCCESS");

  const multiMalformed = byId.get("multi-fault-malformed-beats-unbound-and-failed");
  assert.equal(multiMalformed.reason, "rail_malformed");
  assert.equal(multiMalformed.railResult, "INSUFFICIENT_ACCOUNT_BALANCE");
  assert.equal(multiMalformed.railFeeCharged, null);

  const multiAmbiguous = byId.get("multi-fault-ambiguous-beats-receipt-missing");
  assert.equal(multiAmbiguous.reason, "rail_ambiguous");

  const entryMissing = byId.get("rail-entry-missing-selector");
  assert.equal(entryMissing.reason, "rail_entry_missing");
  assert.equal(entryMissing.railEntryCount, 1);
  assert.equal(entryMissing.railMatchedEntries, 0);

  const signedSuccess = byId.get("store-signed-rail-success-observed");
  assert.equal(signedSuccess.verdict, "settlement_conflict");
  assert.equal(signedSuccess.reason, "store_not_settled");

  const noStore = byId.get("rail-success-without-store-row");
  assert.equal(noStore.verdict, "no_purchase");
  assert.equal(noStore.reason, "no_store");
  assert.equal(noStore.railTransactionId, "0.0.1234-1766188800-000000000");
  assert.equal(noStore.railFeeCharged, "216695");

  const sync = run(process.execPath, [SYNC]);
  assert.equal(sync.status, 0, sync.stdout + sync.stderr);
  assert.match(sync.stdout, /18\/18 vectors · node and python byte-identical/);
  assert.match(sync.stdout, /4\/4 checks agreed/);
  assert.match(sync.stdout, /TWO-AUTHORITIES-V02-SYNC OK/);
  assert.ok(raw.equals(readFileSync(PACKET)), "the v0.2 packet bytes must not change");

  const v01Raw = readFileSync(V01_PACKET);
  const v01Normalized = Buffer.from(JSON.stringify(JSON.parse(v01Raw.toString("utf8")), null, 2) + "\n", "utf8");
  assert.equal(v01Normalized.length, 17709);
  assert.equal(createHash("sha256").update(v01Normalized).digest("hex"), "553b5e64a0832dfc75a0b187ed124eaa50e9fd16f777137fb494a20f5bc4619b");
});

test("x402 two authorities v0.2: mutated expectation fails identically and negative controls hold", () => {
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
  assert.equal(report.passed, 17);
  const failed = report.cases.filter((c) => !c.ok);
  assert.deepEqual(failed.map((c) => c.id), ["store-settled-top-level-split-observed"]);
  assert.equal(failed[0].view.verdict, "settlement_observed");

  const observedVector = base.vectors[0];
  const store = structuredClone(observedVector.store);
  const rail = structuredClone(observedVector.rail);
  const storeBefore = JSON.stringify(store);
  const railBefore = JSON.stringify(rail);

  const withoutSplit = { ...store };
  delete withoutSplit.expectedSplit;
  const noSplitView = deriveSettlementView({ store: withoutSplit, rail });
  assert.equal(noSplitView.verdict, "settlement_observed");
  assert.equal(noSplitView.railSplitCheck, "not_supplied");
  assert.equal(noSplitView.railSellerTinybars, null);
  assert.equal(noSplitView.railPlatformTinybars, null);

  const badSplit = { ...store, expectedSplit: { ...store.expectedSplit, platformShareBps: 100 } };
  assert.equal(deriveSettlementView({ store: badSplit, rail }).reason, "expected_split_malformed");
  assert.equal(deriveSettlementView({ store: badSplit, rail }).verdict, "settlement_pending");

  const duplicateAccounts = { ...store, expectedSplit: { ...store.expectedSplit, platformAccount: store.expectedSplit.sellerAccount } };
  assert.equal(deriveSettlementView({ store: duplicateAccounts, rail }).reason, "expected_split_malformed");

  for (const badRail of ["SUCCESS", 7, [], true]) {
    const view = deriveSettlementView({ store, rail: badRail });
    assert.equal(view.verdict, "settlement_pending");
    assert.equal(view.reason, "rail_malformed");
    assert.equal(view.railEntryCount, null);
    assert.equal(view.railFeeCharged, null);
  }

  const missingFeeRail = structuredClone(rail);
  delete missingFeeRail.response.transactions[0].charged_tx_fee;
  const missingFee = deriveSettlementView({ store, rail: missingFeeRail });
  assert.equal(missingFee.reason, "rail_malformed");
  assert.equal(missingFee.railFeeCharged, null);
  assert.equal(missingFee.railResult, "SUCCESS");

  const listState = deriveSettlementView({ store: { ...store, state: ["SETTLED"] }, rail });
  assert.equal(listState.verdict, "no_purchase");
  assert.equal(listState.reason, "no_store");
  const objectState = deriveSettlementView({ store: { ...store, state: { value: "SETTLED" } }, rail });
  assert.equal(objectState.verdict, "no_purchase");

  const setZero = structuredClone(rail);
  setZero.response.transactions[0].charged_tx_fee = "0";
  const zeroFee = deriveSettlementView({ store, rail: setZero });
  assert.equal(zeroFee.railFeeCharged, "0");
  assert.equal(zeroFee.verdict, "settlement_observed");

  assert.equal(JSON.stringify(store), storeBefore, "the store row must not be mutated");
  assert.equal(JSON.stringify(rail), railBefore, "the rail observation must not be mutated");

  const usage = run(process.execPath, [NODE_LEG, "--packet"]);
  assert.equal(usage.status, 2);
  const missing = run(PYTHON3, [PY_LEG, "--packet", join(work, "missing.json")]);
  assert.equal(missing.status, 2);
});

test("x402 two authorities v0.2: malformed and edge shapes stay alive and byte-identical in both legs", () => {
  const base = JSON.parse(readFileSync(PACKET, "utf8"));
  const tx = "0.0.1234-1766188800-000000000";
  const store = structuredClone(base.vectors[0].store);
  const rail = structuredClone(base.vectors[0].rail);
  const entry = structuredClone(rail.response.transactions[0]);
  const withEntry = (overrides = {}) => ({
    ...structuredClone(rail),
    response: { transactions: [{ ...structuredClone(entry), ...overrides }] },
  });
  const storeNoSplit = (() => {
    const copy = structuredClone(store);
    delete copy.expectedSplit;
    return copy;
  })();

  const vectors = [
    { id: "store-state-array", store: { ...structuredClone(store), state: ["SETTLED"] }, rail: structuredClone(rail) },
    { id: "store-state-object", store: { ...structuredClone(store), state: { value: "SETTLED" } }, rail: null },
    { id: "store-string", store: "SETTLED", rail: structuredClone(rail) },
    { id: "store-array", store: [], rail: structuredClone(rail) },
    { id: "rail-string", store: structuredClone(store), rail: "SUCCESS" },
    { id: "rail-array", store: structuredClone(store), rail: [] },
    { id: "rail-number", store: structuredClone(store), rail: 7 },
    { id: "rail-bool", store: structuredClone(store), rail: true },
    { id: "rail-empty-object", store: structuredClone(store), rail: {} },
    { id: "rail-transactions-string", store: structuredClone(store), rail: { ...structuredClone(rail), response: { transactions: "none" } } },
    { id: "rail-transactions-null", store: structuredClone(store), rail: { ...structuredClone(rail), response: { transactions: null } } },
    { id: "rail-asserted-missing", store: structuredClone(store), rail: { ...structuredClone(rail), asserted: null } },
    { id: "rail-grade-missing", store: structuredClone(store), rail: { ...structuredClone(rail), asserted: { ...rail.asserted, grade: null } } },
    { id: "rail-grade-negative-nonce", store: structuredClone(store), rail: { ...structuredClone(rail), asserted: { ...rail.asserted, grade: { nonce: -1, scheduled: false } } } },
    { id: "rail-grade-float-nonce", store: structuredClone(store), rail: { ...structuredClone(rail), asserted: { ...rail.asserted, grade: { nonce: 0.0, scheduled: false } } } },
    { id: "entry-null", store: structuredClone(store), rail: { ...structuredClone(rail), response: { transactions: [null] } } },
    { id: "entry-nonce-string", store: structuredClone(store), rail: withEntry({ nonce: "0" }) },
    { id: "entry-nonce-float", store: structuredClone(store), rail: { ...withEntry({ nonce: 1.0 }), asserted: { ...rail.asserted, grade: { nonce: 1, scheduled: false } } } },
    { id: "entry-result-missing", store: structuredClone(store), rail: withEntry({ result: undefined }) },
    { id: "entry-result-empty", store: structuredClone(store), rail: withEntry({ result: "" }) },
    { id: "entry-fee-number", store: structuredClone(store), rail: withEntry({ charged_tx_fee: 216695 }) },
    { id: "entry-fee-negative", store: structuredClone(store), rail: withEntry({ charged_tx_fee: "-1" }) },
    { id: "entry-consensus-bad", store: structuredClone(store), rail: withEntry({ consensus_timestamp: "yesterday" }) },
    { id: "entry-valid-start-bad", store: structuredClone(store), rail: withEntry({ valid_start_timestamp: "1766188800" }) },
    { id: "entry-duration-bad", store: structuredClone(store), rail: withEntry({ valid_duration_seconds: "120s" }) },
    { id: "entry-transfers-string", store: structuredClone(store), rail: withEntry({ transfers: "none" }) },
    { id: "entry-transfer-bad-amount-number", store: structuredClone(store), rail: withEntry({ transfers: [{ account: "0.0.1002", amount: 980000 }] }) },
    { id: "entry-transfer-missing-account", store: structuredClone(store), rail: withEntry({ transfers: [{ amount: "1" }] }) },
    { id: "entry-empty-transfers", store: structuredClone(store), rail: withEntry({ transfers: [] }) },
    { id: "receipt-missing", store: { ...structuredClone(store), receipt: { id: "receipt-0001" } }, rail: structuredClone(rail) },
    { id: "receipt-array", store: { ...structuredClone(store), receipt: [tx] }, rail: structuredClone(rail) },
    { id: "tx-mismatch", store: structuredClone(store), rail: withEntry({ transaction_id: "0.0.1234-1766188800-000000001" }) },
    { id: "split-absent", store: storeNoSplit, rail: structuredClone(rail) },
    { id: "split-bps-not-sum", store: { ...structuredClone(store), expectedSplit: { ...store.expectedSplit, platformShareBps: 100 } }, rail: structuredClone(rail) },
    { id: "split-bps-float", store: { ...structuredClone(store), expectedSplit: { ...store.expectedSplit, sellerShareBps: 9800.0 } }, rail: structuredClone(rail) },
    { id: "split-total-zero", store: { ...structuredClone(store), expectedSplit: { ...store.expectedSplit, totalTinybars: "0" } }, rail: structuredClone(rail) },
    { id: "split-total-negative", store: { ...structuredClone(store), expectedSplit: { ...store.expectedSplit, totalTinybars: "-5" } }, rail: structuredClone(rail) },
    { id: "empty-transactions-no-lookup", store: structuredClone(store), rail: { ...structuredClone(rail), response: { transactions: [] }, lookup: null } },
    { id: "empty-transactions-bad-duration", store: structuredClone(store), rail: { ...structuredClone(rail), response: { transactions: [] }, lookup: { validStartTimestamp: "1766188800.000000000", validDurationSeconds: "181", coveredThroughConsensusTimestamp: "1766189999.000000000" } } },
    { id: "empty-transactions-bad-timestamp", store: structuredClone(store), rail: { ...structuredClone(rail), response: { transactions: [] }, lookup: { validStartTimestamp: "soon", validDurationSeconds: "120", coveredThroughConsensusTimestamp: "1766189999.000000000" } } },
    { id: "empty-transactions-valid-lookup", store: structuredClone(store), rail: { ...structuredClone(rail), response: { transactions: [] }, lookup: { validStartTimestamp: "1766188800.000000000", validDurationSeconds: "120", coveredThroughConsensusTimestamp: "1766189999.123456789" } } },
    { id: "non-string-store-keys", store: { owner: 7, intentDigest: [], purchaseId: {}, state: "SETTLED", receipt: { transactionId: tx } }, rail: structuredClone(rail) },
    { id: "missing-store-keys", store: { state: "SETTLED" }, rail: structuredClone(rail) },
  ];
  const packet = { ...base, vectors: vectors.map((v) => ({ id: v.id, store: v.store, rail: v.rail, expected: { __placeholder__: true } })) };
  const placeholderPath = join(work, "edge-placeholder.json");
  writeFileSync(placeholderPath, JSON.stringify(packet, null, 2) + "\n");
  const placeholderNode = run(process.execPath, [NODE_LEG, "--packet", placeholderPath]);
  const placeholderPy = run(PYTHON3, [PY_LEG, "--packet", placeholderPath]);
  assert.equal(placeholderNode.status, 1);
  assert.equal(placeholderPy.status, 1);
  assert.equal(normNL(placeholderNode.stdout), normNL(placeholderPy.stdout), "placeholder pass must print identical bytes");
  const first = JSON.parse(placeholderNode.stdout);
  assert.equal(first.cases.length, vectors.length);
  assert.equal(first.failed, vectors.length);

  const filled = {
    ...base,
    vectors: vectors.map((v, i) => ({ id: v.id, store: v.store, rail: v.rail, expected: first.cases[i].view })),
  };
  const filledPath = join(work, "edge-filled.json");
  writeFileSync(filledPath, JSON.stringify(filled, null, 2) + "\n");
  const nodeRun = run(process.execPath, [NODE_LEG, "--packet", filledPath]);
  const pyRun = run(PYTHON3, [PY_LEG, "--packet", filledPath]);
  assert.equal(nodeRun.signal, null);
  assert.equal(pyRun.signal, null);
  assert.doesNotMatch(nodeRun.stderr, /Error|Traceback/);
  assert.doesNotMatch(pyRun.stderr, /Traceback|Error/);
  assert.equal(nodeRun.status, 0, nodeRun.stdout + nodeRun.stderr);
  assert.equal(pyRun.status, 0, pyRun.stdout + pyRun.stderr);
  assert.equal(normNL(nodeRun.stdout), normNL(pyRun.stdout), "both legs must print identical bytes on all edge shapes");
  const report = JSON.parse(nodeRun.stdout);
  assert.equal(report.passed, vectors.length);
  assert.equal(report.failed, 0);
  assert.ok(report.cases.every((c) => c.ok));
  const views = new Map(report.cases.map((c) => [c.id, c.view]));
  assert.equal(views.get("store-state-array").reason, "no_store");
  assert.equal(views.get("store-state-object").reason, "no_store");
  assert.equal(views.get("rail-string").reason, "rail_malformed");
  assert.equal(views.get("rail-transactions-string").reason, "rail_malformed");
  assert.equal(views.get("rail-asserted-missing").reason, "rail_malformed");
  assert.equal(views.get("rail-grade-float-nonce").verdict, "settlement_observed");
  assert.equal(views.get("entry-nonce-float").verdict, "settlement_observed");
  assert.equal(views.get("entry-fee-number").reason, "rail_malformed");
  assert.equal(views.get("entry-fee-number").railFeeCharged, null);
  assert.equal(views.get("entry-result-missing").railResult, null);
  assert.equal(views.get("entry-empty-transfers").reason, "rail_payee_mismatch");
  assert.equal(views.get("receipt-missing").reason, "store_receipt_missing");
  assert.equal(views.get("tx-mismatch").reason, "rail_transaction_mismatch");
  assert.equal(views.get("split-absent").verdict, "settlement_observed");
  assert.equal(views.get("split-absent").railSplitCheck, "not_supplied");
  assert.equal(views.get("split-bps-not-sum").reason, "expected_split_malformed");
  assert.equal(views.get("split-bps-float").verdict, "settlement_observed");
  assert.equal(views.get("split-total-zero").reason, "expected_split_malformed");
  assert.equal(views.get("empty-transactions-no-lookup").reason, "rail_absent");
  assert.equal(views.get("empty-transactions-no-lookup").railAbsentCoveragePassed, null);
  assert.equal(views.get("empty-transactions-bad-duration").railAbsentCoveragePassed, null);
  assert.equal(views.get("empty-transactions-valid-lookup").reason, "rail_absent_after_coverage");
  assert.equal(views.get("empty-transactions-valid-lookup").railAbsentCoveredThrough, "1766189999.123456789");
});
