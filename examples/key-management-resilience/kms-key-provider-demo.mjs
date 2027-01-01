// Offline demo for the KMS key-provider reference (track 1).
// Local software reference only. No network, no HSM, no cloud KMS, no production
// custody claim.
import { LocalKeyProvider } from "./local-provider.mjs";
import { createSignOnlyService } from "./sign-only-service.mjs";
import { createSimulatedSoftHsmProvider } from "./softhsm-pkcs11-provider.mjs";
import { runProviderConformance } from "./provider-conformance.mjs";

const lines = [];

function runFor(label, provider) {
  const conformance = runProviderConformance(provider, { keyPrefix: "conf" });
  const signer = createSignOnlyService({ provider, clock: () => 1767225600 });
  const keyId = "demo-sign";
  provider.createKey({ keyId, usage: "SIGNING" });
  const record = signer.signData({ keyId, data: "release-invoice:INV-2026-001" });
  const verified = signer.verifySignature(record, "release-invoice:INV-2026-001");
  if (!verified.ok) throw new Error(`demo verification failed for ${label}`);
  provider.rotateKey(keyId);
  const old = signer.verifySignature(record, "release-invoice:INV-2026-001");
  if (!old.ok || old.keyStatus !== "RETIRED") throw new Error(`demo rotation check failed for ${label}`);
  const nextRecord = signer.signData({ keyId, data: "release-invoice:INV-2026-002" });
  if (nextRecord.keyVersion !== 2) throw new Error(`demo rotation signing failed for ${label}`);
  provider.revokeKey(keyId, { reason: "demo" });
  const revoked = signer.verifySignature(nextRecord, "release-invoice:INV-2026-002");
  if (revoked.ok !== false || revoked.code !== "KEY_REVOKED") throw new Error(`demo revoke check failed for ${label}`);
  const tampered = signer.verifySignature(record, "release-invoice:INV-2026-999");
  if (tampered.ok !== false || tampered.code !== "SIGNATURE_DIGEST_MISMATCH") throw new Error(`demo tamper check failed for ${label}`);
  lines.push(`${label}: ${conformance.passed} conformance scenarios passed; sign/verify OK; rotation OK; revoke HOLD/KEY_REVOKED; tamper HOLD/SIGNATURE_DIGEST_MISMATCH`);
  if (typeof provider.dispose === "function") provider.dispose();
}

runFor("local-software-provider", new LocalKeyProvider({ providerId: "demo-local-kms" }));
runFor("simulated-pkcs11-provider", createSimulatedSoftHsmProvider({ providerId: "demo-softhsm-sim" }));

console.log("CoreGuard KMS key-provider reference (track 1) — offline synthetic demo");
console.log("Boundary: local software reference and PKCS#11-shaped simulation only; not an HSM, not cloud KMS, not production.");
console.log("");
for (const line of lines) console.log(line);
console.log("");
console.log("Demo complete. Production status: HOLD. Production approval: NOT_CLAIMED.");
