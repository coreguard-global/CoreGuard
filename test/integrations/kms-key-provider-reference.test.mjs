// Tests for the KMS key-provider reference (track 1): one shared lifecycle
// conformance suite, a sign-only service, and the offline demo. Local synthetic
// reference only: not an HSM, not cloud KMS, not production custody.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { LocalKeyProvider, generateMasterKey } from "../../examples/key-management-resilience/local-provider.mjs";
import { KeyProvider, KmsReferenceError } from "../../examples/key-management-resilience/provider-interface.mjs";
import { runProviderConformance } from "../../examples/key-management-resilience/provider-conformance.mjs";
import { KEY_SIGNATURE_SCHEMA, createSignOnlyService } from "../../examples/key-management-resilience/sign-only-service.mjs";
import { createSimulatedSoftHsmProvider } from "../../examples/key-management-resilience/softhsm-pkcs11-provider.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEMO = path.join(ROOT, "examples/key-management-resilience/kms-key-provider-demo.mjs");

function codeOf(fn) {
  try {
    fn();
  } catch (error) {
    return error?.code ?? String(error);
  }
  return "NO_ERROR";
}

test("shared lifecycle conformance passes for the local software provider", (t) => {
  const provider = new LocalKeyProvider({ providerId: "conformance-local", masterKey: generateMasterKey() });
  t.after(() => provider.dispose());
  const result = runProviderConformance(provider);
  assert.equal(result.providerId, "conformance-local");
  assert.equal(result.passed, 8);
  assert.ok(result.scenarios.includes("revoked keys fail closed for sign, rotate, wrap, unwrap and verify"));
});

test("shared lifecycle conformance passes for the simulated PKCS#11 adapter", (t) => {
  const provider = createSimulatedSoftHsmProvider({ providerId: "conformance-pkcs11-sim" });
  t.after(() => provider.dispose());
  const result = runProviderConformance(provider);
  assert.equal(result.providerId, "conformance-pkcs11-sim");
  assert.equal(result.passed, 8);
  assert.equal(provider._backend.simulation, true);
});

test("conformance runner fails closed for a provider that does not implement the contract", (t) => {
  const broken = new KeyProvider("broken-provider");
  assert.throws(() => runProviderConformance(broken), (error) => error.code === "CONFORMANCE_FAILED" && /create signing key/.test(error.message));
});

test("sign-only service signs data, verifies it, and rejects tampered data", (t) => {
  const provider = new LocalKeyProvider({ providerId: "sign-only-local" });
  t.after(() => provider.dispose());
  provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  const signer = createSignOnlyService({ provider, clock: () => 1767225600 });
  const record = signer.signData({ keyId: "sign-1", data: "release-invoice:INV-1" });
  assert.equal(record.schema, KEY_SIGNATURE_SCHEMA);
  assert.equal(record.keyVersion, 1);
  assert.equal(record.algorithm, "Ed25519");
  assert.match(record.dataDigest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(record.signedAt, 1767225600);
  assert.equal(record.signature.length, 88);
  assert.ok(!JSON.stringify(record).includes("PRIVATE KEY"));
  const verified = signer.verifySignature(record, "release-invoice:INV-1");
  assert.equal(verified.ok, true);
  assert.equal(verified.code, "OK");
  assert.equal(verified.keyStatus, "ACTIVE");
  assert.equal(signer.verifySignature(record, "release-invoice:INV-2").code, "SIGNATURE_DIGEST_MISMATCH");
  assert.equal(signer.verifySignature({ ...record, signature: "A".repeat(88) }, "release-invoice:INV-1").code, "SIGNATURE_INVALID");
  assert.equal(signer.verifySignature({ ...record, extra: true }, "release-invoice:INV-1").code, "SIGNATURE_MALFORMED");
});

test("sign-only service handles rotation, revocation, wrong key usage and malformed input fail closed", (t) => {
  const provider = new LocalKeyProvider({ providerId: "sign-only-lifecycle" });
  t.after(() => provider.dispose());
  provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  provider.createKey({ keyId: "env-1", usage: "ENVELOPE" });
  const signer = createSignOnlyService({ provider, clock: () => 100 });
  const oldRecord = signer.signData({ keyId: "sign-1", data: "old" });
  provider.rotateKey("sign-1");
  const newRecord = signer.signData({ keyId: "sign-1", data: "new" });
  assert.equal(newRecord.keyVersion, 2);
  const oldVerify = signer.verifySignature(oldRecord, "old");
  assert.equal(oldVerify.ok, true);
  assert.equal(oldVerify.keyStatus, "RETIRED");
  assert.equal(codeOf(() => signer.signData({ keyId: "env-1", data: "x" })), "KEY_USAGE_MISMATCH");
  assert.equal(codeOf(() => signer.signData({ keyId: "missing", data: "x" })), "KEY_NOT_FOUND");
  assert.equal(codeOf(() => signer.signData({ keyId: "sign-1", data: 42 })), "SIGN_DATA_INVALID");
  assert.equal(codeOf(() => signer.signData({ keyId: "", data: "x" })), "KEY_ID_INVALID");
  const badClock = createSignOnlyService({ provider, clock: () => { throw new Error("offline"); } });
  assert.equal(codeOf(() => badClock.signData({ keyId: "sign-1", data: "x" })), "CLOCK_UNAVAILABLE");
  for (const bad of [null, [], "record", { ...oldRecord, signature: "é".repeat(88) }, { ...oldRecord, schema: "other" }, { ...oldRecord, algorithm: "RSA" }, { ...oldRecord, keyVersion: 0 }, { ...oldRecord, keyVersion: 9 }]) {
    let result;
    assert.doesNotThrow(() => { result = signer.verifySignature(bad, "old"); });
    assert.equal(result.ok, false);
  }
  assert.equal(signer.verifySignature(oldRecord, "old").ok, true);
  provider.revokeKey("sign-1", { reason: "compromise" });
  assert.equal(codeOf(() => signer.signData({ keyId: "sign-1", data: "x" })), "KEY_REVOKED");
  const revoked = signer.verifySignature(newRecord, "new");
  assert.equal(revoked.ok, false);
  assert.equal(revoked.code, "KEY_REVOKED");
  const unknownKey = signer.verifySignature({ ...newRecord, keyId: "missing" }, "new");
  assert.equal(unknownKey.code, "SIGNATURE_KEY_UNKNOWN");
});

test("sign-only service audit records carry digest and size but no payload or private material, and fail closed", (t) => {
  const events = [];
  const provider = new LocalKeyProvider({ providerId: "sign-only-audit", audit: (event) => events.push(event) });
  t.after(() => provider.dispose());
  provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  const signer = createSignOnlyService({ provider, clock: () => 100, audit: (event) => events.push(event) });
  const record = signer.signData({ keyId: "sign-1", data: "secret-payload-should-not-be-logged" });
  const signedEvent = events.find((event) => event.type === "DATA_SIGNED");
  assert.ok(signedEvent);
  assert.equal(signedEvent.dataDigest, record.dataDigest);
  assert.equal(signedEvent.dataBytes, Buffer.byteLength("secret-payload-should-not-be-logged"));
  assert.ok(!JSON.stringify(events).includes("secret-payload-should-not-be-logged"));
  assert.ok(!JSON.stringify(events).includes("PRIVATE KEY"));
  const failing = createSignOnlyService({ provider, clock: () => 100, audit: () => { throw new Error("sink down"); } });
  assert.equal(codeOf(() => failing.signData({ keyId: "sign-1", data: "x" })), "AUDIT_SINK_FAILED");
  assert.throws(() => createSignOnlyService({ provider, audit: "not-a-function" }), (error) => error.code === "AUDIT_SINK_INVALID");
  assert.throws(() => createSignOnlyService({ provider: null }), (error) => error instanceof KmsReferenceError && error.code === "PROVIDER_INVALID");
});

test("offline KMS key-provider demo runs with both providers and states the non-production boundary", () => {
  const result = spawnSync(process.execPath, [DEMO], { cwd: ROOT, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /local-software-provider: 8 conformance scenarios passed/);
  assert.match(result.stdout, /simulated-pkcs11-provider: 8 conformance scenarios passed/);
  assert.match(result.stdout, /Boundary: local software reference and PKCS#11-shaped simulation only; not an HSM, not cloud KMS, not production/);
  assert.match(result.stdout, /Production status: HOLD/);
});
