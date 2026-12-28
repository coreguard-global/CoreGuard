import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify } from "node:crypto";
import { createKeystore, generateAndAddKey, decryptPrivateKey, rotateKey, revokeKey, resolvePublicKey, toTrustAnchors, saveKeystore, loadKeystore, expireKeys } from "../../packages/agent-commerce/prod/keystore.mjs";

test("local encrypted keystore: generate, decrypt/sign, rotate, revoke, resolve", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"cg-ks-"));
  const file = path.join(dir,"ks.json");
  const pass = "test-passphrase-123";
  const ks = createKeystore({ tenantId:"t1", providerId:"prov1", passphrase: pass });
  generateAndAddKey(ks,{ keyId:"k1", passphrase:pass });
  saveKeystore(file, ks);
  const ks2 = loadKeystore(file);
  const privPem = decryptPrivateKey(ks2,{ keyId:"k1", passphrase:pass });
  const priv = createPrivateKey(privPem);
  const data = Buffer.from("hello");
  const sig = cryptoSign(null, data, priv);
  const pub = createPublicKey(ks2.keys[0].public_key_pem);
  assert.equal(cryptoVerify(null, data, pub, sig), true);

  // wrong passphrase fails
  assert.throws(() => decryptPrivateKey(ks2,{ keyId:"k1", passphrase:"wrong-passphrase" }));

  // rotate
  rotateKey(ks2,{ oldKeyId:"k1", newKeyId:"k2", passphrase:pass, overlapUntil:"2099-01-01T00:00:00Z" });
  const r2 = resolvePublicKey(ks2,{ keyId:"k2", atIso:"2026-01-01T00:00:00Z" });
  assert.equal(r2.ok, true);
  const anchors = toTrustAnchors(ks2);
  assert.equal(anchors.k2.status, "active");

  // revoke
  revokeKey(ks2,{ keyId:"k1", reason:"compromised" });
  const r1 = resolvePublicKey(ks2,{ keyId:"k1", atIso:"2026-01-01T00:00:00Z" });
  assert.equal(r1.ok, false);
  assert.equal(r1.code, "KEY_REVOKED");

  // expire (k1 already revoked; k2 has no expiry so remains resolvable)
  const expired = expireKeys(ks2,{ clock: () => Date.parse("2099-02-01T00:00:00Z") });
  const r2e = resolvePublicKey(ks2,{ keyId:"k2", atIso:"2099-02-01T00:00:00Z" });
  assert.equal(r2e.ok, true);
  assert.deepEqual(expired, []); // k1 revoked (not active/rotating), k2 no expires_at
});
