/**
 * DETE Phase 5 — cryptographic authenticity battery (prototype scope).
 * Expectations pinned from the design before running. Keys are throwaway
 * per-test; nothing is persisted. A valid signature proves endorsement of
 * a digest by a key holder — never that an execution happened.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { generateKeys, signRecord, verifyRecord, signDigest, verifyDigest, DETE_AUTH_ALG } from "../../packages/agent-commerce/dete-auth.mjs";

const sha = (s) => `sha256:${createHash("sha256").update(s, "utf8").digest("hex")}`;

test("valid signature verifies; tampered digest/signature/key all refuse", () => {
  const k = generateKeys();
  const digest = sha("ledger-record-1");
  const bundle = signRecord(k.privatePem, k.keyId, digest);
  assert.equal(bundle.alg, DETE_AUTH_ALG);
  assert.equal(verifyRecord(bundle, k.publicPem).ok, true);
  // tampered digest
  assert.equal(verifyRecord({ ...bundle, digest: sha("ledger-record-2") }, k.publicPem).ok, false);
  // tampered signature byte
  const sig = Buffer.from(bundle.signature, "base64"); sig[0] ^= 1;
  assert.equal(verifyRecord({ ...bundle, signature: sig.toString("base64") }, k.publicPem).ok, false);
  // wrong public key
  const other = generateKeys();
  assert.equal(verifyRecord(bundle, other.publicPem).ok, false);
  // cross-keyId replay: signature made under key A presented with key B's id
  const cross = signDigest(k.privatePem, other.keyId, digest);
  assert.equal(verifyDigest(k.publicPem, other.keyId, digest, cross), false);
  // algorithm pinning: forged alg label refuses even with valid signature
  assert.equal(verifyRecord({ ...bundle, alg: "none" }, k.publicPem).ok, false);
});

test("malformed inputs fail closed (never throw into a pass)", () => {
  const k = generateKeys();
  assert.equal(verifyDigest(k.publicPem, k.keyId, "not-a-digest", "AAAA"), false);
  assert.equal(verifyDigest(k.publicPem, k.keyId, sha("x"), "!!!not-base64!!!"), false);
  assert.equal(verifyDigest("not a pem", k.keyId, sha("x"), "AAAA"), false);
  assert.equal(verifyRecord(null, k.publicPem).ok, false);
  assert.equal(verifyRecord({}, k.publicPem).ok, false);
  assert.throws(() => signDigest(k.privatePem, k.keyId, "bad"));
});

test("rotation: old signatures verify under old key, new under new; revocation is caller policy", () => {
  const k1 = generateKeys();
  const k2 = generateKeys();
  const d1 = sha("record-old");
  const d2 = sha("record-new");
  const b1 = signRecord(k1.privatePem, k1.keyId, d1);
  const b2 = signRecord(k2.privatePem, k2.keyId, d2);
  assert.equal(verifyRecord(b1, k1.publicPem).ok, true);
  assert.equal(verifyRecord(b2, k2.publicPem).ok, true);
  assert.notEqual(k1.keyId, k2.keyId);
  // After rotation, old-key signatures still verify cryptographically;
  // revoking k1 is a policy decision (allowlist check), demonstrated here:
  const allowlist = new Set([k2.keyId]);
  assert.equal(allowlist.has(b1.keyId), false, "revoked key must be rejected by policy even though crypto verifies");
  assert.equal(allowlist.has(b2.keyId), true);
});
