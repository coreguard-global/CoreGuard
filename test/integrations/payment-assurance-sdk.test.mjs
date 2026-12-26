import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { createReplayGuard, createFileReplayGuard, verifyPinnedManifest, issueDecisionReceipt, digestObject, generateEd25519Keypair, signReceiptEd25519, verifyReceiptEd25519 } from "../../packages/payment-assurance/index.mjs";

const PYTHON = process.platform === "win32" ? "python" : "python3";

test("payment-assurance replay guard is deterministic and conflict-safe", () => {
  const g = createReplayGuard();
  const a = g.register({ idempotencyKey: "k1", decisionDigest: "sha256:a", now: 100 });
  assert.equal(a.ok, true); assert.equal(a.kind, "FIRST_SEEN");
  const b = g.register({ idempotencyKey: "k1", decisionDigest: "sha256:a", now: 101 });
  assert.equal(b.ok, true); assert.equal(b.kind, "REPLAY");
  const c = g.register({ idempotencyKey: "k1", decisionDigest: "sha256:b", now: 102 });
  assert.equal(c.ok, false); assert.equal(c.reason, "IDEMPOTENCY_CONFLICT");
});

test("payment-assurance manifest pinning fails closed on mismatch", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pa-pin-"));
  fs.writeFileSync(path.join(tmp, "a.txt"), "hello\n");
  const { createHash } = await import("node:crypto");
  const manifest = { files: { "a.txt": "sha256:" + createHash("sha256").update("hello\n").digest("hex") } };
  fs.writeFileSync(path.join(tmp, "manifest.json"), JSON.stringify(manifest));
  const bad = verifyPinnedManifest({ dir: tmp, expectedManifestSha256: "sha256:deadbeef" });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, "MANIFEST_PIN_MISMATCH");
  const ok = verifyPinnedManifest({ dir: tmp, expectedManifestSha256: bad.manifestSha256 });
  assert.equal(ok.ok, true);
});

test("payment-assurance decision receipt is deterministic and bounded", () => {
  const r1 = issueDecisionReceipt({ evaluationTime: 100, caseId: "c1", decision: "HOLD", reason: "OUTCOME_UNKNOWN_HOLD", inputDigest: digestObject({a:1}), evidenceDigests: [], manifestSha256: "sha256:x" });
  const r2 = issueDecisionReceipt({ evaluationTime: 100, caseId: "c1", decision: "HOLD", reason: "OUTCOME_UNKNOWN_HOLD", inputDigest: digestObject({a:1}), evidenceDigests: [], manifestSha256: "sha256:x" });
  assert.match(r1.receiptDigest, /^sha256:/);
  assert.equal(r1.receiptDigest, r2.receiptDigest);
  assert.equal(r1.receiptId, r2.receiptId); // deterministic
  assert.equal(r1.boundaries.verifiedNotSafe, true);
  assert.equal(r1.boundaries.noSettlementClaim, true);
});

test("payment-assurance file replay guard persists and detects conflict", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pa-replay-"));
  const p = path.join(tmp, "replay.json");
  const g1 = createFileReplayGuard(p);
  const a = g1.register({ idempotencyKey: "k1", decisionDigest: "sha256:a", now: 100 });
  assert.equal(a.ok, true);
  const g2 = createFileReplayGuard(p);
  const b = g2.register({ idempotencyKey: "k1", decisionDigest: "sha256:a", now: 101 });
  assert.equal(b.ok, true);
  assert.equal(b.kind, "REPLAY");
  const c = g2.register({ idempotencyKey: "k1", decisionDigest: "sha256:b", now: 102 });
  assert.equal(c.ok, false);
  assert.equal(c.reason, "IDEMPOTENCY_CONFLICT");
});

test("payment-assurance trust keys with a validity window require evaluation time", () => {
  const kp = generateEd25519Keypair();
  const receipt = issueDecisionReceipt({ evaluationTime: 100, caseId: "c1", decision: "HOLD", reason: "OUTCOME_UNKNOWN_HOLD", inputDigest: digestObject({ a: 1 }), evidenceDigests: [] });
  const signed = signReceiptEd25519(receipt, { privateKeyPem: kp.privateKeyPem, keyId: "k1" });
  assert.equal(signed.ok, true);
  const registry = { schema: "coreguard.trust-registry/1", keys: [{ keyId: "k1", purpose: "receipt", status: "ACTIVE", validFrom: 50, validUntil: 200, publicKeyPem: kp.publicKeyPem }] };
  assert.equal(verifyReceiptEd25519(signed.signedReceipt, { trustRegistry: registry }).reason, "TRUST_EVALUATION_TIME_REQUIRED");
  assert.equal(verifyReceiptEd25519(signed.signedReceipt, { trustRegistry: registry, now: "100" }).reason, "TRUST_EVALUATION_TIME_REQUIRED");
  assert.equal(verifyReceiptEd25519(signed.signedReceipt, { trustRegistry: registry, now: 100 }).ok, true);
  assert.equal(verifyReceiptEd25519(signed.signedReceipt, { trustRegistry: registry, now: 300 }).reason, "TRUST_KEY_EXPIRED");
});

test("payment-assurance signing fails closed on a malformed private key", () => {
  const receipt = issueDecisionReceipt({ evaluationTime: 100, caseId: "c1", decision: "HOLD", reason: "OUTCOME_UNKNOWN_HOLD", inputDigest: digestObject({ a: 1 }), evidenceDigests: [] });
  const bad = signReceiptEd25519(receipt, { privateKeyPem: "not-a-pem", keyId: "k1" });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, "SIGNING_KEY_INVALID");
});

test("payment-assurance Python verifier fails closed on signed receipts it cannot verify", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pa-py-"));
  const kp = generateEd25519Keypair();
  const receipt = issueDecisionReceipt({ evaluationTime: 100, caseId: "c1", decision: "HOLD", reason: "OUTCOME_UNKNOWN_HOLD", inputDigest: digestObject({ a: 1 }), evidenceDigests: [] });
  const signed = signReceiptEd25519(receipt, { privateKeyPem: kp.privateKeyPem, keyId: "k1" }).signedReceipt;
  const rp = path.join(dir, "r.json");
  fs.writeFileSync(rp, JSON.stringify(signed));
  const signedRun = spawnSync(PYTHON, ["packages/payment-assurance/verify-receipt.py", rp], { encoding: "utf8" });
  assert.equal(signedRun.status, 1);
  assert.match(signedRun.stdout + signedRun.stderr, /RECEIPT_SIGNATURE_UNVERIFIED/);
  assert.doesNotMatch(signedRun.stdout, /RECEIPT: OK/);

  const unsigned = { ...signed };
  delete unsigned.signature;
  fs.writeFileSync(rp, JSON.stringify(unsigned));
  const unsignedRun = spawnSync(PYTHON, ["packages/payment-assurance/verify-receipt.py", rp], { encoding: "utf8" });
  assert.equal(unsignedRun.status, 0, unsignedRun.stderr + unsignedRun.stdout);
  assert.match(unsignedRun.stdout, /RECEIPT: OK/);
});

test("payment-assurance standalone verifier CLI fails closed on missing or bad evaluation time", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pa-cli-"));
  const kp = generateEd25519Keypair();
  const receipt = issueDecisionReceipt({ evaluationTime: 100, caseId: "c1", decision: "HOLD", reason: "OUTCOME_UNKNOWN_HOLD", inputDigest: digestObject({ a: 1 }), evidenceDigests: [] });
  const signed = signReceiptEd25519(receipt, { privateKeyPem: kp.privateKeyPem, keyId: "k1" }).signedReceipt;
  const registry = { schema: "coreguard.trust-registry/1", keys: [{ keyId: "k1", purpose: "receipt", status: "ACTIVE", validUntil: 200, publicKeyPem: kp.publicKeyPem }] };
  const rp = path.join(dir, "r.json");
  const gp = path.join(dir, "g.json");
  fs.writeFileSync(rp, JSON.stringify(signed));
  fs.writeFileSync(gp, JSON.stringify(registry));
  const run = (args) => spawnSync(process.execPath, ["packages/payment-assurance/verify-receipt.mjs", rp, "--trust-registry", gp, ...args], { encoding: "utf8" });
  const missingNow = run([]);
  assert.equal(missingNow.status, 1);
  assert.match(missingNow.stderr, /TRUST_EVALUATION_TIME_REQUIRED/);
  const expired = run(["--now", "300"]);
  assert.equal(expired.status, 1);
  assert.match(expired.stderr, /TRUST_KEY_EXPIRED/);
  const badNow = run(["--now", "nope"]);
  assert.equal(badNow.status, 1);
  assert.match(badNow.stderr, /INVALID_NOW_ARGUMENT|TRUST_EVALUATION_TIME_REQUIRED/);
  const ok = run(["--now", "100"]);
  assert.equal(ok.status, 0, ok.stderr + ok.stdout);
  assert.match(ok.stdout, /RECEIPT: OK/);
});
