import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createHoldLifecycle,
  signHoldApproval,
} from "../../packages/hold-lifecycle/index.mjs";

const T0 = "2026-12-24T00:00:00.000Z";
const EXPIRES = "2026-12-24T01:00:00.000Z";
const LATER = "2026-12-24T03:00:00.000Z";

function newKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
    privateKey,
  };
}

function approval(key, fields) {
  return signHoldApproval({ issuedAt: T0, expiresAt: LATER, ...fields, privateKey: key.privateKey });
}

function makeHold(lifecycle, key, overrides = {}) {
  const created = lifecycle.createHold({
    jobId: "job-cg-time-001",
    amountCents: 100,
    ownerId: "owner-1",
    ownerPublicKey: key.publicKeyPem,
    expiresAt: EXPIRES,
    applicationId: "app-1",
    ...overrides,
  });
  assert.equal(created.ok, true, JSON.stringify(created));
  return created.holdId;
}

const GOOD_WITNESS = {
  source: "tsa.example",
  observedAt: "2026-12-24T00:30:01.000Z",
  proofDigest: "sha256:" + "a".repeat(64),
};

test("CG-TIME-001 delayed recording: event, receipt, and evaluation times stay separate", () => {
  const key = newKey();
  let clock = T0;
  const lifecycle = createHoldLifecycle({ now: () => clock });
  const holdId = makeHold(lifecycle, key);
  clock = "2026-12-24T00:30:00.000Z";
  const authority = approval(key, { action: "RELEASE", holdId, actorId: "owner-1", reason: "reviewed" });
  const released = lifecycle.releaseHold({
    holdId,
    authority,
    reason: "reviewed",
    receivedAt: "2026-12-24T00:20:00.000Z",
    timeWitness: GOOD_WITNESS,
  });
  assert.equal(released.ok, true, JSON.stringify(released));
  const record = released.decisionRecord;
  assert.equal(record.time.signerClaimedIssuedAt, T0);
  assert.equal(record.time.locallyObservedReceiptAt.value, "2026-12-24T00:20:00.000Z");
  assert.equal(record.time.authorizationEvaluationTime.value, "2026-12-24T00:30:00.000Z");
  assert.equal(record.time.independentTimeWitness.source, "tsa.example");
  assert.notEqual(record.time.locallyObservedReceiptAt.value, record.time.authorizationEvaluationTime.value);
});

test("CG-TIME-001 clock rollback across expiry fails closed", () => {
  const key = newKey();
  let clock = T0;
  const lifecycle = createHoldLifecycle({ now: () => clock });
  const holdId = makeHold(lifecycle, key);
  clock = "2026-12-24T01:05:00.000Z";
  assert.equal(lifecycle.status(holdId).state, "EXPIRED");
  clock = "2026-12-24T00:30:00.000Z";
  const authority = approval(key, { action: "RELEASE", holdId, actorId: "owner-1", reason: "reviewed" });
  const rolledBack = lifecycle.releaseHold({ holdId, authority, reason: "reviewed" });
  assert.equal(rolledBack.ok, false);
  assert.equal(rolledBack.code, "CLOCK_ROLLBACK");
  assert.equal(lifecycle.getHold(holdId).state, "ACTIVE");
});

test("CG-TIME-001 missing checkpoint: unavailable or invalid time witness means HOLD", () => {
  const key = newKey();
  let clock = T0;
  const lifecycle = createHoldLifecycle({ now: () => clock, temporalPolicy: { requireTimeWitness: true } });
  const holdId = makeHold(lifecycle, key);
  clock = "2026-12-24T00:30:00.000Z";
  const authority = approval(key, { action: "RELEASE", holdId, actorId: "owner-1", reason: "reviewed" });

  const missing = lifecycle.releaseHold({ holdId, authority, reason: "reviewed", timeWitness: null });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "TIME_WITNESS_REQUIRED");
  assert.equal(lifecycle.getHold(holdId).state, "ACTIVE");

  const sameSource = lifecycle.releaseHold({
    holdId,
    authority,
    reason: "reviewed",
    timeWitness: GOOD_WITNESS,
    clockSource: "tsa.example",
  });
  assert.equal(sameSource.ok, false);
  assert.equal(sameSource.code, "TIME_WITNESS_INVALID");
  assert.equal(lifecycle.getHold(holdId).state, "ACTIVE");
});

test("CG-TIME-001 replay after expiry: old signed approvals do not become valid again", () => {
  const key = newKey();
  let clock = T0;
  const lifecycle = createHoldLifecycle({ now: () => clock });
  const holdId = makeHold(lifecycle, key);
  const preExpiry = approval(key, { action: "RELEASE", holdId, actorId: "owner-1", reason: "reviewed" });

  clock = "2026-12-24T01:05:00.000Z";
  const lateReplay = lifecycle.releaseHold({ holdId, authority: preExpiry, reason: "reviewed" });
  assert.equal(lateReplay.ok, false);
  assert.equal(lateReplay.code, "HOLD_EXPIRED");
  assert.equal(lifecycle.getHold(holdId).state, "ACTIVE");

  // A valid signature on an expired approval is still refused, on a fresh clock.
  const key2 = newKey();
  let clock2 = T0;
  const fresh = createHoldLifecycle({ now: () => clock2 });
  const hold2 = makeHold(fresh, key2, { jobId: "job-cg-time-expired" });
  const expiredApproval = approval(key2, {
    action: "RELEASE", holdId: hold2, actorId: "owner-1", reason: "reviewed", expiresAt: "2026-12-24T00:30:00.000Z",
  });
  clock2 = "2026-12-24T00:30:00.000Z";
  const expired = fresh.releaseHold({ holdId: hold2, authority: expiredApproval, reason: "reviewed" });
  assert.equal(expired.ok, false);
  assert.equal(expired.code, "APPROVAL_EXPIRED");
  assert.equal(fresh.getHold(hold2).state, "ACTIVE");
});

test("CG-TIME-001 restart recovery: restart revalidates and does not resume a stale approval", () => {
  const dir = mkdtempSync(join(tmpdir(), "cg-time-restart-"));
  const storePath = join(dir, "holds.json");
  try {
    const key = newKey();
    let clock = T0;
    const lc1 = createHoldLifecycle({ storePath, now: () => clock });
    const holdId = makeHold(lc1, key);
    const preExpiry = approval(key, { action: "RELEASE", holdId, actorId: "owner-1", reason: "reviewed" });

    const restarted = createHoldLifecycle({ storePath, now: () => "2026-12-24T01:05:00.000Z" });
    assert.equal(restarted.status(holdId).state, "EXPIRED");
    assert.equal(restarted.status(holdId).decision, "HOLD");
    const refused = restarted.releaseHold({ holdId, authority: preExpiry, reason: "reviewed" });
    assert.equal(refused.ok, false);
    assert.equal(refused.code, "HOLD_EXPIRED");
    assert.equal(restarted.getHold(holdId).state, "ACTIVE");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CG-TIME-001 execution boundary race: a stale state version cannot pass the release check", () => {
  const key = newKey();
  let clock = T0;
  const lifecycle = createHoldLifecycle({ now: () => clock });
  const holdId = makeHold(lifecycle, key);
  clock = "2026-12-24T00:30:00.000Z";
  const authority = approval(key, { action: "RELEASE", holdId, actorId: "owner-1", reason: "reviewed" });
  const raced = lifecycle.releaseHold({
    holdId,
    authority,
    reason: "reviewed",
    expectedStateVersion: 99,
  });
  assert.equal(raced.ok, false);
  assert.equal(raced.code, "STATE_VERSION_CONFLICT");
  assert.equal(lifecycle.getHold(holdId).state, "ACTIVE");
});

test("CG-TIME-001 approval reuse across operations is rejected", () => {
  const key = newKey();
  let clock = T0;
  const lifecycle = createHoldLifecycle({ now: () => clock });
  const holdA = makeHold(lifecycle, key, { jobId: "job-cg-time-A" });
  const holdB = makeHold(lifecycle, key, { jobId: "job-cg-time-B" });
  clock = "2026-12-24T00:30:00.000Z";
  const authorityForA = approval(key, { action: "RELEASE", holdId: holdA, actorId: "owner-1", reason: "reviewed" });
  const reused = lifecycle.releaseHold({ holdId: holdB, authority: authorityForA, reason: "reviewed" });
  assert.equal(reused.ok, false);
  assert.equal(reused.code, "INVALID_APPROVAL_SIGNATURE");
  assert.equal(lifecycle.getHold(holdB).state, "ACTIVE");
});
