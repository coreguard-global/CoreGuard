/**
 * VAR/1 review hardening (Phase 3N-response) — behaviours added in reply to
 * ACP PR #330 review: consumer fail-fast policy, key-status outcome mapping
 * with precedence, spend certainty semantics, and fetch-target validation.
 * Defaults are pinned first so the additive changes cannot silently move the
 * established tables.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { decidePayment, VERIFICATION_REQUIRED_CODE } from "../../packages/agent-commerce/decision.mjs";
import { KEY_STATUS_PRECEDENCE, mapKeyStatusToOutcome, verifyWithTrust, createKeyring, pinKey } from "../../packages/agent-commerce/trust.mjs";
import { generateIssuerKey, signAttestation } from "../../packages/agent-commerce/anchor.mjs";
import { checkSpent, createSpendLog, makeSpendEntry } from "../../packages/agent-commerce/spend.mjs";
import { validateFetchUrl } from "../../packages/agent-commerce/reference.mjs";

test("decision: default table unchanged (ABSENT never declines by default)", () => {
  assert.equal(decidePayment({ outcome: "ABSENT" }).decision, "ALLOW_UNVERIFIED");
  assert.equal(decidePayment({ outcome: "NOT_CHECKED", policy: "strict" }).decision, "ALLOW_UNVERIFIED");
  assert.equal(decidePayment({ outcome: "VERIFICATION_FAILED" }).code, "EVIDENCE_FAILED");
});

test("decision: requireVerified fails fast on every non-VERIFIED outcome", () => {
  for (const outcome of ["ABSENT", "NOT_CHECKED", "UNRESOLVABLE_RECORD"]) {
    const r = decidePayment({ outcome, requireVerified: true });
    assert.equal(r.decision, "DECLINE", outcome);
    assert.equal(r.code, VERIFICATION_REQUIRED_CODE, outcome);
    assert.equal(r.unverified, true, outcome);
    assert.equal(r.captureAllowed, false, outcome);
    assert.equal(r.blocks, true, outcome);
    assert.match(r.explain, /requires verified evidence/, outcome);
  }
  const failed = decidePayment({ outcome: "VERIFICATION_FAILED", requireVerified: true });
  assert.equal(failed.code, "EVIDENCE_FAILED");
  assert.equal(failed.unverified, false);
  assert.equal(decidePayment({ outcome: "VERIFIED", requireVerified: true }).decision, "ALLOW");
});

test("decision: unknown outcome still throws under requireVerified", () => {
  assert.throws(() => decidePayment({ outcome: "PROBABLY_FINE", requireVerified: true }), TypeError);
});

test("key status mapping: unknown is NOT_CHECKED, non-trusted known statuses fail, trusted passes trust layer", () => {
  assert.equal(mapKeyStatusToOutcome("unknown"), "NOT_CHECKED");
  assert.equal(mapKeyStatusToOutcome("trusted"), "VERIFIED");
  for (const s of ["revoked", "expired", "not-yet-valid", "rotated"]) {
    assert.equal(mapKeyStatusToOutcome(s), "VERIFICATION_FAILED", s);
  }
  assert.throws(() => mapKeyStatusToOutcome("bogus"), TypeError);
  assert.deepEqual([...KEY_STATUS_PRECEDENCE], ["revoked", "expired", "not-yet-valid", "rotated", "trusted"]);
});

test("verifyWithTrust qualifies freshness without changing ok/outcome", () => {
  const a = generateIssuerKey();
  const ring = pinKey(createKeyring({ id: "review-hardening" }), { publicKeyPem: a.publicKeyPem, issuer: "self" });
  const att = signAttestation({ subject: { kind: "receipt", digest: "sha256:" + "c".repeat(64) }, issuedAt: "2026-01-01T00:00:00Z", privateKeyPem: a.privateKeyPem });
  const plain = verifyWithTrust(att, ring);
  assert.equal(plain.ok, true);
  assert.equal(plain.freshness, "at-issuedAt");
  assert.equal(plain.trustQualifiedAt, "2026-01-01T00:00:00Z");
  const qualified = verifyWithTrust(att, ring, { trustAsOf: "2026-06-01T00:00:00Z" });
  assert.equal(qualified.ok, true, "qualification alone never flips the verdict");
  assert.equal(qualified.freshness, "as-of");
  assert.equal(qualified.trustQualifiedAt, "2026-06-01T00:00:00Z");
});

test("spend: unspent is observed-only, spent is observed", () => {
  const a = generateIssuerKey();
  const empty = checkSpent([createSpendLog({})], { receiptDigest: "sha256:" + "d".repeat(64), approvalNonce: "n-1" });
  assert.equal(empty.state, "unspent");
  assert.equal(empty.observed, false);
  assert.equal(empty.certainty, "observed-only");
  const entry = makeSpendEntry({ receiptDigest: "sha256:" + "d".repeat(64), approvalNonce: "n-1", at: "2026-01-02T00:00:00Z", privateKeyPem: a.privateKeyPem });
  const spent = checkSpent([[entry]], { receiptDigest: "sha256:" + "d".repeat(64), approvalNonce: "n-1" });
  assert.equal(spent.state, "spent");
  assert.equal(spent.observed, true);
  assert.equal(spent.certainty, "observed");
});

test("fetch validation: schemes, credentials, ports, private hosts", () => {
  assert.equal(validateFetchUrl("https://evidence.example/r/1").ok, true);
  assert.deepEqual(validateFetchUrl("http://evidence.example/r/1"), { ok: false, reason: "insecure_http" });
  assert.equal(validateFetchUrl("http://127.0.0.1:8080/r", { allowInsecureLoopback: true }).ok, true); // loopback opt-in: ephemeral dev/test ports allowed
  assert.equal(validateFetchUrl("http://127.0.0.1/r", { allowInsecureLoopback: true, allowPrivateHosts: true }).ok, true);
  assert.equal(validateFetchUrl("https://user:pass@evidence.example/r").reason, "credentials_in_url");
  assert.equal(validateFetchUrl("https://169.254.169.254/latest/meta-data").reason, "private_or_reserved_host");
  assert.equal(validateFetchUrl("https://10.0.0.5/r").reason, "private_or_reserved_host");
  assert.equal(validateFetchUrl("https://[fd00::1]/r").reason, "private_or_reserved_host");
  assert.equal(validateFetchUrl("https://evidence.example:8443/r").reason, "nonstandard_port");
  assert.equal(validateFetchUrl("not a url").reason, "invalid_url");
  assert.equal(validateFetchUrl("ftp://evidence.example/r").reason, "unsupported_scheme");
});
