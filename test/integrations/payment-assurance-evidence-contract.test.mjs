import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

import {
  verifyEvidenceProvenance, evaluateTemporalConsistency,
  transitionPaymentState, classifyOutcomeState, PAYMENT_STATES,
  createDecisionLog, REASON_CATALOG,
} from "../../packages/payment-assurance/assurance-controls.mjs";
import * as contract from "../../packages/payment-assurance/evidence-contract.mjs";
import { createVersionedReplayGuard } from "../../packages/payment-assurance/replay-cas.mjs";
import { generateEd25519Keypair, signReceiptEd25519, verifyReceiptEd25519, digestObject, issueDecisionReceipt } from "../../packages/payment-assurance/index.mjs";

function tmp(n){ return path.join(fs.mkdtempSync(path.join(os.tmpdir(),"cg-pa-")), n); }

test("1) Rail Evidence Contract: validates/normalizes Base+Stripe+generic and fails closed", () => {
  const baseOk = contract.validateMoneyEvidence({ evidenceId:"e1", kind:"onchain_tx", rail:"base", outcome:"LANDED", observedAt:100, source:"base-rpc", intentId:"i1", amount:"10.00", asset:"USDC", payee:"0xpay", txHash:"0xabc", blockNumber:1, confirmations:2 });
  assert.equal(baseOk.ok, true);
  assert.equal(baseOk.normalized.rail, "base");

  const stripeOk = contract.validateMoneyEvidence({ evidenceId:"e2", kind:"stripe_object", rail:"stripe", outcome:"PENDING", observedAt:100, source:"stripe", intentId:"i1", objectId:"pi_123", eventType:"payment_intent.processing" });
  assert.equal(stripeOk.ok, true);

  const badBase = contract.validateMoneyEvidence({ evidenceId:"e3", kind:"onchain_tx", rail:"base", outcome:"LANDED", observedAt:100, source:"base-rpc", intentId:"i1" }); // missing txHash
  assert.equal(badBase.ok, false);
  assert.ok(badBase.errors.some(e=>e.code==="BASE_TXHASH_MISSING"));

  const badStripe = contract.validateMoneyEvidence({ evidenceId:"e4", kind:"stripe_object", rail:"stripe", outcome:"LANDED", observedAt:100, source:"stripe", intentId:"i1" });
  assert.equal(badStripe.ok, false);

  const unknown = contract.validateMoneyEvidence({ evidenceId:"e5", kind:"weird", rail:"mars", outcome:"YES", observedAt:"now", source:"", intentId:"" });
  assert.equal(unknown.ok, false);
});

test("2) Trusted Evidence Provenance: binds source/attester and fails closed on bad authenticity", () => {
  const env = { evidenceId:"e1", source:"base-rpc", attester:"attester-1", observedAt:100, intentId:"i1", outcome:"LANDED" };
  const ok = verifyEvidenceProvenance(env, { now: 120 });
  assert.equal(ok.ok, true);
  assert.equal(ok.provenance.source, "base-rpc");

  const missing = verifyEvidenceProvenance({ evidenceId:"e1", observedAt:100 }, { now: 120 });
  assert.equal(missing.ok, false);

  const future = verifyEvidenceProvenance({ ...env, observedAt: 1000 }, { now: 100 });
  assert.equal(future.ok, false);
  assert.equal(future.reason, "PROVENANCE_OBSERVED_IN_FUTURE");

  // require signature but no verifier
  const noVerifier = verifyEvidenceProvenance({ ...env, signature: { fake: true } }, { now: 120, requireSignature: true });
  assert.equal(noVerifier.ok, false);
  assert.equal(noVerifier.reason, "PROVENANCE_VERIFIER_MISSING");

  // signature verifier fails closed
  const badSig = verifyEvidenceProvenance({ ...env, signature: { fake: true } }, { now: 120, requireSignature: true, verifySignatureFn: () => ({ ok:false, reason:"BAD_SIG" }) });
  assert.equal(badSig.ok, false);
  assert.equal(badSig.reason, "PROVENANCE_AUTHENTICITY_INVALID");
});

test("3) Temporal Consistency: expiry/skew/staleness fail closed; valid window passes", () => {
  const good = evaluateTemporalConsistency({ now: 1000, evaluationTime: 1000, evidenceObservedAt: 990, coverageValidUntil: 1100, authorizationValidUntil: 1100, maxClockSkewSeconds: 60, maxEvidenceAgeSeconds: 120 });
  assert.equal(good.ok, true);

  const expiredCoverage = evaluateTemporalConsistency({ now: 1100, evaluationTime: 1100, coverageValidUntil: 1100 });
  assert.equal(expiredCoverage.ok, false);
  assert.equal(expiredCoverage.reason, "COVERAGE_EXPIRED");

  const stale = evaluateTemporalConsistency({ now: 1000, evaluationTime: 1000, evidenceObservedAt: 100, maxEvidenceAgeSeconds: 60 });
  assert.equal(stale.ok, false);
  assert.ok(stale.errors.includes("EVIDENCE_STALE"));

  const future = evaluateTemporalConsistency({ now: 1000, evaluationTime: 1000, evidenceObservedAt: 2000, maxClockSkewSeconds: 60 });
  assert.equal(future.ok, false);
});

test("4) Distributed replay protection (CAS reference): first-seen allows, replay blocks, conflict fails closed, corrupt fails closed", () => {
  const p = tmp("replay.json");
  const g = createVersionedReplayGuard(p);
  const a = g.register({ idempotencyKey:"k1", decisionDigest:"sha256:aaa", now:100 });
  assert.equal(a.ok, true);
  assert.equal(a.kind, "FIRST_SEEN");
  assert.equal(a.executionAllowed, true);

  const b = g.register({ idempotencyKey:"k1", decisionDigest:"sha256:aaa", now:101 });
  assert.equal(b.ok, true);
  assert.equal(b.kind, "REPLAY");
  assert.equal(b.executionAllowed, false);

  const c = g.register({ idempotencyKey:"k1", decisionDigest:"sha256:bbb", now:102 });
  assert.equal(c.ok, false);
  assert.equal(c.reason, "IDEMPOTENCY_CONFLICT");
  assert.equal(c.executionAllowed, false);

  // corrupt store fails closed
  fs.writeFileSync(p, "{broken");
  const d = g.register({ idempotencyKey:"k2", decisionDigest:"sha256:ccc", now:103 });
  assert.equal(d.ok, false);
  assert.equal(d.reason, "REPLAY_STORE_CORRUPT");
  assert.equal(d.executionAllowed, false);
});

test("5) Payment Lifecycle State Machine: legal transitions pass, illegal/conflict/terminal fail closed", () => {
  assert.equal(transitionPaymentState({ from:"CREATED", to:"AUTHORIZED" }).ok, true);
  assert.equal(transitionPaymentState({ from:"PENDING", to:"LANDED" }).ok, true);
  assert.equal(transitionPaymentState({ from:"LANDED", to:"SETTLED" }).ok, true);
  assert.equal(transitionPaymentState({ from:"SETTLED", to:"FAILED" }).ok, false); // terminal-ish illegal
  assert.equal(transitionPaymentState({ from:"FAILED", to:"SETTLED" }).ok, false);
  assert.equal(classifyOutcomeState({ outcome:"CONFLICT" }), "UNKNOWN");
  assert.equal(classifyOutcomeState({ outcome:"LANDED" }), "LANDED");
  assert.equal(classifyOutcomeState({ outcome:"NOT_LANDED" }), "FAILED");
  assert.ok(PAYMENT_STATES.includes("DISPUTED"));
});

test("6) Independent verification: signed decision receipt verifies with trusted registry (and fails on tamper)", () => {
  const kp = generateEd25519Keypair();
  const keyId = "test-key-1";
  const registry = { schema: "coreguard.trust-registry/1", keys: [{ keyId, publicKeyPem: kp.publicKeyPem, status: "ACTIVE", purpose: "receipt", validFrom: 1766620800, validUntil: 1798156800 }] };
  const receipt = issueDecisionReceipt({ evaluationTime: 1766620800, caseId: "case-1", decision: "HOLD", reason: "HOLD_UNKNOWN_OUTCOME", inputDigest: "sha256:" + "1".repeat(64), evidenceDigests: [] });
  const signed = signReceiptEd25519(receipt, { privateKeyPem: kp.privateKeyPem, keyId });
  assert.equal(signed.ok, true);
  const v = verifyReceiptEd25519(signed.signedReceipt, { trustRegistry: registry, now: 1766707200 });
  assert.equal(v.ok, true);

  const tampered = { ...signed.signedReceipt, decision: "ALLOW" }; // body changed but digest/signature unchanged
  const v2 = verifyReceiptEd25519(tampered, { trustRegistry: registry, now: 1766707200 });
  assert.equal(v2.ok, false);
});

test("7) Operational observability: structured log records reasons and counters (fail-closed reasons visible)", () => {
  const p = tmp("decisions.jsonl");
  const log = createDecisionLog({ filePath: p });
  log.record({ decision: "HOLD", reason: "HOLD_UNKNOWN_OUTCOME", intentId: "i1" });
  log.record({ decision: "DENY", reason: "DENY_INTENT_DRIFT", intentId: "i2" });
  log.record({ decision: "HOLD", reason: "IDEMPOTENCY_CONFLICT", kind: "CONFLICT", intentId: "i3" });
  const snap = log.snapshot();
  assert.equal(snap.total, 3);
  assert.equal(snap.HOLD, 2);
  assert.equal(snap.DENY, 1);
  assert.equal(snap.CONFLICT, 1);
  const lines = fs.readFileSync(p, "utf8").trim().split("\n");
  assert.equal(lines.length, 3);
  const rec = JSON.parse(lines[0]);
  assert.equal(rec.reason, "HOLD_UNKNOWN_OUTCOME");
  assert.ok(Array.isArray(REASON_CATALOG.HOLD));
});

test("8) Intent/authorization binding fails closed on drift", () => {
  const intent = { intentId:"i1", amount:"10.00", asset:"USDC", payee:"0xpay", rail:"base" };
  const auth = { authorizationId:"a1", intentId:"i1", validUntil:2000, amount:"10.00", asset:"USDC", payee:"0xpay" };
  assert.equal(contract.checkIntentAuthorizationBinding(intent, auth).ok, true);

  const bad = { ...auth, amount:"99.00" };
  const r = contract.checkIntentAuthorizationBinding(intent, bad);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e=>e.code==="BINDING_AMOUNT_MISMATCH"));
});

test("9) Evidence/intent binding: evidence fields must match the request intent (fail-closed)", () => {
  const intent = { intentId:"i1", amount:"10.00", asset:"USDC", payee:"0xpay", rail:"base" };
  const match = contract.checkEvidenceIntentBinding({ intentId:"i1", amount:"10.00", asset:"USDC", payee:"0xpay" }, intent);
  assert.equal(match.ok, true);
  assert.deepEqual(match.errors, []);

  const badIntentId = contract.checkEvidenceIntentBinding({ intentId:"i2", amount:"10.00", asset:"USDC", payee:"0xpay" }, intent);
  assert.equal(badIntentId.ok, false);
  assert.ok(badIntentId.errors.some(e=>e.code==="EVIDENCE_INTENT_MISMATCH"));

  const badAmount = contract.checkEvidenceIntentBinding({ intentId:"i1", amount:"99.00", asset:"USDC", payee:"0xpay" }, intent);
  assert.equal(badAmount.ok, false);
  assert.ok(badAmount.errors.some(e=>e.code==="EVIDENCE_AMOUNT_MISMATCH"));

  const badPayee = contract.checkEvidenceIntentBinding({ intentId:"i1", amount:"10.00", asset:"USDC", payee:"0xother" }, intent);
  assert.equal(badPayee.ok, false);
  assert.ok(badPayee.errors.some(e=>e.code==="EVIDENCE_PAYEE_MISMATCH"));

  // optional evidence fields absent => no drift complaint
  const partial = contract.checkEvidenceIntentBinding({ intentId:"i1" }, intent);
  assert.equal(partial.ok, true);
});
