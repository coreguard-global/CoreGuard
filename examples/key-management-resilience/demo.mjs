// Three-minute offline commercial demo for the CoreGuard Key Management &
// Resilience Reference v0.1. Synthetic/local only. No network, no live funds,
// no production custody or multi-region HA claim.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createJsonlAuditSink } from "./audit-log.mjs";
import { decryptEnvelope, encryptEnvelope } from "./envelope-encryption.mjs";
import { LocalKeyProvider, generateMasterKey } from "./local-provider.mjs";
import { checkReadback, createRegionNode, submitToRegions, wipeRegionState } from "./resilience.mjs";
import { createSigningService } from "./signing-service.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cg-kms-demo-"));
const lines = [];
function step(name, result, detail = "") {
  const mark = result.decision === "ALLOW" && result.executionAllowed !== false ? "ALLOW" : "HOLD ";
  lines.push(`${mark} ${name} -> ${result.decision} / ${result.code}${detail ? ` (${detail})` : ""}`);
}
function expectHeld(name, result, code) {
  const held = result.decision === "HOLD" || result.ok === false;
  if (!held || result.executionAllowed === true) throw new Error(`demo case did not hold: ${name}`);
  step(name, result.decision === "HOLD" ? result : { ...result, decision: "HOLD" });
  if (code && result.code !== code) throw new Error(`demo case ${name}: expected ${code}, got ${result.code}`);
}

try {
  const masterKey = generateMasterKey();
  const audit = createJsonlAuditSink(path.join(tmp, "audit.jsonl"));
  const provider = new LocalKeyProvider({ storePath: path.join(tmp, "keystore.json"), masterKey, audit });
  provider.createKey({ keyId: "ap-signing", usage: "SIGNING" });
  const signer = createSigningService({ provider, audit });
  const approvedPayload = { action: "release-invoice", invoiceId: "INV-2026-001", amountMinor: 125000, currency: "USD", payee: "merchant-001" };
  const authorization = signer.signReceipt({ payload: approvedPayload, keyId: "ap-signing", receiptType: "AUTHORIZATION_RECEIPT" });
  const regions = ["region-a", "region-b"].map((name) => createRegionNode({
    name,
    provider,
    replayShards: [path.join(tmp, `${name}-shard-1.json`), path.join(tmp, `${name}-shard-2.json`)],
    replayAnchor: path.join(tmp, `${name}-anchor.json`),
    audit,
  }));
  const request = { requestId: "req-demo-001", payload: approvedPayload };

  // 1. Correct authorization and matching payload pass both simulated regions.
  const allowed = await submitToRegions({ regions, authorizationReceipt: authorization, request, now: 1 });
  if (allowed.decision !== "ALLOW" || !allowed.executionAllowed) throw new Error("demo positive case did not allow");
  step("authorized action passes both regions", allowed, `${allowed.regions.map((r) => `${r.region}:${r.code}`).join(", ")}`);

  // 2. Receipt exists but the action payload changed after approval.
  const changed = await submitToRegions({ regions, authorizationReceipt: authorization, request: { requestId: "req-demo-002", payload: { ...approvedPayload, amountMinor: 999999 } }, now: 2 });
  expectHeld("payload changed after approval", changed, "AUTHORIZED_PAYLOAD_MISMATCH");

  // 3. Governance verdict alone without an authorization receipt.
  const missing = await submitToRegions({ regions, authorizationReceipt: null, request: { requestId: "req-demo-003", payload: approvedPayload }, now: 3 });
  expectHeld("missing authorization receipt", missing);

  // 4. Receipt is valid, but independent readback is missing or different.
  const readbackMissing = checkReadback({ authorizedPayload: approvedPayload, observedEffect: null });
  expectHeld("receipt valid, external readback missing", readbackMissing, "READBACK_MISSING");
  const readbackDiffers = checkReadback({ authorizedPayload: approvedPayload, observedEffect: { ...approvedPayload, amountMinor: 1 } });
  expectHeld("receipt valid, observed effect differs", readbackDiffers, "EFFECT_MISMATCH");
  const readbackOk = checkReadback({ authorizedPayload: approvedPayload, observedEffect: approvedPayload });
  step("independent readback matches authorized payload", readbackOk, "READBACK_MATCH");

  // 5. Envelope encryption with the local envelope key.
  provider.createKey({ keyId: "envelope-kek", usage: "ENVELOPE" });
  const envelope = encryptEnvelope({ provider, keyId: "envelope-kek", plaintext: JSON.stringify(approvedPayload), context: "invoice/INV-2026-001" });
  const opened = JSON.parse(decryptEnvelope({ provider, envelope }).toString("utf8"));
  if (opened.amountMinor !== approvedPayload.amountMinor) throw new Error("envelope round trip failed");
  step("envelope encryption round trip", { decision: "ALLOW", code: "ENVELOPE_ROUNDTRIP_OK", executionAllowed: true });

  // 6. Replay after restart: new objects, same durable shards and anchors.
  const restartedRegions = regions.map((r) => createRegionNode({
    name: r.name,
    provider,
    replayShards: r.replayShards,
    replayAnchor: r.replayAnchor,
    audit,
  }));
  const replayed = await submitToRegions({ regions: restartedRegions, authorizationReceipt: authorization, request, now: 4 });
  expectHeld("replay after restart", replayed, "DUPLICATE_CLAIM");

  // 7. Stale region (state loss) cannot turn a duplicate into ALLOW.
  wipeRegionState(regions[1]);
  const staleRegions = [regions[0], regions[1]];
  const staleDuplicate = await submitToRegions({ regions: staleRegions, authorizationReceipt: authorization, request: { requestId: "req-demo-004", payload: approvedPayload }, now: 5 });
  step("first request while region-b state is stale", staleDuplicate, "recorded only if both regions agree");
  // Wipe region-b again, then replay the same request: region-a sees duplicate,
  // region-b would accept it -> the gateway holds on disagreement.
  wipeRegionState(regions[1]);
  const disagreement = await submitToRegions({ regions: staleRegions, authorizationReceipt: authorization, request: { requestId: "req-demo-004", payload: approvedPayload }, now: 6 });
  expectHeld("stale region duplicate disagreement", disagreement, "REGION_DISAGREEMENT");

  // 8. Key rotation keeps old receipts verifiable, new signatures use version 2.
  provider.rotateKey("ap-signing");
  const oldCheck = signer.verifyReceipt(authorization, { expectedType: "AUTHORIZATION_RECEIPT" });
  if (!oldCheck.ok || oldCheck.keyStatus !== "RETIRED") throw new Error("old receipt should verify with RETIRED key status");
  const rotatedAuthorization = signer.signReceipt({ payload: approvedPayload, keyId: "ap-signing", receiptType: "AUTHORIZATION_RECEIPT" });
  if (rotatedAuthorization.keyVersion !== 2) throw new Error("rotated receipt should use version 2");
  step("rotated key signs version 2; old receipt remains verifiable as RETIRED", { decision: "ALLOW", code: "KEY_ROTATED_OK", executionAllowed: true });

  // 9. Revocation fails closed for new authorization and old receipts.
  provider.revokeKey("ap-signing", { reason: "demo compromise" });
  const revokedCheck = signer.verifyReceipt(rotatedAuthorization, { expectedType: "AUTHORIZATION_RECEIPT" });
  expectHeld("authorization valid but key revoked", revokedCheck, "KEY_REVOKED");

  console.log("CoreGuard Key Management & Resilience Reference v0.1 — offline synthetic demo");
  console.log("Boundary: local software keys and simulated regions only; not HSM, not production KMS, not multi-region HA.");
  console.log("");
  for (const line of lines) console.log(line);
  console.log("");
  console.log(`Demo completed ${lines.length} checks. Production approval: NOT_CLAIMED. Production status: HOLD.`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
