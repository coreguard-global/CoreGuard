import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createHoldLifecycle,
  signHoldApproval,
  holdKeyId,
  TEMPORAL_EVIDENCE_VERSION,
  verifyTemporalDecisionRecord,
  finalizeDecisionRecord,
} from "../../packages/hold-lifecycle/index.mjs";
import { resolveHoldIntegration } from "../../packages/agent-gate/index.mjs";
import {
  createPolicySnapshot,
  signHoldDecision,
  evaluateHoldDecisions,
} from "../../packages/hold-lifecycle/policy-authority.mjs";

const T0 = "2026-12-24T00:00:00.000Z";
const EXPIRES = "2026-12-24T01:00:00.000Z";
const LATER = "2026-12-24T03:00:00.000Z";

function newKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
    privateKey,
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
  };
}

function approval(key, fields) {
  return signHoldApproval({
    issuedAt: T0,
    expiresAt: LATER,
    ...fields,
    privateKey: key.privateKey,
  });
}

function makeHold(lifecycle, key, overrides = {}) {
  const created = lifecycle.createHold({
    jobId: "job-temporal",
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

test("temporal: valid release records signer/receipt/evaluation/witness/persistence evidence and verifies externally after restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "cg-temporal-"));
  const storePath = join(dir, "holds.json");
  try {
    const key = newKey();
    let clock = T0;
    const lifecycle = createHoldLifecycle({ storePath, now: () => clock });
    const holdId = makeHold(lifecycle, key);
    clock = "2026-12-24T00:30:00.000Z";
    const authority = approval(key, { action: "RELEASE", holdId, actorId: "owner-1", reason: "reviewed" });
    const released = lifecycle.releaseHold({
      holdId,
      authority,
      reason: "reviewed",
      receivedAt: "2026-12-24T00:29:00.000Z",
      timeWitness: GOOD_WITNESS,
      expectedStateVersion: 1,
    });
    assert.equal(released.ok, true, JSON.stringify(released));
    assert.equal(released.state, "RELEASED");
    assert.equal(released.decision, "ALLOW");
    assert.equal(released.stateVersion, 2);
    assert.equal(released.graceApplied, false);
    const record = released.decisionRecord;
    assert.equal(record.version, TEMPORAL_EVIDENCE_VERSION);
    assert.equal(record.previousStateVersion, 1);
    assert.equal(record.stateVersion, 2);
    assert.equal(record.time.signerClaimedIssuedAt, T0);
    assert.equal(record.time.locallyObservedReceiptAt.value, "2026-12-24T00:29:00.000Z");
    assert.equal(record.time.locallyObservedReceiptAt.source, "CALLER_OBSERVED_RECEIPT");
    assert.equal(record.time.authorizationEvaluationTime.value, "2026-12-24T00:30:00.000Z");
    assert.equal(record.time.authorizationEvaluationTime.source, "INJECTED_CLOCK");
    assert.equal(record.time.independentTimeWitness.source, "tsa.example");
    assert.equal(record.time.independentTimeWitness.relationship, "INDEPENDENT_OF_LOCAL_CLOCK");
    assert.match(record.recordDigest, /^sha256:[0-9a-f]{64}$/);

    const trustedPublicKeys = { [holdKeyId(key.publicKeyPem)]: key.publicKeyPem };
    assert.equal(lifecycle.verifyHoldEvidence(holdId, { trustedPublicKeys }).ok, true);
    const standalone = verifyTemporalDecisionRecord({ record, trustedPublicKeys });
    assert.equal(standalone.ok, true, JSON.stringify(standalone));

    // Persisted state and record survive restart at a later clock without rewriting history.
    const restarted = createHoldLifecycle({ storePath, now: () => "2026-12-25T00:00:00.000Z" });
    const status = restarted.status(holdId);
    assert.equal(status.state, "RELEASED");
    assert.equal(status.decision, "ALLOW");
    assert.equal(status.stateVersion, 2);
    assert.equal(restarted.verifyHoldEvidence(holdId, { trustedPublicKeys }).ok, true);
    assert.equal(restarted.getDecisionRecord(holdId).record.recordDigest, record.recordDigest);
    const replay = restarted.releaseHold({ holdId, authority, reason: "reviewed" });
    assert.equal(replay.ok, false);
    assert.equal(replay.code, "HOLD_ALREADY_CLOSED");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("temporal: invalid clock values and clock exceptions fail closed and never release HOLD", () => {
  const badValues = [null, undefined, NaN, "", "not-a-date", new Date("invalid"), {}, true];
  for (const bad of badValues) {
    const key = newKey();
    let clock = T0;
    const lifecycle = createHoldLifecycle({ now: () => clock });
    const holdId = makeHold(lifecycle, key);
    const authority = approval(key, { action: "RELEASE", holdId, actorId: "owner-1", reason: "reviewed" });
    clock = bad;
    const denied = lifecycle.releaseHold({ holdId, authority, reason: "reviewed" });
    assert.equal(denied.ok, false, `clock=${String(bad)}`);
    assert.equal(denied.code, "CLOCK_INVALID", `clock=${String(bad)}`);
    assert.equal(denied.failClosed, true);
    const hold = lifecycle.getHold(holdId);
    assert.equal(hold.state, "ACTIVE");
    assert.equal(hold.stateVersion, 1);
    assert.equal(hold.lastDecisionRecord, null);
  }

  const key = newKey();
  let clock = T0;
  let fail = false;
  const lifecycle = createHoldLifecycle({ now: () => { if (fail) throw new Error("clock offline"); return clock; } });
  const holdId = makeHold(lifecycle, key);
  const authority = approval(key, { action: "RELEASE", holdId, actorId: "owner-1", reason: "reviewed" });
  fail = true;
  const thrown = lifecycle.releaseHold({ holdId, authority, reason: "reviewed" });
  assert.equal(thrown.ok, false);
  assert.equal(thrown.code, "CLOCK_UNAVAILABLE");
  assert.equal(lifecycle.getHold(holdId).state, "ACTIVE");
  assert.equal(lifecycle.getHold(holdId).stateVersion, 1);
});

test("temporal: clock rollback and forward jump fail closed", () => {
  const key = newKey();
  let clock = T0;
  const lifecycle = createHoldLifecycle({ now: () => clock });
  const holdId = makeHold(lifecycle, key);
  clock = "2026-12-24T00:30:00.000Z";
  assert.equal(lifecycle.status(holdId).ok, true);
  clock = "2026-12-24T00:10:00.000Z";
  const authority = approval(key, { action: "RELEASE", holdId, actorId: "owner-1", reason: "reviewed" });
  const rolledBack = lifecycle.releaseHold({ holdId, authority, reason: "reviewed" });
  assert.equal(rolledBack.ok, false);
  assert.equal(rolledBack.code, "CLOCK_ROLLBACK");
  assert.equal(lifecycle.getHold(holdId).state, "ACTIVE");

  const key2 = newKey();
  let clock2 = T0;
  const jumps = createHoldLifecycle({ now: () => clock2, temporalPolicy: { maxForwardJumpMs: 60_000 } });
  const hold2 = makeHold(jumps, key2);
  clock2 = "2026-12-24T00:05:00.000Z";
  const authority2 = approval(key2, { action: "RELEASE", holdId: hold2, actorId: "owner-1", reason: "reviewed" });
  const jumped = jumps.releaseHold({ holdId: hold2, authority: authority2, reason: "reviewed" });
  assert.equal(jumped.ok, false);
  assert.equal(jumped.code, "CLOCK_FORWARD_JUMP");
  assert.equal(jumps.getHold(hold2).state, "ACTIVE");
});

test("temporal: expiry boundaries, late receipt, and explicit-tested grace policy", () => {
  const key = newKey();
  const run = (clockAt, setup = {}) => {
    let clock = T0;
    const lifecycle = createHoldLifecycle({
      now: () => clock,
      ...(setup.temporalPolicy ? { temporalPolicy: setup.temporalPolicy } : {}),
    });
    const holdId = makeHold(lifecycle, key, setup.holdOverrides || {});
    clock = clockAt;
    const authority = approval(key, {
      action: "RELEASE",
      holdId,
      actorId: "owner-1",
      reason: "reviewed",
      ...(setup.approvalOverrides || {}),
    });
    const result = lifecycle.releaseHold({
      holdId,
      authority,
      reason: "reviewed",
      receivedAt: setup.receivedAt ?? null,
      timeWitness: setup.timeWitness ?? null,
    });
    return { result, lifecycle, holdId };
  };

  // Valid one second before the hold boundary.
  const before = run("2026-12-24T00:59:59.000Z");
  assert.equal(before.result.ok, true);

  // At the hold expiry boundary: no release without an explicit policy.
  const atExpiry = run(EXPIRES);
  assert.equal(atExpiry.result.ok, false);
  assert.equal(atExpiry.result.code, "HOLD_EXPIRED");
  assert.equal(atExpiry.lifecycle.getHold(atExpiry.holdId).state, "ACTIVE");

  // Approval expires exactly at evaluation time: rejected.
  const approvalExpired = run("2026-12-24T00:30:00.000Z", { approvalOverrides: { expiresAt: "2026-12-24T00:30:00.000Z" } });
  assert.equal(approvalExpired.result.ok, false);
  assert.equal(approvalExpired.result.code, "APPROVAL_EXPIRED");

  // Signed before expiry, received and evaluated after expiry: no automatic validity.
  const late = run("2026-12-24T01:05:00.000Z", {
    approvalOverrides: { issuedAt: "2026-12-24T00:30:00.000Z" },
    receivedAt: "2026-12-24T01:02:00.000Z",
  });
  assert.equal(late.result.ok, false);
  assert.equal(late.result.code, "HOLD_EXPIRED");
  assert.equal(late.lifecycle.getHold(late.holdId).state, "ACTIVE");

  // Explicit, tested grace policy: allowed only inside the grace window and only for pre-expiry signatures.
  const grace = { releaseGracePeriodMs: 10 * 60 * 1000 };
  const inGrace = run("2026-12-24T01:05:00.000Z", {
    temporalPolicy: grace,
    approvalOverrides: { issuedAt: "2026-12-24T00:30:00.000Z" },
    receivedAt: "2026-12-24T01:02:00.000Z",
  });
  assert.equal(inGrace.result.ok, true, JSON.stringify(inGrace.result));
  assert.equal(inGrace.result.graceApplied, true);
  assert.equal(inGrace.result.decisionRecord.policy.graceApplied, true);
  assert.equal(inGrace.result.decisionRecord.policy.releaseGracePeriodMs, 600000);

  const outGrace = run("2026-12-24T01:11:00.000Z", {
    temporalPolicy: grace,
    approvalOverrides: { issuedAt: "2026-12-24T00:30:00.000Z" },
    receivedAt: "2026-12-24T01:02:00.000Z",
  });
  assert.equal(outGrace.result.ok, false);
  assert.equal(outGrace.result.code, "HOLD_EXPIRED");

  const signedAfterExpiry = run("2026-12-24T01:05:00.000Z", {
    temporalPolicy: grace,
    approvalOverrides: { issuedAt: "2026-12-24T01:01:00.000Z" },
  });
  assert.equal(signedAfterExpiry.result.ok, false);
  assert.equal(signedAfterExpiry.result.code, "APPROVAL_ISSUED_AFTER_HOLD_EXPIRY");
});

test("temporal: independent time witness required/valid/conflicting/invalid", () => {
  const key = newKey();
  const run = (temporalPolicy, timeWitness, clockSource = null) => {
    let clock = T0;
    const lifecycle = createHoldLifecycle({ now: () => clock, temporalPolicy });
    const holdId = makeHold(lifecycle, key);
    clock = "2026-12-24T00:30:00.000Z";
    const authority = approval(key, { action: "RELEASE", holdId, actorId: "owner-1", reason: "reviewed" });
    return lifecycle.releaseHold({ holdId, authority, reason: "reviewed", timeWitness, clockSource });
  };
  const missing = run({ requireTimeWitness: true }, null);
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "TIME_WITNESS_REQUIRED");

  const sameSource = run({ clockSource: "LOCAL_A", requireTimeWitness: true }, { ...GOOD_WITNESS, source: "local_a" });
  assert.equal(sameSource.ok, false);
  assert.equal(sameSource.code, "TIME_WITNESS_INVALID");

  const badProof = run({ requireTimeWitness: true }, { ...GOOD_WITNESS, proofDigest: "not-a-digest" });
  assert.equal(badProof.ok, false);
  assert.equal(badProof.code, "TIME_WITNESS_INVALID");

  const conflict = run({ requireTimeWitness: true, witnessToleranceMs: 60_000 }, { ...GOOD_WITNESS, observedAt: "2026-12-24T00:40:00.000Z" });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, "TIME_WITNESS_CONFLICT");

  const absentOptional = run({ requireTimeWitness: false }, null);
  assert.equal(absentOptional.ok, true);
  assert.equal(absentOptional.temporalEvidence.independentTimeWitness, null);

  const valid = run({ requireTimeWitness: true }, GOOD_WITNESS);
  assert.equal(valid.ok, true, JSON.stringify(valid));
  assert.equal(valid.temporalEvidence.independentTimeWitness.source, "tsa.example");
});

test("temporal: contradictory receipt reading and invalid receipt fail closed", () => {
  const key = newKey();
  let clock = T0;
  const lifecycle = createHoldLifecycle({ now: () => clock });
  const holdId = makeHold(lifecycle, key);
  clock = "2026-12-24T00:30:00.000Z";
  const authority = approval(key, { action: "RELEASE", holdId, actorId: "owner-1", reason: "reviewed" });

  const futureReceipt = lifecycle.releaseHold({ holdId, authority, reason: "reviewed", receivedAt: "2026-12-24T00:31:00.000Z" });
  assert.equal(futureReceipt.ok, false);
  assert.equal(futureReceipt.code, "CLOCK_CONTRADICTION");
  assert.equal(lifecycle.getHold(holdId).state, "ACTIVE");

  const badReceipt = lifecycle.releaseHold({ holdId, authority, reason: "reviewed", receivedAt: "bad-date" });
  assert.equal(badReceipt.ok, false);
  assert.equal(badReceipt.code, "RECEIPT_TIME_INVALID");
  assert.equal(lifecycle.getHold(holdId).state, "ACTIVE");
});

test("temporal: persistence failure rejects release and restores state/version without an ALLOW", () => {
  const dir = mkdtempSync(join(tmpdir(), "cg-persist-fail-"));
  const storePath = join(dir, "holds.json");
  try {
    const key = newKey();
    let clock = T0;
    const lifecycle = createHoldLifecycle({ storePath, now: () => clock });
    const holdId = makeHold(lifecycle, key);
    const before = lifecycle.getHold(holdId);
    const authority = approval(key, { action: "RELEASE", holdId, actorId: "owner-1", reason: "reviewed" });
    // Make the atomic replace fail: storePath becomes a directory.
    rmSync(storePath, { force: true });
    mkdirSync(storePath);
    clock = "2026-12-24T00:30:00.000Z";
    const result = lifecycle.releaseHold({ holdId, authority, reason: "reviewed" });
    assert.equal(result.ok, false);
    assert.equal(result.code, "HOLD_STORE_WRITE_FAILED");
    const after = lifecycle.getHold(holdId);
    assert.equal(after.state, "ACTIVE");
    assert.equal(after.decision, "HOLD");
    assert.equal(after.stateVersion, 1);
    assert.equal(after.lastDecisionRecord, null);
    assert.equal(after.decisionRecords.length, 0);
    assert.equal(after.ownerResponse, null);
    assert.equal(before.stateVersion, 1);
    assert.equal(after.closedBy, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("temporal: state version conflict across instances and expectedStateVersion mismatch fail closed", () => {
  const dir = mkdtempSync(join(tmpdir(), "cg-version-conflict-"));
  const storePath = join(dir, "holds.json");
  try {
    const key = newKey();
    let clock1 = T0;
    const lc1 = createHoldLifecycle({ storePath, now: () => clock1 });
    const holdId = makeHold(lc1, key);
    let clock2 = T0;
    const lc2 = createHoldLifecycle({ storePath, now: () => clock2 });
    assert.equal(lc2.getHold(holdId).stateVersion, 1);

    const authority = approval(key, { action: "RELEASE", holdId, actorId: "owner-1", reason: "reviewed" });
    // lc1 releases first.
    clock1 = "2026-12-24T00:30:00.000Z";
    const first = lc1.releaseHold({ holdId, authority, reason: "reviewed" });
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(first.stateVersion, 2);

    // lc2 still holds stale version 1 and must be rejected, not overwrite the decision.
    clock2 = "2026-12-24T00:40:00.000Z";
    const stale = lc2.releaseHold({ holdId, authority, reason: "reviewed" });
    assert.equal(stale.ok, false);
    assert.equal(stale.code, "STATE_VERSION_CONFLICT");
    assert.equal(lc2.getHold(holdId).state, "ACTIVE");
    assert.equal(lc2.getHold(holdId).stateVersion, 1);

    const reloaded = createHoldLifecycle({ storePath, now: () => "2026-12-24T00:50:00.000Z" });
    assert.equal(reloaded.getHold(holdId).state, "RELEASED");
    assert.equal(reloaded.getHold(holdId).stateVersion, 2);

    // Explicit optimistic concurrency guard on a single instance.
    let clock3 = T0;
    const lc3 = createHoldLifecycle({ now: () => clock3 });
    const hold2 = makeHold(lc3, key, { jobId: "job-version-2" });
    clock3 = "2026-12-24T00:30:00.000Z";
    const authority2 = approval(key, { action: "RELEASE", holdId: hold2, actorId: "owner-1", reason: "reviewed" });
    const wrongVersion = lc3.releaseHold({ holdId: hold2, authority: authority2, reason: "reviewed", expectedStateVersion: 99 });
    assert.equal(wrongVersion.ok, false);
    assert.equal(wrongVersion.code, "STATE_VERSION_CONFLICT");
    assert.equal(lc3.getHold(hold2).state, "ACTIVE");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("temporal: restart does not revive expired approvals or change a previous decision, and tampered store fails closed", () => {
  const dir = mkdtempSync(join(tmpdir(), "cg-restart-"));
  const storePath = join(dir, "holds.json");
  try {
    const key = newKey();
    let clock = T0;
    const lc1 = createHoldLifecycle({ storePath, now: () => clock });
    const holdId = makeHold(lc1, key);
    clock = "2026-12-24T00:30:00.000Z";
    const authority = approval(key, { action: "RELEASE", holdId, actorId: "owner-1", reason: "reviewed" });
    const released = lc1.releaseHold({ holdId, authority, reason: "reviewed" });
    assert.equal(released.ok, true);

    // Restart much later: the prior decision is unchanged, and a replay is refused.
    const lc2 = createHoldLifecycle({ storePath, now: () => "2026-12-25T00:00:00.000Z" });
    const st = lc2.status(holdId);
    assert.equal(st.state, "RELEASED");
    assert.equal(st.decision, "ALLOW");
    const trustedPublicKeys = { [holdKeyId(key.publicKeyPem)]: key.publicKeyPem };
    assert.equal(lc2.verifyHoldEvidence(holdId, { trustedPublicKeys }).ok, true);

    // A separate unreleased hold restarts after expiry: a pre-expiry approval cannot release it.
    const lc3 = createHoldLifecycle({ storePath, now: () => T0 });
    const hold2 = makeHold(lc3, key, { jobId: "job-restart-expired" });
    const preExpiry = approval(key, { action: "RELEASE", holdId: hold2, actorId: "owner-1", reason: "reviewed", issuedAt: "2026-12-24T00:30:00.000Z" });
    const restarted = createHoldLifecycle({ storePath, now: () => "2026-12-24T01:05:00.000Z" });
    const statusAfter = restarted.status(hold2);
    assert.equal(statusAfter.state, "EXPIRED");
    assert.equal(statusAfter.decision, "HOLD");
    const refused = restarted.releaseHold({ holdId: hold2, authority: preExpiry, reason: "reviewed" });
    assert.equal(refused.ok, false);
    assert.equal(refused.code, "HOLD_EXPIRED");
    assert.equal(restarted.getHold(hold2).state, "ACTIVE");

    // Tampering with the persisted record breaks the integrity check on load.
    const raw = JSON.parse(readFileSync(storePath, "utf8"));
    raw.holds[holdId].decisionRecords[0].time.authorizationEvaluationTime.value = "2026-12-24T00:29:00.000Z";
    writeFileSync(storePath, JSON.stringify(raw, null, 2) + "\n", "utf8");
    assert.throws(() => createHoldLifecycle({ storePath }), /HOLD_STORE_INTEGRITY_FAILED/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("temporal: HOLD states and status/escalation invalid clocks fail closed", () => {
  const key = newKey();
  let clock = T0;
  const lifecycle = createHoldLifecycle({ now: () => clock });
  const activeId = makeHold(lifecycle, key, { jobId: "job-state-active" });
  assert.equal(lifecycle.status(activeId).state, "ACTIVE");
  assert.equal(lifecycle.status(activeId, EXPIRES).state, "EXPIRED");
  assert.equal(lifecycle.status(activeId, EXPIRES).decision, "HOLD");

  const invalidStatus = lifecycle.status(activeId, "not-a-date");
  assert.equal(invalidStatus.ok, false);
  assert.equal(invalidStatus.code, "CLOCK_INVALID");
  assert.equal(invalidStatus.state, "UNKNOWN");
  assert.equal(invalidStatus.failClosed, true);
  const invalidEscalation = lifecycle.escalateExpired("also-bad");
  assert.equal(invalidEscalation.ok, false);
  assert.equal(invalidEscalation.code, "CLOCK_INVALID");
  assert.equal(invalidEscalation.escalated, 0);

  clock = EXPIRES;
  assert.equal(lifecycle.status(activeId).state, "EXPIRED");
  const esc = lifecycle.escalateExpired();
  assert.equal(esc.ok, true);
  assert.equal(esc.escalated, 1);
  assert.equal(lifecycle.status(activeId).state, "ESCALATED");
  assert.equal(lifecycle.getHold(activeId).stateVersion, 2);

  const authority = approval(key, { action: "RELEASE", holdId: activeId, actorId: "owner-1", reason: "reviewed" });
  const blocked = lifecycle.releaseHold({ holdId: activeId, authority, reason: "reviewed" });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "HOLD_EXPIRED");
  assert.equal(lifecycle.status(activeId).state, "ESCALATED");

  const closedId = makeHold(lifecycle, key, { jobId: "job-state-closed" });
  const closeAuth = signHoldApproval({
    action: "REFUND", holdId: closedId, actorId: "owner-1", disposition: "REFUNDED", reason: "refund",
    issuedAt: T0, expiresAt: LATER, privateKey: key.privateKey,
  });
  const closed = lifecycle.closeHold({ holdId: closedId, authority: closeAuth, disposition: "REFUNDED", reason: "refund" });
  assert.equal(closed.ok, true);
  assert.equal(closed.state, "REFUNDED");
  assert.equal(closed.decision, "DENY");
  const closedRelease = lifecycle.releaseHold({ holdId: closedId, authority, reason: "reviewed" });
  assert.equal(closedRelease.ok, false);
  assert.equal(closedRelease.code, "HOLD_ALREADY_CLOSED");

  const status = lifecycle.prototypeStatus();
  assert.equal(status.temporalAssurance, "IMPLEMENTED_REFERENCE_CG_TEMPORAL_1");
  assert.equal(status.externalTimeAuthority, "NOT_CONNECTED_REFERENCE_ONLY");
});

test("temporal: external verification rejects tampering, untrusted keys, and policy rewriting", () => {
  const key = newKey();
  const other = newKey();
  let clock = T0;
  const lifecycle = createHoldLifecycle({ now: () => clock });
  const holdId = makeHold(lifecycle, key);
  clock = "2026-12-24T00:30:00.000Z";
  const authority = approval(key, { action: "RELEASE", holdId, actorId: "owner-1", reason: "reviewed" });
  const released = lifecycle.releaseHold({ holdId, authority, reason: "reviewed", timeWitness: GOOD_WITNESS });
  assert.equal(released.ok, true);
  const record = released.decisionRecord;
  const trustedPublicKeys = { [holdKeyId(key.publicKeyPem)]: key.publicKeyPem };
  assert.equal(verifyTemporalDecisionRecord({ record, trustedPublicKeys }).ok, true);

  assert.equal(verifyTemporalDecisionRecord({ record, trustedPublicKeys: {} }).code, "UNTRUSTED_SIGNER_KEY");
  assert.equal(verifyTemporalDecisionRecord({
    record,
    trustedPublicKeys: { [record.signer.keyId]: other.publicKeyPem },
  }).code, "INVALID_APPROVAL_SIGNATURE");

  const tampered = JSON.parse(JSON.stringify(record));
  tampered.time.authorizationEvaluationTime.value = "2026-12-24T00:29:00.000Z";
  assert.equal(verifyTemporalDecisionRecord({ record: tampered, trustedPublicKeys }).code, "DECISION_RECORD_TAMPERED");

  // Re-seal the digest after rewriting policy/time: temporal invariants must still reject it.
  const rewritten = JSON.parse(JSON.stringify(record));
  rewritten.time.authorizationEvaluationTime.value = EXPIRES;
  rewritten.time.locallyObservedReceiptAt.value = EXPIRES;
  const resealed = finalizeDecisionRecord((({ recordDigest, ...rest }) => rest)(rewritten));
  assert.equal(verifyTemporalDecisionRecord({ record: resealed, trustedPublicKeys }).code, "HOLD_EXPIRED");

  // State record mismatch is detected by the lifecycle verifier.
  const hold = lifecycle.getHold(holdId);
  hold.state = "ACTIVE";
  assert.equal(lifecycle.verifyHoldEvidence(holdId, { trustedPublicKeys }).code, "STATE_RECORD_MISMATCH");
});

test("temporal policy authority: invalid/exceptional decision time fails closed with no release", () => {
  const owner = newKey();
  const action = { type: "PAYOUT", amount: "10.00", currency: "USD", to: "merchant-1" };
  const snap = createPolicySnapshot({
    holdId: "hold-temporal-policy",
    action,
    createdAt: T0,
    policy: {
      quorum: { type: "ROLE_THRESHOLD", required: [{ role: "OWNER", count: 1 }] },
      disagreementRule: "HOLD_ON_CONFLICT",
      allowRoles: ["OWNER", "BACKUP"],
    },
  });
  const keyRegistry = { "OWNER:owner-1:k-owner": { publicKeyPem: owner.publicKeyPem, status: "ACTIVE" } };
  const release = signHoldDecision({
    holdId: snap.holdId, actionHash: snap.actionHash, policySnapshotDigest: snap.snapshotDigest,
    actorId: "owner-1", role: "OWNER", keyId: "k-owner", privateKeyPem: owner.privateKeyPem,
    decision: "RELEASE", reason: "ok", issuedAt: T0, expiresAt: LATER,
  });
  for (const badNow of [null, undefined, NaN, "", "bad-date", new Date("invalid"), () => { throw new Error("clock down"); }]) {
    const out = evaluateHoldDecisions({ policySnapshot: snap, decisions: [release], now: badNow, keyRegistry });
    assert.equal(out.ok, false, `now=${String(badNow)}`);
    assert.equal(out.code, "INVALID_NOW");
    assert.equal(out.releaseAuthorized, false);
    assert.equal(out.state, "HOLD");
  }
});

test("temporal policy authority: time witness validation and evaluation-time evidence on release", () => {
  const owner = newKey();
  const snap = createPolicySnapshot({
    holdId: "hold-temporal-witness",
    action: { type: "PAYOUT", amount: "11.00" },
    createdAt: T0,
    policy: {
      quorum: { type: "ROLE_THRESHOLD", required: [{ role: "OWNER", count: 1 }] },
      disagreementRule: "HOLD_ON_CONFLICT",
      allowRoles: ["OWNER"],
    },
  });
  const keyRegistry = { "OWNER:owner-1:k-owner": { publicKeyPem: owner.publicKeyPem, status: "ACTIVE" } };
  const release = signHoldDecision({
    holdId: snap.holdId, actionHash: snap.actionHash, policySnapshotDigest: snap.snapshotDigest,
    actorId: "owner-1", role: "OWNER", keyId: "k-owner", privateKeyPem: owner.privateKeyPem,
    decision: "RELEASE", reason: "ok", issuedAt: T0, expiresAt: LATER,
  });
  const evalAt = "2026-12-24T00:30:00.000Z";
  const missing = evaluateHoldDecisions({ policySnapshot: snap, decisions: [release], now: evalAt, keyRegistry, requireTimeWitness: true });
  assert.equal(missing.code, "TIME_WITNESS_REQUIRED");
  assert.equal(missing.releaseAuthorized, false);
  const bad = evaluateHoldDecisions({
    policySnapshot: snap, decisions: [release], now: evalAt, keyRegistry,
    timeWitness: { ...GOOD_WITNESS, source: "CALLER_SUPPLIED_TRUSTED_NOW", observedAt: evalAt },
  });
  assert.equal(bad.code, "TIME_WITNESS_INVALID");
  assert.equal(bad.releaseAuthorized, false);
  const conflict = evaluateHoldDecisions({
    policySnapshot: snap, decisions: [release], now: evalAt, keyRegistry,
    timeWitness: { ...GOOD_WITNESS, observedAt: "2026-12-24T00:45:00.000Z" },
    witnessToleranceMs: 60_000,
  });
  assert.equal(conflict.code, "TIME_WITNESS_CONFLICT");
  assert.equal(conflict.releaseAuthorized, false);

  const ok = evaluateHoldDecisions({
    policySnapshot: snap, decisions: [release], now: () => evalAt, keyRegistry,
    timeWitness: { ...GOOD_WITNESS, observedAt: evalAt }, requireTimeWitness: true,
  });
  assert.equal(ok.state, "RELEASE_AUTHORIZED");
  assert.equal(ok.releaseAuthorized, true);
  assert.equal(ok.evaluatedAt, evalAt);
  assert.equal(ok.timeEvidence.authorizationEvaluationTime.value, evalAt);
  assert.equal(ok.timeEvidence.independentTimeWitness.source, "tsa.example");
});

test("temporal policy authority: quorum, duplicate, expired decisions, restart determinism and policy expiry", () => {
  const owner = newKey();
  const backup = newKey();
  const snap = createPolicySnapshot({
    holdId: "hold-quorum-temporal",
    action: { type: "PAYOUT", amount: "12.00" },
    createdAt: T0,
    policy: {
      quorum: { type: "ROLE_THRESHOLD", required: [{ role: "OWNER", count: 1 }, { role: "BACKUP", count: 1 }] },
      disagreementRule: "HOLD_ON_CONFLICT",
      allowRoles: ["OWNER", "BACKUP"],
      expiresAt: "2026-12-24T06:00:00.000Z",
    },
  });
  const keyRegistry = {
    "OWNER:owner-1:k-owner": { publicKeyPem: owner.publicKeyPem, status: "ACTIVE" },
    "BACKUP:backup-1:k-backup": { publicKeyPem: backup.publicKeyPem, status: "ACTIVE" },
  };
  const vote = (role, actorId, keyId, key, overrides = {}) => signHoldDecision({
    holdId: snap.holdId, actionHash: snap.actionHash, policySnapshotDigest: snap.snapshotDigest,
    actorId, role, keyId, privateKeyPem: key.privateKeyPem,
    decision: "RELEASE", reason: "ok", issuedAt: T0, expiresAt: LATER, ...overrides,
  });
  const ownerRelease = vote("OWNER", "owner-1", "k-owner", owner);
  const backupRelease = vote("BACKUP", "backup-1", "k-backup", backup);
  const evalAt = "2026-12-24T00:30:00.000Z";

  // Insufficient quorum: one seat missing.
  const insufficient = evaluateHoldDecisions({ policySnapshot: snap, decisions: [ownerRelease], now: evalAt, keyRegistry });
  assert.equal(insufficient.state, "HOLD");
  assert.equal(insufficient.code, "QUORUM_NOT_MET");
  assert.equal(insufficient.releaseAuthorized, false);

  // Duplicate/replayed decision from one actor cannot fill a second seat.
  const duplicate = evaluateHoldDecisions({ policySnapshot: snap, decisions: [ownerRelease, ownerRelease], now: evalAt, keyRegistry });
  assert.equal(duplicate.state, "HOLD");
  assert.equal(duplicate.code, "QUORUM_NOT_MET");
  const duplicateBackup = evaluateHoldDecisions({ policySnapshot: snap, decisions: [backupRelease, backupRelease], now: evalAt, keyRegistry });
  assert.equal(duplicateBackup.state, "HOLD");

  // Expired approval is rejected even inside the policy window.
  const expiredApproval = vote("OWNER", "owner-1", "k-owner", owner, { issuedAt: "2026-12-23T23:00:00.000Z", expiresAt: evalAt });
  const expiredOut = evaluateHoldDecisions({ policySnapshot: snap, decisions: [expiredApproval, backupRelease], now: evalAt, keyRegistry });
  assert.equal(expiredOut.state, "HOLD");
  assert.equal(expiredOut.releaseAuthorized, false);
  assert.ok(expiredOut.rejected.some((r) => r.code === "APPROVAL_EXPIRED"));

  // Quorum met: release authorized and deterministic across a "restart" (fresh evaluation).
  const first = evaluateHoldDecisions({ policySnapshot: snap, decisions: [ownerRelease, backupRelease], now: evalAt, keyRegistry });
  assert.equal(first.state, "RELEASE_AUTHORIZED");
  const second = evaluateHoldDecisions({ policySnapshot: JSON.parse(JSON.stringify(snap)), decisions: JSON.parse(JSON.stringify([ownerRelease, backupRelease])), now: evalAt, keyRegistry });
  assert.deepEqual(second, first);

  // After policy expiry the same valid decisions cannot flip to ALLOW.
  const late = evaluateHoldDecisions({ policySnapshot: snap, decisions: [ownerRelease, backupRelease], now: "2026-12-24T06:00:00.000Z", keyRegistry });
  assert.equal(late.state, "EXPIRED");
  assert.equal(late.code, "POLICY_EXPIRED");
  assert.equal(late.releaseAuthorized, false);
  assert.equal(late.neverAllowed, true);
});

test("temporal: agent-gate release integration passes temporal inputs and fails closed on invalid time", () => {
  const owner = newKey();
  let clock = T0;
  const lifecycle = createHoldLifecycle({ now: () => clock });
  const holdId = makeHold(lifecycle, owner);
  const authority = approval(owner, { action: "RELEASE", holdId, actorId: "owner-1", reason: "reviewed" });
  clock = "not-a-date";
  const denied = resolveHoldIntegration({ holdLifecycle: lifecycle, action: "RELEASE", holdId, actorId: "owner-1", reason: "reviewed", authority });
  assert.equal(denied.ok, false);
  assert.equal(denied.lifecycle.code, "CLOCK_INVALID");
  assert.equal(lifecycle.getHold(holdId).state, "ACTIVE");

  clock = "2026-12-24T00:30:00.000Z";
  const allowed = resolveHoldIntegration({
    holdLifecycle: lifecycle,
    action: "RELEASE",
    holdId,
    actorId: "owner-1",
    reason: "reviewed",
    authority,
    receivedAt: "2026-12-24T00:29:00.000Z",
    timeWitness: GOOD_WITNESS,
  });
  assert.equal(allowed.ok, true, JSON.stringify(allowed));
  assert.equal(allowed.lifecycle.decisionRecord.stateVersion, 2);
  assert.equal(allowed.lifecycle.decisionRecord.time.independentTimeWitness.source, "tsa.example");
  assert.equal(allowed.queue, null);
});
