import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHmac } from "node:crypto";
import { verifyDecisionReceipt, issueDecisionReceipt, digestObject, verifyEvidenceAuthenticity, createFileReplayGuard, canonicalJson } from "../../packages/payment-assurance/index.mjs";

test("decision receipt verifies and detects tamper", () => {
  const r = issueDecisionReceipt({ evaluationTime: 100, caseId: "c1", decision: "HOLD", reason: "OUTCOME_UNKNOWN_HOLD", inputDigest: digestObject({a:1}), evidenceDigests: [], manifestSha256: "sha256:x" });
  const v = verifyDecisionReceipt(r);
  assert.equal(v.ok, true);
  const bad = { ...r, decision: "ALLOW_RETRY_WITH_FRESH_AUTHORIZATION" };
  const v2 = verifyDecisionReceipt(bad);
  assert.equal(v2.ok, false);
  assert.equal(v2.reason, "RECEIPT_DIGEST_MISMATCH");
});

test("evidence authenticity fails closed on bad digest/signature/binding and accepts valid HMAC", () => {
  const now = 1000;
  const base = { source: "synthetic-rail-ledger", digest: "sha256:" + "a".repeat(64), observedAt: 900, boundToPurchaseId: "INV-1" };
  assert.equal(verifyEvidenceAuthenticity(base, { now, purchaseId: "INV-1" }).ok, true);
  assert.equal(verifyEvidenceAuthenticity({ ...base, boundToPurchaseId: "INV-2" }, { now, purchaseId: "INV-1" }).ok, false);
  assert.equal(verifyEvidenceAuthenticity({ ...base, digest: "sha256:nothex" }, { now, purchaseId: "INV-1" }).reason, "INVALID_NEW_EVIDENCE");
  // payload digest binding
  const payload = { tx: "t1", amount: "1" };
  const bound = { ...base, payload, digest: digestObject(payload) };
  assert.equal(verifyEvidenceAuthenticity(bound, { now, purchaseId: "INV-1" }).ok, true);
  assert.equal(verifyEvidenceAuthenticity({ ...bound, digest: "sha256:" + "b".repeat(64) }, { now, purchaseId: "INV-1" }).reason, "EVIDENCE_DIGEST_MISMATCH");
  // HMAC signature (positive + negatives)
  const key = "secret-key";
  const mac = "sha256:" + createHmac("sha256", key).update(Buffer.from(canonicalJson({ source: bound.source, digest: bound.digest, observedAt: bound.observedAt, boundToPurchaseId: bound.boundToPurchaseId, payload: bound.payload }), "utf8")).digest("hex");
  const signed = { ...bound, hmac: { alg: "hmac-sha256", value: mac } };
  assert.equal(verifyEvidenceAuthenticity(signed, { now, purchaseId: "INV-1", hmacKey: key }).ok, true);
  assert.equal(verifyEvidenceAuthenticity({ ...signed, hmac: { alg: "hmac-sha256", value: "sha256:" + "0".repeat(64) } }, { now, purchaseId: "INV-1", hmacKey: key }).reason, "EVIDENCE_SIGNATURE_INVALID");
  assert.equal(verifyEvidenceAuthenticity(signed, { now, purchaseId: "INV-1" }).reason, "EVIDENCE_SIGNATURE_KEY_MISSING");
  assert.equal(verifyEvidenceAuthenticity(signed, { now, purchaseId: "INV-1", hmacKey: "wrong" }).reason, "EVIDENCE_SIGNATURE_INVALID");
});

test("file replay guard blocks conflicting decision (atomic reference)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pa-phase6-"));
  const p = path.join(tmp, "replay.json");
  const g = createFileReplayGuard(p);
  const a = g.register({ idempotencyKey: "k1", decisionDigest: "sha256:a", now: 1 });
  assert.equal(a.ok, true);
  const b = g.register({ idempotencyKey: "k1", decisionDigest: "sha256:b", now: 2 });
  assert.equal(b.ok, false);
  assert.equal(b.reason, "IDEMPOTENCY_CONFLICT");
});
