// Regression suite for CoreGuard Key Management & Resilience Reference v0.1.
// Local synthetic reference only: software keys, simulated regions, no HSM or
// production multi-region HA claim.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createJsonlAuditSink, readAuditLog } from "../../examples/key-management-resilience/audit-log.mjs";
import { decryptEnvelope, encryptEnvelope } from "../../examples/key-management-resilience/envelope-encryption.mjs";
import { LocalKeyProvider, generateMasterKey } from "../../examples/key-management-resilience/local-provider.mjs";
import { assertKeyProvider, KEY_PROVIDER_METHODS, KmsReferenceError, PROVIDER_CONTRACT } from "../../examples/key-management-resilience/provider-interface.mjs";
import { checkReadback, createRegionNode, submitToRegions, wipeRegionState } from "../../examples/key-management-resilience/resilience.mjs";
import { canonicalJson, createSigningService, digestObject } from "../../examples/key-management-resilience/signing-service.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const WORKER = path.join(ROOT, "examples/key-management-resilience/region-worker.mjs");

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-kms-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeProvider(t, extra = {}) {
  const provider = new LocalKeyProvider({ providerId: "test-kms", ...extra });
  t.after(() => provider.dispose());
  return provider;
}

function payload(overrides = {}) {
  return { action: "release-invoice", invoiceId: "INV-1", amountMinor: 125000, currency: "USD", ...overrides };
}

function makeRegions(dir, provider, { audit = null } = {}) {
  return ["region-a", "region-b"].map((name) => createRegionNode({
    name,
    provider,
    replayShards: [path.join(dir, `${name}-s1.json`), path.join(dir, `${name}-s2.json`)],
    replayAnchor: path.join(dir, `${name}-anchor.json`),
    audit,
  }));
}

function codeOf(fn) {
  try {
    fn();
  } catch (error) {
    return error?.code ?? String(error);
  }
  return "NO_ERROR";
}

test("provider interface is complete and contract is explicit", (t) => {
  const provider = makeProvider(t);
  assert.equal(assertKeyProvider(provider), provider);
  for (const method of KEY_PROVIDER_METHODS) assert.equal(typeof provider[method], "function");
  assert.equal(PROVIDER_CONTRACT.schema, "coreguard.kms.provider-contract/1");
  assert.deepEqual([...PROVIDER_CONTRACT.key_usages], ["SIGNING", "ENVELOPE"]);
  assert.throws(() => assertKeyProvider({ providerId: "x" }), (e) => e.code === "PROVIDER_INVALID");
  assert.throws(() => assertKeyProvider(null), (e) => e.code === "PROVIDER_INVALID");
  assert.throws(() => makeProvider(t, { providerId: "" }), (e) => e.code === "PROVIDER_INVALID");
});

test("created keys expose public metadata only; no private export function exists", (t) => {
  const provider = makeProvider(t, {});
  const meta = provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  assert.equal(meta.keyId, "sign-1");
  assert.equal(meta.activeVersion, 1);
  assert.equal(meta.versions[0].algorithm, "Ed25519");
  assert.ok(meta.versions[0].publicKeyPem.includes("BEGIN PUBLIC KEY"));
  const serialized = JSON.stringify([meta, provider.getKey("sign-1"), provider.getPublicKey("sign-1"), provider.listKeys()]);
  assert.ok(!serialized.includes("PRIVATE KEY"));
  assert.ok(!("wrappedPrivateKey" in meta.versions[0]));
  assert.equal(provider.exportPrivateKey, undefined);
  assert.equal(provider.getPrivateKey, undefined);
  const envelope = provider.createKey({ keyId: "env-1", usage: "ENVELOPE" });
  assert.equal(envelope.versions[0].algorithm, "AES-256-GCM");
  assert.equal(envelope.versions[0].publicKeyPem, undefined);
  assert.throws(() => provider.getPublicKey("env-1"), (e) => e.code === "KEY_USAGE_MISMATCH");
});

test("key lifecycle: sign, verify, rotate and historical verification", (t) => {
  const provider = makeProvider(t, {});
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

test("revoked key fails closed for sign, rotate, wrap and verify", (t) => {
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

test("invalid key inputs and usage mismatches fail with explicit codes", (t) => {
  const provider = makeProvider(t, {});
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

test("encrypted keystore persists across restart; wrong or missing master key fails closed", (t) => {
  const dir = tmpDir(t);
  const storePath = path.join(dir, "keystore.json");
  const master = generateMasterKey();
  const first = new LocalKeyProvider({ providerId: "test-kms", storePath, masterKey: master });
  first.createKey({ keyId: "sign-1", usage: "SIGNING" });
  const sig1 = first.sign({ keyId: "sign-1", data: "persisted" });
  first.rotateKey("sign-1");
  const sig2 = first.sign({ keyId: "sign-1", data: "persisted-v2" });
  const metaBefore = first.getKey("sign-1");
  first.dispose();
  const raw = fs.readFileSync(storePath, "utf8");
  assert.ok(!raw.includes("PRIVATE KEY"));
  assert.ok(raw.includes("wrappedPrivateKey"));
  const second = new LocalKeyProvider({ providerId: "test-kms", storePath, masterKey: master });
  assert.deepEqual(second.getKey("sign-1"), metaBefore);
  assert.equal(second.verify({ keyId: "sign-1", version: 1, data: "persisted", signature: sig1.signature }).ok, true);
  assert.equal(second.verify({ keyId: "sign-1", version: 2, data: "persisted-v2", signature: sig2.signature }).ok, true);
  assert.equal(second.sign({ keyId: "sign-1", data: "again" }).version, 2);
  second.dispose();
  assert.equal(codeOf(() => new LocalKeyProvider({ providerId: "test-kms", storePath, masterKey: generateMasterKey() })), "KEYSTORE_UNLOCK_FAILED");
  assert.equal(codeOf(() => new LocalKeyProvider({ providerId: "test-kms", storePath })), "KMS_MASTER_KEY_REQUIRED");
  assert.equal(codeOf(() => new LocalKeyProvider({ providerId: "test-kms", storePath, masterKey: Buffer.alloc(31) })), "KMS_MASTER_KEY_INVALID");
  assert.equal(codeOf(() => new LocalKeyProvider({ providerId: "other-kms", storePath, masterKey: master })), "KEYSTORE_PROVIDER_MISMATCH");
});

test("tampered or malformed keystore is rejected on open", (t) => {
  const dir = tmpDir(t);
  const storePath = path.join(dir, "keystore.json");
  const master = generateMasterKey();
  const make = () => {
    const p = new LocalKeyProvider({ providerId: "test-kms", storePath, masterKey: master });
    p.createKey({ keyId: "sign-1", usage: "SIGNING" });
    p.dispose();
  };
  make();
  const original = fs.readFileSync(storePath, "utf8");
  fs.writeFileSync(storePath, "{not json", "utf8");
  assert.equal(codeOf(() => new LocalKeyProvider({ providerId: "test-kms", storePath, masterKey: master })), "KEYSTORE_INVALID");
  const doc = JSON.parse(original);
  doc.keys[0].versions[0].wrappedPrivateKey.ciphertext = doc.keys[0].versions[0].wrappedPrivateKey.ciphertext.slice(0, -4) + "AAAA";
  fs.writeFileSync(storePath, JSON.stringify(doc), "utf8");
  assert.equal(codeOf(() => new LocalKeyProvider({ providerId: "test-kms", storePath, masterKey: master })), "KEYSTORE_UNLOCK_FAILED");
  fs.writeFileSync(storePath, JSON.stringify({ schema: "wrong", providerId: "test-kms", keys: [] }), "utf8");
  assert.equal(codeOf(() => new LocalKeyProvider({ providerId: "test-kms", storePath, masterKey: master })), "KEYSTORE_INVALID");
});

test("keystore write failure fails closed and does not partially create a key", (t) => {
  const dir = tmpDir(t);
  const sub = path.join(dir, "sub");
  const provider = makeProvider(t, { storePath: path.join(sub, "keystore.json"), masterKey: generateMasterKey() });
  fs.rmSync(sub, { recursive: true, force: true });
  fs.writeFileSync(sub, "not a directory", "utf8");
  assert.equal(codeOf(() => provider.createKey({ keyId: "sign-1" })), "KEYSTORE_WRITE_FAILED");
  assert.equal(provider.listKeys().length, 0);
});

test("audit sink records lifecycle events without secret material and fails closed", (t) => {
  const dir = tmpDir(t);
  const auditPath = path.join(dir, "audit.jsonl");
  const audit = createJsonlAuditSink(auditPath);
  const provider = makeProvider(t, { audit });
  provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  provider.sign({ keyId: "sign-1", data: "secret-payload-should-not-be-logged" });
  provider.rotateKey("sign-1");
  provider.createKey({ keyId: "env-1", usage: "ENVELOPE" });
  const wrapped = provider.wrapKey({ keyId: "env-1", plaintextKey: Buffer.alloc(32, 9) });
  provider.unwrapKey(wrapped);
  provider.revokeKey("sign-1", { reason: "audit test" });
  const events = readAuditLog(auditPath);
  assert.deepEqual(events.map((e) => e.type), ["KEY_CREATED", "KEY_SIGNED", "KEY_ROTATED", "KEY_CREATED", "KEY_WRAPPED", "KEY_UNWRAPPED", "KEY_REVOKED"]);
  const raw = fs.readFileSync(auditPath, "utf8");
  assert.ok(!raw.includes("secret-payload-should-not-be-logged"));
  assert.ok(!raw.includes("PRIVATE KEY"));

  const failing = makeProvider(t, { audit: () => { throw new Error("disk full"); } });
  assert.equal(codeOf(() => failing.createKey({ keyId: "rolled-back" })), "AUDIT_SINK_FAILED");
  assert.equal(failing.listKeys().length, 0);
  let auditDown = false;
  const controlled = makeProvider(t, { audit: () => { if (auditDown) throw new Error("sink down"); } });
  controlled.createKey({ keyId: "sign-1", usage: "SIGNING" });
  auditDown = true;
  assert.equal(codeOf(() => controlled.sign({ keyId: "sign-1", data: "x" })), "AUDIT_SINK_FAILED");
  assert.equal(codeOf(() => controlled.rotateKey("sign-1")), "AUDIT_SINK_FAILED");
});

test("envelope encryption round trip, tamper detection and context binding", (t) => {
  const provider = makeProvider(t, {});
  provider.createKey({ keyId: "env-1", usage: "ENVELOPE" });
  const envelope = encryptEnvelope({ provider, keyId: "env-1", plaintext: "payment instruction", context: "invoice/1" });
  assert.equal(envelope.wrappedKey.version, 1);
  assert.notEqual(envelope.ciphertext, Buffer.from("payment instruction").toString("base64"));
  assert.equal(decryptEnvelope({ provider, envelope }).toString("utf8"), "payment instruction");
  const flip = (b64) => {
    const buf = Buffer.from(b64, "base64");
    buf[0] ^= 0x01;
    return buf.toString("base64");
  };
  assert.equal(codeOf(() => decryptEnvelope({ provider, envelope: { ...envelope, ciphertext: flip(envelope.ciphertext) } })), "ENVELOPE_DECRYPT_FAILED");
  assert.equal(codeOf(() => decryptEnvelope({ provider, envelope: { ...envelope, tag: flip(envelope.tag) } })), "ENVELOPE_DECRYPT_FAILED");
  assert.equal(codeOf(() => decryptEnvelope({ provider, envelope: { ...envelope, context: "invoice/2" } })), "ENVELOPE_DECRYPT_FAILED");
  assert.equal(codeOf(() => decryptEnvelope({ provider, envelope: { ...envelope, wrappedKey: { ...envelope.wrappedKey, ciphertext: flip(envelope.wrappedKey.ciphertext) } } })), "ENVELOPE_DECRYPT_FAILED");
  assert.equal(codeOf(() => decryptEnvelope({ provider, envelope: { ...envelope, wrappedKey: { ...envelope.wrappedKey, version: 9 } } })), "ENVELOPE_DECRYPT_FAILED");
  assert.equal(codeOf(() => decryptEnvelope({ provider, envelope: null })), "ENVELOPE_DECRYPT_FAILED");
  assert.equal(codeOf(() => encryptEnvelope({ provider, keyId: "missing", plaintext: "x" })), "KEY_NOT_FOUND");
});

test("envelope key rotation keeps old envelopes readable while new wraps use the active version", (t) => {
  const provider = makeProvider(t, {});
  provider.createKey({ keyId: "env-1", usage: "ENVELOPE" });
  const oldEnvelope = encryptEnvelope({ provider, keyId: "env-1", plaintext: "old", context: "c" });
  provider.rotateKey("env-1");
  const newEnvelope = encryptEnvelope({ provider, keyId: "env-1", plaintext: "new", context: "c" });
  assert.equal(oldEnvelope.wrappedKey.version, 1);
  assert.equal(newEnvelope.wrappedKey.version, 2);
  assert.equal(decryptEnvelope({ provider, envelope: oldEnvelope }).toString("utf8"), "old");
  assert.equal(decryptEnvelope({ provider, envelope: newEnvelope }).toString("utf8"), "new");
  provider.revokeKey("env-1");
  assert.equal(codeOf(() => decryptEnvelope({ provider, envelope: oldEnvelope })), "KEY_REVOKED");
  assert.equal(codeOf(() => decryptEnvelope({ provider, envelope: newEnvelope })), "KEY_REVOKED");
  assert.equal(codeOf(() => encryptEnvelope({ provider, keyId: "env-1", plaintext: "blocked", context: "c" })), "KEY_REVOKED");
});

test("canonical JSON and digest are deterministic and reject non-JSON numbers", () => {
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } }), "{\"a\":{\"c\":[3,{\"y\":2,\"z\":1}],\"d\":2},\"b\":1}");
  assert.equal(digestObject({ a: 1, b: { c: 2, d: 3 } }), digestObject({ b: { d: 3, c: 2 }, a: 1 }));
  assert.match(digestObject({ a: 1 }), /^sha256:[0-9a-f]{64}$/);
  assert.equal(codeOf(() => canonicalJson({ a: Number.NaN })), "CANONICAL_JSON_INVALID");
  assert.equal(codeOf(() => canonicalJson({ a: Number.POSITIVE_INFINITY })), "CANONICAL_JSON_INVALID");
});

test("signed receipts carry verification metadata and verify", (t) => {
  const events = [];
  const provider = makeProvider(t, { audit: (e) => events.push(e) });
  provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  const signer = createSigningService({ provider, clock: () => 1767225600, audit: (e) => events.push(e) });
  const receipt = signer.signReceipt({ payload: payload(), keyId: "sign-1" });
  assert.equal(receipt.schema, "coreguard.signed-receipt/1");
  assert.equal(receipt.receiptType, "AUTHORIZATION_RECEIPT");
  assert.equal(receipt.keyId, "sign-1");
  assert.equal(receipt.keyVersion, 1);
  assert.equal(receipt.algorithm, "Ed25519");
  assert.equal(receipt.issuedAt, 1767225600);
  assert.equal(receipt.payloadDigest, digestObject(payload()));
  assert.equal(receipt.verification.method, "provider.verify");
  assert.equal(receipt.verification.keyId, "sign-1");
  assert.equal(receipt.verification.keyVersion, 1);
  assert.ok(receipt.verification.publicKeyPem.includes("BEGIN PUBLIC KEY"));
  assert.equal(receipt.signature.length, 88);
  const verified = signer.verifyReceipt(receipt, { expectedType: "AUTHORIZATION_RECEIPT" });
  assert.equal(verified.ok, true);
  assert.equal(verified.code, "OK");
  assert.deepEqual(verified.payload, payload());
  assert.equal(events.some((e) => e.type === "RECEIPT_SIGNED" && e.payloadDigest === receipt.payloadDigest), true);
  assert.equal(signer.verifyReceipt(receipt, { expectedType: "EXECUTION_RECEIPT" }).code, "RECEIPT_TYPE_MISMATCH");
});

test("receipt tampering is rejected with precise fail-closed codes", (t) => {
  const provider = makeProvider(t, {});
  provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  const signer = createSigningService({ provider, clock: () => 100 });
  const receipt = signer.signReceipt({ payload: payload(), keyId: "sign-1" });
  assert.equal(signer.verifyReceipt({ ...receipt, payload: payload({ amountMinor: 1 }) }).code, "RECEIPT_PAYLOAD_MISMATCH");
  assert.equal(signer.verifyReceipt({ ...receipt, payloadDigest: "sha256:" + "0".repeat(64) }).code, "RECEIPT_PAYLOAD_MISMATCH");
  assert.equal(signer.verifyReceipt({ ...receipt, signature: receipt.signature.slice(0, -2) + "AA" }).code, "RECEIPT_SIGNATURE_INVALID");
  assert.equal(signer.verifyReceipt({ ...receipt, schema: "other" }).code, "RECEIPT_SCHEMA_INVALID");
  assert.equal(signer.verifyReceipt({ ...receipt, receiptType: "OTHER" }).code, "RECEIPT_TYPE_INVALID");
  assert.equal(signer.verifyReceipt({ ...receipt, algorithm: "RSA" }).code, "RECEIPT_ALGORITHM_INVALID");
  assert.equal(signer.verifyReceipt({ ...receipt, extra: true }).code, "RECEIPT_MALFORMED");
  assert.equal(signer.verifyReceipt({ ...receipt, keyVersion: 2 }).code, "RECEIPT_VERIFICATION_METADATA_INVALID");
  assert.equal(signer.verifyReceipt({ ...receipt, verification: { ...receipt.verification, publicKeyPem: "x" } }).code, "RECEIPT_KEY_MISMATCH");
  assert.equal(signer.verifyReceipt({ ...receipt, verification: { ...receipt.verification, method: "self" } }).code, "RECEIPT_VERIFICATION_METADATA_INVALID");
  assert.equal(signer.verifyReceipt({ ...receipt, payload: null }).code, "RECEIPT_PAYLOAD_INVALID");
  assert.equal(signer.verifyReceipt({ ...receipt, issuedAt: "yesterday" }).code, "RECEIPT_MALFORMED");
  assert.equal(signer.verifyReceipt(null).code, "RECEIPT_MALFORMED");
  assert.equal(signer.verifyReceipt([]).code, "RECEIPT_MALFORMED");
  assert.equal(signer.verifyReceipt("receipt").code, "RECEIPT_MALFORMED");
});

test("regression: non-ASCII and malformed signatures return codes instead of TypeError", (t) => {
  const provider = makeProvider(t, {});
  provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  const signer = createSigningService({ provider, clock: () => 100 });
  const receipt = signer.signReceipt({ payload: payload(), keyId: "sign-1" });
  for (const bad of ["é".repeat(88), "🔥".repeat(10), "A".repeat(88), "", "not base64!", "x".repeat(100000), "\u0000".repeat(88)]) {
    let result;
    assert.doesNotThrow(() => { result = signer.verifyReceipt({ ...receipt, signature: bad }); });
    assert.equal(result.ok, false);
    assert.equal(result.code, "RECEIPT_SIGNATURE_INVALID");
    let providerResult;
    assert.doesNotThrow(() => { providerResult = provider.verify({ keyId: "sign-1", data: "x", signature: bad }); });
    assert.equal(providerResult.ok, false);
    assert.equal(providerResult.code, "SIGNATURE_INVALID");
  }
  const raw = JSON.stringify({ ...receipt, signature: "é".repeat(88) });
  assert.doesNotThrow(() => signer.verifyReceipt(JSON.parse(raw)));
});

test("receipt with unknown, revoked or wrong-usage key fails closed", (t) => {
  const provider = makeProvider(t, {});
  provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  provider.createKey({ keyId: "env-1", usage: "ENVELOPE" });
  const signer = createSigningService({ provider, clock: () => 100 });
  const receipt = signer.signReceipt({ payload: payload(), keyId: "sign-1" });
  const other = makeProvider(t, {});
  const otherSigner = createSigningService({ provider: other, clock: () => 100 });
  assert.equal(otherSigner.verifyReceipt(receipt).code, "RECEIPT_KEY_UNKNOWN");
  assert.equal(codeOf(() => signer.signReceipt({ payload: payload(), keyId: "env-1" })), "KEY_USAGE_MISMATCH");
  assert.equal(codeOf(() => signer.signReceipt({ payload: payload(), keyId: "missing" })), "KEY_NOT_FOUND");
  assert.equal(codeOf(() => signer.signReceipt({ payload: null, keyId: "sign-1" })), "RECEIPT_PAYLOAD_INVALID");
  assert.equal(codeOf(() => signer.signReceipt({ payload: payload(), keyId: "sign-1", receiptType: "BAD" })), "RECEIPT_TYPE_INVALID");
  provider.rotateKey("sign-1");
  provider.revokeKey("sign-1");
  const revoked = signer.verifyReceipt(receipt);
  assert.equal(revoked.ok, false);
  assert.equal(revoked.code, "KEY_REVOKED");
});

test("clock source unavailable fails closed at signing time", (t) => {
  const provider = makeProvider(t, {});
  provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  const broken = createSigningService({ provider, clock: () => { throw new Error("clock offline"); } });
  assert.equal(codeOf(() => broken.signReceipt({ payload: payload(), keyId: "sign-1" })), "CLOCK_UNAVAILABLE");
  const nan = createSigningService({ provider, clock: () => Number.NaN });
  assert.equal(codeOf(() => nan.signReceipt({ payload: payload(), keyId: "sign-1" })), "CLOCK_UNAVAILABLE");
  const text = createSigningService({ provider, clock: () => "now" });
  assert.equal(codeOf(() => text.signReceipt({ payload: payload(), keyId: "sign-1" })), "CLOCK_UNAVAILABLE");
  const good = createSigningService({ provider, clock: () => 1234 });
  const receipt = good.signReceipt({ payload: payload(), keyId: "sign-1" });
  assert.equal(good.verifyReceipt(receipt).ok, true);
});

test("region gateway allows valid matching authorization and rejects missing/tampered authorization", async (t) => {
  const dir = tmpDir(t);
  const provider = makeProvider(t, {});
  provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  const signer = createSigningService({ provider, clock: () => 100 });
  const regions = makeRegions(dir, provider);
  const authorizationReceipt = signer.signReceipt({ payload: payload(), keyId: "sign-1" });
  const request = { requestId: "req-1", payload: payload() };
  await assert.rejects(submitToRegions({ regions: [regions[0]], authorizationReceipt, request }), (e) => e.code === "REGION_INVALID");
  const allowed = await submitToRegions({ regions, authorizationReceipt, request });
  assert.equal(allowed.decision, "ALLOW");
  assert.equal(allowed.code, "REGION_QUORUM_RECORDED");
  assert.equal(allowed.executionAllowed, true);
  assert.equal(allowed.receipts.length, 2);
  assert.ok(allowed.receipts.every((r) => r.receiptType === "EXECUTION_RECEIPT"));
  assert.ok(allowed.receipts.every((r) => signer.verifyReceipt(r, { expectedType: "EXECUTION_RECEIPT" }).ok));
  const noAuth = await submitToRegions({ regions, authorizationReceipt: null, request: { requestId: "req-2", payload: payload() } });
  assert.equal(noAuth.decision, "HOLD");
  assert.equal(noAuth.code, "RECEIPT_MALFORMED");
  assert.equal(noAuth.executionAllowed, false);
  const tampered = await submitToRegions({ regions, authorizationReceipt: { ...authorizationReceipt, signature: "é".repeat(88) }, request: { requestId: "req-3", payload: payload() } });
  assert.equal(tampered.decision, "HOLD");
  assert.equal(tampered.code, "RECEIPT_SIGNATURE_INVALID");
});

test("payload changed after approval holds and does not consume replay state", async (t) => {
  const dir = tmpDir(t);
  const provider = makeProvider(t, {});
  provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  const signer = createSigningService({ provider, clock: () => 100 });
  const regions = makeRegions(dir, provider);
  const authorizationReceipt = signer.signReceipt({ payload: payload(), keyId: "sign-1" });
  const changed = await submitToRegions({ regions, authorizationReceipt, request: { requestId: "req-change", payload: payload({ amountMinor: 999999 }) } });
  assert.equal(changed.decision, "HOLD");
  assert.equal(changed.code, "AUTHORIZED_PAYLOAD_MISMATCH");
  assert.equal(changed.executionAllowed, false);
  assert.equal(fs.existsSync(regions[0].replayShards[0]), false);
  const original = await submitToRegions({ regions, authorizationReceipt, request: { requestId: "req-change", payload: payload() } });
  assert.equal(original.decision, "ALLOW");
});

test("duplicate request across two simulated regions and after restart holds", async (t) => {
  const dir = tmpDir(t);
  const provider = makeProvider(t, {});
  provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  const signer = createSigningService({ provider, clock: () => 100 });
  const regions = makeRegions(dir, provider);
  const authorizationReceipt = signer.signReceipt({ payload: payload(), keyId: "sign-1" });
  const request = { requestId: "req-dup", payload: payload() };
  const first = await submitToRegions({ regions, authorizationReceipt, request, now: 1 });
  assert.equal(first.decision, "ALLOW");
  const second = await submitToRegions({ regions, authorizationReceipt, request, now: 2 });
  assert.equal(second.decision, "HOLD");
  assert.equal(second.code, "DUPLICATE_CLAIM");
  assert.equal(second.executionAllowed, false);
  assert.deepEqual(second.regions.map((r) => r.code), ["DUPLICATE_CLAIM", "DUPLICATE_CLAIM"]);
  const d1 = JSON.parse(fs.readFileSync(regions[0].replayShards[0], "utf8"));
  const d2 = JSON.parse(fs.readFileSync(regions[1].replayShards[0], "utf8"));
  assert.equal(d1.claims.length, 1);
  assert.equal(d2.claims.length, 1);
  const conflictAuth = signer.signReceipt({ payload: payload({ amountMinor: 1 }), keyId: "sign-1" });
  const conflict = await submitToRegions({ regions, authorizationReceipt: conflictAuth, request: { requestId: "req-dup", payload: payload({ amountMinor: 1 }) }, now: 3 });
  assert.equal(conflict.decision, "HOLD");
  assert.equal(conflict.code, "REPLAY_CONFLICT");
  const restarted = regions.map((r) => createRegionNode({ name: r.name, provider, replayShards: r.replayShards, replayAnchor: r.replayAnchor }));
  const replayAfterRestart = await submitToRegions({ regions: restarted, authorizationReceipt, request, now: 4 });
  assert.equal(replayAfterRestart.decision, "HOLD");
  assert.equal(replayAfterRestart.code, "DUPLICATE_CLAIM");
  assert.equal(replayAfterRestart.executionAllowed, false);
});

test("stale region after state loss cannot make a duplicate request ALLOW", async (t) => {
  const dir = tmpDir(t);
  const provider = makeProvider(t, {});
  provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  const signer = createSigningService({ provider, clock: () => 100 });
  const regions = makeRegions(dir, provider);
  const authorizationReceipt = signer.signReceipt({ payload: payload(), keyId: "sign-1" });
  const request = { requestId: "req-stale", payload: payload() };
  assert.equal((await submitToRegions({ regions, authorizationReceipt, request, now: 1 })).decision, "ALLOW");
  wipeRegionState(regions[1]);
  const stale = await submitToRegions({ regions, authorizationReceipt, request, now: 2 });
  assert.equal(stale.decision, "HOLD");
  assert.equal(stale.code, "REGION_DISAGREEMENT");
  assert.equal(stale.executionAllowed, false);
  assert.deepEqual(stale.regions.map((r) => r.decision), ["HOLD", "ALLOW"]);
  const again = await submitToRegions({ regions, authorizationReceipt, request, now: 3 });
  assert.equal(again.decision, "HOLD");
  assert.equal(again.code, "DUPLICATE_CLAIM");
});

test("authorization valid but key revoked holds and leaves replay state untouched", async (t) => {
  const dir = tmpDir(t);
  const provider = makeProvider(t, {});
  provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  const signer = createSigningService({ provider, clock: () => 100 });
  const regions = makeRegions(dir, provider);
  const authorizationReceipt = signer.signReceipt({ payload: payload(), keyId: "sign-1" });
  assert.equal(signer.verifyReceipt(authorizationReceipt).ok, true);
  provider.revokeKey("sign-1", { reason: "compromise" });
  const result = await submitToRegions({ regions, authorizationReceipt, request: { requestId: "req-revoked", payload: payload() } });
  assert.equal(result.decision, "HOLD");
  assert.equal(result.code, "KEY_REVOKED");
  assert.equal(result.executionAllowed, false);
  assert.equal(result.receipts.length, 0);
  assert.equal(fs.existsSync(regions[0].replayShards[0]), false);
  assert.equal(fs.existsSync(regions[1].replayShards[0]), false);
  assert.deepEqual(result.regions.map((r) => r.code), ["KEY_REVOKED", "KEY_REVOKED"]);
});

test("authorization valid with rotated key: old receipt verifies, new action receipt uses active version", async (t) => {
  const dir = tmpDir(t);
  const provider = makeProvider(t, {});
  provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  const signer = createSigningService({ provider, clock: () => 100 });
  const regions = makeRegions(dir, provider);
  const oldAuthorization = signer.signReceipt({ payload: payload(), keyId: "sign-1" });
  assert.equal(oldAuthorization.keyVersion, 1);
  provider.rotateKey("sign-1");
  const oldVerification = signer.verifyReceipt(oldAuthorization, { expectedType: "AUTHORIZATION_RECEIPT" });
  assert.equal(oldVerification.ok, true);
  assert.equal(oldVerification.keyStatus, "RETIRED");
  assert.equal(oldVerification.keyVersion, 1);
  const result = await submitToRegions({ regions, authorizationReceipt: oldAuthorization, request: { requestId: "req-rotated", payload: payload() } });
  assert.equal(result.decision, "ALLOW");
  assert.equal(result.receipts.length, 2);
  for (const receipt of result.receipts) {
    assert.equal(receipt.keyVersion, 2);
    assert.equal(receipt.verification.keyVersion, 2);
    const verified = signer.verifyReceipt(receipt, { expectedType: "EXECUTION_RECEIPT" });
    assert.equal(verified.ok, true);
    assert.equal(verified.keyStatus, "ACTIVE");
  }
  const freshAuth = signer.signReceipt({ payload: payload(), keyId: "sign-1" });
  assert.equal(freshAuth.keyVersion, 2);
});

test("state-store unavailable holds with STATE_STORE_UNAVAILABLE", async (t) => {
  const dir = tmpDir(t);
  const provider = makeProvider(t, {});
  provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  const signer = createSigningService({ provider, clock: () => 100 });
  const authorizationReceipt = signer.signReceipt({ payload: payload(), keyId: "sign-1" });
  const blocker = path.join(dir, "not-a-directory");
  fs.writeFileSync(blocker, "file blocks directory creation", "utf8");
  const badRegion = createRegionNode({ name: "region-bad", provider, replayShards: [path.join(blocker, "shard.json")] });
  const direct = await badRegion.submit({ authorizationReceipt, request: { requestId: "req-store", payload: payload() } });
  assert.equal(direct.decision, "HOLD");
  assert.equal(direct.code, "STATE_STORE_UNAVAILABLE");
  assert.equal(direct.stage, "replay");
  assert.equal(direct.executionAllowed, false);
  const goodRegion = createRegionNode({ name: "region-good", provider, replayShards: [path.join(dir, "good-shard.json")] });
  const gateway = await submitToRegions({ regions: [goodRegion, badRegion], authorizationReceipt, request: { requestId: "req-store-2", payload: payload() } });
  assert.equal(gateway.decision, "HOLD");
  assert.equal(gateway.code, "REGION_DISAGREEMENT");
  assert.equal(gateway.executionAllowed, false);
});

test("clock source unavailable in a region holds at signing stage", async (t) => {
  const dir = tmpDir(t);
  const provider = makeProvider(t, {});
  provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  const goodSigner = createSigningService({ provider, clock: () => 100 });
  const authorizationReceipt = goodSigner.signReceipt({ payload: payload(), keyId: "sign-1" });
  const badClockRegion = createRegionNode({
    name: "region-bad-clock",
    provider,
    replayShards: [path.join(dir, "bad-clock-shard.json")],
    clock: () => { throw new Error("clock unavailable"); },
  });
  const result = await badClockRegion.submit({ authorizationReceipt, request: { requestId: "req-clock", payload: payload() } });
  assert.equal(result.decision, "HOLD");
  assert.equal(result.code, "CLOCK_UNAVAILABLE");
  assert.equal(result.stage, "signing");
  assert.equal(fs.existsSync(path.join(dir, "bad-clock-shard.json")), false);
});

test("independent readback checks: missing, mismatch and match", () => {
  const authorizedPayload = payload();
  assert.deepEqual(checkReadback({ authorizedPayload, observedEffect: null }), { decision: "HOLD", code: "READBACK_MISSING", readbackPresent: false, executionAllowed: false });
  assert.equal(checkReadback({ authorizedPayload }).code, "READBACK_MISSING");
  const mismatch = checkReadback({ authorizedPayload, observedEffect: payload({ amountMinor: 1 }) });
  assert.equal(mismatch.decision, "HOLD");
  assert.equal(mismatch.code, "EFFECT_MISMATCH");
  assert.equal(mismatch.readbackPresent, true);
  assert.equal(mismatch.executionAllowed, false);
  const extraField = checkReadback({ authorizedPayload, observedEffect: { ...authorizedPayload, extra: true } });
  assert.equal(extraField.code, "EFFECT_MISMATCH");
  const match = checkReadback({ authorizedPayload, observedEffect: payload() });
  assert.equal(match.decision, "ALLOW");
  assert.equal(match.code, "READBACK_MATCH");
  assert.equal(match.executionAllowed, true);
  assert.equal(checkReadback({ authorizedPayload: null, observedEffect: payload() }).code, "AUTHORIZED_PAYLOAD_INVALID");
});

test("cross-process replay protection and encrypted keystore persistence", (t) => {
  const dir = tmpDir(t);
  const store = path.join(dir, "keystore.json");
  const masterKeyFile = path.join(dir, "master.key");
  const audit = createJsonlAuditSink(path.join(dir, "audit.jsonl"));
  // An explicit master key file lets child processes open the same keystore.
  const masterKey = generateMasterKey();
  fs.writeFileSync(masterKeyFile, masterKey.toString("base64") + "\n", { encoding: "utf8", mode: 0o600 });
  const parent = makeProvider(t, { providerId: "test-kms", storePath: store, masterKey });
  parent.createKey({ keyId: "sign-1", usage: "SIGNING" });
  const signer = createSigningService({ provider: parent, clock: () => 100 });
  const authorizationReceipt = signer.signReceipt({ payload: payload(), keyId: "sign-1" });
  const authPath = path.join(dir, "authorization.json");
  const requestPath = path.join(dir, "request.json");
  fs.writeFileSync(authPath, JSON.stringify(authorizationReceipt));
  fs.writeFileSync(requestPath, JSON.stringify({ requestId: "req-cross-1", payload: payload() }));
  const shards = [path.join(dir, "cross-s1.json"), path.join(dir, "cross-s2.json")].join(",");
  const anchor = path.join(dir, "cross-anchor.json");
  const runWorker = (outName, requestFile, extra = []) => spawnSync(process.execPath, [
    WORKER,
    "--store", store,
    "--master-key-file", masterKeyFile,
    "--provider-id", "test-kms",
    "--region", "region-cross",
    "--shards", shards,
    "--anchor", anchor,
    "--authorization", authPath,
    "--request", requestFile,
    "--out", path.join(dir, outName),
    "--audit", path.join(dir, "worker-audit.jsonl"),
    ...extra,
  ], { encoding: "utf8" });

  const firstRun = runWorker("out-1.json", requestPath);
  assert.equal(firstRun.status, 0, firstRun.stderr);
  const first = JSON.parse(fs.readFileSync(path.join(dir, "out-1.json"), "utf8"));
  assert.equal(first.decision, "ALLOW");
  assert.equal(first.actionReceipt.keyVersion, 1);
  assert.equal(signer.verifyReceipt(first.actionReceipt, { expectedType: "EXECUTION_RECEIPT" }).ok, true);

  parent.rotateKey("sign-1");
  const secondRun = runWorker("out-2.json", requestPath);
  assert.equal(secondRun.status, 3, secondRun.stderr);
  const second = JSON.parse(fs.readFileSync(path.join(dir, "out-2.json"), "utf8"));
  assert.equal(second.decision, "HOLD");
  assert.equal(second.code, "DUPLICATE_CLAIM");

  fs.writeFileSync(requestPath, JSON.stringify({ requestId: "req-cross-2", payload: payload() }));
  const thirdRun = runWorker("out-3.json", requestPath);
  assert.equal(thirdRun.status, 0, thirdRun.stderr);
  const third = JSON.parse(fs.readFileSync(path.join(dir, "out-3.json"), "utf8"));
  assert.equal(third.decision, "ALLOW");
  assert.equal(third.actionReceipt.keyVersion, 2);
  assert.equal(signer.verifyReceipt(third.actionReceipt, { expectedType: "EXECUTION_RECEIPT" }).ok, true);

  const wrongKeyFile = path.join(dir, "wrong.key");
  fs.writeFileSync(wrongKeyFile, generateMasterKey().toString("base64") + "\n", "utf8");
  const badKeyRun = spawnSync(process.execPath, [
    WORKER,
    "--store", store,
    "--master-key-file", wrongKeyFile,
    "--provider-id", "test-kms",
    "--region", "region-cross",
    "--shards", shards,
    "--anchor", anchor,
    "--authorization", authPath,
    "--request", requestPath,
    "--out", path.join(dir, "out-bad.json"),
  ], { encoding: "utf8" });
  assert.equal(badKeyRun.status, 3, badKeyRun.stderr);
  const bad = JSON.parse(fs.readFileSync(path.join(dir, "out-bad.json"), "utf8"));
  assert.equal(bad.decision, "HOLD");
  assert.equal(bad.code, "KEYSTORE_UNLOCK_FAILED");

  const events = readAuditLog(path.join(dir, "worker-audit.jsonl"));
  assert.ok(events.some((e) => e.type === "KEY_SIGNED"));
  assert.ok(events.some((e) => e.type === "RECEIPT_SIGNED"));
});

test("atomic audit append validates before writing and leaves the log unchanged on rejection", (t) => {
  const dir = tmpDir(t);
  const auditPath = path.join(dir, "audit.jsonl");
  const audit = createJsonlAuditSink(auditPath, {
    validate: (event, existing) => event.type !== "BLOCKED" && !existing.some((e) => e.id === event.id),
  });
  audit({ type: "KEY_CREATED", id: "a" });
  assert.throws(() => audit({ type: "BLOCKED", id: "b" }), (e) => e?.code === "AUDIT_EVENT_REJECTED");
  assert.throws(() => audit({ type: "KEY_CREATED", id: "a" }), (e) => e?.code === "AUDIT_EVENT_REJECTED");
  assert.deepEqual(readAuditLog(auditPath), [{ type: "KEY_CREATED", id: "a" }]);
  assert.equal(fs.existsSync(auditPath + ".lock"), true);
});

test("atomic audit append fails closed on a corrupt existing log and does not append", (t) => {
  const dir = tmpDir(t);
  const auditPath = path.join(dir, "audit.jsonl");
  fs.writeFileSync(auditPath, "{broken\n", "utf8");
  const audit = createJsonlAuditSink(auditPath);
  assert.throws(() => audit({ type: "KEY_CREATED", id: "a" }), (e) => e?.code === "AUDIT_LOG_CORRUPT");
  assert.equal(fs.readFileSync(auditPath, "utf8"), "{broken\n");
});

test("same-inode flock: concurrent processes append audit events without loss and keep one lock inode", async (t) => {
  if (process.platform === "win32") return;
  const dir = tmpDir(t);
  const auditPath = path.join(dir, "audit.jsonl");
  const audit = createJsonlAuditSink(auditPath, { timeoutMs: 15000 });
  audit({ type: "SEED", id: "seed" });
  const lockPath = auditPath + ".lock";
  const inode = fs.statSync(lockPath).ino;
  const moduleUrl = new URL("../../examples/key-management-resilience/audit-log.mjs", import.meta.url).href;
  const runWorker = (workerId) => new Promise((resolve, reject) => {
    const code = `import { createJsonlAuditSink } from ${JSON.stringify(moduleUrl)}; const sink = createJsonlAuditSink(${JSON.stringify(auditPath)}, { timeoutMs: 15000 }); for (let i = 0; i < 10; i++) sink({ type: "WORKER_EVENT", worker: ${workerId}, i });`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", reject);
    child.on("exit", (status) => (status === 0 ? resolve() : reject(new Error(stderr || `audit worker exited ${status}`))));
  });
  await Promise.all([0, 1, 2, 3].map(runWorker));
  assert.equal(fs.statSync(lockPath).ino, inode);
  const events = readAuditLog(auditPath);
  assert.equal(events.length, 41);
  assert.equal(events[0].type, "SEED");
  const workerKeys = new Set(events.slice(1).map((e) => `${e.worker}:${e.i}`));
  assert.equal(workerKeys.size, 40);
});
