import test from "node:test";
import assert from "node:assert/strict";

import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  HOLD_IDENTITY_SCHEME,
  HOLD_LIFECYCLE_VERSION,
  createHoldLifecycle,
  holdApprovalDigest,
  holdKeyId,
  holdRequestDigest,
  identityClaimDigest,
  selfCheck,
  signHoldApproval,
  signIdentityClaim,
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

test("hold lifecycle: expired/escalated hold releases only under an explicit post-expiry policy", () => {
  const owner = newKey();
  const lifecycle = createHoldLifecycle({ now: () => "2026-12-24T00:00:00.000Z" });
  const created = lifecycle.createHold({
    jobId: "job-z",
    amountCents: 90,
    ownerId: "owner-3",
    ownerPublicKey: owner.publicKeyPem,
    expiresAt: "2026-12-24T01:00:00.000Z",
    applicationId: "app-3",
  });
  lifecycle.escalateExpired("2026-12-24T02:00:00.000Z");
  const authority = signHoldApproval({
    action: "RELEASE", holdId: created.holdId, actorId: "owner-3", reason: "owner approved after review",
    issuedAt: "2026-12-24T00:00:00.000Z", expiresAt: "2026-12-24T03:00:00.000Z", privateKey: owner.privateKey,
  });
  const blocked = lifecycle.releaseHold({ holdId: created.holdId, authority, reason: "owner approved after review" });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "HOLD_EXPIRED");
  assert.equal(lifecycle.getHold(created.holdId).state, "ESCALATED");

  // The same flow succeeds only when a grace period is an explicit, tested policy.
  const graced = createHoldLifecycle({
    now: () => "2026-12-24T02:30:00.000Z",
    temporalPolicy: { releaseGracePeriodMs: 2 * 60 * 60 * 1000 },
  });
  const gracedCreated = graced.createHold({
    jobId: "job-z-grace", amountCents: 90, ownerId: "owner-3", ownerPublicKey: owner.publicKeyPem,
    expiresAt: "2026-12-24T01:00:00.000Z", applicationId: "app-3",
  });
  const gracedAuth = signHoldApproval({
    action: "RELEASE", holdId: gracedCreated.holdId, actorId: "owner-3", reason: "late review",
    issuedAt: "2026-12-24T00:00:00.000Z", expiresAt: "2026-12-24T03:00:00.000Z", privateKey: owner.privateKey,
  });
  const released = graced.releaseHold({ holdId: gracedCreated.holdId, authority: gracedAuth, reason: "late review" });
  assert.equal(released.ok, true);
  assert.equal(released.state, "RELEASED");
  assert.equal(released.decision, "ALLOW");
  assert.equal(released.graceApplied, true);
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
  assert.equal(lc.getTimerError(), null);
});

test("hold lifecycle: timer records errors fail-closed instead of swallowing them", async () => {
  const lc = createHoldLifecycle({
    now: () => new Date().toISOString(),
    escalationSink: () => { throw new Error("sink unavailable"); },
  });
  lc.createHold({
    jobId: "job-timer-error",
    amountCents: 100,
    ownerId: "owner-1",
    expiresAt: new Date(Date.now() - 1000).toISOString(),
  });
  lc.startTimer(20);
  await new Promise((resolve) => setTimeout(resolve, 80));
  lc.stopTimer();
  assert.match(lc.getTimerError(), /sink unavailable/);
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
  assert.equal(s.runMode, "REFERENCE_IN_PROCESS");
  assert.equal(s.automaticExpiry, "IMPLEMENTED_IN_PROCESS");
  assert.equal(s.humanEscalation, "IMPLEMENTED_IN_PROCESS");
  assert.equal(s.humanQueue, "IMPLEMENTED_REFERENCE_FILE_BACKED");
  assert.equal(s.slaEnforcement, "IMPLEMENTED_REFERENCE");
  assert.equal(s.authorityModel, "ED25519_SIGNED_APPROVAL_BOUND_TO_HOLD");
  assert.equal(s.authorityAssurance, "SIGNATURE_VERIFIED_AGAINST_HOLD_REGISTERED_KEY");
  assert.equal(s.keyRotation, "IMPLEMENTED_IN_PROCESS");
  assert.equal(s.keyRevocation, "IMPLEMENTED_IN_PROCESS");
  assert.equal(s.kmsProviderInterface, "IMPLEMENTED_REFERENCE");
  assert.equal(s.identityBinding, "IMPLEMENTED_IN_PROCESS");
  assert.equal(s.identityModel, "ATTESTER_SIGNED_IDENTITY_CLAIM_BOUND_TO_HOLD_KEY");
  assert.equal(s.identityProviderIntegration, "REFERENCE_VERIFIERS_IMPLEMENTED_OFFLINE");
  assert.equal(s.webauthnReferenceVerifier, "IMPLEMENTED_REFERENCE_OFFLINE");
  assert.equal(s.oidcReferenceVerifier, "IMPLEMENTED_REFERENCE_OFFLINE");
  assert.equal(s.identityStatusFeed, "IMPLEMENTED_REFERENCE_OFFLINE");
  assert.equal(s.agentGateIntegration, "IMPLEMENTED_REFERENCE");
  assert.equal(s.productionHostedServices, "NOT_BUILT");
  assert.equal(s.liveWebAuthnOidcProvider, "NOT_CONNECTED_REFERENCE_ONLY");
  assert.equal(s.externalKmsHsm, "NOT_CONNECTED_REFERENCE_ONLY");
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

test("hold lifecycle: owner key rotates by signed approval and the old key is rejected", () => {
  const lifecycle = createHoldLifecycle({ now: () => APPROVAL_NOW });
  const owner = newKey();
  const backup = newKey();
  const nextOwner = newKey();
  const attacker = newKey();
  const created = lifecycle.createHold({
    jobId: "job-rotate-owner", amountCents: 100, ownerId: "owner-1", backupOwnerId: "owner-2",
    ownerPublicKey: owner.publicKeyPem, backupOwnerPublicKey: backup.publicKeyPem,
    expiresAt: "2026-12-24T01:00:00.000Z",
  });
  const reason = "routine rotation";
  const unsigned = lifecycle.rotateAuthorityKey({
    holdId: created.holdId, role: "OWNER", newPublicKey: nextOwner.publicKeyPem,
    authority: { actorId: "owner-1", documented: true }, reason,
  });
  assert.equal(unsigned.ok, false);
  assert.equal(unsigned.code, "UNDOCUMENTED_AUTHORITY");
  const forged = lifecycle.rotateAuthorityKey({
    holdId: created.holdId, role: "OWNER", newPublicKey: nextOwner.publicKeyPem,
    authority: approval(attacker.privateKey, {
      action: "ROTATE_KEY", role: "OWNER", newPublicKey: nextOwner.publicKeyPem,
      holdId: created.holdId, actorId: "owner-1", reason,
    }),
    reason,
  });
  assert.equal(forged.ok, false);
  assert.equal(forged.code, "INVALID_APPROVAL_SIGNATURE");
  assert.throws(() => lifecycle.rotateAuthorityKey({
    holdId: created.holdId, role: "OWNER", newPublicKey: "not-a-key",
    authority: approval(owner.privateKey, {
      action: "ROTATE_KEY", role: "OWNER", newPublicKey: nextOwner.publicKeyPem,
      holdId: created.holdId, actorId: "owner-1", reason,
    }),
    reason,
  }), /Ed25519 SPKI PEM/);
  const rotateAuthority = approval(owner.privateKey, {
    action: "ROTATE_KEY", role: "OWNER", newPublicKey: nextOwner.publicKeyPem,
    holdId: created.holdId, actorId: "owner-1", reason,
  });
  const rotated = lifecycle.rotateAuthorityKey({
    holdId: created.holdId, role: "OWNER", newPublicKey: nextOwner.publicKeyPem,
    authority: rotateAuthority, reason,
  });
  assert.equal(rotated.ok, true);
  assert.equal(rotated.role, "OWNER");
  assert.equal(rotated.previousKeyId, holdKeyId(owner.publicKeyPem));
  assert.equal(rotated.keyId, holdKeyId(nextOwner.publicKeyPem));
  const hold = lifecycle.getHold(created.holdId);
  assert.equal(hold.ownerPublicKey, nextOwner.publicKeyPem);
  assert.deepEqual(hold.authorityKeys.OWNER.map((k) => k.status), ["ROTATED", "ACTIVE"]);
  assert.equal(hold.authorityKeys.OWNER[0].endedBy, "owner-1");
  assert.equal(hold.keyEvents.length, 1);
  assert.equal(hold.keyEvents[0].action, "ROTATE_KEY");
  assert.equal(hold.keyEvents[0].approvalDigest, holdApprovalDigest({
    action: "ROTATE_KEY", holdId: created.holdId, actorId: "owner-1",
    keyId: holdKeyId(owner.publicKeyPem), role: "OWNER",
    newKeyId: holdKeyId(nextOwner.publicKeyPem), reason,
    issuedAt: APPROVAL_NOW, expiresAt: APPROVAL_EXPIRES,
  }));
  const oldKeyRelease = lifecycle.releaseHold({
    holdId: created.holdId, reason: "owner approved",
    authority: approval(owner.privateKey, {
      action: "RELEASE", holdId: created.holdId, actorId: "owner-1", reason: "owner approved",
    }),
  });
  assert.equal(oldKeyRelease.ok, false);
  assert.equal(oldKeyRelease.code, "HOLD_KEY_REVOKED");
  assert.equal(lifecycle.getHold(created.holdId).state, "ACTIVE");
  const newKeyRelease = lifecycle.releaseHold({
    holdId: created.holdId, reason: "owner approved",
    authority: approval(nextOwner.privateKey, {
      action: "RELEASE", holdId: created.holdId, actorId: "owner-1", reason: "owner approved",
    }),
  });
  assert.equal(newKeyRelease.ok, true);
  assert.equal(newKeyRelease.state, "RELEASED");
});

test("hold lifecycle: revocation is bound to the hold, role and signed approval", () => {
  const lifecycle = createHoldLifecycle({ now: () => APPROVAL_NOW });
  const owner = newKey();
  const backup = newKey();
  const make = (jobId) => lifecycle.createHold({
    jobId, amountCents: 100, ownerId: "owner-1", backupOwnerId: "owner-2",
    ownerPublicKey: owner.publicKeyPem, backupOwnerPublicKey: backup.publicKeyPem,
    expiresAt: "2026-12-24T01:00:00.000Z",
  });
  const first = make("job-revoke-a");
  const second = make("job-revoke-b");
  const reason = "backup key compromised";
  const forFirst = approval(owner.privateKey, {
    action: "REVOKE_KEY", role: "BACKUP", holdId: first.holdId, actorId: "owner-1", reason,
  });
  const wrongHold = lifecycle.revokeAuthorityKey({
    holdId: second.holdId, role: "BACKUP", authority: forFirst, reason,
  });
  assert.equal(wrongHold.ok, false);
  assert.equal(wrongHold.code, "INVALID_APPROVAL_SIGNATURE");
  const wrongRole = lifecycle.revokeAuthorityKey({
    holdId: first.holdId, role: "BACKUP", reason,
    authority: approval(owner.privateKey, {
      action: "REVOKE_KEY", role: "OWNER", holdId: first.holdId, actorId: "owner-1", reason,
    }),
  });
  assert.equal(wrongRole.ok, false);
  assert.equal(wrongRole.code, "INVALID_APPROVAL_SIGNATURE");
  const stranger = lifecycle.revokeAuthorityKey({
    holdId: first.holdId, role: "BACKUP", reason,
    authority: approval(backup.privateKey, {
      action: "REVOKE_KEY", role: "BACKUP", holdId: first.holdId, actorId: "app-1", reason,
    }),
  });
  assert.equal(stranger.ok, false);
  assert.equal(stranger.code, "UNAUTHORIZED_ACTOR");
  const invalidRole = lifecycle.revokeAuthorityKey({
    holdId: first.holdId, role: "ADMIN", authority: forFirst, reason,
  });
  assert.equal(invalidRole.ok, false);
  assert.equal(invalidRole.code, "INVALID_AUTHORITY_ROLE");
  const revoked = lifecycle.revokeAuthorityKey({
    holdId: first.holdId, role: "BACKUP", authority: forFirst, reason,
  });
  assert.equal(revoked.ok, true);
  assert.equal(revoked.role, "BACKUP");
  assert.equal(revoked.revokedKeyId, holdKeyId(backup.publicKeyPem));
  const hold = lifecycle.getHold(first.holdId);
  assert.equal(hold.backupOwnerPublicKey, null);
  assert.equal(hold.authorityKeys.BACKUP[0].status, "REVOKED");
  assert.equal(hold.authorityKeys.BACKUP[0].endedBy, "owner-1");
  assert.equal(hold.keyEvents[0].action, "REVOKE_KEY");
  assert.equal(hold.keyEvents[0].approvalDigest, holdApprovalDigest({
    action: "REVOKE_KEY", holdId: first.holdId, actorId: "owner-1",
    keyId: holdKeyId(owner.publicKeyPem), role: "BACKUP", reason,
    issuedAt: APPROVAL_NOW, expiresAt: APPROVAL_EXPIRES,
  }));
  const revokedSignedRelease = lifecycle.releaseHold({
    holdId: first.holdId, reason: "backup approved",
    authority: approval(backup.privateKey, {
      action: "RELEASE", holdId: first.holdId, actorId: "owner-2", reason: "backup approved",
    }),
  });
  assert.equal(revokedSignedRelease.ok, false);
  assert.equal(revokedSignedRelease.code, "HOLD_KEY_REVOKED");
  const again = lifecycle.revokeAuthorityKey({
    holdId: first.holdId, role: "BACKUP", reason,
    authority: approval(owner.privateKey, {
      action: "REVOKE_KEY", role: "BACKUP", holdId: first.holdId, actorId: "owner-1", reason,
    }),
  });
  assert.equal(again.ok, false);
  assert.equal(again.code, "HOLD_KEY_ALREADY_REVOKED");
  const reactivate = lifecycle.rotateAuthorityKey({
    holdId: first.holdId, role: "BACKUP", newPublicKey: backup.publicKeyPem, reason: "restore old key",
    authority: approval(owner.privateKey, {
      action: "ROTATE_KEY", role: "BACKUP", newPublicKey: backup.publicKeyPem,
      holdId: first.holdId, actorId: "owner-1", reason: "restore old key",
    }),
  });
  assert.equal(reactivate.ok, false);
  assert.equal(reactivate.code, "KEY_ALREADY_REGISTERED");
  const unaffected = lifecycle.releaseHold({
    holdId: second.holdId, reason: "backup approved",
    authority: approval(backup.privateKey, {
      action: "RELEASE", holdId: second.holdId, actorId: "owner-2", reason: "backup approved",
    }),
  });
  assert.equal(unaffected.ok, true);
  assert.equal(unaffected.state, "RELEASED");
});

test("hold lifecycle: revoking both owner and backup keys fails closed", () => {
  const lifecycle = createHoldLifecycle({ now: () => APPROVAL_NOW });
  const owner = newKey();
  const backup = newKey();
  const created = lifecycle.createHold({
    jobId: "job-lock", amountCents: 100, ownerId: "owner-1", backupOwnerId: "owner-2",
    ownerPublicKey: owner.publicKeyPem, backupOwnerPublicKey: backup.publicKeyPem,
    expiresAt: "2026-12-24T01:00:00.000Z",
  });
  const revokeBackup = lifecycle.revokeAuthorityKey({
    holdId: created.holdId, role: "BACKUP", reason: "backup revoked",
    authority: approval(owner.privateKey, {
      action: "REVOKE_KEY", role: "BACKUP", holdId: created.holdId, actorId: "owner-1", reason: "backup revoked",
    }),
  });
  assert.equal(revokeBackup.ok, true);
  const revokeOwner = lifecycle.revokeAuthorityKey({
    holdId: created.holdId, role: "OWNER", reason: "owner revoked",
    authority: approval(owner.privateKey, {
      action: "REVOKE_KEY", role: "OWNER", holdId: created.holdId, actorId: "owner-1", reason: "owner revoked",
    }),
  });
  assert.equal(revokeOwner.ok, true);
  const release = lifecycle.releaseHold({
    holdId: created.holdId, reason: "owner approved",
    authority: approval(owner.privateKey, {
      action: "RELEASE", holdId: created.holdId, actorId: "owner-1", reason: "owner approved",
    }),
  });
  assert.equal(release.ok, false);
  assert.equal(release.code, "HOLD_KEY_REVOKED");
  const close = lifecycle.closeHold({
    holdId: created.holdId, disposition: "REFUNDED", reason: "refund",
    authority: approval(backup.privateKey, {
      action: "REFUND", holdId: created.holdId, actorId: "owner-2", disposition: "REFUNDED", reason: "refund",
    }),
  });
  assert.equal(close.ok, false);
  assert.equal(close.code, "HOLD_KEY_REVOKED");
  const s = lifecycle.status(created.holdId);
  assert.equal(s.state, "ACTIVE");
  assert.equal(s.decision, "HOLD");
  const esc = lifecycle.escalateExpired("2026-12-24T02:00:00.000Z");
  assert.equal(esc.escalated, 1);
  assert.equal(esc.events[0].humanQueue, true);
  const eventId = esc.events[0].eventId;
  const ack = lifecycle.acknowledgeEscalation(eventId, approval(owner.privateKey, {
    action: "ACK_ESCALATION", holdId: created.holdId, eventId, actorId: "owner-1", reason: null,
  }));
  assert.equal(ack.ok, false);
  assert.equal(ack.code, "HOLD_KEY_REVOKED");
});

test("hold lifecycle: escalation acknowledgement honors key rotation after escalation", () => {
  const lifecycle = createHoldLifecycle({ now: () => APPROVAL_NOW });
  const owner = newKey();
  const nextOwner = newKey();
  const created = lifecycle.createHold({
    jobId: "job-ack-rotate", amountCents: 100, ownerId: "owner-1",
    ownerPublicKey: owner.publicKeyPem, expiresAt: "2026-12-24T01:00:00.000Z",
  });
  const esc = lifecycle.escalateExpired("2026-12-24T02:00:00.000Z");
  const event = esc.events.find((e) => e.holdId === created.holdId);
  const rotated = lifecycle.rotateAuthorityKey({
    holdId: created.holdId, role: "OWNER", newPublicKey: nextOwner.publicKeyPem, reason: "owner rotation",
    authority: approval(owner.privateKey, {
      action: "ROTATE_KEY", role: "OWNER", newPublicKey: nextOwner.publicKeyPem,
      holdId: created.holdId, actorId: "owner-1", reason: "owner rotation",
    }),
  });
  assert.equal(rotated.ok, true);
  const oldAck = lifecycle.acknowledgeEscalation(event.eventId, approval(owner.privateKey, {
    action: "ACK_ESCALATION", holdId: created.holdId, eventId: event.eventId, actorId: "owner-1", reason: null,
  }));
  assert.equal(oldAck.ok, false);
  assert.equal(oldAck.code, "HOLD_KEY_REVOKED");
  const newAck = lifecycle.acknowledgeEscalation(event.eventId, approval(nextOwner.privateKey, {
    action: "ACK_ESCALATION", holdId: created.holdId, eventId: event.eventId, actorId: "owner-1", reason: null,
  }));
  assert.equal(newAck.ok, true);
  assert.equal(newAck.acknowledgedBy, "owner-1");
});

test("hold lifecycle: key rotation persists across reload and legacy stores migrate", () => {
  const dir = mkdtempSync(join(tmpdir(), "cg-hold-keys-"));
  try {
    const storePath = join(dir, "holds.json");
    const owner = newKey();
    const nextOwner = newKey();
    const lc1 = createHoldLifecycle({ storePath, now: () => APPROVAL_NOW });
    const created = lc1.createHold({
      jobId: "job-persist-keys", amountCents: 100, ownerId: "owner-1",
      ownerPublicKey: owner.publicKeyPem, expiresAt: "2026-12-24T01:00:00.000Z",
    });
    const rotated = lc1.rotateAuthorityKey({
      holdId: created.holdId, role: "OWNER", newPublicKey: nextOwner.publicKeyPem, reason: "routine rotation",
      authority: approval(owner.privateKey, {
        action: "ROTATE_KEY", role: "OWNER", newPublicKey: nextOwner.publicKeyPem,
        holdId: created.holdId, actorId: "owner-1", reason: "routine rotation",
      }),
    });
    assert.equal(rotated.ok, true);
    const lc2 = createHoldLifecycle({ storePath, now: () => APPROVAL_NOW });
    const reloaded = lc2.getHold(created.holdId);
    assert.deepEqual(reloaded.authorityKeys.OWNER.map((k) => k.status), ["ROTATED", "ACTIVE"]);
    assert.equal(reloaded.keyEvents.length, 1);
    assert.equal(reloaded.keyEvents[0].action, "ROTATE_KEY");
    assert.equal(reloaded.keyEvents[0].previousKeyId, holdKeyId(owner.publicKeyPem));
    assert.equal(reloaded.keyEvents[0].newKeyId, holdKeyId(nextOwner.publicKeyPem));
    const oldRelease = lc2.releaseHold({
      holdId: created.holdId, reason: "owner approved",
      authority: approval(owner.privateKey, {
        action: "RELEASE", holdId: created.holdId, actorId: "owner-1", reason: "owner approved",
      }),
    });
    assert.equal(oldRelease.ok, false);
    assert.equal(oldRelease.code, "HOLD_KEY_REVOKED");

    const legacyPath = join(dir, "legacy.json");
    const legacyId = "hold_legacy000000000000";
    const legacyHold = {
      holdId: legacyId, jobId: "job-legacy", amountCents: 100, ownerId: "owner-1", backupOwnerId: null,
      ownerPublicKey: owner.publicKeyPem, backupOwnerPublicKey: null, applicationId: null, reason: "legacy",
      createdAt: APPROVAL_NOW, expiresAt: "2026-12-24T01:00:00.000Z", escalationAt: "2026-12-24T01:00:00.000Z",
      state: "ACTIVE", decision: "HOLD", ownerResponse: null, closedBy: null, closedReason: null, escalationEvents: [],
    };
    writeFileSync(
      legacyPath,
      JSON.stringify({ version: HOLD_LIFECYCLE_VERSION, holds: { [legacyId]: legacyHold }, escalations: [] }),
      "utf8"
    );
    const lc3 = createHoldLifecycle({ storePath: legacyPath, now: () => APPROVAL_NOW });
    const migrated = lc3.getHold(legacyId);
    assert.equal(migrated.authorityKeys.OWNER.length, 1);
    assert.equal(migrated.authorityKeys.OWNER[0].keyId, holdKeyId(owner.publicKeyPem));
    assert.deepEqual(migrated.keyEvents, []);
    assert.equal(migrated.identityScheme, "UNBOUND");
    assert.equal(migrated.identityBindings.OWNER.status, "UNBOUND");
    const legacyRelease = lc3.releaseHold({
      holdId: legacyId, reason: "owner approved",
      authority: approval(owner.privateKey, {
        action: "RELEASE", holdId: legacyId, actorId: "owner-1", reason: "owner approved",
      }),
    });
    assert.equal(legacyRelease.ok, true);
    assert.equal(legacyRelease.state, "RELEASED");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hold lifecycle: key ids and key-change approval fields are validated", () => {
  const owner = newKey();
  assert.equal(holdKeyId(owner.publicKeyPem), holdKeyId(owner.privateKey));
  assert.match(holdKeyId(owner.publicKeyPem), /^sha256:[0-9a-f]{64}$/);
  assert.throws(() => holdKeyId("not-a-key"), /Ed25519 SPKI PEM/);
  assert.throws(() => approval(owner.privateKey, {
    action: "ROTATE_KEY", role: "OWNER", holdId: "hold_x", actorId: "owner-1", reason: "r",
  }), /newPublicKey/);
  assert.throws(() => approval(owner.privateKey, {
    action: "ROTATE_KEY", newPublicKey: owner.publicKeyPem, holdId: "hold_x", actorId: "owner-1", reason: "r",
  }), /role/);
  assert.throws(() => approval(owner.privateKey, {
    action: "REVOKE_KEY", role: "OWNER", newPublicKey: owner.publicKeyPem, holdId: "hold_x", actorId: "owner-1", reason: "r",
  }), /newPublicKey/);
  assert.throws(() => approval(owner.privateKey, {
    action: "RELEASE", role: "OWNER", holdId: "hold_x", actorId: "owner-1", reason: "r",
  }), /role/);
  assert.throws(() => approval(owner.privateKey, {
    action: "BIND_IDENTITY", holdId: "hold_x", actorId: "owner-1", reason: "r",
  }), /role/);
  assert.throws(() => approval(owner.privateKey, {
    action: "BIND_IDENTITY", role: "OWNER", newPublicKey: owner.publicKeyPem, holdId: "hold_x", actorId: "owner-1", reason: "r",
  }), /newPublicKey/);
});

test("hold lifecycle: existing hold binds identity later with signed approval and attester claim", () => {
  const attester = newKey();
  const owner = newKey();
  const backup = newKey();
  const lifecycle = createHoldLifecycle({
    now: () => APPROVAL_NOW,
    identityAttesters: [{ attesterId: "idp-1", publicKey: attester.publicKeyPem }],
  });
  const created = lifecycle.createHold({
    jobId: "job-bind-later", amountCents: 100, ownerId: "owner-1", backupOwnerId: "owner-2",
    ownerPublicKey: owner.publicKeyPem, backupOwnerPublicKey: backup.publicKeyPem,
    expiresAt: APPROVAL_EXPIRES, escalationAt: APPROVAL_EXPIRES, applicationId: "app-1",
  });
  assert.equal(created.ok, true);
  assert.equal(lifecycle.getHold(created.holdId).identityScheme, "UNBOUND");
  const reason = "bind identity";
  const bindClaim = (role, key, subjectId) => signIdentityClaim({
    attesterId: "idp-1",
    actorId: role === "OWNER" ? "owner-1" : "owner-2",
    role,
    subjectId,
    publicKey: key.publicKeyPem,
    provider: role === "OWNER" ? "webauthn" : "oidc-sso",
    assurance: "ATTESTED",
    evidenceDigest: `sha256:evidence-${role.toLowerCase()}`,
    holdId: created.holdId,
    issuedAt: APPROVAL_NOW,
    expiresAt: APPROVAL_EXPIRES,
    privateKey: attester.privateKey,
  });
  const ownerBind = lifecycle.bindAuthorityIdentity({
    holdId: created.holdId,
    role: "OWNER",
    claim: bindClaim("OWNER", owner, "sub-alice"),
    authority: approval(owner.privateKey, {
      action: "BIND_IDENTITY", role: "OWNER", holdId: created.holdId, actorId: "owner-1", reason,
    }),
    reason,
  });
  assert.equal(ownerBind.ok, true);
  assert.equal(ownerBind.role, "OWNER");
  assert.equal(ownerBind.subjectId, "sub-alice");
  assert.equal(ownerBind.keyId, holdKeyId(owner.publicKeyPem));
  const hold = lifecycle.getHold(created.holdId);
  assert.equal(hold.identityScheme, HOLD_IDENTITY_SCHEME);
  assert.equal(hold.identityBindings.OWNER.status, "VERIFIED");
  assert.equal(hold.identityBindings.BACKUP.status, "UNBOUND");
  assert.equal(hold.identityEvents.length, 1);
  assert.equal(hold.identityEvents[0].action, "BIND_IDENTITY");
  assert.equal(hold.identityEvents[0].approvalDigest, holdApprovalDigest({
    action: "BIND_IDENTITY", holdId: created.holdId, actorId: "owner-1",
    keyId: holdKeyId(owner.publicKeyPem), role: "OWNER", reason,
    issuedAt: APPROVAL_NOW, expiresAt: APPROVAL_EXPIRES,
  }));

  const unboundBackupRelease = lifecycle.releaseHold({
    holdId: created.holdId, reason: "backup approved",
    authority: approval(backup.privateKey, {
      action: "RELEASE", holdId: created.holdId, actorId: "owner-2", reason: "backup approved",
    }),
  });
  assert.equal(unboundBackupRelease.ok, false);
  assert.equal(unboundBackupRelease.code, "HOLD_IDENTITY_UNVERIFIED");
  const backupBind = lifecycle.bindAuthorityIdentity({
    holdId: created.holdId,
    role: "BACKUP",
    claim: bindClaim("BACKUP", backup, "sub-bob"),
    authority: approval(backup.privateKey, {
      action: "BIND_IDENTITY", role: "BACKUP", holdId: created.holdId, actorId: "owner-2", reason,
    }),
    reason,
  });
  assert.equal(backupBind.ok, true);
  assert.equal(backupBind.subjectId, "sub-bob");
  const backupBinding = lifecycle.getHold(created.holdId).identityBindings.BACKUP;
  const backupRelease = lifecycle.releaseHold({
    holdId: created.holdId, reason: "backup approved",
    authority: approval(backup.privateKey, {
      action: "RELEASE", holdId: created.holdId, actorId: "owner-2", reason: "backup approved",
      identityBindingId: backupBinding.bindingId, claimDigest: backupBinding.claimDigest,
    }),
  });
  assert.equal(backupRelease.ok, true);
  assert.equal(backupRelease.state, "RELEASED");
});

test("hold lifecycle: binding identity later fails closed on bad proof or duplicate human", () => {
  const attester = newKey();
  const stranger = newKey();
  const owner = newKey();
  const backup = newKey();
  const other = newKey();
  const lifecycle = createHoldLifecycle({
    now: () => APPROVAL_NOW,
    identityAttesters: [{ attesterId: "idp-1", publicKey: attester.publicKeyPem }],
  });
  const created = lifecycle.createHold({
    jobId: "job-bind-fail", amountCents: 100, ownerId: "owner-1", backupOwnerId: "owner-2",
    ownerPublicKey: owner.publicKeyPem, backupOwnerPublicKey: backup.publicKeyPem,
    expiresAt: APPROVAL_EXPIRES, escalationAt: APPROVAL_EXPIRES,
  });
  const reason = "bind identity";
  const claimFor = (fields = {}) => signIdentityClaim({
    attesterId: "idp-1", actorId: "owner-1", role: "OWNER", subjectId: "sub-alice",
    publicKey: owner.publicKeyPem, provider: "webauthn", assurance: "ATTESTED",
    evidenceDigest: "sha256:evidence-owner", holdId: created.holdId,
    issuedAt: APPROVAL_NOW, expiresAt: APPROVAL_EXPIRES, privateKey: attester.privateKey,
    ...fields,
  });
  const bindAuth = (key, fields = {}) => approval(key.privateKey, {
    action: "BIND_IDENTITY", role: "OWNER", holdId: created.holdId, actorId: "owner-1", reason, ...fields,
  });
  const unsigned = lifecycle.bindAuthorityIdentity({
    holdId: created.holdId, role: "OWNER", claim: claimFor(), authority: { actorId: "owner-1", documented: true }, reason,
  });
  assert.equal(unsigned.ok, false);
  assert.equal(unsigned.code, "UNDOCUMENTED_AUTHORITY");
  const noClaim = lifecycle.bindAuthorityIdentity({
    holdId: created.holdId, role: "OWNER", authority: bindAuth(owner), reason,
  });
  assert.equal(noClaim.ok, false);
  assert.equal(noClaim.code, "INVALID_IDENTITY_ATTESTATION");
  const wrongSigner = lifecycle.bindAuthorityIdentity({
    holdId: created.holdId, role: "OWNER", claim: claimFor(),
    authority: bindAuth(backup, { actorId: "owner-2" }), reason,
  });
  assert.equal(wrongSigner.ok, false);
  assert.equal(wrongSigner.code, "UNAUTHORIZED_ACTOR");
  const wrongKeyClaim = lifecycle.bindAuthorityIdentity({
    holdId: created.holdId, role: "OWNER",
    claim: claimFor({ publicKey: other.publicKeyPem }), authority: bindAuth(owner), reason,
  });
  assert.equal(wrongKeyClaim.ok, false);
  assert.equal(wrongKeyClaim.code, "IDENTITY_KEY_MISMATCH");
  const requestBoundClaim = lifecycle.bindAuthorityIdentity({
    holdId: created.holdId, role: "OWNER",
    claim: signIdentityClaim({
      attesterId: "idp-1", actorId: "owner-1", role: "OWNER", subjectId: "sub-alice",
      publicKey: owner.publicKeyPem, provider: "webauthn", assurance: "ATTESTED",
      evidenceDigest: "sha256:evidence-owner", requestDigest: holdRequestDigest(identityRequest(owner, backup)),
      requestNonce: "req-nonce-1",
      issuedAt: APPROVAL_NOW, expiresAt: APPROVAL_EXPIRES, privateKey: attester.privateKey,
    }),
    authority: bindAuth(owner), reason,
  });
  assert.equal(requestBoundClaim.ok, false);
  assert.equal(requestBoundClaim.code, "INVALID_IDENTITY_ATTESTATION");

  const bound = lifecycle.bindAuthorityIdentity({
    holdId: created.holdId, role: "OWNER", claim: claimFor(), authority: bindAuth(owner), reason,
  });
  assert.equal(bound.ok, true);
  const again = lifecycle.bindAuthorityIdentity({
    holdId: created.holdId, role: "OWNER", claim: claimFor({ subjectId: "sub-alice-2" }), authority: bindAuth(owner), reason,
  });
  assert.equal(again.ok, false);
  assert.equal(again.code, "IDENTITY_BINDING_ALREADY_VERIFIED");
  const duplicateHuman = lifecycle.bindAuthorityIdentity({
    holdId: created.holdId, role: "BACKUP",
    claim: claimFor({ role: "BACKUP", actorId: "owner-2", publicKey: backup.publicKeyPem, subjectId: "sub-alice" }),
    authority: bindAuth(backup, { role: "BACKUP", actorId: "owner-2" }), reason,
  });
  assert.equal(duplicateHuman.ok, false);
  assert.equal(duplicateHuman.code, "DUPLICATE_IDENTITY_SUBJECT");
  const invalidRole = lifecycle.bindAuthorityIdentity({
    holdId: created.holdId, role: "ADMIN", claim: claimFor(), authority: bindAuth(owner), reason,
  });
  assert.equal(invalidRole.ok, false);
  assert.equal(invalidRole.code, "INVALID_AUTHORITY_ROLE");
  const unconfigured = lifecycle.createHold({
    jobId: "job-bind-nokey", amountCents: 100, ownerId: "owner-1",
    ownerPublicKey: owner.publicKeyPem, expiresAt: APPROVAL_EXPIRES,
  });
  const noBackupKey = lifecycle.bindAuthorityIdentity({
    holdId: unconfigured.holdId, role: "BACKUP", claim: claimFor({ role: "BACKUP", actorId: "owner-2", publicKey: backup.publicKeyPem }),
    authority: bindAuth(backup, { role: "BACKUP", actorId: "owner-2", holdId: unconfigured.holdId }),
    reason,
  });
  assert.equal(noBackupKey.ok, false);
  assert.equal(noBackupKey.code, "HOLD_AUTHORITY_UNCONFIGURED");
  assert.equal(lifecycle.getHold(created.holdId).identityBindings.OWNER.status, "VERIFIED");
});

function identityRequest(owner, backup, overrides = {}) {
  return {
    jobId: "job-identity",
    amountCents: 100,
    ownerId: "owner-1",
    backupOwnerId: "owner-2",
    expiresAt: APPROVAL_EXPIRES,
    escalationAt: APPROVAL_EXPIRES,
    applicationId: "app-1",
    ownerPublicKey: owner.publicKeyPem,
    backupOwnerPublicKey: backup ? backup.publicKeyPem : null,
    requestNonce: "req-nonce-1",
    ...overrides,
  };
}

function identityClaim(attester, request, fields = {}) {
  const { ownerPublicKey, backupOwnerPublicKey, ...rest } = request;
  const role = fields.role ?? "OWNER";
  const key = role === "OWNER" ? ownerPublicKey : backupOwnerPublicKey;
  return signIdentityClaim({
    attesterId: "idp-1",
    actorId: role === "OWNER" ? request.ownerId : request.backupOwnerId,
    role,
    subjectId: role === "OWNER" ? "sub-alice" : "sub-bob",
    publicKey: key,
    provider: role === "OWNER" ? "webauthn" : "oidc-sso",
    assurance: "ATTESTED",
    evidenceDigest: `sha256:evidence-${role.toLowerCase()}`,
    requestDigest: holdRequestDigest(request),
    requestNonce: request.requestNonce,
    issuedAt: APPROVAL_NOW,
    expiresAt: APPROVAL_EXPIRES,
    privateKey: attester.privateKey,
    ...fields,
  });
}

test("hold lifecycle: identity-bound hold requires valid attester claims for owner and backup", () => {
  const attester = newKey();
  const owner = newKey();
  const backup = newKey();
  const lifecycle = createHoldLifecycle({
    now: () => APPROVAL_NOW,
    identityAttesters: [{ attesterId: "idp-1", publicKey: attester.publicKeyPem }],
  });
  const request = identityRequest(owner, backup);
  const ownerClaim = identityClaim(attester, request, { role: "OWNER" });
  const backupClaim = identityClaim(attester, request, { role: "BACKUP" });
  const created = lifecycle.createHold({
    ...request,
    identityRequired: true,
    ownerIdentityClaim: ownerClaim,
    backupIdentityClaim: backupClaim,
  });
  assert.equal(created.ok, true);
  const hold = lifecycle.getHold(created.holdId);
  assert.equal(hold.identityScheme, HOLD_IDENTITY_SCHEME);
  assert.equal(hold.identityRequired, true);
  const ownerBinding = hold.identityBindings.OWNER;
  const backupBinding = hold.identityBindings.BACKUP;
  assert.equal(ownerBinding.status, "VERIFIED");
  assert.equal(ownerBinding.actorId, "owner-1");
  assert.equal(ownerBinding.subjectId, "sub-alice");
  assert.equal(ownerBinding.provider, "webauthn");
  assert.equal(ownerBinding.keyId, holdKeyId(owner.publicKeyPem));
  assert.equal(ownerBinding.attesterId, "idp-1");
  assert.equal(ownerBinding.claimDigest, identityClaimDigest({
    attesterId: "idp-1", actorId: "owner-1", role: "OWNER", subjectId: "sub-alice",
    keyId: holdKeyId(owner.publicKeyPem), provider: "webauthn", assurance: "ATTESTED",
    evidenceDigest: "sha256:evidence-owner", holdId: null, requestDigest: holdRequestDigest(request),
    requestNonce: request.requestNonce,
    issuedAt: APPROVAL_NOW, expiresAt: APPROVAL_EXPIRES,
  }));
  assert.equal(hold.requestNonce, request.requestNonce);
  assert.equal(ownerBinding.requestNonce, request.requestNonce);
  assert.equal(ownerClaim.requestNonce, request.requestNonce);
  assert.equal(backupBinding.status, "VERIFIED");
  assert.equal(backupBinding.subjectId, "sub-bob");
  assert.equal(backupBinding.provider, "oidc-sso");
  assert.equal(hold.identityEvents.length, 2);
  assert.deepEqual(hold.identityEvents.map((e) => [e.action, e.role]), [["BIND_IDENTITY", "OWNER"], ["BIND_IDENTITY", "BACKUP"]]);
  const released = lifecycle.releaseHold({
    holdId: created.holdId,
    reason: "identity verified",
    authority: approval(owner.privateKey, {
      action: "RELEASE", holdId: created.holdId, actorId: "owner-1", reason: "identity verified",
      identityBindingId: ownerBinding.bindingId, claimDigest: ownerBinding.claimDigest,
    }),
  });
  assert.equal(released.ok, true);
  assert.equal(released.state, "RELEASED");
});

test("hold lifecycle: identity request nonce binds request digest and rejects reuse", () => {
  let clock = APPROVAL_NOW;
  const attester = newKey();
  const owner = newKey();
  const lifecycle = createHoldLifecycle({
    now: () => clock,
    identityAttesters: [{ attesterId: "idp-1", publicKey: attester.publicKeyPem }],
  });
  const request = identityRequest(owner, null);
  const claim = identityClaim(attester, request, { role: "OWNER" });
  assert.equal(claim.requestNonce, request.requestNonce);
  assert.notEqual(
    holdRequestDigest(request),
    holdRequestDigest(identityRequest(owner, null, { requestNonce: "req-nonce-2" }))
  );
  assert.throws(() => holdRequestDigest({ ...request, requestNonce: null }), /requestNonce/);
  assert.throws(() => signIdentityClaim({
    attesterId: "idp-1", actorId: "owner-1", role: "OWNER", subjectId: "sub-alice",
    publicKey: owner.publicKeyPem, provider: "webauthn", assurance: "ATTESTED",
    evidenceDigest: "sha256:evidence-owner", requestDigest: holdRequestDigest(request),
    issuedAt: APPROVAL_NOW, expiresAt: APPROVAL_EXPIRES, privateKey: attester.privateKey,
  }), /requestNonce/);

  const missingNonce = lifecycle.createHold({
    ...request, requestNonce: undefined, identityRequired: true, ownerIdentityClaim: claim,
  });
  assert.equal(missingNonce.ok, false);
  assert.equal(missingNonce.code, "HOLD_REQUEST_NONCE_REQUIRED");
  const blankNonce = lifecycle.createHold({
    ...request, requestNonce: "   ", identityRequired: true, ownerIdentityClaim: claim,
  });
  assert.equal(blankNonce.ok, false);
  assert.equal(blankNonce.code, "HOLD_REQUEST_NONCE_REQUIRED");

  const created = lifecycle.createHold({ ...request, identityRequired: true, ownerIdentityClaim: claim });
  assert.equal(created.ok, true);
  assert.equal(created.requestNonce, request.requestNonce);
  assert.equal(lifecycle.getHold(created.holdId).requestNonce, request.requestNonce);
  assert.equal(lifecycle.getHold(created.holdId).identityBindings.OWNER.requestNonce, request.requestNonce);

  clock = "2026-12-24T00:10:00.000Z";
  const replay = lifecycle.createHold({ ...request, identityRequired: true, ownerIdentityClaim: claim });
  assert.equal(replay.ok, false);
  assert.equal(replay.code, "HOLD_REQUEST_NONCE_REPLAY");

  const nextRequest = identityRequest(owner, null, { requestNonce: "req-nonce-2" });
  const nextClaim = identityClaim(attester, nextRequest, { role: "OWNER" });
  assert.equal(nextClaim.requestNonce, "req-nonce-2");
  const crossNonce = lifecycle.createHold({
    ...nextRequest, requestNonce: "req-nonce-3", identityRequired: true, ownerIdentityClaim: nextClaim,
  });
  assert.equal(crossNonce.ok, false);
  assert.equal(crossNonce.code, "INVALID_IDENTITY_ATTESTATION");
  const createdNext = lifecycle.createHold({ ...nextRequest, identityRequired: true, ownerIdentityClaim: nextClaim });
  assert.equal(createdNext.ok, true);
  assert.notEqual(createdNext.holdId, created.holdId);
});

test("hold lifecycle: identity hold ids include requestNonce for identical requests at the same time", () => {
  const attester = newKey();
  const owner = newKey();
  const lifecycle = createHoldLifecycle({
    now: () => APPROVAL_NOW,
    identityAttesters: [{ attesterId: "idp-1", publicKey: attester.publicKeyPem }],
  });
  const requestFor = (requestNonce) => identityRequest(owner, null, { requestNonce });
  const firstRequest = requestFor("req-nonce-same-time-1");
  const first = lifecycle.createHold({
    ...firstRequest,
    identityRequired: true,
    ownerIdentityClaim: identityClaim(attester, firstRequest, { role: "OWNER" }),
  });
  assert.equal(first.ok, true);
  const secondRequest = requestFor("req-nonce-same-time-2");
  const second = lifecycle.createHold({
    ...secondRequest,
    identityRequired: true,
    ownerIdentityClaim: identityClaim(attester, secondRequest, { role: "OWNER" }),
  });
  assert.equal(second.ok, true);
  assert.notEqual(second.code, "HOLD_ID_COLLISION");
  assert.notEqual(second.holdId, first.holdId);
  assert.equal(lifecycle.getHold(first.holdId).requestNonce, "req-nonce-same-time-1");
  assert.equal(lifecycle.getHold(second.holdId).requestNonce, "req-nonce-same-time-2");
  assert.equal(lifecycle.listHolds().length, 2);
});

test("hold lifecycle: request nonce uniqueness persists across reload", () => {
  const dir = mkdtempSync(join(tmpdir(), "cg-hold-nonce-"));
  try {
    const storePath = join(dir, "holds.json");
    const attester = newKey();
    const owner = newKey();
    const attesters = [{ attesterId: "idp-1", publicKey: attester.publicKeyPem }];
    const request = identityRequest(owner, null);
    const claim = identityClaim(attester, request, { role: "OWNER" });
    const lc1 = createHoldLifecycle({ storePath, now: () => APPROVAL_NOW, identityAttesters: attesters });
    const created = lc1.createHold({ ...request, identityRequired: true, ownerIdentityClaim: claim });
    assert.equal(created.ok, true);
    const lc2 = createHoldLifecycle({ storePath, now: () => "2026-12-24T00:10:00.000Z", identityAttesters: attesters });
    const replayed = lc2.createHold({ ...request, identityRequired: true, ownerIdentityClaim: claim });
    assert.equal(replayed.ok, false);
    assert.equal(replayed.code, "HOLD_REQUEST_NONCE_REPLAY");
    assert.equal(lc2.listHolds().length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hold lifecycle: identity claims fail closed on missing or forged attestations", () => {
  const attester = newKey();
  const stranger = newKey();
  const owner = newKey();
  const other = newKey();
  const makeLifecycle = (nowIso = APPROVAL_NOW, attesters = [{ attesterId: "idp-1", publicKey: attester.publicKeyPem }]) =>
    createHoldLifecycle({ now: () => nowIso, identityAttesters: attesters });
  const lifecycle = makeLifecycle();
  const request = identityRequest(owner, null);
  const claim = identityClaim(attester, request, { role: "OWNER" });

  const missing = lifecycle.createHold({ ...request, identityRequired: true });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "HOLD_IDENTITY_UNVERIFIED");

  const noKey = lifecycle.createHold({
    ...identityRequest({ ...owner, publicKeyPem: null }, null),
    ownerPublicKey: null,
    identityRequired: true,
  });
  assert.equal(noKey.ok, false);
  assert.equal(noKey.code, "HOLD_AUTHORITY_UNCONFIGURED");

  const forgedClaim = identityClaim(stranger, request, { role: "OWNER" });
  assert.equal(lifecycle.createHold({ ...request, identityRequired: true, ownerIdentityClaim: forgedClaim }).code, "INVALID_IDENTITY_ATTESTATION");
  assert.equal(lifecycle.createHold({ ...request, identityRequired: true, ownerIdentityClaim: { ...claim } }).ok, true);

  const freshLifecycle = makeLifecycle();
  const unknownAttester = identityClaim(attester, request, { role: "OWNER", attesterId: "unknown-idp" });
  assert.equal(freshLifecycle.createHold({ ...request, identityRequired: true, ownerIdentityClaim: unknownAttester }).code, "IDENTITY_ATTESTER_UNCONFIGURED");
  const unconfigured = makeLifecycle(APPROVAL_NOW, []);
  assert.equal(unconfigured.createHold({ ...request, identityRequired: true, ownerIdentityClaim: claim }).code, "IDENTITY_ATTESTER_UNCONFIGURED");

  const wrongKeyClaim = identityClaim(attester, request, { role: "OWNER", publicKey: other.publicKeyPem });
  assert.equal(freshLifecycle.createHold({ ...request, identityRequired: true, ownerIdentityClaim: wrongKeyClaim }).code, "IDENTITY_KEY_MISMATCH");
  const wrongActorClaim = identityClaim(attester, request, { role: "OWNER", actorId: "owner-9" });
  assert.equal(freshLifecycle.createHold({ ...request, identityRequired: true, ownerIdentityClaim: wrongActorClaim }).code, "IDENTITY_ACTOR_MISMATCH");
  const wrongRoleClaim = signIdentityClaim({
    attesterId: "idp-1", actorId: "owner-1", role: "BACKUP", subjectId: "sub-alice",
    publicKey: owner.publicKeyPem, provider: "webauthn", assurance: "ATTESTED",
    evidenceDigest: "sha256:evidence-owner", requestDigest: holdRequestDigest(request),
    requestNonce: request.requestNonce,
    issuedAt: APPROVAL_NOW, expiresAt: APPROVAL_EXPIRES, privateKey: attester.privateKey,
  });
  assert.equal(freshLifecycle.createHold({ ...request, identityRequired: true, ownerIdentityClaim: wrongRoleClaim }).code, "INVALID_IDENTITY_ATTESTATION");
  const wrongRequestClaim = identityClaim(attester, identityRequest(owner, null, { amountCents: 999 }), { role: "OWNER" });
  assert.equal(freshLifecycle.createHold({ ...request, identityRequired: true, ownerIdentityClaim: wrongRequestClaim }).code, "INVALID_IDENTITY_ATTESTATION");
  const declaredClaim = { ...claim, assurance: "DECLARED" };
  assert.equal(freshLifecycle.createHold({ ...request, identityRequired: true, ownerIdentityClaim: declaredClaim }).code, "INVALID_IDENTITY_ATTESTATION");

  const expiredLifecycle = makeLifecycle("2026-12-24T01:00:00.000Z");
  assert.equal(expiredLifecycle.createHold({ ...request, identityRequired: true, ownerIdentityClaim: claim }).code, "IDENTITY_ATTESTATION_EXPIRED");
  assert.equal(freshLifecycle.listHolds().length, 0);
  assert.equal(lifecycle.listHolds().length, 1);
});

test("hold lifecycle: owner and backup cannot share the same verified human", () => {
  const attester = newKey();
  const owner = newKey();
  const backup = newKey();
  const lifecycle = createHoldLifecycle({
    now: () => APPROVAL_NOW,
    identityAttesters: [{ attesterId: "idp-1", publicKey: attester.publicKeyPem }],
  });
  const request = identityRequest(owner, backup);
  const ownerClaim = identityClaim(attester, request, { role: "OWNER", subjectId: "sub-same" });
  const backupClaim = identityClaim(attester, request, { role: "BACKUP", subjectId: "sub-same" });
  const duplicate = lifecycle.createHold({
    ...request,
    identityRequired: true,
    ownerIdentityClaim: ownerClaim,
    backupIdentityClaim: backupClaim,
  });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.code, "DUPLICATE_IDENTITY_SUBJECT");
  assert.equal(lifecycle.listHolds().length, 0);
});

test("hold lifecycle: identity-bound approvals fail when the attestation expires", () => {
  let clock = APPROVAL_NOW;
  const attester = newKey();
  const owner = newKey();
  const lifecycle = createHoldLifecycle({
    now: () => clock,
    identityAttesters: [{ attesterId: "idp-1", publicKey: attester.publicKeyPem }],
  });
  const request = identityRequest(owner, null);
  const created = lifecycle.createHold({
    ...request,
    identityRequired: true,
    ownerIdentityClaim: identityClaim(attester, request, { role: "OWNER" }),
  });
  assert.equal(created.ok, true);
  const ownerBinding = lifecycle.getHold(created.holdId).identityBindings.OWNER;
  const authority = approval(owner.privateKey, {
    action: "RELEASE", holdId: created.holdId, actorId: "owner-1", reason: "owner approved",
    expiresAt: "2026-12-24T03:00:00.000Z",
    identityBindingId: ownerBinding.bindingId, claimDigest: ownerBinding.claimDigest,
  });
  clock = APPROVAL_EXPIRES;
  const expired = lifecycle.releaseHold({ holdId: created.holdId, authority, reason: "owner approved" });
  assert.equal(expired.ok, false);
  assert.equal(expired.code, "IDENTITY_ATTESTATION_EXPIRED");
  assert.equal(lifecycle.getHold(created.holdId).state, "ACTIVE");
  // Rolling the same lifecycle clock backwards is now rejected fail-closed.
  clock = APPROVAL_NOW;
  const rolledBack = lifecycle.releaseHold({ holdId: created.holdId, authority, reason: "owner approved" });
  assert.equal(rolledBack.ok, false);
  assert.equal(rolledBack.code, "CLOCK_ROLLBACK");
  // A fresh lifecycle with a valid (non-rolled-back) clock can still release.
  const fresh = createHoldLifecycle({
    now: () => APPROVAL_NOW,
    identityAttesters: [{ attesterId: "idp-1", publicKey: attester.publicKeyPem }],
  });
  const freshCreated = fresh.createHold({
    ...request,
    identityRequired: true,
    ownerIdentityClaim: identityClaim(attester, request, { role: "OWNER" }),
  });
  const freshOwnerBinding = fresh.getHold(freshCreated.holdId).identityBindings.OWNER;
  const freshAuthority = approval(owner.privateKey, {
    action: "RELEASE", holdId: freshCreated.holdId, actorId: "owner-1", reason: "owner approved",
    expiresAt: "2026-12-24T03:00:00.000Z",
    identityBindingId: freshOwnerBinding.bindingId, claimDigest: freshOwnerBinding.claimDigest,
  });
  const released = fresh.releaseHold({ holdId: freshCreated.holdId, authority: freshAuthority, reason: "owner approved" });
  assert.equal(released.ok, true);
  assert.equal(released.state, "RELEASED");
});

test("hold lifecycle: rotation on an identity-bound hold requires a fresh claim for the same human", () => {
  const attester = newKey();
  const owner = newKey();
  const backup = newKey();
  const nextOwner = newKey();
  const lifecycle = createHoldLifecycle({
    now: () => APPROVAL_NOW,
    identityAttesters: [{ attesterId: "idp-1", publicKey: attester.publicKeyPem }],
  });
  const request = identityRequest(owner, backup);
  const created = lifecycle.createHold({
    ...request,
    identityRequired: true,
    ownerIdentityClaim: identityClaim(attester, request, { role: "OWNER" }),
    backupIdentityClaim: identityClaim(attester, request, { role: "BACKUP" }),
  });
  assert.equal(created.ok, true);
  const reason = "rotate owner key";
  const ownerBinding = lifecycle.getHold(created.holdId).identityBindings.OWNER;
  const rotateAuthority = approval(owner.privateKey, {
    action: "ROTATE_KEY", role: "OWNER", newPublicKey: nextOwner.publicKeyPem,
    holdId: created.holdId, actorId: "owner-1", reason,
    identityBindingId: ownerBinding.bindingId, claimDigest: ownerBinding.claimDigest,
  });
  const missingClaim = lifecycle.rotateAuthorityKey({
    holdId: created.holdId, role: "OWNER", newPublicKey: nextOwner.publicKeyPem,
    authority: rotateAuthority, reason,
  });
  assert.equal(missingClaim.ok, false);
  assert.equal(missingClaim.code, "HOLD_IDENTITY_UNVERIFIED");
  assert.equal(lifecycle.getHold(created.holdId).identityBindings.OWNER.keyId, holdKeyId(owner.publicKeyPem));

  const claimFor = (subjectId, holdId = created.holdId) => signIdentityClaim({
    attesterId: "idp-1", actorId: "owner-1", role: "OWNER", subjectId,
    publicKey: nextOwner.publicKeyPem, provider: "webauthn", assurance: "ATTESTED",
    evidenceDigest: "sha256:evidence-owner-rotated", holdId,
    issuedAt: APPROVAL_NOW, expiresAt: APPROVAL_EXPIRES, privateKey: attester.privateKey,
  });
  const wrongSubject = lifecycle.rotateAuthorityKey({
    holdId: created.holdId, role: "OWNER", newPublicKey: nextOwner.publicKeyPem,
    authority: rotateAuthority, newIdentityClaim: claimFor("sub-mallory"), reason,
  });
  assert.equal(wrongSubject.ok, false);
  assert.equal(wrongSubject.code, "IDENTITY_SUBJECT_MISMATCH");
  const wrongHold = lifecycle.rotateAuthorityKey({
    holdId: created.holdId, role: "OWNER", newPublicKey: nextOwner.publicKeyPem,
    authority: rotateAuthority, newIdentityClaim: claimFor("sub-alice", "hold_other"), reason,
  });
  assert.equal(wrongHold.ok, false);
  assert.equal(wrongHold.code, "INVALID_IDENTITY_ATTESTATION");

  const rotated = lifecycle.rotateAuthorityKey({
    holdId: created.holdId, role: "OWNER", newPublicKey: nextOwner.publicKeyPem,
    authority: rotateAuthority, newIdentityClaim: claimFor("sub-alice"), reason,
  });
  assert.equal(rotated.ok, true);
  assert.equal(rotated.subjectId, "sub-alice");
  const hold = lifecycle.getHold(created.holdId);
  assert.equal(hold.identityBindings.OWNER.status, "VERIFIED");
  assert.equal(hold.identityBindings.OWNER.keyId, holdKeyId(nextOwner.publicKeyPem));
  assert.equal(hold.identityBindings.OWNER.subjectId, "sub-alice");
  assert.equal(hold.identityEvents.at(-1).action, "ROTATE_KEY");
  assert.equal(hold.identityEvents.at(-1).newKeyId, holdKeyId(nextOwner.publicKeyPem));
  const oldKeyRelease = lifecycle.releaseHold({
    holdId: created.holdId, reason: "owner approved",
    authority: approval(owner.privateKey, {
      action: "RELEASE", holdId: created.holdId, actorId: "owner-1", reason: "owner approved",
    }),
  });
  assert.equal(oldKeyRelease.ok, false);
  assert.equal(oldKeyRelease.code, "HOLD_KEY_REVOKED");
  const rotatedBinding = hold.identityBindings.OWNER;
  const newKeyRelease = lifecycle.releaseHold({
    holdId: created.holdId, reason: "owner approved",
    authority: approval(nextOwner.privateKey, {
      action: "RELEASE", holdId: created.holdId, actorId: "owner-1", reason: "owner approved",
      identityBindingId: rotatedBinding.bindingId, claimDigest: rotatedBinding.claimDigest,
    }),
  });
  assert.equal(newKeyRelease.ok, true);
  assert.equal(newKeyRelease.state, "RELEASED");
});

test("hold lifecycle: identity binding and key revocation persist across reload", () => {
  const dir = mkdtempSync(join(tmpdir(), "cg-hold-identity-"));
  try {
    const storePath = join(dir, "holds.json");
    const attester = newKey();
    const owner = newKey();
    const backup = newKey();
    const attesters = [{ attesterId: "idp-1", publicKey: attester.publicKeyPem }];
    const lc1 = createHoldLifecycle({ storePath, now: () => APPROVAL_NOW, identityAttesters: attesters });
    const request = identityRequest(owner, backup);
    const created = lc1.createHold({
      ...request,
      identityRequired: true,
      ownerIdentityClaim: identityClaim(attester, request, { role: "OWNER" }),
      backupIdentityClaim: identityClaim(attester, request, { role: "BACKUP" }),
    });
    assert.equal(created.ok, true);
    const backupBinding = lc1.getHold(created.holdId).identityBindings.BACKUP;
    const revoked = lc1.revokeAuthorityKey({
      holdId: created.holdId, role: "OWNER", reason: "owner key compromised",
      authority: approval(backup.privateKey, {
        action: "REVOKE_KEY", role: "OWNER", holdId: created.holdId, actorId: "owner-2", reason: "owner key compromised",
        identityBindingId: backupBinding.bindingId, claimDigest: backupBinding.claimDigest,
      }),
    });
    assert.equal(revoked.ok, true);
    const lc2 = createHoldLifecycle({ storePath, now: () => APPROVAL_NOW, identityAttesters: attesters });
    const reloaded = lc2.getHold(created.holdId);
    assert.equal(reloaded.identityScheme, HOLD_IDENTITY_SCHEME);
    assert.equal(reloaded.identityBindings.OWNER.status, "KEY_INACTIVE");
    assert.equal(reloaded.identityBindings.OWNER.subjectId, "sub-alice");
    assert.equal(reloaded.identityBindings.BACKUP.status, "VERIFIED");
    assert.equal(reloaded.identityBindings.BACKUP.subjectId, "sub-bob");
    assert.equal(reloaded.identityEvents.length, 3);
    assert.equal(reloaded.identityEvents.at(-1).action, "REVOKE_KEY");
    const revokedRelease = lc2.releaseHold({
      holdId: created.holdId, reason: "owner approved",
      authority: approval(owner.privateKey, {
        action: "RELEASE", holdId: created.holdId, actorId: "owner-1", reason: "owner approved",
      }),
    });
    assert.equal(revokedRelease.ok, false);
    assert.equal(revokedRelease.code, "HOLD_KEY_REVOKED");
    const reloadedBackupBinding = lc2.getHold(created.holdId).identityBindings.BACKUP;
    const backupRelease = lc2.releaseHold({
      holdId: created.holdId, reason: "backup approved",
      authority: approval(backup.privateKey, {
        action: "RELEASE", holdId: created.holdId, actorId: "owner-2", reason: "backup approved",
        identityBindingId: reloadedBackupBinding.bindingId, claimDigest: reloadedBackupBinding.claimDigest,
      }),
    });
    assert.equal(backupRelease.ok, true);
    assert.equal(backupRelease.state, "RELEASED");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hold lifecycle: re-attestation refreshes the binding and invalidates old approvals", () => {
  const attester = newKey();
  const owner = newKey();
  const backup = newKey();
  const lifecycle = createHoldLifecycle({
    now: () => APPROVAL_NOW,
    identityAttesters: [{ attesterId: "idp-1", publicKey: attester.publicKeyPem }],
  });
  const request = identityRequest(owner, backup);
  const created = lifecycle.createHold({
    ...request,
    identityRequired: true,
    ownerIdentityClaim: identityClaim(attester, request, { role: "OWNER" }),
    backupIdentityClaim: identityClaim(attester, request, { role: "BACKUP" }),
  });
  assert.equal(created.ok, true);
  const hold = lifecycle.getHold(created.holdId);
  const oldBinding = hold.identityBindings.OWNER;
  const reason = "reattest owner identity";
  const reattestAuth = approval(owner.privateKey, {
    action: "REATTEST_IDENTITY", role: "OWNER", holdId: created.holdId, actorId: "owner-1", reason,
    identityBindingId: oldBinding.bindingId, claimDigest: oldBinding.claimDigest,
  });
  const claimFor = (fields = {}) => signIdentityClaim({
    attesterId: "idp-1", actorId: "owner-1", role: "OWNER", subjectId: "sub-alice",
    publicKey: owner.publicKeyPem, provider: "webauthn", assurance: "ATTESTED",
    evidenceDigest: "sha256:evidence-owner-reattested", holdId: created.holdId,
    issuedAt: APPROVAL_NOW, expiresAt: APPROVAL_EXPIRES, privateKey: attester.privateKey,
    ...fields,
  });
  const wrongSubject = lifecycle.reattestAuthorityIdentity({
    holdId: created.holdId, role: "OWNER", claim: claimFor({ subjectId: "sub-mallory" }),
    authority: reattestAuth, reason,
  });
  assert.equal(wrongSubject.ok, false);
  assert.equal(wrongSubject.code, "IDENTITY_SUBJECT_MISMATCH");
  const reattested = lifecycle.reattestAuthorityIdentity({
    holdId: created.holdId, role: "OWNER", claim: claimFor(), authority: reattestAuth, reason,
  });
  assert.equal(reattested.ok, true);
  assert.equal(reattested.subjectId, "sub-alice");
  assert.equal(reattested.keyId, holdKeyId(owner.publicKeyPem));
  assert.notEqual(reattested.bindingId, oldBinding.bindingId);
  assert.equal(reattested.previousBindingId, oldBinding.bindingId);
  assert.equal(hold.identityBindings.OWNER.status, "VERIFIED");
  assert.equal(hold.identityBindings.OWNER.bindingId, reattested.bindingId);
  assert.equal(hold.identityEvents.at(-1).action, "REATTEST_IDENTITY");
  assert.equal(hold.identityEvents.at(-1).previousBindingId, oldBinding.bindingId);

  const oldApproval = approval(owner.privateKey, {
    action: "RELEASE", holdId: created.holdId, actorId: "owner-1", reason: "owner approved",
    identityBindingId: oldBinding.bindingId, claimDigest: oldBinding.claimDigest,
  });
  const stale = lifecycle.releaseHold({ holdId: created.holdId, authority: oldApproval, reason: "owner approved" });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, "IDENTITY_BINDING_MISMATCH");
  const newBinding = hold.identityBindings.OWNER;
  const released = lifecycle.releaseHold({
    holdId: created.holdId, reason: "owner approved",
    authority: approval(owner.privateKey, {
      action: "RELEASE", holdId: created.holdId, actorId: "owner-1", reason: "owner approved",
      identityBindingId: newBinding.bindingId, claimDigest: newBinding.claimDigest,
    }),
  });
  assert.equal(released.ok, true);
  assert.equal(released.state, "RELEASED");
});

test("hold lifecycle: identity binding revocation blocks approvals and re-attestation persists", () => {
  const dir = mkdtempSync(join(tmpdir(), "cg-hold-revoke-identity-"));
  try {
    const storePath = join(dir, "holds.json");
    const attester = newKey();
    const owner = newKey();
    const backup = newKey();
    const attesters = [{ attesterId: "idp-1", publicKey: attester.publicKeyPem }];
    const lc1 = createHoldLifecycle({ storePath, now: () => APPROVAL_NOW, identityAttesters: attesters });
    const request = identityRequest(owner, backup);
    const created = lc1.createHold({
      ...request,
      identityRequired: true,
      ownerIdentityClaim: identityClaim(attester, request, { role: "OWNER" }),
      backupIdentityClaim: identityClaim(attester, request, { role: "BACKUP" }),
    });
    assert.equal(created.ok, true);
    const oldBinding = lc1.getHold(created.holdId).identityBindings.OWNER;
    const reason = "revoke owner identity";
    const revoked = lc1.revokeIdentityBinding({
      holdId: created.holdId, role: "OWNER", reason,
      authority: approval(owner.privateKey, {
        action: "REVOKE_IDENTITY", role: "OWNER", holdId: created.holdId, actorId: "owner-1", reason,
        identityBindingId: oldBinding.bindingId, claimDigest: oldBinding.claimDigest,
      }),
    });
    assert.equal(revoked.ok, true);
    assert.equal(revoked.status, "REVOKED");
    assert.equal(revoked.bindingId, oldBinding.bindingId);

    const lc2 = createHoldLifecycle({ storePath, now: () => APPROVAL_NOW, identityAttesters: attesters });
    const reloaded = lc2.getHold(created.holdId);
    assert.equal(reloaded.identityBindings.OWNER.status, "REVOKED");
    assert.equal(reloaded.identityEvents.at(-1).action, "REVOKE_IDENTITY");
    const blocked = lc2.releaseHold({
      holdId: created.holdId, reason: "owner approved",
      authority: approval(owner.privateKey, {
        action: "RELEASE", holdId: created.holdId, actorId: "owner-1", reason: "owner approved",
        identityBindingId: oldBinding.bindingId, claimDigest: oldBinding.claimDigest,
      }),
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, "IDENTITY_REVOKED");

    const reattestReason = "restore owner identity";
    const reattestAuth = approval(owner.privateKey, {
      action: "REATTEST_IDENTITY", role: "OWNER", holdId: created.holdId, actorId: "owner-1", reason: reattestReason,
      identityBindingId: oldBinding.bindingId, claimDigest: oldBinding.claimDigest,
    });
    const reattestClaim = signIdentityClaim({
      attesterId: "idp-1", actorId: "owner-1", role: "OWNER", subjectId: "sub-alice",
      publicKey: owner.publicKeyPem, provider: "webauthn", assurance: "ATTESTED",
      evidenceDigest: "sha256:evidence-owner-restored", holdId: created.holdId,
      issuedAt: APPROVAL_NOW, expiresAt: APPROVAL_EXPIRES, privateKey: attester.privateKey,
    });
    const restored = lc2.reattestAuthorityIdentity({
      holdId: created.holdId, role: "OWNER", claim: reattestClaim, authority: reattestAuth, reason: reattestReason,
    });
    assert.equal(restored.ok, true);
    assert.notEqual(restored.bindingId, oldBinding.bindingId);

    const lc3 = createHoldLifecycle({ storePath, now: () => APPROVAL_NOW, identityAttesters: attesters });
    const reloadedRestored = lc3.getHold(created.holdId);
    assert.equal(reloadedRestored.identityBindings.OWNER.status, "VERIFIED");
    assert.equal(reloadedRestored.identityBindings.OWNER.bindingId, restored.bindingId);
    const newBinding = reloadedRestored.identityBindings.OWNER;
    const released = lc3.releaseHold({
      holdId: created.holdId, reason: "owner approved",
      authority: approval(owner.privateKey, {
        action: "RELEASE", holdId: created.holdId, actorId: "owner-1", reason: "owner approved",
        identityBindingId: newBinding.bindingId, claimDigest: newBinding.claimDigest,
      }),
    });
    assert.equal(released.ok, true);
    assert.equal(released.state, "RELEASED");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hold lifecycle: identityStatusResolver gates approvals and fails closed", () => {
  const attester = newKey();
  const owner = newKey();
  let resolverResult = { status: "ACTIVE", checkedAt: APPROVAL_NOW };
  const calls = [];
  const lifecycle = createHoldLifecycle({
    now: () => APPROVAL_NOW,
    identityAttesters: [{ attesterId: "idp-1", publicKey: attester.publicKeyPem }],
    identityStatusResolver: (binding) => {
      calls.push(binding);
      if (resolverResult instanceof Error) throw resolverResult;
      return resolverResult;
    },
  });
  const request = identityRequest(owner, null);
  const created = lifecycle.createHold({
    ...request,
    identityRequired: true,
    ownerIdentityClaim: identityClaim(attester, request, { role: "OWNER" }),
  });
  assert.equal(created.ok, true);
  const binding = lifecycle.getHold(created.holdId).identityBindings.OWNER;
  const authority = approval(owner.privateKey, {
    action: "RELEASE", holdId: created.holdId, actorId: "owner-1", reason: "owner approved",
    identityBindingId: binding.bindingId, claimDigest: binding.claimDigest,
  });
  const cases = [
    [{ status: "REVOKED", checkedAt: APPROVAL_NOW }, "IDENTITY_REVOKED"],
    [{ status: "UNKNOWN", checkedAt: APPROVAL_NOW }, "IDENTITY_STATUS_UNAVAILABLE"],
    [{ status: "BOGUS", checkedAt: APPROVAL_NOW }, "IDENTITY_STATUS_UNAVAILABLE"],
    [{ status: "EXPIRED", checkedAt: APPROVAL_NOW }, "IDENTITY_ATTESTATION_EXPIRED"],
    [new Error("resolver down"), "IDENTITY_STATUS_UNAVAILABLE"],
    [null, "IDENTITY_STATUS_UNAVAILABLE"],
  ];
  for (const [result, code] of cases) {
    resolverResult = result;
    const denied = lifecycle.releaseHold({ holdId: created.holdId, authority, reason: "owner approved" });
    assert.equal(denied.ok, false);
    assert.equal(denied.code, code);
    assert.equal(lifecycle.getHold(created.holdId).state, "ACTIVE");
  }
  assert.equal(calls.length, cases.length);
  assert.equal(calls[0].subjectId, "sub-alice");
  resolverResult = { status: "ACTIVE", checkedAt: APPROVAL_NOW };
  const released = lifecycle.releaseHold({ holdId: created.holdId, authority, reason: "owner approved" });
  assert.equal(released.ok, true);
  assert.equal(released.state, "RELEASED");
});

test("hold lifecycle: identity claim signer validates inputs and digests bind the holder", () => {
  const attester = newKey();
  const owner = newKey();
  const other = newKey();
  const request = identityRequest(owner, null);
  const requestDigest = holdRequestDigest(request);
  const base = {
    attesterId: "idp-1", actorId: "owner-1", role: "OWNER", subjectId: "sub-alice",
    publicKey: owner.publicKeyPem, provider: "webauthn", assurance: "ATTESTED",
    evidenceDigest: "sha256:evidence-owner", requestDigest, requestNonce: request.requestNonce,
    issuedAt: APPROVAL_NOW, expiresAt: APPROVAL_EXPIRES, privateKey: attester.privateKey,
  };
  assert.notEqual(requestDigest, holdRequestDigest(identityRequest(owner, null, { amountCents: 101 })));
  assert.notEqual(requestDigest, holdRequestDigest(identityRequest(other, null)));
  assert.notEqual(requestDigest, holdRequestDigest(identityRequest(owner, null, { requestNonce: "req-nonce-2" })));
  assert.notEqual(identityClaimDigest({ ...base, requestNonce: "req-nonce-2" }), identityClaimDigest(base));
  assert.throws(() => signIdentityClaim({ ...base, assurance: "DECLARED" }), /assurance/);
  assert.throws(() => signIdentityClaim({ ...base, role: "ADMIN" }), /role/);
  assert.throws(() => signIdentityClaim({ ...base, subjectId: "" }), /subjectId/);
  assert.throws(() => signIdentityClaim({ ...base, evidenceDigest: "" }), /evidenceDigest/);
  assert.throws(() => signIdentityClaim({ ...base, requestDigest: null }), /holdId or requestDigest/);
  assert.throws(() => signIdentityClaim({ ...base, holdId: "hold_1" }), /holdId or requestDigest/);
  assert.throws(() => signIdentityClaim({ ...base, requestNonce: null }), /requestNonce/);
  assert.throws(() => signIdentityClaim({ ...base, holdId: "hold_1", requestDigest: null, requestNonce: request.requestNonce }), /only valid/);
  assert.throws(() => signIdentityClaim({ ...base, keyId: holdKeyId(other.publicKeyPem) }), /keyId does not match/);
  assert.throws(() => approval(owner.privateKey, {
    action: "RELEASE", holdId: "hold_x", actorId: "owner-1", identityBindingId: "idb_1",
  }), /provided together/);
  const claim = signIdentityClaim(base);
  assert.equal(claim.keyId, holdKeyId(owner.publicKeyPem));
  assert.equal(claim.requestDigest, requestDigest);
  assert.notEqual(identityClaimDigest({ ...claim, subjectId: "sub-bob" }), identityClaimDigest(claim));
  assert.notEqual(identityClaimDigest({ ...claim, actorId: "owner-2" }), identityClaimDigest(claim));
});

test("agent-gate: hold lifecycle integration status is reference-implemented and honest", () => {
  assert.deepEqual(HOLD_FIELDS, ["holdId", "ownerId", "backupOwnerId", "expiresAt", "escalationAt"]);
  const s = holdLifecycleStatus();
  assert.equal(s.automaticExpiry, "IMPLEMENTED_REFERENCE");
  assert.equal(s.humanEscalation, "IMPLEMENTED_REFERENCE");
  assert.equal(s.namedOwner, "IMPLEMENTED_REFERENCE");
  assert.equal(s.documentedAuthority, "IMPLEMENTED_REFERENCE");
  assert.equal(s.reviewQueue, "IMPLEMENTED_REFERENCE_FILE_BACKED");
  assert.equal(s.slaEnforcement, "IMPLEMENTED_REFERENCE");
  assert.equal(s.kmsProviderInterface, "IMPLEMENTED_REFERENCE");
  assert.equal(s.identityStatusFeed, "IMPLEMENTED_REFERENCE_OFFLINE");
  assert.equal(s.webauthnOidcReferenceVerifier, "IMPLEMENTED_REFERENCE_OFFLINE");
  assert.equal(s.agentGateIntegration, "IMPLEMENTED_REFERENCE");
  assert.equal(s.productionHostedServices, "NOT_BUILT");
  assert.equal(s.externalAdoption, 0);
});