// Lifecycle tests for the SoftHSM2 / PKCS#11-shaped key provider adapter.
// The default backend is an in-process PKCS#11-shaped simulator. These tests do
// NOT exercise a physical HSM or a real SoftHSM2 token.
import assert from "node:assert/strict";
import test from "node:test";

import { assertKeyProvider, KEY_PROVIDER_METHODS, KmsReferenceError } from "../../examples/key-management-resilience/provider-interface.mjs";
import { createSimulatedSoftHsmProvider } from "../../examples/key-management-resilience/softhsm-pkcs11-provider.mjs";

function makeProvider(t, extra = {}) {
  const provider = createSimulatedSoftHsmProvider({ providerId: "test-softhsm-sim", ...extra });
  t.after(() => provider.dispose());
  return provider;
}

function codeOf(fn) {
  try {
    fn();
  } catch (error) {
    return error?.code ?? String(error);
  }
  return "NO_ERROR";
}

test("pkcs11 adapter satisfies the provider interface contract", (t) => {
  const provider = makeProvider(t);
  assert.equal(assertKeyProvider(provider), provider);
  for (const method of KEY_PROVIDER_METHODS) assert.equal(typeof provider[method], "function");
  assert.equal(provider.exportPrivateKey, undefined);
  assert.equal(provider.getPrivateKey, undefined);
  assert.equal(provider._backend.simulation, true);
  const meta = provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  const serialized = JSON.stringify([meta, provider.getKey("sign-1"), provider.getPublicKey("sign-1"), provider.listKeys()]);
  assert.ok(!serialized.includes("PRIVATE KEY"));
  assert.ok(!("handle" in meta.versions[0]));
  assert.ok(meta.versions[0].publicKeyPem.includes("BEGIN PUBLIC KEY"));
  const envelope = provider.createKey({ keyId: "env-1", usage: "ENVELOPE" });
  assert.equal(envelope.versions[0].algorithm, "AES-256-GCM");
  assert.throws(() => provider.getPublicKey("env-1"), (e) => e instanceof KmsReferenceError && e.code === "KEY_USAGE_MISMATCH");
});

test("pkcs11 adapter key lifecycle: sign, verify, rotate and historical verification", (t) => {
  const provider = makeProvider(t);
  provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  const first = provider.sign({ keyId: "sign-1", data: "receipt-v1" });
  assert.equal(first.version, 1);
  assert.equal(provider.verify({ keyId: "sign-1", data: "receipt-v1", signature: first.signature }).ok, true);
  assert.equal(provider.verify({ keyId: "sign-1", data: "tampered", signature: first.signature }).code, "SIGNATURE_INVALID");
  const rotated = provider.rotateKey("sign-1");
  assert.equal(rotated.activeVersion, 2);
  assert.equal(rotated.versions[0].status, "RETIRED");
  assert.equal(rotated.versions[1].status, "ACTIVE");
  const oldCheck = provider.verify({ keyId: "sign-1", version: 1, data: "receipt-v1", signature: first.signature });
  assert.equal(oldCheck.ok, true);
  assert.equal(oldCheck.keyStatus, "RETIRED");
  assert.equal(provider.verify({ keyId: "sign-1", version: 2, data: "receipt-v1", signature: first.signature }).code, "SIGNATURE_INVALID");
  assert.equal(codeOf(() => provider.sign({ keyId: "sign-1", version: 1, data: "x" })), "KEY_VERSION_NOT_ACTIVE");
  const second = provider.sign({ keyId: "sign-1", data: "receipt-v2" });
  assert.equal(second.version, 2);
  assert.notEqual(second.signature, first.signature);
  assert.equal(provider.getKey("sign-1").versions.length, 2);
});

test("pkcs11 adapter revoked key fails closed for sign, rotate, wrap, unwrap and verify", (t) => {
  const events = [];
  const provider = makeProvider(t, { audit: (e) => events.push(e) });
  provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  provider.createKey({ keyId: "env-1", usage: "ENVELOPE" });
  const sig = provider.sign({ keyId: "sign-1", data: "receipt" });
  assert.equal(provider.verify({ keyId: "sign-1", data: "receipt", signature: sig.signature }).ok, true);
  const revoked = provider.revokeKey("sign-1", { reason: "test" });
  assert.equal(revoked.status, "REVOKED");
  assert.equal(codeOf(() => provider.sign({ keyId: "sign-1", data: "receipt" })), "KEY_REVOKED");
  assert.equal(codeOf(() => provider.rotateKey("sign-1")), "KEY_REVOKED");
  const after = provider.verify({ keyId: "sign-1", data: "receipt", signature: sig.signature });
  assert.equal(after.ok, false);
  assert.equal(after.code, "KEY_REVOKED");
  assert.equal(provider.revokeKey("sign-1").status, "REVOKED");
  assert.equal(events.filter((e) => e.type === "KEY_REVOKED").length, 1);
  const wrapped = provider.wrapKey({ keyId: "env-1", plaintextKey: Buffer.alloc(32, 7) });
  provider.revokeKey("env-1");
  assert.equal(codeOf(() => provider.wrapKey({ keyId: "env-1", plaintextKey: Buffer.alloc(32, 1) })), "KEY_REVOKED");
  assert.equal(codeOf(() => provider.unwrapKey(wrapped)), "KEY_REVOKED");
});

test("pkcs11 adapter invalid inputs and usage mismatches fail with explicit codes", (t) => {
  const provider = makeProvider(t);
  provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  provider.createKey({ keyId: "env-1", usage: "ENVELOPE" });
  assert.equal(codeOf(() => provider.createKey({ keyId: "bad/id" })), "KEY_ID_INVALID");
  assert.equal(codeOf(() => provider.createKey({ keyId: "sign-1" })), "KEY_ALREADY_EXISTS");
  assert.equal(codeOf(() => provider.createKey({ keyId: "x", usage: "OTHER" })), "KEY_USAGE_INVALID");
  assert.equal(codeOf(() => provider.getKey("missing")), "KEY_NOT_FOUND");
  assert.equal(codeOf(() => provider.sign({ keyId: "env-1", data: "x" })), "KEY_USAGE_MISMATCH");
  assert.equal(codeOf(() => provider.sign({ keyId: "sign-1", data: 42 })), "SIGN_DATA_INVALID");
  assert.equal(codeOf(() => provider.wrapKey({ keyId: "sign-1", plaintextKey: Buffer.alloc(32) })), "KEY_USAGE_MISMATCH");
  assert.equal(codeOf(() => provider.wrapKey({ keyId: "env-1", plaintextKey: Buffer.alloc(16) })), "WRAP_KEY_INVALID");
  assert.equal(codeOf(() => provider.unwrapKey({ keyId: "env-1", version: 1, algorithm: "AES-256-GCM", iv: "!!!", tag: "x", ciphertext: "y" })), "WRAPPED_KEY_INVALID");
  assert.doesNotThrow(() => provider.verify({ keyId: "sign-1", data: "x", signature: "é".repeat(88) }));
  assert.equal(provider.verify({ keyId: "sign-1", data: "x", signature: "é".repeat(88) }).code, "SIGNATURE_INVALID");
});

test("pkcs11 adapter envelope wrap/unwrap, rotation and tamper detection", (t) => {
  const provider = makeProvider(t);
  provider.createKey({ keyId: "env-1", usage: "ENVELOPE" });
  const plaintext = Buffer.alloc(32, 9);
  const oldWrapped = provider.wrapKey({ keyId: "env-1", plaintextKey: plaintext });
  assert.equal(oldWrapped.version, 1);
  provider.rotateKey("env-1");
  const newWrapped = provider.wrapKey({ keyId: "env-1", plaintextKey: plaintext });
  assert.equal(newWrapped.version, 2);
  assert.deepEqual(provider.unwrapKey(oldWrapped), plaintext);
  assert.deepEqual(provider.unwrapKey(newWrapped), plaintext);
  const flip = (b64) => {
    const buf = Buffer.from(b64, "base64");
    buf[0] ^= 0x01;
    return buf.toString("base64");
  };
  assert.equal(codeOf(() => provider.unwrapKey({ ...newWrapped, ciphertext: flip(newWrapped.ciphertext) })), "WRAP_AUTH_FAILED");
  assert.equal(codeOf(() => provider.unwrapKey({ ...newWrapped, version: 9 })), "KEY_VERSION_NOT_FOUND");
  provider.revokeKey("env-1");
  assert.equal(codeOf(() => provider.unwrapKey(oldWrapped)), "KEY_REVOKED");
  assert.equal(codeOf(() => provider.unwrapKey(newWrapped)), "KEY_REVOKED");
});

test("pkcs11 adapter audit events carry no secret payload and fail closed", (t) => {
  const events = [];
  const provider = makeProvider(t, { audit: (e) => events.push(e) });
  provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  provider.sign({ keyId: "sign-1", data: "secret-payload-should-not-be-logged" });
  provider.rotateKey("sign-1");
  provider.createKey({ keyId: "env-1", usage: "ENVELOPE" });
  const wrapped = provider.wrapKey({ keyId: "env-1", plaintextKey: Buffer.alloc(32, 9) });
  provider.unwrapKey(wrapped);
  provider.revokeKey("sign-1", { reason: "audit test" });
  assert.deepEqual(events.map((e) => e.type), ["KEY_CREATED", "KEY_SIGNED", "KEY_ROTATED", "KEY_CREATED", "KEY_WRAPPED", "KEY_UNWRAPPED", "KEY_REVOKED"]);
  assert.ok(events.every((e) => e.backend === "pkcs11-simulation"));
  assert.ok(!JSON.stringify(events).includes("secret-payload-should-not-be-logged"));
  assert.ok(!JSON.stringify(events).includes("PRIVATE KEY"));

  const failing = makeProvider(t, { audit: () => { throw new Error("disk full"); } });
  assert.equal(codeOf(() => failing.createKey({ keyId: "rolled-back" })), "AUDIT_SINK_FAILED");
  assert.equal(failing.listKeys().length, 0);
});

test("pkcs11 adapter reports simulation honestly and does not claim a physical HSM", (t) => {
  const provider = makeProvider(t, { tokenLabel: "soft hsm sim" });
  assert.equal(provider._backend.simulation, true);
  assert.equal(provider._backend.tokenLabel, "soft hsm sim");
  const meta = provider.createKey({ keyId: "sign-1" });
  assert.equal(meta.versions[0].algorithm, "Ed25519");
  assert.ok(!JSON.stringify(meta).includes("handle"));
  assert.ok(!JSON.stringify(meta).includes("PRIVATE KEY"));
});
