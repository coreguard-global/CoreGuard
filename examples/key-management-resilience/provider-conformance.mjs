// Provider-agnostic lifecycle conformance runner for the key provider contract.
//
// Any provider that implements provider-interface.mjs can run these scenarios:
// LocalKeyProvider, the simulated SoftHSM2/PKCS#11 adapter, or a future real
// KMS adapter. This suite proves contract behavior in-process only. It does NOT
// prove production custody, hardware protection, HA or external audit.
import { assertKeyProvider } from "./provider-interface.mjs";

function codeOf(fn) {
  try {
    fn();
  } catch (error) {
    return error?.code ?? String(error);
  }
  return "NO_ERROR";
}

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function wrapFailure(scenario, error) {
  const code = error?.code ? ` (${error.code})` : "";
  const wrapped = new Error(`CONFORMANCE_FAILED at ${scenario}${code}: ${error?.message ?? error}`);
  wrapped.code = "CONFORMANCE_FAILED";
  wrapped.cause = error;
  return wrapped;
}

/**
 * Run the shared key lifecycle scenarios against one provider.
 * Throws Error with code CONFORMANCE_FAILED on the first failed scenario.
 */
export function runProviderConformance(provider, { keyPrefix = "conformance" } = {}) {
  const scenarios = [];
  let passed = 0;
  const run = (name, fn) => {
    let value;
    try {
      value = fn();
    } catch (error) {
      if (error?.code === "CONFORMANCE_FAILED") throw error;
      throw wrapFailure(name, error);
    }
    scenarios.push(name);
    passed += 1;
    return value;
  };
  const expectCode = (fn, expected, label) => {
    const actual = codeOf(fn);
    check(actual === expected, `${label}: expected ${expected}, got ${actual}`);
  };

  const signId = `${keyPrefix}-sign`;
  const envId = `${keyPrefix}-env`;

  run("contract", () => {
    assertKeyProvider(provider);
    check(provider.exportPrivateKey === undefined, "exportPrivateKey must not exist");
    check(provider.getPrivateKey === undefined, "getPrivateKey must not exist");
  });

  run("create signing key exposes public metadata only", () => {
    const meta = provider.createKey({ keyId: signId, usage: "SIGNING" });
    check(meta.keyId === signId, "keyId mismatch");
    check(meta.activeVersion === 1, "activeVersion must start at 1");
    check(meta.versions.length === 1, "one version expected");
    check(meta.versions[0].algorithm === "Ed25519", "algorithm must be Ed25519");
    check(meta.versions[0].status === "ACTIVE", "new version must be ACTIVE");
    check(typeof meta.versions[0].publicKeyPem === "string" && meta.versions[0].publicKeyPem.includes("BEGIN PUBLIC KEY"), "public key PEM missing");
    const serialized = JSON.stringify([meta, provider.getKey(signId), provider.getPublicKey(signId), provider.listKeys()]);
    check(!serialized.includes("PRIVATE KEY"), "public metadata must not include private key material");
    check(!serialized.includes("wrappedPrivateKey"), "public metadata must not include wrapped private material");
    check(provider.listKeys().some((k) => k.keyId === signId), "listKeys must include created key");
    return meta;
  });

  run("sign and verify round trip; tamper fails closed", () => {
    const signed = provider.sign({ keyId: signId, data: "conformance-payload-v1" });
    check(signed.version === 1, "first signature must use version 1");
    check(signed.algorithm === "Ed25519", "signature algorithm mismatch");
    check(provider.verify({ keyId: signId, data: "conformance-payload-v1", signature: signed.signature }).ok === true, "valid signature must verify");
    check(provider.verify({ keyId: signId, data: "tampered", signature: signed.signature }).code === "SIGNATURE_INVALID", "tampered data must fail with SIGNATURE_INVALID");
    check(provider.verify({ keyId: signId, version: 2, data: "conformance-payload-v1", signature: signed.signature }).code === "KEY_VERSION_NOT_FOUND", "unknown version must fail with KEY_VERSION_NOT_FOUND");
  });

  let firstSignature;
  run("rotate retires the old version and creates the next version", () => {
    firstSignature = provider.sign({ keyId: signId, data: "conformance-rotate" });
    const rotated = provider.rotateKey(signId);
    check(rotated.activeVersion === 2, "rotation must activate version 2");
    check(rotated.versions[0].status === "RETIRED", "version 1 must be RETIRED");
    check(rotated.versions[1].status === "ACTIVE", "version 2 must be ACTIVE");
    return rotated;
  });

  run("historical verification and active-version signing after rotation", () => {
    const oldCheck = provider.verify({ keyId: signId, version: 1, data: "conformance-rotate", signature: firstSignature.signature });
    check(oldCheck.ok === true, "old signature must still verify");
    check(oldCheck.keyStatus === "RETIRED", "old verification must report RETIRED");
    expectCode(() => provider.sign({ keyId: signId, version: 1, data: "x" }), "KEY_VERSION_NOT_ACTIVE", "retired version must not sign");
    const fresh = provider.sign({ keyId: signId, data: "conformance-rotate-v2" });
    check(fresh.version === 2, "new signature must use version 2");
    check(fresh.signature !== firstSignature.signature, "new signature must differ");
  });

  run("invalid inputs return explicit codes", () => {
    expectCode(() => provider.createKey({ keyId: `${keyPrefix}-sign`, usage: "SIGNING" }), "KEY_ALREADY_EXISTS", "duplicate key");
    expectCode(() => provider.createKey({ keyId: "bad/id" }), "KEY_ID_INVALID", "invalid keyId");
    expectCode(() => provider.createKey({ keyId: `${keyPrefix}-bad-usage`, usage: "OTHER" }), "KEY_USAGE_INVALID", "invalid usage");
    expectCode(() => provider.getKey("missing-key"), "KEY_NOT_FOUND", "missing key");
    expectCode(() => provider.sign({ keyId: signId, data: 42 }), "SIGN_DATA_INVALID", "invalid sign data");
    const malformed = provider.verify({ keyId: signId, data: "x", signature: "not a signature" });
    check(malformed.ok === false && malformed.code === "SIGNATURE_INVALID", "malformed signature must fail closed");
  });

  run("envelope key wrap/unwrap and rotation", () => {
    const meta = provider.createKey({ keyId: envId, usage: "ENVELOPE" });
    check(meta.versions[0].algorithm === "AES-256-GCM", "envelope algorithm mismatch");
    expectCode(() => provider.getPublicKey(envId), "KEY_USAGE_MISMATCH", "envelope key must not expose a public key");
    expectCode(() => provider.sign({ keyId: envId, data: "x" }), "KEY_USAGE_MISMATCH", "envelope key must not sign");
    expectCode(() => provider.wrapKey({ keyId: signId, plaintextKey: Buffer.alloc(32) }), "KEY_USAGE_MISMATCH", "signing key must not wrap");
    const secret = Buffer.alloc(32, 5);
    const first = provider.wrapKey({ keyId: envId, plaintextKey: secret });
    check(first.version === 1, "first wrap must use version 1");
    check(Buffer.compare(provider.unwrapKey(first), secret) === 0, "unwrap mismatch");
    provider.rotateKey(envId);
    const second = provider.wrapKey({ keyId: envId, plaintextKey: secret });
    check(second.version === 2, "wrap after rotation must use version 2");
    check(Buffer.compare(provider.unwrapKey(first), secret) === 0, "old wrapped key must still unwrap");
    check(Buffer.compare(provider.unwrapKey(second), secret) === 0, "new wrapped key must unwrap");
    const flipped = Buffer.from(second.ciphertext, "base64");
    flipped[0] ^= 0x01;
    expectCode(() => provider.unwrapKey({ ...second, ciphertext: flipped.toString("base64") }), "WRAP_AUTH_FAILED", "tampered wrapped key must fail");
    expectCode(() => provider.wrapKey({ keyId: envId, plaintextKey: Buffer.alloc(16) }), "WRAP_KEY_INVALID", "short plaintext key must fail");
  });

  run("revoked keys fail closed for sign, rotate, wrap, unwrap and verify", () => {
    const signed = provider.sign({ keyId: signId, data: "before-revoke" });
    const wrapped = provider.wrapKey({ keyId: envId, plaintextKey: Buffer.alloc(32, 7) });
    const revSign = provider.revokeKey(signId, { reason: "conformance" });
    const revEnv = provider.revokeKey(envId, { reason: "conformance" });
    check(revSign.status === "REVOKED", "signing key must be REVOKED");
    check(revEnv.status === "REVOKED", "envelope key must be REVOKED");
    expectCode(() => provider.sign({ keyId: signId, data: "x" }), "KEY_REVOKED", "revoked key must not sign");
    expectCode(() => provider.rotateKey(signId), "KEY_REVOKED", "revoked key must not rotate");
    const revokedCheck = provider.verify({ keyId: signId, data: "before-revoke", signature: signed.signature });
    check(revokedCheck.ok === false && revokedCheck.code === "KEY_REVOKED", "revoked key verification must fail closed");
    expectCode(() => provider.wrapKey({ keyId: envId, plaintextKey: Buffer.alloc(32) }), "KEY_REVOKED", "revoked key must not wrap");
    expectCode(() => provider.unwrapKey(wrapped), "KEY_REVOKED", "revoked key must not unwrap");
  });

  return {
    providerId: provider.providerId,
    passed,
    scenarios: Object.freeze([...scenarios]),
  };
}
