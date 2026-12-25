import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  BOUNDARY,
  PACKET_ID,
  SPEC,
  canonicalJson,
  evaluateResignEvidence,
  packetDigest,
  runPacket,
} from "../../packages/x402/resign-evidence.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PACKET_PATH = join(REPO, "spec", "x402-resign-evidence-v0.2.json");
const PACKET = JSON.parse(readFileSync(PACKET_PATH, "utf8"));
const BY_ID = new Map(runPacket(PACKET).cases.map((c) => [c.caseId, c.result]));

const ATTEMPT = {
  purchaseId: "INV-4253-001",
  network: "hedera:testnet",
  asset: "0.0.7208",
  payer: "0.0.1001",
  amount: "4000",
  transactionId: "0.0.1001@1766188800.000000000",
  validStartTimestamp: "1766188800.000000000",
  validDurationSeconds: "120",
};
const clone = (v) => JSON.parse(JSON.stringify(v));
const railTx = (over = {}) => ({
  transactionId: ATTEMPT.transactionId,
  consensusTimestamp: "1766188805.123456789",
  result: "SUCCESS",
  ...over,
});

test("x402 resign-evidence: frozen packet runs 15/15 with named decisions for the three thread fixtures", () => {
  assert.equal(PACKET.packetId, PACKET_ID);
  assert.equal(PACKET.spec, SPEC);
  assert.ok(PACKET.claimBoundary.includes("Caller-supplied money-side evidence only"));
  const report = runPacket(PACKET);
  assert.equal(report.passed, 15);
  assert.equal(report.failed, 0);
  assert.equal(report.cases.length, 15);

  const samePayload = BY_ID.get("same-payload-retry-unknown-hold");
  assert.equal(samePayload.verdict, "pending_unknown");
  assert.equal(samePayload.action, "hold_unknown");
  assert.equal(samePayload.reason, "result_text_not_evidence");
  assert.equal(samePayload.resignPermitted, false);
  assert.equal(samePayload.resultTextIgnored, true);

  const shortCoverage = BY_ID.get("fresh-signature-dropped-response-absent-short-coverage");
  assert.equal(shortCoverage.verdict, "pending_unknown");
  assert.equal(shortCoverage.reason, "rail_absent_within_coverage");
  assert.equal(shortCoverage.validUntil, "1766188920.000000000");
  assert.equal(shortCoverage.coveredThrough, "1766188900.000000000");
  assert.equal(shortCoverage.coverageMinusValidUntilSeconds, "-20.000000000");
  assert.equal(shortCoverage.resignPermitted, false);

  const afterCoverage = BY_ID.get("fresh-signature-dropped-response-absent-after-coverage");
  assert.equal(afterCoverage.verdict, "not_landed_proven");
  assert.equal(afterCoverage.action, "retry_never_landed");
  assert.equal(afterCoverage.reason, "rail_absent_after_coverage");
  assert.equal(afterCoverage.coverageMinusValidUntilSeconds, "0.000000001");
  assert.equal(afterCoverage.resignPermitted, true);
  assert.equal(afterCoverage.newAuthorizationRequired, true);

  const undeclaredFinality = BY_ID.get("fresh-signature-dropped-response-undeclared-finality");
  assert.equal(undeclaredFinality.verdict, "pending_unknown");
  assert.equal(undeclaredFinality.action, "hold_unknown");
  assert.equal(undeclaredFinality.reason, "rail_lookup_unfinalized");
  assert.equal(undeclaredFinality.railStatus, "lookup_unfinalized");
  assert.equal(undeclaredFinality.coveredThrough, "1766188920.000000001");
  assert.equal(undeclaredFinality.coverageMinusValidUntilSeconds, "0.000000001");
  assert.equal(undeclaredFinality.resignPermitted, false);

  const ghostBalance = BY_ID.get("ghost-failure-result-says-failed-balance-moved");
  assert.equal(ghostBalance.verdict, "settled_confirmed");
  assert.equal(ghostBalance.action, "stop_settled");
  assert.equal(ghostBalance.reason, "balance_delta_match");
  assert.equal(ghostBalance.balanceDelta, "4000");
  assert.equal(ghostBalance.balanceMatchesAmount, true);
  assert.equal(ghostBalance.resultTextIgnored, true);
  assert.equal(ghostBalance.resignPermitted, false);

  const ghostRail = BY_ID.get("ghost-failure-result-says-failed-rail-success");
  assert.equal(ghostRail.verdict, "settled_confirmed");
  assert.equal(ghostRail.reason, "rail_success_bound");
  assert.equal(ghostRail.railResultCode, "SUCCESS");
  assert.equal(ghostRail.resignPermitted, false);

  const conflict = BY_ID.get("balance-settled-vs-rail-absent-after-coverage-conflict");
  assert.equal(conflict.verdict, "evidence_conflict");
  assert.equal(conflict.action, "hold_conflict");
  assert.deepEqual(conflict.conflicts, ["balance_settled_vs_rail_absent_after_coverage"]);
  assert.equal(conflict.resignPermitted, false);

  const landedFailed = BY_ID.get("rail-landed-failed-result");
  assert.equal(landedFailed.verdict, "landed_failed");
  assert.equal(landedFailed.action, "new_authorization_required");
  assert.equal(landedFailed.railResultCode, "INSUFFICIENT_PAYER_BALANCE");
  assert.equal(landedFailed.resignPermitted, true);
  assert.equal(landedFailed.newAuthorizationRequired, true);

  const wait = BY_ID.get("unknown-coverage-hold-with-wait-observations");
  assert.equal(wait.verdict, "pending_unknown");
  assert.equal(wait.reason, "rail_coverage_absent");
  assert.equal(wait.resignPermitted, false);
  assert.equal(wait.waitCount, 3);
  assert.deepEqual(wait.waitStatusCounts, { 409: 2, 503: 1 });
  assert.equal(wait.waitFirstAt, "2026-12-23T10:00:00Z");
  assert.equal(wait.waitLastAt, "2026-12-23T10:10:05Z");
  assert.equal(wait.waitSpanSeconds, 605);
  assert.equal(wait.waitMaxRetryAfterSeconds, 5);
  assert.deepEqual(wait.waitPolicy, { pollIntervalSeconds: 5, holdMaxSeconds: 600, source: "server:verify402" });
});

test("x402 resign-evidence: result text never decides and the 1 ns coverage boundary flips the decision", () => {
  const base = { attempt: clone(ATTEMPT), proposedRetry: "fresh_signature" };
  const failedText = evaluateResignEvidence({ ...base, resultText: "failed" }, "t");
  const successText = evaluateResignEvidence({ ...base, resultText: "success" }, "t");
  assert.equal(failedText.verdict, successText.verdict);
  assert.equal(failedText.action, successText.action);
  assert.equal(failedText.resignPermitted, successText.resignPermitted);
  assert.equal(failedText.resignPermitted, false);
  assert.equal(failedText.resultTextIgnored, true);
  assert.equal(successText.resultTextIgnored, true);

  const before = evaluateResignEvidence(
    { attempt: clone(ATTEMPT), rail: { transactions: [], lookup: { coveredThroughConsensusTimestamp: "1766188919.999999999", finalized: true } } },
    "before",
  );
  assert.equal(before.verdict, "pending_unknown");
  assert.equal(before.reason, "rail_absent_within_coverage");
  assert.equal(before.coverageMinusValidUntilSeconds, "-0.000000001");
  assert.equal(before.resignPermitted, false);

  const at = evaluateResignEvidence(
    { attempt: clone(ATTEMPT), rail: { transactions: [], lookup: { coveredThroughConsensusTimestamp: "1766188920.000000000", finalized: true } } },
    "at",
  );
  assert.equal(at.verdict, "not_landed_proven");
  assert.equal(at.coverageMinusValidUntilSeconds, "0.000000000");
  assert.equal(at.resignPermitted, true);
});

test("x402 resign-evidence: malformed or contradictory evidence fails closed", () => {
  // Malformed balance binding (wrong asset) is not ignored silently.
  const wrongAsset = evaluateResignEvidence(
    {
      attempt: clone(ATTEMPT),
      balance: { before: "1000000", after: "996000", asset: "0.0.9999", payer: ATTEMPT.payer },
    },
    "wrong-asset",
  );
  assert.equal(wrongAsset.verdict, "evidence_conflict");
  assert.equal(wrongAsset.action, "hold_conflict");
  assert.equal(wrongAsset.resignPermitted, false);

  // Balance says settled, rail says the same tx landed failed -> conflict, no retry.
  const conflict = evaluateResignEvidence(
    {
      attempt: clone(ATTEMPT),
      balance: { before: "1000000", after: "996000", asset: ATTEMPT.asset, payer: ATTEMPT.payer },
      rail: { transactions: [railTx({ result: "FAILED" })] },
    },
    "conflict",
  );
  assert.equal(conflict.verdict, "evidence_conflict");
  assert.ok(conflict.conflicts.includes("balance_settled_vs_rail_landed_failed"));
  assert.equal(conflict.resignPermitted, false);

  // Duplicate bound entries are ambiguity, never first-match.
  const ambiguous = evaluateResignEvidence(
    {
      attempt: clone(ATTEMPT),
      rail: { transactions: [railTx(), railTx({ consensusTimestamp: "1766188806.000000000" })] },
    },
    "ambiguous",
  );
  assert.equal(ambiguous.verdict, "pending_unknown");
  assert.equal(ambiguous.reason, "rail_ambiguous");
  assert.equal(ambiguous.railMatchedEntries, 2);
  assert.equal(ambiguous.resignPermitted, false);

  // Same transactionId landed failed while balance is unchanged: outcome known failed.
  const unchangedWithFailedRail = evaluateResignEvidence(
    {
      attempt: clone(ATTEMPT),
      balance: { before: "1000000", after: "1000000", asset: ATTEMPT.asset, payer: ATTEMPT.payer },
      rail: { transactions: [railTx({ result: "INVALID_SIGNATURE" })] },
    },
    "unchanged-failed-rail",
  );
  assert.equal(unchangedWithFailedRail.verdict, "landed_failed");
  assert.equal(unchangedWithFailedRail.resignPermitted, true);

  // Malformed input: not an object, missing attempt, bad duration.
  for (const bad of [null, {}, { attempt: { ...clone(ATTEMPT), amount: "0" } }, { attempt: { ...clone(ATTEMPT), validDurationSeconds: "181" } }]) {
    const out = evaluateResignEvidence(bad, "bad");
    assert.equal(out.verdict, "invalid_attempt");
    assert.equal(out.resignPermitted, false);
  }

  assert.equal(evaluateResignEvidence(null, "x").action, "reject_input");
  assert.equal(canonicalJson({ b: 1, a: 2 }), "{\"a\":2,\"b\":1}");
  assert.ok(packetDigest(PACKET).startsWith("8072921e"));
  assert.ok(BOUNDARY.includes("VERIFIED != SAFE"));
});

test("x402 resign-evidence: undeclared or unfinalized rail coverage holds; explicit finalized:true unlocks", () => {
  const lookupBase = {
    coveredThroughConsensusTimestamp: "1766188920.000000001",
  };
  for (const [label, lookup] of [
    ["undeclared", lookupBase],
    ["false", { ...lookupBase, finalized: false }],
  ]) {
    const out = evaluateResignEvidence(
      { attempt: clone(ATTEMPT), rail: { transactions: [], lookup } },
      label,
    );
    assert.equal(out.verdict, "pending_unknown", label);
    assert.equal(out.action, "hold_unknown", label);
    assert.equal(out.reason, "rail_lookup_unfinalized", label);
    assert.equal(out.coveredThrough, "1766188920.000000001", label);
    assert.equal(out.coverageMinusValidUntilSeconds, "0.000000001", label);
    assert.equal(out.resignPermitted, false, label);
  }

  const finalized = evaluateResignEvidence(
    {
      attempt: clone(ATTEMPT),
      rail: {
        transactions: [],
        lookup: { ...lookupBase, finalized: true },
      },
    },
    "finalized",
  );
  assert.equal(finalized.verdict, "not_landed_proven");
  assert.equal(finalized.resignPermitted, true);
});
