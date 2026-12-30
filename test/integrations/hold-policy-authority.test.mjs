import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import {
  createPolicySnapshot, signHoldDecision, verifyHoldDecision, evaluateHoldDecisions, actionHash, verifyPolicySnapshot,
  signPolicySnapshotIssuer, verifyPolicySnapshotIssuer, digestObject
} from "../../packages/hold-lifecycle/policy-authority.mjs";

function kp() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKeyPem: publicKey.export({ type:"spki", format:"pem" }),
    privateKeyPem: privateKey.export({ type:"pkcs8", format:"pem" }),
  };
}

const now = "2026-12-26T00:00:00.000Z";
const later = "2026-12-26T01:00:00.000Z";

test("policy-bound hold: owner RELEASE vs backup HOLD => HOLD + DISAGREEMENT_RECORDED (policy wins, not title)", () => {
  const owner = kp();
  const backup = kp();
  const action = { type:"PAYOUT", amount:"99.00", currency:"USD", to:"merchant-1" };
  const snap = createPolicySnapshot({
    holdId:"hold-1", action, createdAt: now,
    policy: { quorum:{ type:"ROLE_THRESHOLD", required:[{role:"OWNER",count:1}] }, disagreementRule:"HOLD_ON_CONFLICT", allowRoles:["OWNER","BACKUP"] }
  });
  const release = signHoldDecision({ holdId:"hold-1", actionHash:snap.actionHash, policySnapshotDigest:snap.snapshotDigest, actorId:"owner-1", role:"OWNER", keyId:"k-owner", privateKeyPem:owner.privateKeyPem, decision:"RELEASE", reason:"verified", issuedAt:now, expiresAt:later });
  const block = signHoldDecision({ holdId:"hold-1", actionHash:snap.actionHash, policySnapshotDigest:snap.snapshotDigest, actorId:"backup-1", role:"BACKUP", keyId:"k-backup", privateKeyPem:backup.privateKeyPem, decision:"HOLD", reason:"suspicious", issuedAt:now, expiresAt:later });
  const out = evaluateHoldDecisions({ policySnapshot:snap, decisions:[release, block], now, keyRegistry:{ "OWNER:owner-1:k-owner":{publicKeyPem:owner.publicKeyPem,status:"ACTIVE"}, "BACKUP:backup-1:k-backup":{publicKeyPem:backup.publicKeyPem,status:"ACTIVE"} } });
  assert.equal(out.ok, true);
  assert.equal(out.state, "HOLD");
  assert.equal(out.code, "POLICY_CONFLICT");
  assert.equal(out.releaseAuthorized, false);
  assert.ok(out.events.some(e => e.type === "DISAGREEMENT_RECORDED"));
  assert.equal(out.evidence.releases.length, 1);
  assert.equal(out.evidence.blocks.length, 1);
});

test("policy-bound hold: backup RELEASE vs owner HOLD => HOLD (no title wins)", () => {
  const owner = kp(); const backup = kp();
  const snap = createPolicySnapshot({ holdId:"hold-2", action:{x:1}, createdAt:now, policy:{ quorum:{type:"ROLE_THRESHOLD",required:[{role:"OWNER",count:1}]}, disagreementRule:"HOLD_ON_CONFLICT", allowRoles:["OWNER","BACKUP"] } });
  const release = signHoldDecision({ holdId:"hold-2", actionHash:snap.actionHash, policySnapshotDigest:snap.snapshotDigest, actorId:"backup-1", role:"BACKUP", keyId:"k-backup", privateKeyPem:backup.privateKeyPem, decision:"RELEASE", reason:"ok", issuedAt:now, expiresAt:later });
  const block = signHoldDecision({ holdId:"hold-2", actionHash:snap.actionHash, policySnapshotDigest:snap.snapshotDigest, actorId:"owner-1", role:"OWNER", keyId:"k-owner", privateKeyPem:owner.privateKeyPem, decision:"HOLD", reason:"wait", issuedAt:now, expiresAt:later });
  const out = evaluateHoldDecisions({ policySnapshot:snap, decisions:[release, block], now, keyRegistry:{ "OWNER:owner-1:k-owner":{publicKeyPem:owner.publicKeyPem,status:"ACTIVE"}, "BACKUP:backup-1:k-backup":{publicKeyPem:backup.publicKeyPem,status:"ACTIVE"} } });
  assert.equal(out.state, "HOLD");
  assert.equal(out.code, "POLICY_CONFLICT");
});

test("quorum satisfied with no conflict => RELEASE_AUTHORIZED", () => {
  const owner = kp();
  const snap = createPolicySnapshot({ holdId:"hold-3", action:{x:2}, createdAt:now, policy:{ quorum:{type:"ROLE_THRESHOLD",required:[{role:"OWNER",count:1}]}, disagreementRule:"HOLD_ON_CONFLICT", allowRoles:["OWNER","BACKUP"] } });
  const release = signHoldDecision({ holdId:"hold-3", actionHash:snap.actionHash, policySnapshotDigest:snap.snapshotDigest, actorId:"owner-1", role:"OWNER", keyId:"k-owner", privateKeyPem:owner.privateKeyPem, decision:"RELEASE", reason:"ok", issuedAt:now, expiresAt:later });
  const out = evaluateHoldDecisions({ policySnapshot:snap, decisions:[release], now, keyRegistry:{ "OWNER:owner-1:k-owner":{publicKeyPem:owner.publicKeyPem,status:"ACTIVE"} } });
  assert.equal(out.state, "RELEASE_AUTHORIZED");
  assert.equal(out.releaseAuthorized, true);
  assert.ok(out.events.some(e => e.type === "QUORUM_SATISFIED"));

  // CORE-SHIELD-001 CS-005: cross-role independence when the policy requires it.
  const backup = kp();
  const indepSnap = createPolicySnapshot({ holdId:"hold-3i", action:{x:2}, createdAt:now, policy:{ quorum:{type:"ROLE_THRESHOLD",required:[{role:"OWNER",count:1},{role:"BACKUP",count:1}]}, disagreementRule:"HOLD_ON_CONFLICT", allowRoles:["OWNER","BACKUP"], requireIndependentRoles:true } });
  const vote = (snapshot, role, actorId, keyId, key) => signHoldDecision({ holdId:snapshot.holdId, actionHash:snapshot.actionHash, policySnapshotDigest:snapshot.snapshotDigest, actorId, role, keyId, privateKeyPem:key.privateKeyPem, decision:"RELEASE", reason:"ok", issuedAt:now, expiresAt:later });
  const runIndep = (backupId, backupKey) => evaluateHoldDecisions({
    policySnapshot: indepSnap,
    decisions: [vote(indepSnap,"OWNER","owner-1","k-owner",owner), vote(indepSnap,"BACKUP",backupId,"k-backup",backupKey)],
    now,
    keyRegistry: { "OWNER:owner-1:k-owner":{publicKeyPem:owner.publicKeyPem,status:"ACTIVE"}, [`BACKUP:${backupId}:k-backup`]:{publicKeyPem:backupKey.publicKeyPem,status:"ACTIVE"} },
  });
  assert.equal(runIndep("backup-1", backup).state, "RELEASE_AUTHORIZED");
  for (const [backupId, backupKey] of [["owner-1", backup], ["backup-1", owner], ["owner-1", owner]]) {
    const blocked = runIndep(backupId, backupKey);
    assert.equal(blocked.state, "HOLD");
    assert.equal(blocked.code, "ROLE_INDEPENDENCE_VIOLATION");
    assert.equal(blocked.releaseAuthorized, false);
  }
  // The legacy snapshot without the flag still allows shared principals unless the caller opts in.
  const legacy = evaluateHoldDecisions({
    policySnapshot: snap,
    decisions: [vote(snap,"OWNER","owner-1","k-owner",owner)],
    now,
    keyRegistry: { "OWNER:owner-1:k-owner":{publicKeyPem:owner.publicKeyPem,status:"ACTIVE"} },
    requireIndependentRoles: true,
  });
  assert.equal(legacy.state, "RELEASE_AUTHORIZED");
});

test("action hash mismatch is rejected (approval not reusable on different action)", () => {
  const owner = kp();
  const snap = createPolicySnapshot({ holdId:"hold-4", action:{amount:"99.00"}, createdAt:now, policy:{ quorum:{type:"ROLE_THRESHOLD",required:[{role:"OWNER",count:1}]}, disagreementRule:"HOLD_ON_CONFLICT", allowRoles:["OWNER"] } });
  const otherHash = actionHash({amount:"999.00"});
  const release = signHoldDecision({ holdId:"hold-4", actionHash:otherHash, policySnapshotDigest:snap.snapshotDigest, actorId:"owner-1", role:"OWNER", keyId:"k-owner", privateKeyPem:owner.privateKeyPem, decision:"RELEASE", reason:"ok", issuedAt:now, expiresAt:later });
  const out = evaluateHoldDecisions({ policySnapshot:snap, decisions:[release], now, keyRegistry:{ "OWNER:owner-1:k-owner":{publicKeyPem:owner.publicKeyPem,status:"ACTIVE"} } });
  assert.equal(out.state, "HOLD");
  assert.equal(out.code, "QUORUM_NOT_MET");
  assert.equal(out.rejected[0].code, "ACTION_HASH_MISMATCH");
});

test("policy snapshot mismatch / tamper is rejected", () => {
  const owner = kp();
  const snap = createPolicySnapshot({ holdId:"hold-5", action:{x:1}, createdAt:now, policy:{ quorum:{type:"ROLE_THRESHOLD",required:[{role:"OWNER",count:1}]}, disagreementRule:"HOLD_ON_CONFLICT", allowRoles:["OWNER"] } });
  const release = signHoldDecision({ holdId:"hold-5", actionHash:snap.actionHash, policySnapshotDigest:"sha256:"+"0".repeat(64), actorId:"owner-1", role:"OWNER", keyId:"k-owner", privateKeyPem:owner.privateKeyPem, decision:"RELEASE", reason:"ok", issuedAt:now, expiresAt:later });
  const out = evaluateHoldDecisions({ policySnapshot:snap, decisions:[release], now, keyRegistry:{ "OWNER:owner-1:k-owner":{publicKeyPem:owner.publicKeyPem,status:"ACTIVE"} } });
  assert.equal(out.rejected[0].code, "POLICY_SNAPSHOT_MISMATCH");
});

test("expired or bad signature / revoked key rejected", () => {
  const owner = kp();
  const snap = createPolicySnapshot({ holdId:"hold-6", action:{x:1}, createdAt:now, policy:{ quorum:{type:"ROLE_THRESHOLD",required:[{role:"OWNER",count:1}]}, disagreementRule:"HOLD_ON_CONFLICT", allowRoles:["OWNER"] } });
  const expired = signHoldDecision({ holdId:"hold-6", actionHash:snap.actionHash, policySnapshotDigest:snap.snapshotDigest, actorId:"owner-1", role:"OWNER", keyId:"k-owner", privateKeyPem:owner.privateKeyPem, decision:"RELEASE", reason:"ok", issuedAt:"2026-12-25T00:00:00.000Z", expiresAt:"2026-12-25T01:00:00.000Z" });
  const out1 = evaluateHoldDecisions({ policySnapshot:snap, decisions:[expired], now, keyRegistry:{ "OWNER:owner-1:k-owner":{publicKeyPem:owner.publicKeyPem,status:"ACTIVE"} } });
  assert.equal(out1.rejected[0].code, "APPROVAL_EXPIRED");

  const good = signHoldDecision({ holdId:"hold-6", actionHash:snap.actionHash, policySnapshotDigest:snap.snapshotDigest, actorId:"owner-1", role:"OWNER", keyId:"k-owner", privateKeyPem:owner.privateKeyPem, decision:"RELEASE", reason:"ok", issuedAt:now, expiresAt:later });
  const out2 = evaluateHoldDecisions({ policySnapshot:snap, decisions:[good], now, keyRegistry:{ "OWNER:owner-1:k-owner":{publicKeyPem:owner.publicKeyPem,status:"REVOKED"} } });
  assert.equal(out2.rejected[0].code, "HOLD_KEY_REVOKED");
});

test("holdId mismatch rejected (no replay across holds)", () => {
  const owner = kp();
  const snap = createPolicySnapshot({ holdId:"hold-7", action:{x:1}, createdAt:now, policy:{ quorum:{type:"ROLE_THRESHOLD",required:[{role:"OWNER",count:1}]}, disagreementRule:"HOLD_ON_CONFLICT", allowRoles:["OWNER"] } });
  const release = signHoldDecision({ holdId:"hold-OTHER", actionHash:snap.actionHash, policySnapshotDigest:snap.snapshotDigest, actorId:"owner-1", role:"OWNER", keyId:"k-owner", privateKeyPem:owner.privateKeyPem, decision:"RELEASE", reason:"ok", issuedAt:now, expiresAt:later });
  const out = evaluateHoldDecisions({ policySnapshot:snap, decisions:[release], now, keyRegistry:{ "OWNER:owner-1:k-owner":{publicKeyPem:owner.publicKeyPem,status:"ACTIVE"} } });
  assert.equal(out.rejected[0].code, "HOLD_ID_MISMATCH");
});

const ESC_ACTION = { type:"PAYOUT", amount:"250.00", currency:"USD", to:"merchant-9" };
const ESC_EXPIRES = "2026-12-26T03:00:00.000Z";
const ESC_DECISION_EXPIRES = "2026-12-26T06:00:00.000Z";

function escalationFixture({ holdId = "hold-esc", action = ESC_ACTION, escalation = {} } = {}) {
  const keys = {
    owner: kp(),
    backup: kp(),
    esc1: kp(),
    esc2: kp(),
    esc3: kp(),
    rogue: kp(),
  };
  const escalationQuorum = {
    required: 2,
    expiresAt: ESC_EXPIRES,
    members: [
      { actorId:"esc-1", keyId:"k-esc-1" },
      { actorId:"esc-2", keyId:"k-esc-2" },
      { actorId:"esc-3", keyId:"k-esc-3" },
    ],
    ...escalation,
  };
  const snap = createPolicySnapshot({
    holdId,
    action,
    createdAt: now,
    policy: {
      quorum: { type:"ROLE_THRESHOLD", required:[{ role:"OWNER", count:1 }] },
      disagreementRule: "HOLD_ON_CONFLICT",
      allowRoles: ["OWNER", "BACKUP"],
      originalAuthority: { ownerId:"owner-1", backupOwnerId:"backup-1", ownerKeyId:"k-owner", backupKeyId:"k-backup" },
      escalationQuorum,
    },
  });
  const keyRegistry = {
    "OWNER:owner-1:k-owner": { publicKeyPem: keys.owner.publicKeyPem, status:"ACTIVE" },
    "BACKUP:backup-1:k-backup": { publicKeyPem: keys.backup.publicKeyPem, status:"ACTIVE" },
    "ESCALATION:esc-1:k-esc-1": { publicKeyPem: keys.esc1.publicKeyPem, status:"ACTIVE" },
    "ESCALATION:esc-2:k-esc-2": { publicKeyPem: keys.esc2.publicKeyPem, status:"ACTIVE" },
    "ESCALATION:esc-3:k-esc-3": { publicKeyPem: keys.esc3.publicKeyPem, status:"ACTIVE" },
    "ESCALATION:esc-rogue:k-rogue": { publicKeyPem: keys.rogue.publicKeyPem, status:"ACTIVE" },
  };
  function sign(keyName, role, actorId, keyId, decision, {
    issuedAt = now,
    expiresAt = ESC_DECISION_EXPIRES,
    reason = decision,
    targetHoldId = snap.holdId,
    targetActionHash = snap.actionHash,
    targetSnapshotDigest = snap.snapshotDigest,
  } = {}) {
    return signHoldDecision({
      holdId: targetHoldId,
      actionHash: targetActionHash,
      policySnapshotDigest: targetSnapshotDigest,
      actorId, role, keyId,
      privateKeyPem: keys[keyName].privateKeyPem,
      decision, reason, issuedAt, expiresAt,
    });
  }
  return { snap, keys, keyRegistry, sign };
}

function ownerRelease(f) {
  return f.sign("owner", "OWNER", "owner-1", "k-owner", "RELEASE", { issuedAt: now, expiresAt: ESC_DECISION_EXPIRES });
}

function backupBlock(f) {
  return f.sign("backup", "BACKUP", "backup-1", "k-backup", "HOLD", { issuedAt: now, expiresAt: ESC_DECISION_EXPIRES });
}

test("escalation quorum: frozen at snapshot creation, independent of owner/backup, and strictly higher", () => {
  const base = {
    quorum: { type:"ROLE_THRESHOLD", required:[{ role:"OWNER", count:1 }] },
    originalAuthority: { ownerId:"owner-1", backupOwnerId:"backup-1" },
  };
  assert.throws(() => createPolicySnapshot({
    holdId:"hold-e0", action:ESC_ACTION, createdAt:now,
    policy: { ...base, escalationQuorum: { required:2, expiresAt:ESC_EXPIRES, members:["owner-1", "esc-1"] } },
  }), /share no members/);
  assert.throws(() => createPolicySnapshot({
    holdId:"hold-e0", action:ESC_ACTION, createdAt:now,
    policy: { ...base, escalationQuorum: { required:2, expiresAt:ESC_EXPIRES, members:["esc-1", "backup-1"] } },
  }), /share no members/);
  assert.throws(() => createPolicySnapshot({
    holdId:"hold-e0", action:ESC_ACTION, createdAt:now,
    policy: { ...base, escalationQuorum: { required:1, expiresAt:ESC_EXPIRES, members:["esc-1", "esc-2"] } },
  }), /strictly higher/);
  assert.throws(() => createPolicySnapshot({
    holdId:"hold-e0", action:ESC_ACTION, createdAt:now,
    policy: { ...base, escalationQuorum: { required:2, expiresAt:ESC_EXPIRES, members:["esc-1"] } },
  }), /cannot exceed/);
  assert.throws(() => createPolicySnapshot({
    holdId:"hold-e0", action:ESC_ACTION, createdAt:now,
    policy: { ...base, escalationQuorum: { required:2, expiresAt:now, members:["esc-1", "esc-2"] } },
  }), /after snapshot createdAt/);
  assert.throws(() => createPolicySnapshot({
    holdId:"hold-e0", action:ESC_ACTION, createdAt:now,
    policy: { quorum:base.quorum, escalationQuorum:{ required:2, expiresAt:ESC_EXPIRES, members:["esc-1", "esc-2"] } },
  }), /originalAuthority/);
  const fixture = escalationFixture();
  assert.equal(verifyPolicySnapshot(fixture.snap).ok, true);
});

test("escalation quorum: release over objection binds to hold/action/snapshot and preserves the original disagreement", () => {
  const f = escalationFixture();
  const release = ownerRelease(f);
  const block = backupBlock(f);
  const escRelease1 = f.sign("esc1", "ESCALATION", "esc-1", "k-esc-1", "RELEASE", { issuedAt:"2026-12-26T00:10:00.000Z", expiresAt:ESC_DECISION_EXPIRES });
  const escRelease2 = f.sign("esc2", "ESCALATION", "esc-2", "k-esc-2", "RELEASE", { issuedAt:"2026-12-26T00:15:00.000Z", expiresAt:ESC_DECISION_EXPIRES });
  const out = evaluateHoldDecisions({
    policySnapshot: f.snap,
    decisions: [release, block, escRelease1, escRelease2],
    keyRegistry: f.keyRegistry,
    now: "2026-12-26T00:20:00.000Z",
  });
  assert.equal(out.ok, true);
  assert.equal(out.state, "RELEASE_AUTHORIZED");
  assert.equal(out.decision, "ALLOW");
  assert.equal(out.code, "ESCALATION_RELEASE_OVER_OBJECTION");
  assert.equal(out.releaseAuthorized, true);
  assert.equal(out.overObjection, true);
  assert.equal(out.evidence.releases.length, 1);
  assert.equal(out.evidence.blocks.length, 1);
  assert.equal(out.evidence.blocks[0].decisionDigest, block.decisionDigest);
  assert.equal(out.evidence.escalation.releases.length, 2);
  assert.deepEqual(out.evidence.disagreement.blockingDecisionDigests, [block.decisionDigest]);
  assert.deepEqual(out.evidence.disagreement.releaseDecisionDigests, [release.decisionDigest]);
  assert.ok(out.events.some((e) => e.type === "DISAGREEMENT_RECORDED"));
  assert.ok(out.events.some((e) => e.type === "ESCALATION_QUORUM_SATISFIED"));
  assert.ok(out.events.some((e) => e.type === "RELEASE_OVER_OBJECTION" && e.originalObjectionDigests.includes(block.decisionDigest)));
});

test("escalation quorum: disputants, non-members, duplicate signers, and wrong frozen keys cannot satisfy it", () => {
  const f = escalationFixture();
  const release = ownerRelease(f);
  const block = backupBlock(f);
  const escRelease1 = f.sign("esc1", "ESCALATION", "esc-1", "k-esc-1", "RELEASE", { issuedAt:"2026-12-26T00:05:00.000Z" });
  const duplicateEsc1 = f.sign("esc1", "ESCALATION", "esc-1", "k-esc-1", "RELEASE", { issuedAt:"2026-12-26T00:06:00.000Z", reason:"second vote from same member" });
  const ownerAsEscalation = f.sign("owner", "ESCALATION", "owner-1", "k-owner", "RELEASE");
  const backupAsEscalation = f.sign("backup", "ESCALATION", "backup-1", "k-backup", "RELEASE");
  const rogueRelease = f.sign("rogue", "ESCALATION", "esc-rogue", "k-rogue", "RELEASE");
  const wrongFrozenKey = f.sign("esc2", "ESCALATION", "esc-1", "k-esc-2", "RELEASE");
  f.keyRegistry["ESCALATION:esc-1:k-esc-2"] = { publicKeyPem: f.keys.esc2.publicKeyPem, status:"ACTIVE" };
  const out = evaluateHoldDecisions({
    policySnapshot: f.snap,
    decisions: [release, block, escRelease1, duplicateEsc1, ownerAsEscalation, backupAsEscalation, rogueRelease, wrongFrozenKey],
    keyRegistry: f.keyRegistry,
    now: "2026-12-26T00:20:00.000Z",
  });
  assert.equal(out.state, "HOLD");
  assert.equal(out.code, "ESCALATION_PENDING");
  assert.equal(out.releaseAuthorized, false);
  assert.deepEqual(out.evidence.escalation.qualifiedReleaseActorIds, ["esc-1"]);
  const codes = out.rejected.map((r) => r.code);
  assert.ok(codes.includes("ESCALATION_NOT_FROZEN_MEMBER"));
  assert.ok(codes.includes("ESCALATION_KEY_NOT_FROZEN"));
  assert.equal(out.evidence.blocks[0].decisionDigest, block.decisionDigest);
});

test("escalation quorum: time-box expiry fails closed as EXPIRED and late approval cannot revive it", () => {
  const f = escalationFixture();
  const release = ownerRelease(f);
  const block = backupBlock(f);
  const escRelease1 = f.sign("esc1", "ESCALATION", "esc-1", "k-esc-1", "RELEASE", { issuedAt:"2026-12-26T02:55:00.000Z" });
  const lateEscRelease2 = f.sign("esc2", "ESCALATION", "esc-2", "k-esc-2", "RELEASE", { issuedAt:ESC_EXPIRES });
  const out = evaluateHoldDecisions({
    policySnapshot: f.snap,
    decisions: [release, block, escRelease1, lateEscRelease2],
    keyRegistry: f.keyRegistry,
    now: "2026-12-26T03:01:00.000Z",
  });
  assert.equal(out.ok, true);
  assert.equal(out.state, "EXPIRED");
  assert.equal(out.decision, "HOLD");
  assert.equal(out.code, "ESCALATION_WINDOW_EXPIRED");
  assert.equal(out.releaseAuthorized, false);
  assert.equal(out.neverAllowed, true);
  assert.equal(out.evidence.blocks[0].decisionDigest, block.decisionDigest);
  assert.ok(out.rejected.some((r) => r.code === "ESCALATION_DECISION_AFTER_EXPIRY" && r.actorId === "esc-2"));
  assert.ok(out.events.some((e) => e.type === "ESCALATION_EXPIRED"));
  assert.ok(out.events.some((e) => e.type === "DISAGREEMENT_RECORDED"));
});

test("escalation quorum: unresolved at the deadline expires as not-released even with zero votes", () => {
  const f = escalationFixture();
  const out = evaluateHoldDecisions({
    policySnapshot: f.snap,
    decisions: [ownerRelease(f), backupBlock(f)],
    keyRegistry: f.keyRegistry,
    now: ESC_EXPIRES,
  });
  assert.equal(out.state, "EXPIRED");
  assert.equal(out.decision, "HOLD");
  assert.equal(out.releaseAuthorized, false);
  assert.equal(out.neverAllowed, true);
});

test("adversarial replay: escalation approval on hold A fails on hold B with same actionHash but different policySnapshotDigest", () => {
  const first = escalationFixture({ holdId:"hold-A" });
  const second = escalationFixture({ holdId:"hold-B", escalation:{ expiresAt:"2026-12-26T02:00:00.000Z" } });
  assert.equal(first.snap.actionHash, second.snap.actionHash);
  assert.notEqual(first.snap.snapshotDigest, second.snap.snapshotDigest);
  const escReleaseA1 = first.sign("esc1", "ESCALATION", "esc-1", "k-esc-1", "RELEASE", { issuedAt:"2026-12-26T00:10:00.000Z", expiresAt:ESC_DECISION_EXPIRES });
  const escReleaseA2 = first.sign("esc2", "ESCALATION", "esc-2", "k-esc-2", "RELEASE", { issuedAt:"2026-12-26T00:11:00.000Z", expiresAt:ESC_DECISION_EXPIRES });
  const secondRelease = second.sign("owner", "OWNER", "owner-1", "k-owner", "RELEASE", { issuedAt: now, expiresAt: ESC_DECISION_EXPIRES });
  const secondBlock = second.sign("backup", "BACKUP", "backup-1", "k-backup", "HOLD", { issuedAt: now, expiresAt: ESC_DECISION_EXPIRES });
  const out = evaluateHoldDecisions({
    policySnapshot: second.snap,
    decisions: [secondRelease, secondBlock, escReleaseA1, escReleaseA2],
    keyRegistry: second.keyRegistry,
    now: "2026-12-26T00:20:00.000Z",
  });
  assert.equal(out.state, "HOLD");
  assert.equal(out.releaseAuthorized, false);
  assert.equal(out.code, "ESCALATION_PENDING");
  assert.equal(out.evidence.escalation.releases.length, 0);
  assert.equal(out.evidence.blocks[0].decisionDigest, secondBlock.decisionDigest);
  assert.equal(out.rejected.filter((r) => r.code === "POLICY_SNAPSHOT_MISMATCH").length, 2);
});

test("escalation snapshot: tampering or adding escalation authority after creation is rejected", () => {
  const f = escalationFixture();
  const tampered = JSON.parse(JSON.stringify(f.snap));
  tampered.policy.escalationQuorum.required = 1;
  const tamperedCheck = verifyPolicySnapshot(tampered);
  assert.equal(tamperedCheck.ok, false);
  assert.equal(tamperedCheck.code, "POLICY_SNAPSHOT_TAMPERED");
  const outTampered = evaluateHoldDecisions({
    policySnapshot: tampered,
    decisions: [ownerRelease(f), backupBlock(f)],
    keyRegistry: f.keyRegistry,
    now,
  });
  assert.equal(outTampered.ok, false);
  assert.equal(outTampered.code, "POLICY_SNAPSHOT_TAMPERED");

  const base = createPolicySnapshot({
    holdId:"hold-no-escalation", action:ESC_ACTION, createdAt:now,
    policy: { quorum:{ type:"ROLE_THRESHOLD", required:[{ role:"OWNER", count:1 }] }, allowRoles:["OWNER","BACKUP"], originalAuthority:{ ownerId:"owner-1", backupOwnerId:"backup-1" } },
  });
  const added = JSON.parse(JSON.stringify(base));
  added.policy.escalationQuorum = { required:2, expiresAt:ESC_EXPIRES, members:[{ actorId:"esc-1", keyId:null }, { actorId:"esc-2", keyId:null }] };
  assert.equal(verifyPolicySnapshot(added).code, "POLICY_SNAPSHOT_TAMPERED");
});

test("escalation quorum: activation requires a real original disagreement; escalation votes alone cannot release", () => {
  const f = escalationFixture();
  const escRelease1 = f.sign("esc1", "ESCALATION", "esc-1", "k-esc-1", "RELEASE");
  const escRelease2 = f.sign("esc2", "ESCALATION", "esc-2", "k-esc-2", "RELEASE");
  const out = evaluateHoldDecisions({
    policySnapshot: f.snap,
    decisions: [escRelease1, escRelease2],
    keyRegistry: f.keyRegistry,
    now,
  });
  assert.equal(out.state, "HOLD");
  assert.equal(out.releaseAuthorized, false);
  assert.equal(out.code, "QUORUM_NOT_MET");
});

test("escalation quorum: votes cast before expiry but evaluated after expiry must NOT release (fail closed)", () => {
  const f = escalationFixture();
  const owner = ownerRelease(f);
  const backup = backupBlock(f);
  // both escalation releases issued before window expiry (ESC_EXPIRES=03:00:00Z), decisions themselves still valid
  const escRelease1 = f.sign("esc1", "ESCALATION", "esc-1", "k-esc-1", "RELEASE", { issuedAt:"2026-12-26T00:10:00.000Z", expiresAt:"2026-12-26T04:00:00.000Z" });
  const escRelease2 = f.sign("esc2", "ESCALATION", "esc-2", "k-esc-2", "RELEASE", { issuedAt:"2026-12-26T00:15:00.000Z", expiresAt:"2026-12-26T04:00:00.000Z" });
  // evaluated AFTER escalationQuorum.expiresAt (03:00:00Z) even though quorum was reached by votes
  const out = evaluateHoldDecisions({
    policySnapshot: f.snap,
    decisions: [owner, backup, escRelease1, escRelease2],
    keyRegistry: f.keyRegistry,
    now: "2026-12-26T03:00:01.000Z",
  });
  assert.equal(out.state, "EXPIRED");
  assert.equal(out.decision, "HOLD");
  assert.equal(out.code, "ESCALATION_WINDOW_EXPIRED");
  assert.equal(out.releaseAuthorized, false);
  assert.equal(out.neverAllowed, true);
  assert.ok(out.events.some((e) => e.type === "ESCALATION_EXPIRED"));
  assert.ok(!out.events.some((e) => e.type === "RELEASE_OVER_OBJECTION"));
});


test("escalation quorum: approval signed before expiry but recorded after expiry holds (recording time decides)", () => {
  const f = escalationFixture();
  const owner = ownerRelease(f);
  const backup = backupBlock(f);
  // Both escalation approvals are signed before the 03:00:00Z window deadline.
  const escRelease1 = f.sign("esc1", "ESCALATION", "esc-1", "k-esc-1", "RELEASE", { issuedAt:"2026-12-26T02:59:00.000Z", expiresAt:"2026-12-26T04:00:00.000Z" });
  const escRelease2 = f.sign("esc2", "ESCALATION", "esc-2", "k-esc-2", "RELEASE", { issuedAt:"2026-12-26T02:59:30.000Z", expiresAt:"2026-12-26T04:00:00.000Z" });
  // The system first records/evaluates them after expiry. Even two valid
  // pre-expiry signatures cannot unlock the expired window.
  const out = evaluateHoldDecisions({
    policySnapshot: f.snap,
    decisions: [owner, backup, escRelease1, escRelease2],
    keyRegistry: f.keyRegistry,
    now: "2026-12-26T03:00:01.000Z",
  });
  assert.equal(out.state, "EXPIRED");
  assert.equal(out.decision, "HOLD");
  assert.equal(out.code, "ESCALATION_WINDOW_EXPIRED");
  assert.equal(out.releaseAuthorized, false);
  assert.equal(out.neverAllowed, true);
  assert.equal(out.evidence.escalation.qualifiedReleaseActorIds.length, 2);
  assert.ok(out.events.some((e) => e.type === "ESCALATION_EXPIRED"));
  assert.ok(!out.events.some((e) => e.type === "RELEASE_OVER_OBJECTION"));
});

test("escalation quorum: modified action is a new hold/snapshot; original approvals cannot amend it", () => {
  const original = escalationFixture({ holdId:"hold-esc-modified" });
  const modifiedAction = { ...ESC_ACTION, amount:"2500.00" };
  const modified = escalationFixture({ holdId:"hold-esc-modified", action: modifiedAction });
  assert.notEqual(original.snap.actionHash, modified.snap.actionHash);
  assert.notEqual(original.snap.snapshotDigest, modified.snap.snapshotDigest);

  const oldRelease = ownerRelease(original);
  const oldBlock = backupBlock(original);
  const oldEsc1 = original.sign("esc1", "ESCALATION", "esc-1", "k-esc-1", "RELEASE", { issuedAt:"2026-12-26T00:10:00.000Z", expiresAt:ESC_DECISION_EXPIRES });
  const oldEsc2 = original.sign("esc2", "ESCALATION", "esc-2", "k-esc-2", "RELEASE", { issuedAt:"2026-12-26T00:15:00.000Z", expiresAt:ESC_DECISION_EXPIRES });
  // Also sign escalation approvals against the new snapshot digest but the
  // old actionHash, to prove the actionHash binding is enforced directly.
  const newSnapshotOldAction1 = modified.sign("esc1", "ESCALATION", "esc-1", "k-esc-1", "RELEASE", { issuedAt:"2026-12-26T00:16:00.000Z", expiresAt:ESC_DECISION_EXPIRES, targetActionHash:original.snap.actionHash });
  const newSnapshotOldAction2 = modified.sign("esc2", "ESCALATION", "esc-2", "k-esc-2", "RELEASE", { issuedAt:"2026-12-26T00:17:00.000Z", expiresAt:ESC_DECISION_EXPIRES, targetActionHash:original.snap.actionHash });

  const out = evaluateHoldDecisions({
    policySnapshot: modified.snap,
    decisions: [ownerRelease(modified), backupBlock(modified), oldRelease, oldBlock, oldEsc1, oldEsc2, newSnapshotOldAction1, newSnapshotOldAction2],
    keyRegistry: modified.keyRegistry,
    now: "2026-12-26T00:20:00.000Z",
  });
  assert.equal(out.state, "HOLD");
  assert.equal(out.code, "ESCALATION_PENDING");
  assert.equal(out.releaseAuthorized, false);
  assert.equal(out.evidence.escalation.releases.length, 0);
  assert.equal(out.rejected.filter((r) => r.code === "POLICY_SNAPSHOT_MISMATCH").length, 4);
  assert.equal(out.rejected.filter((r) => r.code === "ACTION_HASH_MISMATCH").length, 2);
});

test("escalation snapshot: duplicate escalation signing keys rejected even when snapshot digest is recomputed", () => {
  const f = escalationFixture();
  const crafted = JSON.parse(JSON.stringify(f.snap));
  crafted.policy.escalationQuorum.members[1].keyId = crafted.policy.escalationQuorum.members[0].keyId;
  const { snapshotDigest: _digest, issuer: _issuer, ...body } = crafted;
  crafted.snapshotDigest = digestObject(body);
  const check = verifyPolicySnapshot(crafted);
  assert.equal(check.ok, false);
  assert.equal(check.code, "ESCALATION_NOT_INDEPENDENT");
  const out = evaluateHoldDecisions({
    policySnapshot: crafted,
    decisions: [ownerRelease(f), backupBlock(f)],
    keyRegistry: f.keyRegistry,
    now: "2026-12-26T00:20:00.000Z",
  });
  assert.equal(out.ok, false);
  assert.equal(out.state, "HOLD");
  assert.equal(out.releaseAuthorized, false);
});

test("policy snapshot issuer signature: signed snapshot verifies; tamper/missing/wrong-key fails", () => {
  const issuer = kp();
  const now = "2026-12-26T00:00:00.000Z";
  const snap = createPolicySnapshot({
    holdId:"hold-iss-1", action:{x:1}, createdAt:now,
    policy:{ quorum:{type:"ROLE_THRESHOLD",required:[{role:"OWNER",count:1}]}, disagreementRule:"HOLD_ON_CONFLICT", allowRoles:["OWNER","BACKUP"] },
    issuer: { actorId:"policy-issuer-1", keyId:"k-iss-1", privateKeyPem: issuer.privateKeyPem, issuedAt: now }
  });
  assert.ok(snap.issuer);
  assert.equal(verifyPolicySnapshot(snap).ok, true);
  const v = verifyPolicySnapshotIssuer(snap, { publicKeyPem: issuer.publicKeyPem, now });
  assert.equal(v.ok, true);

  // tamper snapshotDigest/action binding => issuer digest mismatch
  const tampered = { ...snap, snapshotDigest: "deadbeef" };
  const vTampered = verifyPolicySnapshotIssuer(tampered, { publicKeyPem: issuer.publicKeyPem, now });
  assert.equal(vTampered.ok, false);
  assert.equal(vTampered.code, "ISSUER_DIGEST_MISMATCH");

  const other = kp();
  const vWrong = verifyPolicySnapshotIssuer(snap, { publicKeyPem: other.publicKeyPem, now });
  assert.equal(vWrong.ok, false);
  assert.equal(vWrong.code, "INVALID_POLICY_ISSUER_SIGNATURE");

  const noIssuer = createPolicySnapshot({ holdId:"hold-iss-2", action:{x:1}, createdAt:now, policy:{ quorum:{type:"ROLE_THRESHOLD",required:[{role:"OWNER",count:1}]}, disagreementRule:"HOLD_ON_CONFLICT", allowRoles:["OWNER","BACKUP"] } });
  const vMissing = verifyPolicySnapshotIssuer(noIssuer, { publicKeyPem: issuer.publicKeyPem, now });
  assert.equal(vMissing.ok, false);
  assert.equal(vMissing.code, "MISSING_POLICY_ISSUER_SIGNATURE");
});

test("evaluateHoldDecisions: requirePolicyIssuerSignature enforces independent issuer signature", () => {
  const issuer = kp();
  const owner = kp();
  const now = "2026-12-26T00:00:00.000Z";
  const basePolicy = { quorum:{type:"ROLE_THRESHOLD",required:[{role:"OWNER",count:1}]}, disagreementRule:"HOLD_ON_CONFLICT", allowRoles:["OWNER"] };
  const signed = createPolicySnapshot({ holdId:"hold-iss-3", action:{x:2}, createdAt:now, policy: basePolicy, issuer:{ actorId:"policy-issuer-1", keyId:"k-iss-1", privateKeyPem: issuer.privateKeyPem, issuedAt: now } });
  const release = signHoldDecision({ holdId: signed.holdId, actionHash: signed.actionHash, policySnapshotDigest: signed.snapshotDigest, actorId:"owner-1", role:"OWNER", keyId:"k-owner", privateKeyPem: owner.privateKeyPem, decision:"RELEASE", reason:"ok", issuedAt: now, expiresAt:"2026-12-26T00:10:00.000Z" });
  const keyRegistry = { "OWNER:owner-1:k-owner": { publicKeyPem: owner.publicKeyPem, status:"ACTIVE" } };
  const issuerRegistry = { "k-iss-1": { publicKeyPem: issuer.publicKeyPem } };

  const ok = evaluateHoldDecisions({ policySnapshot:signed, decisions:[release], keyRegistry, now, policyIssuerKeyRegistry: issuerRegistry, requirePolicyIssuerSignature: true });
  assert.equal(ok.state, "RELEASE_AUTHORIZED");

  const unsigned = createPolicySnapshot({ holdId:"hold-iss-4", action:{x:2}, createdAt:now, policy: basePolicy });
  const release2 = signHoldDecision({ holdId: unsigned.holdId, actionHash: unsigned.actionHash, policySnapshotDigest: unsigned.snapshotDigest, actorId:"owner-1", role:"OWNER", keyId:"k-owner", privateKeyPem: owner.privateKeyPem, decision:"RELEASE", reason:"ok", issuedAt: now, expiresAt:"2026-12-26T00:10:00.000Z" });
  const missing = evaluateHoldDecisions({ policySnapshot:unsigned, decisions:[release2], keyRegistry, now, policyIssuerKeyRegistry: issuerRegistry, requirePolicyIssuerSignature: true });
  assert.equal(missing.code, "MISSING_POLICY_ISSUER_SIGNATURE");
  assert.equal(missing.releaseAuthorized, false);

  const badRegistry = { "k-iss-1": { publicKeyPem: kp().publicKeyPem } };
  const bad = evaluateHoldDecisions({ policySnapshot:signed, decisions:[release], keyRegistry, now, policyIssuerKeyRegistry: badRegistry, requirePolicyIssuerSignature: true });
  assert.equal(bad.code, "INVALID_POLICY_ISSUER_SIGNATURE");
  assert.equal(bad.releaseAuthorized, false);
});

test("quorum counts distinct actors: duplicate/replayed owner releases cannot fill two seats", () => {
  const owner = kp();
  const snap = createPolicySnapshot({ holdId:"hold-dup-quorum", action:{x:3}, createdAt:now, policy:{ quorum:{type:"ROLE_THRESHOLD",required:[{role:"OWNER",count:2}]}, disagreementRule:"HOLD_ON_CONFLICT", allowRoles:["OWNER"] } });
  const releaseA = signHoldDecision({ holdId:"hold-dup-quorum", actionHash:snap.actionHash, policySnapshotDigest:snap.snapshotDigest, actorId:"owner-1", role:"OWNER", keyId:"k-owner", privateKeyPem:owner.privateKeyPem, decision:"RELEASE", reason:"first", issuedAt:now, expiresAt:later });
  const releaseB = signHoldDecision({ holdId:"hold-dup-quorum", actionHash:snap.actionHash, policySnapshotDigest:snap.snapshotDigest, actorId:"owner-1", role:"OWNER", keyId:"k-owner", privateKeyPem:owner.privateKeyPem, decision:"RELEASE", reason:"second", issuedAt:now, expiresAt:later });
  const keyRegistry = { "OWNER:owner-1:k-owner":{publicKeyPem:owner.publicKeyPem,status:"ACTIVE"} };
  const out = evaluateHoldDecisions({ policySnapshot:snap, decisions:[releaseA, releaseA, releaseB], now, keyRegistry });
  assert.equal(out.state, "HOLD");
  assert.equal(out.code, "QUORUM_NOT_MET");
  assert.equal(out.releaseAuthorized, false);
});

test("policy snapshot expiry is enforced and decisions issued after expiry are rejected", () => {
  const owner = kp();
  const policyExpires = "2026-12-26T00:05:00.000Z";
  const policy = { quorum:{type:"ROLE_THRESHOLD",required:[{role:"OWNER",count:1}]}, disagreementRule:"HOLD_ON_CONFLICT", allowRoles:["OWNER"], expiresAt:policyExpires };
  assert.throws(() => createPolicySnapshot({ holdId:"hold-bad-exp", action:{x:4}, createdAt:now, policy:{ ...policy, expiresAt:now } }), /after snapshot createdAt/);
  const snap = createPolicySnapshot({ holdId:"hold-policy-exp", action:{x:4}, createdAt:now, policy });
  const keyRegistry = { "OWNER:owner-1:k-owner":{publicKeyPem:owner.publicKeyPem,status:"ACTIVE"} };
  const release = signHoldDecision({ holdId:"hold-policy-exp", actionHash:snap.actionHash, policySnapshotDigest:snap.snapshotDigest, actorId:"owner-1", role:"OWNER", keyId:"k-owner", privateKeyPem:owner.privateKeyPem, decision:"RELEASE", reason:"ok", issuedAt:now, expiresAt:later });
  const afterExpiry = evaluateHoldDecisions({ policySnapshot:snap, decisions:[release], now:policyExpires, keyRegistry });
  assert.equal(afterExpiry.state, "EXPIRED");
  assert.equal(afterExpiry.decision, "HOLD");
  assert.equal(afterExpiry.code, "POLICY_EXPIRED");
  assert.equal(afterExpiry.releaseAuthorized, false);
  assert.equal(afterExpiry.neverAllowed, true);
  const late = signHoldDecision({ holdId:"hold-policy-exp", actionHash:snap.actionHash, policySnapshotDigest:snap.snapshotDigest, actorId:"owner-1", role:"OWNER", keyId:"k-owner", privateKeyPem:owner.privateKeyPem, decision:"RELEASE", reason:"late", issuedAt:policyExpires, expiresAt:later });
  const beforeExpiry = evaluateHoldDecisions({ policySnapshot:snap, decisions:[late], now:"2026-12-26T00:04:30.000Z", keyRegistry });
  assert.equal(beforeExpiry.state, "HOLD");
  assert.equal(beforeExpiry.releaseAuthorized, false);
  assert.equal(beforeExpiry.rejected[0].code, "DECISION_AFTER_POLICY_EXPIRY");
});

test("policy decisions require role-bound key registry entries (no actor-only fallback)", () => {
  const owner = kp();
  const snap = createPolicySnapshot({ holdId:"hold-role-key", action:{x:5}, createdAt:now, policy:{ quorum:{type:"ROLE_THRESHOLD",required:[{role:"OWNER",count:1}]}, disagreementRule:"HOLD_ON_CONFLICT", allowRoles:["OWNER","BACKUP"] } });
  const release = signHoldDecision({ holdId:"hold-role-key", actionHash:snap.actionHash, policySnapshotDigest:snap.snapshotDigest, actorId:"owner-1", role:"OWNER", keyId:"k-owner", privateKeyPem:owner.privateKeyPem, decision:"RELEASE", reason:"ok", issuedAt:now, expiresAt:later });
  const out = evaluateHoldDecisions({ policySnapshot:snap, decisions:[release], now, keyRegistry:{ "owner-1:k-owner":{publicKeyPem:owner.publicKeyPem,status:"ACTIVE"} } });
  assert.equal(out.state, "HOLD");
  assert.equal(out.releaseAuthorized, false);
  assert.equal(out.rejected[0].code, "UNKNOWN_KEY");
});
