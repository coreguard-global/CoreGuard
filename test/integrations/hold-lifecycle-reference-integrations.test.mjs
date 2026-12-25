import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { generateKeyPairSync } from "node:crypto";

import { evaluate, resolveHoldIntegration, holdLifecycleStatus, VERDICT, REASON } from "../../packages/agent-gate/index.mjs";
import { createHoldLifecycle, signHoldApproval, holdKeyId } from "../../packages/hold-lifecycle/index.mjs";
import {
  createHoldReviewQueue,
  evaluateHoldSla,
  enforceHoldSla,
  createLocalFileKmsProvider,
  signIdentityStatusFeed,
  verifyIdentityStatusFeed,
  checkIdentityStatusInFeed,
  signOidcReferenceToken,
  verifyOidcReferenceToken,
  signWebAuthnReferenceAssertion,
  verifyWebAuthnReferenceAssertion,
  identityClaimFromVerifiedOidc,
  approvalFromVerifiedWebAuthn,
} from "../../packages/hold-lifecycle/reference-integrations.mjs";

function tmp(name) { return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cg-hold-")), name); }

test("hold review queue: enqueue/ack/escalate/resolve and SLA breach fail-closed", () => {
  const q = createHoldReviewQueue({ storePath: tmp("q.json"), now: () => "2026-12-25T00:00:00.000Z" });
  const enq = q.enqueue({ holdId: "h1", ownerId: "owner-1", backupOwnerId: "owner-2", reasonCodes: ["EXPIRY_MISSING"], sla: { ackWithinMs: 1000, resolveWithinMs: 2000, escalateOnBreach: true } });
  assert.equal(enq.ok, true);
  assert.equal(enq.item.status, "OPEN");
  const ack = q.ack({ holdId: "h1", actorId: "owner-1", note: "seen" });
  assert.equal(ack.ok, true);
  assert.equal(ack.item.status, "ACKED");

  const q2 = createHoldReviewQueue({ storePath: tmp("q2.json"), now: () => "2026-12-25T00:00:00.000Z" });
  q2.enqueue({ holdId: "h2", ownerId: "owner-1", backupOwnerId: "owner-2", reasonCodes: ["X"], sla: { ackWithinMs: 1000, resolveWithinMs: 2000, escalateOnBreach: true } });
  const enforced = enforceHoldSla({ queue: q2, now: "2026-12-25T00:00:05.000Z" });
  assert.equal(enforced.ok, true);
  assert.equal(enforced.breached, true);
  assert.equal(enforced.breaches[0].ackBreached, true);
  const got = q2.get("h2");
  assert.equal(got.ok, true);
  assert.equal(got.item.status, "ESCALATED"); // auto-escalated on breach

  const badAck = q2.ack({ holdId: "h2", actorId: "stranger" });
  assert.equal(badAck.ok, false);
  assert.equal(badAck.code, "UNAUTHORIZED_ACTOR");
});

test("KMS reference provider: sign/rotate/revoke and fail closed when revoked", () => {
  const kms = createLocalFileKmsProvider({ storePath: tmp("kms.json"), now: () => "2026-12-25T00:00:00.000Z" });
  const pub = kms.getPublicKeyPem();
  const kid = kms.getKeyId();
  assert.ok(pub.includes("BEGIN PUBLIC KEY"));
  const sig = kms.signDigest("hello");
  assert.equal(sig.ok, true);
  assert.equal(sig.keyId, kid);
  const rot = kms.rotate();
  assert.equal(rot.ok, true);
  assert.notEqual(rot.keyId, kid);
  const rev = kms.revoke();
  assert.equal(rev.ok, true);
  const sig2 = kms.signDigest("hello");
  assert.equal(sig2.ok, false);
  assert.equal(sig2.code, "KMS_KEY_NOT_ACTIVE");
});

test("identity status feed: signed feed verifies and revoked/suspended/unknown fail closed", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const priv = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const pub = publicKey.export({ type: "spki", format: "pem" }).toString();
  const feed = signIdentityStatusFeed({
    privateKeyPem: priv,
    body: { feedId: "f1", issuedAt: "2026-12-25T00:00:00.000Z", expiresAt: "2026-12-26T00:00:00.000Z", subjects: [{ subjectId: "sub-1", status: "ACTIVE" }, { subjectId: "sub-2", status: "REVOKED" }] },
  });
  const v = verifyIdentityStatusFeed({ feed, attesterPublicKeyPem: pub, now: "2026-12-25T01:00:00.000Z" });
  assert.equal(v.ok, true);
  assert.equal(checkIdentityStatusInFeed({ feed: v, subjectId: "sub-1" }).ok, true);
  assert.equal(checkIdentityStatusInFeed({ feed: v, subjectId: "sub-2" }).code, "IDENTITY_STATUS_REVOKED");
  assert.equal(checkIdentityStatusInFeed({ feed: v, subjectId: "missing" }).code, "IDENTITY_STATUS_UNKNOWN");
  // tampered
  const bad = { ...feed, body: { ...feed.body, subjects: [{ subjectId: "sub-2", status: "ACTIVE" }] } };
  assert.equal(verifyIdentityStatusFeed({ feed: bad, attesterPublicKeyPem: pub, now: "2026-12-25T01:00:00.000Z" }).ok, false);
});

test("OIDC reference verifier: verifies signed token and fails closed on mismatch/expiry", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const priv = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const pub = publicKey.export({ type: "spki", format: "pem" }).toString();
  const { token } = signOidcReferenceToken({ privateKeyPem: priv, payload: { iss: "https://issuer.example", sub: "user-1", aud: "coreguard", nonce: "n1", iat: Math.floor(Date.parse("2026-12-25T00:00:00Z")/1000), exp: Math.floor(Date.parse("2026-12-25T01:00:00Z")/1000) } });
  const ok = verifyOidcReferenceToken({ token, issuer: "https://issuer.example", audience: "coreguard", nonce: "n1", issuerPublicKeyPem: pub, now: "2026-12-25T00:10:00.000Z" });
  assert.equal(ok.ok, true);
  assert.equal(ok.subject, "user-1");
  const badAud = verifyOidcReferenceToken({ token, issuer: "https://issuer.example", audience: "other", nonce: "n1", issuerPublicKeyPem: pub, now: "2026-12-25T00:10:00.000Z" });
  assert.equal(badAud.ok, false);
  const expired = verifyOidcReferenceToken({ token, issuer: "https://issuer.example", audience: "coreguard", nonce: "n1", issuerPublicKeyPem: pub, now: "2026-12-25T02:00:00.000Z" });
  assert.equal(expired.code, "OIDC_TOKEN_EXPIRED");
});

test("WebAuthn reference verifier: verifies assertion and fails closed on wrong challenge/origin", () => {
  const { privateKey } = generateKeyPairSync("ed25519");
  const priv = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const assertion = signWebAuthnReferenceAssertion({ challenge: "c1", origin: "https://coreguard.local", rpId: "coreguard.local", credentialId: "cred-1", privateKeyPem: priv });
  const ok = verifyWebAuthnReferenceAssertion({ assertion, expectedChallenge: "c1", expectedOrigin: "https://coreguard.local", expectedRpId: "coreguard.local", credentialPublicKeyPem: assertion.publicKeyPem });
  assert.equal(ok.ok, true);
  const bad = verifyWebAuthnReferenceAssertion({ assertion, expectedChallenge: "wrong", expectedOrigin: "https://coreguard.local", expectedRpId: "coreguard.local", credentialPublicKeyPem: assertion.publicKeyPem });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "WEBAUTHN_CHALLENGE_MISMATCH");
});

test("agent-gate integration: HOLD enqueues review item + SLA and can be resolved via lifecycle", () => {
  const now = "2026-12-25T00:00:00.000Z";
  const owner = generateKeyPairSync("ed25519");
  const ownerPriv = owner.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const ownerPub = owner.publicKey.export({ type: "spki", format: "pem" }).toString();
  const lifecycle = createHoldLifecycle({ now: () => now });
  const queue = createHoldReviewQueue({ storePath: tmp("q3.json"), now: () => now });

  const decision = evaluate({
    intent: { agentId: "a1", source: "GASRC", destination: "GADST", amount: "1.00", asset: "USDC", network: "testnet", memo: "m", createdAt: now, expiresAt: "bad", nonce: 1 },
    policy: { version: "AGENT-POLICY/1", network: "testnet", assets: ["USDC"], recipients: ["GADST"], agents: ["a1"], perTxMax: "10.00", windowMax: "100.00", windowSpent: "0.00", windowId: "w1", requireMemo: true },
    now,
    holdLifecycle: lifecycle,
    holdRequest: { holdId: "hold-1", jobId: "job-1", amountCents: 100, ownerId: "owner-1", backupOwnerId: "owner-2", expiresAt: "2026-12-25T00:10:00.000Z", escalationAt: "2026-12-25T00:05:00.000Z", applicationId: "agent-gate", ownerPublicKey: ownerPub, backupOwnerPublicKey: ownerPub, reviewQueue: queue, slaPolicy: { ackWithinMs: 60000, resolveWithinMs: 300000 } },
  });
  assert.equal(decision.verdict, VERDICT.HOLD);
  assert.ok(decision.hold.holdId.startsWith("hold_"));
  const holdId = decision.hold.holdId;
  assert.equal(decision.holdIntegration.integration, "REFERENCE_IN_PROCESS");
  assert.equal(decision.holdIntegration.queueItem.status, "OPEN");
  assert.ok(decision.holdIntegration.sla.ackDeadline);

  // resolve through integrated helper
  const auth = signHoldApproval({ action: "RELEASE", holdId, actorId: "owner-1", reason: "manual review ok", issuedAt: now, expiresAt: "2026-12-25T00:30:00.000Z", privateKey: ownerPriv });
  const resolved = resolveHoldIntegration({ holdLifecycle: lifecycle, reviewQueue: queue, action: "RELEASE", holdId, actorId: "owner-1", reason: "manual review ok", authority: auth });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.lifecycle.state, "RELEASED");
  assert.equal(resolved.queue.item.status, "RESOLVED");
});
