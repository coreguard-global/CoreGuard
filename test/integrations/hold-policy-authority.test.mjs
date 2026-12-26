import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import {
  createPolicySnapshot, signHoldDecision, verifyHoldDecision, evaluateHoldDecisions, actionHash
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
