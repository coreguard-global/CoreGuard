import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { openSqliteStorage } from "../../packages/agent-commerce/prod/sqlite-storage.mjs";
import { applyV2LifecycleTransition } from "../../packages/agent-commerce/prod/v2-lifecycle-tx.mjs";
import { verifyEvidenceEnvelope, digestPayload, isVerifiedEvidenceResult } from "../../packages/agent-commerce/prod/v2-evidence.mjs";

function makeKeys() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { publicKeyPem: publicKey.export({ type: "spki", format: "pem" }), privateKey };
}

function basePayload() {
  return {
    tenant_id: "t1",
    operation_id: "op1",
    attempt_id: "at1",
    outbox_id: "obx1",
    provider_id: "prov1",
    provider_event_id: "evt-1",
    outcome: "EXTERNAL_SUCCESS_CONFIRMED",
    observed_at: "2026-01-01T00:00:10Z",
  };
}

function makeEnvelope(privateKey, overrides = {}, payloadOverrides = {}) {
  const payload = { ...basePayload(), ...payloadOverrides };
  const payload_digest = digestPayload(payload);
  const env = {
    contract: "CG-EVIDENCE/1",
    canonicalization_version: "JCS-CG/1",
    evidence_id: "ev1",
    tenant_id: payload.tenant_id,
    operation_id: payload.operation_id,
    attempt_id: payload.attempt_id,
    outbox_id: payload.outbox_id,
    provider_id: payload.provider_id,
    provider_event_id: payload.provider_event_id,
    outcome: payload.outcome,
    observed_at: payload.observed_at,
    payload_digest,
    signature_algorithm: "ed25519",
    key_id: "k1",
    payload,
    ...overrides,
  };
  if (!("signature" in overrides)) {
    env.signature = cryptoSign(null, Buffer.from(env.payload_digest, "utf8"), privateKey).toString("base64");
  }
  return env;
}

function ctx(keys, overrides = {}) {
  return {
    tenantId: "t1",
    operation: { tenantId: "t1", opId: "op1" },
    attempt: { tenantId: "t1", opId: "op1", attemptId: "at1" },
    outbox: { tenantId: "t1", opId: "op1", attemptId: "at1", outboxId: "obx1" },
    nowIso: "2026-01-01T00:01:00Z",
    maxAgeMs: 5 * 60 * 1000,
    seenProviderEventIds: new Set(),
    trustAnchors: { k1: { providerId: "prov1", tenantId: "t1", publicKeyPem: keys.publicKeyPem, status: "active", algorithm: "ed25519" } },
    ...overrides,
  };
}

function seed(db) {
  db.ensureTenant({ id: "t1", name: "T1" });
  db.ensureTenant({ id: "t2", name: "T2" });
  db.createCgOperation({ tenantId: "t1", opId: "op1", status: "PENDING", payloadDigest: "sha256:op1", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" });
  db.createCgOperationAttempt({ tenantId: "t1", opId: "op1", attemptId: "at1", status: "PENDING", payloadDigest: "sha256:op1", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" });
  db.createCgOutbox({ tenantId: "t1", opId: "op1", attemptId: "at1", outboxId: "obx1", idempotencyKey: "idem-1", status: "NOT_DISPATCHED", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" });
}

test("CG-EVIDENCE/1: verified envelope accepted for exact bound identity", () => {
  const keys = makeKeys();
  const env = makeEnvelope(keys.privateKey);
  const res = verifyEvidenceEnvelope(env, ctx(keys));
  assert.equal(res.status, "VERIFIED");
  assert.equal(isVerifiedEvidenceResult(res), true);
  assert.equal(res.operationId, "op1");
  assert.equal(res.outcome, "EXTERNAL_SUCCESS_CONFIRMED");
});

test("CG-EVIDENCE/1: tampered payload / digest mismatch rejected", () => {
  const keys = makeKeys();
  const env = makeEnvelope(keys.privateKey);
  env.payload.outcome = "EXTERNAL_FAILURE_CONFIRMED"; // tamper after sign
  const res = verifyEvidenceEnvelope(env, ctx(keys));
  assert.equal(res.status, "DIGEST_MISMATCH");
});

test("CG-EVIDENCE/1: forged signature / wrong key rejected", () => {
  const keys = makeKeys();
  const other = makeKeys();
  const env = makeEnvelope(other.privateKey); // signed by other key
  const res = verifyEvidenceEnvelope(env, ctx(keys));
  assert.equal(res.status, "INVALID_SIGNATURE");
});

test("CG-EVIDENCE/1: untrusted embedded/unknown key rejected; never trust key from envelope", () => {
  const keys = makeKeys();
  const env = makeEnvelope(keys.privateKey, { key_id: "unknown" });
  const res = verifyEvidenceEnvelope(env, ctx(keys));
  assert.equal(res.status, "UNTRUSTED_KEY");
});

test("CG-EVIDENCE/1: revoked key and expired key rejected", () => {
  const keys = makeKeys();
  const env = makeEnvelope(keys.privateKey);
  const revoked = ctx(keys, { trustAnchors: { k1: { providerId: "prov1", tenantId: "t1", publicKeyPem: keys.publicKeyPem, status: "revoked", algorithm: "ed25519" } } });
  assert.equal(verifyEvidenceEnvelope(env, revoked).status, "REVOKED_KEY");
  const expired = ctx(keys, { trustAnchors: { k1: { providerId: "prov1", tenantId: "t1", publicKeyPem: keys.publicKeyPem, status: "active", algorithm: "ed25519", notAfter: "2026-01-01T00:00:00Z" } } });
  assert.equal(verifyEvidenceEnvelope(env, expired).status, "REVOKED_KEY");
});

test("CG-EVIDENCE/1: wrong operation/attempt/outbox identity rejected", () => {
  const keys = makeKeys();
  const env = makeEnvelope(keys.privateKey, {}, { operation_id: "op2" });
  env.operation_id = "op2"; env.payload.operation_id = "op2"; env.payload_digest = digestPayload(env.payload);
  env.signature = cryptoSign(null, Buffer.from(env.payload_digest, "utf8"), keys.privateKey).toString("base64");
  const res = verifyEvidenceEnvelope(env, ctx(keys));
  assert.equal(res.status, "IDENTITY_MISMATCH");
});

test("CG-EVIDENCE/1: replay/stale/missing clock rejected", () => {
  const keys = makeKeys();
  const env = makeEnvelope(keys.privateKey);
  const seen = ctx(keys, { seenProviderEventIds: new Set(["evt-1"]) });
  assert.equal(verifyEvidenceEnvelope(env, seen).status, "REPLAYED_EVIDENCE");
  const stale = ctx(keys, { nowIso: "2026-01-01T02:00:00Z" });
  assert.equal(verifyEvidenceEnvelope(env, stale).status, "STALE_EVIDENCE");
  const noClock = ctx(keys); delete noClock.nowIso;
  assert.equal(verifyEvidenceEnvelope(env, noClock).status, "UNKNOWN");
});

test("CG-EVIDENCE/1: invalid outcome / malformed required field / unsupported contract rejected", () => {
  const keys = makeKeys();
  const badOutcome = makeEnvelope(keys.privateKey, {}, { outcome: "MAYBE" });
  badOutcome.outcome = "MAYBE"; badOutcome.payload.outcome = "MAYBE"; badOutcome.payload_digest = digestPayload(badOutcome.payload);
  badOutcome.signature = cryptoSign(null, Buffer.from(badOutcome.payload_digest, "utf8"), keys.privateKey).toString("base64");
  assert.equal(verifyEvidenceEnvelope(badOutcome, ctx(keys)).status, "INVALID_OUTCOME");
  const missing = makeEnvelope(keys.privateKey); delete missing.provider_event_id;
  assert.equal(verifyEvidenceEnvelope(missing, ctx(keys)).status, "MISSING_REQUIRED_FIELD");
  const badContract = makeEnvelope(keys.privateKey, { contract: "CG-EVIDENCE/2" });
  assert.equal(verifyEvidenceEnvelope(badContract, ctx(keys)).status, "UNSUPPORTED_CONTRACT");
});

test("tx integration: only verified branded result can confirm; boolean/arbitrary/plain VERIFIED-shaped object rejected", () => {
  const keys = makeKeys();
  const db = openSqliteStorage(":memory:");
  seed(db);
  applyV2LifecycleTransition(db, { tenantId: "t1", outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "NOT_DISPATCHED", toStatus: "DISPATCH_PENDING" } });

  // boolean / arbitrary
  assert.throws(() => applyV2LifecycleTransition(db, { tenantId: "t1", outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "DISPATCH_PENDING", toStatus: "EXTERNAL_SUCCESS_CONFIRMED" }, authoritativeEvidence: true }), (e) => e.code === 'V2_EVIDENCE_UNVERIFIABLE');
  assert.throws(() => applyV2LifecycleTransition(db, { tenantId: "t1", outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "DISPATCH_PENDING", toStatus: "EXTERNAL_SUCCESS_CONFIRMED" }, authoritativeEvidence: { status: 'VERIFIED', contract: 'CG-EVIDENCE/1', verified: true, outcome: 'EXTERNAL_SUCCESS_CONFIRMED' } }), (e) => e.code === 'V2_EVIDENCE_UNVERIFIABLE');

  const env = makeEnvelope(keys.privateKey);
  const verified = verifyEvidenceEnvelope(env, ctx(keys));
  assert.equal(verified.status, "VERIFIED");
  const res = applyV2LifecycleTransition(db, { tenantId: "t1", outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "DISPATCH_PENDING", toStatus: "EXTERNAL_SUCCESS_CONFIRMED" }, authoritativeEvidence: verified });
  assert.equal(res.outbox.status, "EXTERNAL_SUCCESS_CONFIRMED");
  // cannot reuse for wrong op
  db.createCgOperation({ tenantId: "t1", opId: "op2", status: "PENDING", payloadDigest: "sha256:op2", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" });
  db.createCgOperationAttempt({ tenantId: "t1", opId: "op2", attemptId: "at2", status: "PENDING", payloadDigest: "sha256:op2", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" });
  db.createCgOutbox({ tenantId: "t1", opId: "op2", attemptId: "at2", outboxId: "obx2", idempotencyKey: "idem-2", status: "DISPATCH_PENDING", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" });
  assert.throws(() => applyV2LifecycleTransition(db, { tenantId: "t1", outbox: { outboxId: "obx2", opId: "op2", attemptId: "at2", expectedStatus: "DISPATCH_PENDING", toStatus: "EXTERNAL_SUCCESS_CONFIRMED" }, authoritativeEvidence: verified }), (e) => e.code === 'V2_IDENTITY_MISMATCH');
  assert.equal(db.getCgOutbox("t1", "obx2").status, "DISPATCH_PENDING");
  db.close();
});

test("tx integration: verified evidence but wrong outcome for transition is rejected and no partial write", () => {
  const keys = makeKeys();
  const db = openSqliteStorage(":memory:");
  seed(db);
  applyV2LifecycleTransition(db, { tenantId: "t1", outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "NOT_DISPATCHED", toStatus: "DISPATCH_PENDING" } });
  const env = makeEnvelope(keys.privateKey, {}, { outcome: "EXTERNAL_FAILURE_CONFIRMED" });
  env.outcome = "EXTERNAL_FAILURE_CONFIRMED"; env.payload.outcome = "EXTERNAL_FAILURE_CONFIRMED"; env.payload_digest = digestPayload(env.payload);
  env.signature = cryptoSign(null, Buffer.from(env.payload_digest, "utf8"), keys.privateKey).toString("base64");
  const verified = verifyEvidenceEnvelope(env, ctx(keys));
  assert.equal(verified.status, "VERIFIED");
  assert.throws(() => applyV2LifecycleTransition(db, { tenantId: "t1", outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "DISPATCH_PENDING", toStatus: "EXTERNAL_SUCCESS_CONFIRMED" }, authoritativeEvidence: verified }), (e) => e.code === 'V2_EVIDENCE_INVALID');
  assert.equal(db.getCgOutbox("t1", "obx1").status, "DISPATCH_PENDING");
  db.close();
});
