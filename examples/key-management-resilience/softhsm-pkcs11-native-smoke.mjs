// Opt-in smoke run of the SoftHSM2 PKCS#11 adapter against a real SoftHSM2
// SOFTWARE token through the native pkcs11js binding.
//
// This is a software simulation run, NOT a physical HSM, NOT a managed KMS and
// NOT production key custody. It exits non-zero when the local SoftHSM2 module,
// initialized token, PIN or pkcs11js binding is missing; no native dependency
// is bundled with CoreGuard and normal test runs do not need it.
//
// Usage:
//   SOFTHSM2_MODULE=/path/to/libsofthsm2.so \
//   SOFTHSM2_TOKEN_LABEL=coreguard-pkcs11-test \
//   SOFTHSM2_PIN=******** \
//   PKCS11JS_PATH=/path/to/node_modules/pkcs11js \
//   node examples/key-management-resilience/softhsm-pkcs11-native-smoke.mjs
import { createRequire } from "node:module";
import { resolve } from "node:path";

import { SoftHsmPkcs11Provider } from "./softhsm-pkcs11-provider.mjs";
import { createSoftHsmPkcs11NativeBackend } from "./softhsm-pkcs11-native-backend.mjs";

const require = createRequire(import.meta.url);
const modulePath = process.env.SOFTHSM2_MODULE;
const pin = process.env.SOFTHSM2_PIN;
const tokenLabel = process.env.SOFTHSM2_TOKEN_LABEL || null;
const bindingPath = process.env.PKCS11JS_PATH || "pkcs11js";
let bindingVersion = "unknown";
try {
  bindingVersion = require(process.env.PKCS11JS_PATH ? resolve(bindingPath, "package.json") : "pkcs11js/package.json").version;
} catch { /* keep unknown */ }

if (!modulePath) {
  console.error("SOFTHSM2_MODULE is required (path to libsofthsm2.so)");
  process.exit(2);
}
if (!pin) {
  console.error("SOFTHSM2_PIN is required (token user PIN; never logged)");
  process.exit(2);
}

let pkcs11js;
try {
  try {
    pkcs11js = require(bindingPath);
  } catch (firstError) {
    if (process.env.PKCS11JS_PATH) pkcs11js = require(resolve(bindingPath, "package.json")) && require(bindingPath);
    else throw firstError;
  }
} catch (error) {
  console.error(`pkcs11js binding not loadable: ${error.message}`);
  process.exit(2);
}

function codeOf(fn) {
  try {
    fn();
  } catch (error) {
    return error?.code ?? String(error);
  }
  return "NO_ERROR";
}

const checks = [];
function check(name, condition, detail = null) {
  const passed = Boolean(condition);
  checks.push({ name, passed, ...(detail === null ? {} : { detail }) });
  if (!passed) throw new Error(`check failed: ${name}`);
}

let backend;
let provider;
try {
  backend = createSoftHsmPkcs11NativeBackend({ pkcs11js, modulePath, pin, tokenLabel });
  const audit = [];
  provider = new SoftHsmPkcs11Provider({
    providerId: "softhsm2-pkcs11-native-softHSM2-software-simulation",
    tokenLabel: backend.tokenLabel,
    backend,
    audit: (event) => audit.push(event),
  });

  const info = backend.describe();
  check("backend is marked software simulation", backend.simulation === true && backend.simulationKind === "softhsm2-software-token" && backend.auditLabel === "pkcs11-softHSM2-software-simulation");
  check("SoftHSM2 token and mechanisms available", info.tokenModel === "SoftHSM v2" && info.mechanisms.eddsa && info.mechanisms.ecEdwardsKeyPairGen && info.mechanisms.aesGcm && info.mechanisms.aesKeyGen);

  provider.createKey({ keyId: "sign-1", usage: "SIGNING" });
  const signMeta = provider.getKey("sign-1");
  const signJson = JSON.stringify([signMeta, provider.getPublicKey("sign-1")]);
  check("signing key created; public metadata has no private material", signMeta.versions[0].algorithm === "Ed25519" && signJson.includes("BEGIN PUBLIC KEY") && !signJson.includes("PRIVATE KEY") && !signJson.includes("handle"));

  const sig1 = provider.sign({ keyId: "sign-1", data: "native-softhsm2-receipt-v1" });
  check("Ed25519 signature is 64 bytes from the token", sig1.version === 1 && Buffer.from(sig1.signature, "base64").length === 64);
  const verify1 = provider.verify({ keyId: "sign-1", data: "native-softhsm2-receipt-v1", signature: sig1.signature });
  check("native-token Ed25519 signature verifies", verify1.ok === true);
  check("tampered payload is rejected", provider.verify({ keyId: "sign-1", data: "tampered", signature: sig1.signature }).code === "SIGNATURE_INVALID");

  const rotated = provider.rotateKey("sign-1");
  check("signing key rotates to version 2", rotated.activeVersion === 2 && rotated.versions[0].status === "RETIRED" && rotated.versions[1].status === "ACTIVE");
  const oldVerify = provider.verify({ keyId: "sign-1", version: 1, data: "native-softhsm2-receipt-v1", signature: sig1.signature });
  check("retired version 1 still verifies historical signature", oldVerify.ok === true && oldVerify.keyStatus === "RETIRED");
  check("retired version 1 refuses new signatures", codeOf(() => provider.sign({ keyId: "sign-1", version: 1, data: "x" })) === "KEY_VERSION_NOT_ACTIVE");
  const sig2 = provider.sign({ keyId: "sign-1", data: "native-softhsm2-receipt-v2" });
  check("active version 2 signs and verifies", sig2.version === 2 && provider.verify({ keyId: "sign-1", data: "native-softhsm2-receipt-v2", signature: sig2.signature }).ok === true);

  provider.createKey({ keyId: "env-1", usage: "ENVELOPE" });
  const plaintext = Buffer.alloc(32, 0x5a);
  const wrapped1 = provider.wrapKey({ keyId: "env-1", plaintextKey: plaintext });
  check("AES-256-GCM wrap returns version 1 envelope", wrapped1.version === 1 && wrapped1.algorithm === "AES-256-GCM" && Buffer.from(wrapped1.ciphertext, "base64").length === 32 && Buffer.from(wrapped1.iv, "base64").length === 12 && Buffer.from(wrapped1.tag, "base64").length === 16);
  check("AES-256-GCM unwrap round-trips", Buffer.compare(provider.unwrapKey(wrapped1), plaintext) === 0);
  const flipped = Buffer.from(wrapped1.ciphertext, "base64");
  flipped[0] ^= 0x01;
  check("tampered wrapped key fails authentication", codeOf(() => provider.unwrapKey({ ...wrapped1, ciphertext: flipped.toString("base64") })) === "WRAP_AUTH_FAILED");
  const rotatedEnv = provider.rotateKey("env-1");
  check("envelope key rotates to version 2", rotatedEnv.activeVersion === 2);
  const wrapped2 = provider.wrapKey({ keyId: "env-1", plaintextKey: plaintext });
  check("old and new envelope versions unwrap", wrapped2.version === 2 && Buffer.compare(provider.unwrapKey(wrapped1), plaintext) === 0 && Buffer.compare(provider.unwrapKey(wrapped2), plaintext) === 0);

  const nonExportable = backend.probeNonExportable();
  check("private and secret key values are not readable through PKCS#11", nonExportable.checked >= 4 && nonExportable.allBlocked === true, nonExportable);

  const signRevoked = provider.revokeKey("sign-1", { reason: "native-smoke" });
  const envRevoked = provider.revokeKey("env-1", { reason: "native-smoke" });
  check("revoke marks keys and destroys token objects", signRevoked.status === "REVOKED" && envRevoked.status === "REVOKED" && provider.getKey("sign-1").versions.every((v) => !("handle" in v)));
  check("revoked signing key fails sign and verify", codeOf(() => provider.sign({ keyId: "sign-1", data: "x" })) === "KEY_REVOKED" && provider.verify({ keyId: "sign-1", data: "native-softhsm2-receipt-v1", signature: sig1.signature }).code === "KEY_REVOKED");
  check("revoked envelope key fails wrap and unwrap", codeOf(() => provider.wrapKey({ keyId: "env-1", plaintextKey: plaintext })) === "KEY_REVOKED" && codeOf(() => provider.unwrapKey(wrapped2)) === "KEY_REVOKED");
  check("revoke leaves no tracked token objects", backend.probeNonExportable().checked === 0);

  const eventText = JSON.stringify(audit);
  check("audit events carry the software-simulation backend label and no private key", audit.length > 0 && audit.every((e) => e.backend === backend.auditLabel) && !eventText.includes("PRIVATE KEY"));

  console.log(JSON.stringify({
    ok: true,
    result: "VERIFIED_SOFTWARE_SIMULATION_ONLY",
    scope: "Native PKCS#11 binding to a real SoftHSM2 software token; not a physical HSM, not a managed KMS, not production custody",
    nodeVersion: process.version,
    binding: { package: "pkcs11js", version: bindingVersion },
    token: info,
    checks,
    auditEventCount: audit.length,
    auditBackendLabel: backend.auditLabel,
  }, null, 2));
} catch (error) {
  console.log(JSON.stringify({
    ok: false,
    result: "FAILED",
    scope: "Native PKCS#11 binding to a real SoftHSM2 software token; still software simulation, not a physical HSM",
    error: error?.message ?? String(error),
    checks,
  }, null, 2));
  process.exitCode = 1;
} finally {
  try { provider?.dispose(); } catch { /* ignore */ }
  try { if (!provider) backend?.dispose(); } catch { /* ignore */ }
}
