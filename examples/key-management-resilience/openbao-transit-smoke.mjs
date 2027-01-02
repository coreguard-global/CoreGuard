// Opt-in smoke run of the optional OpenBao Transit adapter against a real
// OpenBao server (for example a local `bao server -dev` instance).
//
// SCOPE: OPTIONAL PRODUCTION ADAPTER smoke check. OpenBao in dev mode is NOT a
// production deployment, NOT an HSM, and this run does not test OpenBao
// policies, TLS, seal/unseal, auto-unseal, backup/restore, HA, namespaces,
// token renewal or audit-device delivery. It exits non-zero when OpenBao is
// unreachable, the token is rejected or a check fails.
//
// Usage:
//   OPENBAO_ADDR=http://127.0.0.1:8200 \
//   OPENBAO_TOKEN=******** \
//   OPENBAO_TRANSIT_MOUNT=transit \
//   node examples/key-management-resilience/openbao-transit-smoke.mjs
import { randomBytes } from "node:crypto";

import { createOpenBaoTransitProvider } from "./openbao-transit-provider.mjs";

const baseUrl = process.env.OPENBAO_ADDR;
const token = process.env.OPENBAO_TOKEN;
const mount = process.env.OPENBAO_TRANSIT_MOUNT || "transit";
const keyPrefix = process.env.OPENBAO_KEY_PREFIX || "coreguard-smoke-";

if (!baseUrl) {
  console.error("OPENBAO_ADDR is required (for example http://127.0.0.1:8200)");
  process.exit(2);
}
if (!token) {
  console.error("OPENBAO_TOKEN is required (never logged)");
  process.exit(2);
}

const checks = [];
function check(name, condition, detail = null) {
  const passed = Boolean(condition);
  checks.push({ name, passed, ...(detail === null ? {} : { detail }) });
  if (!passed) throw new Error(`check failed: ${name}`);
}

async function codeOf(fn) {
  try {
    await fn();
  } catch (error) {
    return error?.code ?? String(error);
  }
  return "NO_ERROR";
}

const runId = `${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
const signId = `sign-${runId}`;
const envId = `env-${runId}`;
const created = new Set();
const audit = [];
let provider;
let serverVersion = null;

try {
  try {
    const health = await fetch(`${baseUrl.replace(/\/+$/, "")}/v1/sys/health`);
    const data = await health.json();
    serverVersion = typeof data?.version === "string" ? data.version : null;
  } catch { /* provider checks will fail closed if OpenBao is unreachable */ }

  provider = createOpenBaoTransitProvider({
    providerId: "openbao-transit-smoke",
    baseUrl,
    token,
    mount,
    keyPrefix: `coreguard-smoke-${runId}-`,
    audit: (event) => audit.push(event),
  });

  check("adapter is scoped as optional production adapter", provider.adapterScope === "OPTIONAL_PRODUCTION_ADAPTER" && provider.providerKind === "openbao-transit");

  const createdSign = await provider.createKey({ keyId: signId, usage: "SIGNING" });
  created.add(signId);
  const signJson = JSON.stringify([createdSign, provider.getPublicKey(signId)]);
  check("signing key created; public metadata has no private material", createdSign.versions[0].algorithm === "Ed25519" && signJson.includes("BEGIN PUBLIC KEY") && !signJson.includes("PRIVATE KEY") && !signJson.includes("handle"));

  const sig1 = await provider.sign({ keyId: signId, data: "openbao-transit-smoke-v1" });
  check("Ed25519 signature is 64 bytes from OpenBao Transit", sig1.version === 1 && Buffer.from(sig1.signature, "base64").length === 64);
  check("OpenBao Transit signature verifies", (await provider.verify({ keyId: signId, data: "openbao-transit-smoke-v1", signature: sig1.signature })).ok === true);
  check("tampered payload is rejected", (await provider.verify({ keyId: signId, data: "tampered", signature: sig1.signature })).code === "SIGNATURE_INVALID");

  const rotated = await provider.rotateKey(signId);
  check("signing key rotates to version 2", rotated.activeVersion === 2 && rotated.versions[0].status === "RETIRED" && rotated.versions[1].status === "ACTIVE" && rotated.versions[0].publicKeyPem !== rotated.versions[1].publicKeyPem);
  const oldVerify = await provider.verify({ keyId: signId, version: 1, data: "openbao-transit-smoke-v1", signature: sig1.signature });
  check("retired version 1 still verifies historical signature", oldVerify.ok === true && oldVerify.keyStatus === "RETIRED");
  check("retired version 1 refuses new signatures", (await codeOf(() => provider.sign({ keyId: signId, version: 1, data: "x" }))) === "KEY_VERSION_NOT_ACTIVE");
  const sig2 = await provider.sign({ keyId: signId, data: "openbao-transit-smoke-v2" });
  check("active version 2 signs and verifies", sig2.version === 2 && (await provider.verify({ keyId: signId, data: "openbao-transit-smoke-v2", signature: sig2.signature })).ok === true);

  await provider.createKey({ keyId: envId, usage: "ENVELOPE" });
  created.add(envId);
  const plaintext = Buffer.alloc(32, 0x5a);
  const wrapped1 = await provider.wrapKey({ keyId: envId, plaintextKey: plaintext });
  check("AES-256-GCM wrap returns version 1 OpenBao ciphertext", wrapped1.version === 1 && wrapped1.algorithm === "AES-256-GCM" && wrapped1.ciphertext.startsWith("vault:v1:"));
  check("AES-256-GCM unwrap round-trips", Buffer.compare(await provider.unwrapKey(wrapped1), plaintext) === 0);
  const payload = Buffer.from(wrapped1.ciphertext.split(":")[2], "base64");
  payload[12] ^= 0x01;
  check("tampered wrapped key fails authentication", (await codeOf(() => provider.unwrapKey({ ...wrapped1, ciphertext: `vault:v1:${payload.toString("base64")}` }))) === "WRAP_AUTH_FAILED");
  const rotatedEnv = await provider.rotateKey(envId);
  check("envelope key rotates to version 2", rotatedEnv.activeVersion === 2);
  const wrapped2 = await provider.wrapKey({ keyId: envId, plaintextKey: plaintext });
  check("old and new envelope versions unwrap", wrapped2.version === 2 && wrapped2.ciphertext.startsWith("vault:v2:") && Buffer.compare(await provider.unwrapKey(wrapped1), plaintext) === 0 && Buffer.compare(await provider.unwrapKey(wrapped2), plaintext) === 0);

  const revokedSign = await provider.revokeKey(signId, { reason: "openbao-smoke" });
  const revokedEnv = await provider.revokeKey(envId, { reason: "openbao-smoke" });
  check("revoke marks keys and deletes remote transit keys", revokedSign.status === "REVOKED" && revokedEnv.status === "REVOKED");
  check("revoked signing key fails sign and verify", (await codeOf(() => provider.sign({ keyId: signId, data: "x" }))) === "KEY_REVOKED" && (await provider.verify({ keyId: signId, data: "openbao-transit-smoke-v1", signature: sig1.signature })).code === "KEY_REVOKED");
  check("revoked envelope key fails wrap and unwrap", (await codeOf(() => provider.wrapKey({ keyId: envId, plaintextKey: plaintext }))) === "KEY_REVOKED" && (await codeOf(() => provider.unwrapKey(wrapped2))) === "KEY_REVOKED");

  const auditText = JSON.stringify(audit);
  check("audit events carry the optional-adapter scope and no token or private key", audit.length > 0 && audit.every((e) => e.backend === "openbao-transit" && e.adapterScope === "OPTIONAL_PRODUCTION_ADAPTER") && !auditText.includes(token) && !auditText.includes("PRIVATE KEY"));

  console.log(JSON.stringify({
    ok: true,
    result: "VERIFIED_OPENBAO_TRANSIT_DEV_SMOKE_ONLY",
    scope: "Optional production adapter smoke run against a local OpenBao server (dev mode); not a production deployment, not an HSM; no policy/TLS/seal/unseal/HA/backup/audit claim",
    nodeVersion: process.version,
    openbao: { address: baseUrl, mount, serverVersion },
    adapter: { providerKind: provider.providerKind, adapterScope: provider.adapterScope, keyPrefix: provider.keyPrefix },
    checks,
    auditEventCount: audit.length,
  }, null, 2));
} catch (error) {
  console.log(JSON.stringify({
    ok: false,
    result: "FAILED",
    scope: "Optional production adapter smoke run against a local OpenBao server; still not a production deployment or HSM",
    error: error?.message ?? String(error),
    errorCode: error?.code ?? null,
    checks,
  }, null, 2));
  process.exitCode = 1;
} finally {
  if (provider) {
    for (const id of created) {
      try { await provider.revokeKey(id, { reason: "smoke-cleanup" }); } catch { /* best-effort cleanup */ }
    }
    provider.dispose();
  }
}
