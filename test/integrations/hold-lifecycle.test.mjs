import test from "node:test";
import assert from "node:assert/strict";

import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  HOLD_LIFECYCLE_VERSION,
  createHoldLifecycle,
  holdApprovalDigest,
  selfCheck,
  signHoldApproval,
  status,
} from "../../packages/hold-lifecycle/index.mjs";
import {
  AGENT_GATE_VERSION,
  AGENT_POLICY_VERSION,
  VERDICT,
  evaluate,
  HOLD_FIELDS,
  holdLifecycleStatus,
} from "../../packages/agent-gate/index.mjs";

const APPROVAL_NOW = "2026-12-24T00:00:00.000Z";
const APPROVAL_EXPIRES = "2026-12-24T01:00:00.000Z";

function newKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { publicKeyPem: publicKey.export({ type: "spki", format: "pem" }), privateKey };
}

function approval(privateKey, fields) {
  return signHoldApproval({ issuedAt: APPROVAL_NOW, expiresAt: APPROVAL_EXPIRES, ...fields, privateKey });
}

test("hold lifecycle: self-check passes", () => {
  const lifecycle = createHoldLifecycle();
  const r = lifecycle.selfCheck();
  assert.equal(r.ok, true, JSON.stringify(r.cases.filter(([, p]) => !p)));
});

test("hold lifecycle: expired hold fails closed and escalates", () => {
  const lifecycle = createHoldLifecycle({ now: () => "2026-12-24T00:00:00.000Z" });
  const created = lifecycle.createHold({
    jobId: "job-x",
    amountCents: 50,
    ownerId: "owner-1",
    expiresAt: "2026-12-24T01:00:00.000Z",
    applicationId: "app-1",
  });
  assert.equal(created.ok, true);
  const expired = lifecycle.status(created.holdId, "2026-12-24T02:00:00.000Z");
  assert.equal(expired.state, "EXPIRED");
  assert.equal(expired.decision, "HOLD");
  assert.equal(expired.failClosed, true);
  const esc = lifecycle.escalateExpired("2026-12-24T02:00:00.000Z");
  assert.equal(esc.escalated, 1);
  assert.equal(esc.events[0].humanQueue, true);
  assert.equal(lifecycle.pendingEscalations().length, 1);
});

test("hold lifecycle: application cannot release its own hold", () => {
  const lifecycle = createHoldLifecycle({ now: () => "2026-12-24T00:00:00.000Z" });
  const created = lifecycle.createHold({
    jobId: "job-y",
    amountCents: 75,
    ownerId: "owner-2",
    expiresAt: "2026-12-24T01:00:00.000Z",
    applicationId: "app-2",
  });
  const denied = lifecycle.releaseHold({
    holdId: created.holdId,
    authority: { actorId: "app-2" },
    reason: "app tries to release",
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, "APPLICATION_CANNOT_RELEASE_OWN_HOLD");
});

test("hold lifecycle: signed owner approval can release after escalation", () => {
  const lifecycle = createHoldLifecycle({ now: () => "2026-12-24T00:00:00.000Z" });
  const owner = newKey();
  const created = lifecycle.createHold({
    jobId: "job-z",
    amountCents: 90,
    ownerId: "owner-3",
    ownerPublicKey: owner.publicKeyPem,
    expiresAt: "2026-12-24T01:00:00.000Z",
    applicationId: "app-3",
  });
  lifecycle.escalateExpired("2026-12-24T02:00:00.000Z");
  const authority = approval(owner.privateKey, {
    action: "RELEASE",
    holdId: created.holdId,
    actorId: "owner-3",
    reason: "owner approved after review",
  });
  const released = lifecycle.releaseHold({
    holdId: created.holdId,
    authority,
    reason: "owner approved after review",
  });
  assert.equal(released.ok, true);
  assert.equal(released.state, "RELEASED");
  assert.equal(released.decision, "ALLOW");
});

test("hold lifecycle: persists holds across instances", () => {
  const dir = mkdtempSync(join(tmpdir(), "cg-hold-"));
  const storePath = join(dir, "holds.json");
  const lc1 = createHoldLifecycle({ storePath, now: () => "2026-12-24T00:00:00.000Z" });
  const owner = newKey();
  const created = lc1.createHold({
    jobId: "job-persist",
    amountCents: 100,
    ownerId: "owner-1",
    ownerPublicKey: owner.publicKeyPem,
    expiresAt: "2026-12-24T01:00:00.000Z",
  });
  const lc2 = createHoldLifecycle({ storePath, now: () => "2026-12-24T00:00:00.000Z" });
  assert.ok(lc2.getHold(created.holdId));
  assert.equal(lc2.getHold(created.holdId).ownerPublicKey, owner.publicKeyPem);
  rmSync(dir, { recursive: true, force: true });
});

test("hold lifecycle: timer escalates expired holds", async () => {
  const lc = createHoldLifecycle({ now: () => new Date().toISOString() });
  const created = lc.createHold({
    jobId: "job-timer",
    amountCents: 100,
    ownerId: "owner-1",
    expiresAt: new Date(Date.now() - 1000).toISOString(),
  });
  lc.startTimer(20);
  await new Promise((resolve) => setTimeout(resolve, 100));
  lc.stopTimer();
  const s = lc.status(created.holdId, new Date().toISOString());
  assert.equal(s.state, "ESCALATED");
});

test("agent-gate: creates a hold when the gate holds", () => {
  const lc = createHoldLifecycle({ now: () => "2026-11-10T12:00:00.000Z" });
  const policy = {
    version: AGENT_POLICY_VERSION,
    network: "testnet",
    agents: ["agent-shopping-07"],
    assets: ["XLM"],
    recipients: ["GAIH3ULLFQ4DGSECF2AR555KZ4KNDGEKN4AFI4SU2M7B43MGK3QJZNSR"],
    perTxMax: "100",
    windowMax: "250",
    windowSpent: "0",
    windowId: "2026-11",
    requireMemo: true,
  };
  const intent = {
    agentId: "agent-shopping-07",
    source: "GDJ3CRNLNDZ4AVWGPUG7DBC5BIAGMIONOONZGB5FSYAY44ZHOIPRKY7U",
    destination: "GAIH3ULLFQ4DGSECF2AR555KZ4KNDGEKN4AFI4SU2M7B43MGK3QJZNSR",
    amount: "80",
    asset: "XLM",
    network: "testnet",
    memo: null,
    createdAt: "2026-11-10T11:59:00.000Z",
    expiresAt: "2026-11-10T12:05:00.000Z",
    nonce: 1,
  };
  const result = evaluate({
    intent,
    policy,
    now: "2026-11-10T12:00:00.000Z",
    holdLifecycle: lc,
    holdRequest: {
      jobId: "job-gate",
      amountCents: 8000,
      ownerId: "owner-1",
      expiresAt: "2026-11-10T12:05:00.000Z",
      applicationId: "agent-gate",
    },
  });
  assert.equal(result.verdict, VERDICT.HOLD);
  assert.ok(result.hold && result.hold.holdId);
  assert.ok(lc.getHold(result.hold.holdId));
});

test("hold lifecycle: signed approvals authenticate owner and backup; strangers and forged actor ids fail", () => {
  const lifecycle = createHoldLifecycle({ now: () => APPROVAL_NOW });
  const owner = newKey();
  const backup = newKey();
  const attacker = newKey();
  const created = lifecycle.createHold({
    jobId: "job-stranger",
    amountCents: 100,
    ownerId: "owner-1",
    backupOwnerId: "owner-2",
    ownerPublicKey: owner.publicKeyPem,
    backupOwnerPublicKey: backup.publicKeyPem,
    expiresAt: "2026-12-24T01:00:00.000Z",
    applicationId: "app-1",
  });
  const stranger = lifecycle.releaseHold({
    holdId: created.holdId,
    authority: approval(attacker.privateKey, {
      action: "RELEASE", holdId: created.holdId, actorId: "stranger", reason: "self-asserted authority",
    }),
    reason: "self-asserted authority",
  });
  assert.equal(stranger.ok, false);
  assert.equal(stranger.code, "UNAUTHORIZED_ACTOR");

  const legacy = lifecycle.releaseHold({
    holdId: created.holdId,
    authority: { actorId: "owner-1", documented: true },
    reason: "self-asserted authority",
  });
  assert.equal(legacy.ok, false);
  assert.equal(legacy.code, "UNDOCUMENTED_AUTHORITY");

  const forgedOwner = lifecycle.releaseHold({
    holdId: created.holdId,
    authority: approval(attacker.privateKey, {
      action: "RELEASE", holdId: created.holdId, actorId: "owner-1", reason: "self-asserted authority",
    }),
    reason: "self-asserted authority",
  });
  assert.equal(forgedOwner.ok, false);
  assert.equal(forgedOwner.code, "INVALID_APPROVAL_SIGNATURE");
  assert.equal(lifecycle.getHold(created.holdId).state, "ACTIVE");

  const backupAuthority = approval(backup.privateKey, {
    action: "RELEASE", holdId: created.holdId, actorId: "owner-2", reason: "backup owner approved",
  });
  const backupRelease = lifecycle.releaseHold({
    holdId: created.holdId,
    authority: backupAuthority,
    reason: "backup owner approved",
  });
  assert.equal(backupRelease.ok, true);
  assert.equal(backupRelease.state, "RELEASED");
  assert.equal(backupRelease.closedBy, "owner-2");
});

test("hold lifecycle: a released hold cannot be closed into a different disposition", () => {
  const lifecycle = createHoldLifecycle({ now: () => APPROVAL_NOW });
  const owner = newKey();
  const created = lifecycle.createHold({
    jobId: "job-close",
    amountCents: 100,
    ownerId: "owner-1",
    ownerPublicKey: owner.publicKeyPem,
    expiresAt: "2026-12-24T01:00:00.000Z",
  });
  const released = lifecycle.releaseHold({
    holdId: created.holdId,
    authority: approval(owner.privateKey, { action: "RELEASE", holdId: created.holdId, actorId: "owner-1", reason: "released by signed approval" }),
  });
  assert.equal(released.ok, true);
  const closed = lifecycle.closeHold({
    holdId: created.holdId,
    authority: approval(owner.privateKey, {
      action: "REFUND", holdId: created.holdId, actorId: "owner-1", disposition: "REFUNDED", reason: "refunded",
    }),
    disposition: "REFUNDED",
    reason: "refunded",
  });
  assert.equal(closed.ok, false);
  assert.equal(closed.code, "HOLD_ALREADY_CLOSED");
  assert.equal(lifecycle.getHold(created.holdId).state, "RELEASED");
});

test("hold lifecycle: creating the same hold twice fails closed instead of overwriting it", () => {
  const lifecycle = createHoldLifecycle({ now: () => "2026-12-24T00:00:00.000Z" });
  const request = {
    jobId: "job-dup",
    amountCents: 100,
    ownerId: "owner-1",
    expiresAt: "2026-12-24T01:00:00.000Z",
  };
  const owner = newKey();
  const first = lifecycle.createHold({ ...request, ownerPublicKey: owner.publicKeyPem });
  assert.equal(first.ok, true);
  const released = lifecycle.releaseHold({
    holdId: first.holdId,
    authority: approval(owner.privateKey, { action: "RELEASE", holdId: first.holdId, actorId: "owner-1", reason: "released by signed approval" }),
  });
  assert.equal(released.ok, true);
  const second = lifecycle.createHold({ ...request, ownerPublicKey: owner.publicKeyPem });
  assert.equal(second.ok, false);
  assert.equal(second.code, "HOLD_ID_COLLISION");
  assert.equal(lifecycle.getHold(first.holdId).state, "RELEASED");
});

test("hold lifecycle: version", () => {
  assert.equal(HOLD_LIFECYCLE_VERSION, "CG-HOLD/1");
});

test("hold lifecycle: prototype status is honest", () => {
  const s = status();
  assert.equal(s.runMode, "OFFLINE_PROTOTYPE");
  assert.equal(s.automaticExpiry, "IMPLEMENTED_IN_PROCESS");
  assert.equal(s.humanEscalation, "IMPLEMENTED_IN_PROCESS");
  assert.equal(s.authorityModel, "ED25519_SIGNED_APPROVAL_BOUND_TO_HOLD");
  assert.equal(s.authorityAssurance, "SIGNATURE_VERIFIED_AGAINST_HOLD_REGISTERED_KEY");
});

test("hold lifecycle: missing registered authority key fails closed", () => {
  const lifecycle = createHoldLifecycle({ now: () => APPROVAL_NOW });
  const owner = newKey();
  const created = lifecycle.createHold({
    jobId: "job-nokey",
    amountCents: 100,
    ownerId: "owner-1",
    expiresAt: "2026-12-24T01:00:00.000Z",
  });
  const signed = lifecycle.releaseHold({
    holdId: created.holdId,
    authority: approval(owner.privateKey, {
      action: "RELEASE", holdId: created.holdId, actorId: "owner-1", reason: "released by signed approval",
    }),
  });
  assert.equal(signed.ok, false);
  assert.equal(signed.code, "HOLD_AUTHORITY_UNCONFIGURED");
  assert.equal(lifecycle.getHold(created.holdId).state, "ACTIVE");
  assert.throws(() => lifecycle.createHold({
    jobId: "job-badkey",
    amountCents: 100,
    ownerId: "owner-1",
    ownerPublicKey: "not-a-public-key",
    expiresAt: "2026-12-24T01:00:00.000Z",
  }), /Ed25519 SPKI PEM/);
});

test("hold lifecycle: approval is bound to hold, action, disposition and validity window", () => {
  const lifecycle = createHoldLifecycle({ now: () => APPROVAL_NOW });
  const owner = newKey();
  const first = lifecycle.createHold({
    jobId: "job-a", amountCents: 100, ownerId: "owner-1",
    ownerPublicKey: owner.publicKeyPem, expiresAt: "2026-12-24T01:00:00.000Z",
  });
  const second = lifecycle.createHold({
    jobId: "job-b", amountCents: 100, ownerId: "owner-1",
    ownerPublicKey: owner.publicKeyPem, expiresAt: "2026-12-24T01:00:00.000Z",
  });
  assert.notEqual(
    holdApprovalDigest({ action: "RELEASE", holdId: first.holdId, actorId: "owner-1", reason: "r", issuedAt: APPROVAL_NOW, expiresAt: APPROVAL_EXPIRES }),
    holdApprovalDigest({ action: "RELEASE", holdId: second.holdId, actorId: "owner-1", reason: "r", issuedAt: APPROVAL_NOW, expiresAt: APPROVAL_EXPIRES })
  );

  const forFirst = approval(owner.privateKey, {
    action: "RELEASE", holdId: first.holdId, actorId: "owner-1", reason: "owner approved",
  });
  const wrongHold = lifecycle.releaseHold({ holdId: second.holdId, authority: forFirst, reason: "owner approved" });
  assert.equal(wrongHold.ok, false);
  assert.equal(wrongHold.code, "INVALID_APPROVAL_SIGNATURE");

  const wrongAction = lifecycle.closeHold({
    holdId: first.holdId,
    authority: forFirst,
    disposition: "REFUNDED",
    reason: "owner approved",
  });
  assert.equal(wrongAction.ok, false);
  assert.equal(wrongAction.code, "INVALID_APPROVAL_SIGNATURE");

  const wrongDisposition = lifecycle.closeHold({
    holdId: first.holdId,
    disposition: "REFUNDED",
    reason: "refund",
    authority: approval(owner.privateKey, {
      action: "REFUND", holdId: first.holdId, actorId: "owner-1", disposition: "CLOSED", reason: "refund",
    }),
  });
  assert.equal(wrongDisposition.ok, false);
  assert.equal(wrongDisposition.code, "INVALID_APPROVAL_SIGNATURE");

  const expired = lifecycle.releaseHold({
    holdId: first.holdId,
    reason: "owner approved",
    authority: signHoldApproval({
      action: "RELEASE", holdId: first.holdId, actorId: "owner-1", reason: "owner approved",
      issuedAt: "2026-12-23T20:00:00.000Z", expiresAt: APPROVAL_NOW, privateKey: owner.privateKey,
    }),
  });
  assert.equal(expired.ok, false);
  assert.equal(expired.code, "APPROVAL_EXPIRED");

  const future = lifecycle.releaseHold({
    holdId: first.holdId,
    authority: approval(owner.privateKey, {
      action: "RELEASE", holdId: first.holdId, actorId: "owner-1", reason: "released by signed approval",
    }),
  });
  assert.equal(future.ok, true);
  assert.equal(lifecycle.getHold(first.holdId).state, "RELEASED");
  assert.equal(lifecycle.getHold(second.holdId).state, "ACTIVE");
});

test("hold lifecycle: close/refund and escalation acknowledgement require signed approvals", () => {
  const lifecycle = createHoldLifecycle({ now: () => APPROVAL_NOW });
  const owner = newKey();
  const backup = newKey();
  const created = lifecycle.createHold({
    jobId: "job-refund", amountCents: 100, ownerId: "owner-1", backupOwnerId: "owner-2",
    ownerPublicKey: owner.publicKeyPem, backupOwnerPublicKey: backup.publicKeyPem,
    expiresAt: "2026-12-24T01:00:00.000Z",
  });
  const refunded = lifecycle.closeHold({
    holdId: created.holdId,
    disposition: "REFUNDED",
    reason: "customer refund",
    authority: approval(owner.privateKey, {
      action: "REFUND", holdId: created.holdId, actorId: "owner-1", disposition: "REFUNDED", reason: "customer refund",
    }),
  });
  assert.equal(refunded.ok, true);
  assert.equal(refunded.state, "REFUNDED");
  assert.equal(refunded.decision, "DENY");
  assert.equal(refunded.closedBy, "owner-1");

  const escalated = lifecycle.createHold({
    jobId: "job-ack", amountCents: 100, ownerId: "owner-1", backupOwnerId: "owner-2",
    ownerPublicKey: owner.publicKeyPem, backupOwnerPublicKey: backup.publicKeyPem,
    expiresAt: "2026-12-24T01:00:00.000Z",
  });
  const esc = lifecycle.escalateExpired("2026-12-24T02:00:00.000Z");
  const event = esc.events.find((e) => e.holdId === escalated.holdId);
  const unsigned = lifecycle.acknowledgeEscalation(event.eventId, { actorId: "owner-2", documented: true });
  assert.equal(unsigned.ok, false);
  assert.equal(unsigned.code, "UNDOCUMENTED_AUTHORITY");
  const wrongEvent = lifecycle.acknowledgeEscalation(
    event.eventId,
    approval(backup.privateKey, {
      action: "ACK_ESCALATION", holdId: escalated.holdId, eventId: "esc_wrong", actorId: "owner-2", reason: null,
    })
  );
  assert.equal(wrongEvent.ok, false);
  assert.equal(wrongEvent.code, "INVALID_APPROVAL_SIGNATURE");
  const ackAuthority = approval(backup.privateKey, {
    action: "ACK_ESCALATION", holdId: escalated.holdId, eventId: event.eventId, actorId: "owner-2", reason: null,
  });
  const acked = lifecycle.acknowledgeEscalation(event.eventId, ackAuthority);
  assert.equal(acked.ok, true);
  assert.equal(acked.acknowledgedBy, "owner-2");
  assert.equal(lifecycle.pendingEscalations().length, 0);
});

test("agent-gate: hold fields are vocabulary only", () => {
  assert.deepEqual(HOLD_FIELDS, ["holdId", "ownerId", "backupOwnerId", "expiresAt", "escalationAt"]);
  const s = holdLifecycleStatus();
  assert.equal(s.automaticExpiry, "NOT_BUILT");
  assert.equal(s.humanEscalation, "NOT_BUILT");
});