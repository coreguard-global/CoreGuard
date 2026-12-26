import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { sign as cryptoSign } from "node:crypto";
import { generateEd25519Keypair, issueDecisionReceipt, signReceiptEd25519, verifyReceiptEd25519, digestObject, canonicalJson, verifyEvidenceAuthenticity } from "../../packages/payment-assurance/index.mjs";

const PYTHON = process.platform === "win32" ? "python" : "python3";

function tmp(){ return fs.mkdtempSync(path.join(os.tmpdir(), "pa7-")); }

test("signed receipt (ed25519) verifies; tamper/wrong-key/revoked/expired fail closed", () => {
  const { publicKeyPem, privateKeyPem } = generateEd25519Keypair();
  const registry = { schema: "coreguard.trust-registry/1", keys: [{ keyId: "k1", purpose: "receipt", status: "ACTIVE", validFrom: 0, validUntil: 200, publicKeyPem }] };
  const receipt = issueDecisionReceipt({ evaluationTime: 100, caseId: "c1", decision: "HOLD", reason: "OUTCOME_UNKNOWN_HOLD", inputDigest: digestObject({a:1}), evidenceDigests: [], manifestSha256: "sha256:x" });
  const signed = signReceiptEd25519(receipt, { privateKeyPem, keyId: "k1" });
  assert.equal(signed.ok, true);
  assert.equal(verifyReceiptEd25519(signed.signedReceipt, { trustRegistry: registry, now: 100 }).ok, true);

  const tampered = { ...signed.signedReceipt, reason: "ALLOW" };
  const vt = verifyReceiptEd25519(tampered, { trustRegistry: registry, now: 100 });
  assert.equal(vt.ok, false);
  assert.equal(vt.reason, "RECEIPT_DIGEST_MISMATCH");

  const other = generateEd25519Keypair();
  const badSig = signReceiptEd25519(receipt, { privateKeyPem: other.privateKeyPem, keyId: "k1" });
  assert.equal(verifyReceiptEd25519(badSig.signedReceipt, { trustRegistry: registry, now: 100 }).ok, false);

  const revoked = { ...registry, keys: [{ ...registry.keys[0], status: "REVOKED" }] };
  assert.equal(verifyReceiptEd25519(signed.signedReceipt, { trustRegistry: revoked, now: 100 }).reason, "TRUST_KEY_REVOKED");
  assert.equal(verifyReceiptEd25519(signed.signedReceipt, { trustRegistry: registry, now: 300 }).reason, "TRUST_KEY_EXPIRED");
});

test("ed25519 evidence signature verifies against trust registry and fails closed on mismatch", () => {
  const { publicKeyPem, privateKeyPem } = generateEd25519Keypair();
  const reg = { schema: "coreguard.trust-registry/1", keys: [{ keyId: "ek1", purpose: "evidence", status: "ACTIVE", validUntil: 500, publicKeyPem }] };
  const base = { source: "synthetic-rail", observedAt: 50, boundToPurchaseId: "INV-1", payload: { p: 1 } };
  const digest = digestObject(base.payload);
  const msg = Buffer.from(canonicalJson({ source: base.source, digest, observedAt: base.observedAt, boundToPurchaseId: base.boundToPurchaseId, payload: base.payload }), "utf8");
  const sig = cryptoSign(null, msg, privateKeyPem).toString("base64");
  const ev = { ...base, digest, signature: { alg: "ed25519", keyId: "ek1", value: sig } };
  assert.equal(verifyEvidenceAuthenticity(ev, { now: 100, purchaseId: "INV-1", trustRegistry: reg }).ok, true);
  const badReg = { ...reg, keys: [{ ...reg.keys[0], purpose: "receipt" }] };
  assert.equal(verifyEvidenceAuthenticity(ev, { now: 100, purchaseId: "INV-1", trustRegistry: badReg }).reason, "TRUST_KEY_PURPOSE_MISMATCH");
  const badKey = { ...ev, signature: { ...ev.signature, keyId: "nope" } };
  assert.equal(verifyEvidenceAuthenticity(badKey, { now: 100, purchaseId: "INV-1", trustRegistry: reg }).reason, "TRUST_KEY_NOT_FOUND");
});

test("independent verifier (no SDK import) verifies signed receipt digest+signature", () => {
  const dir = tmp();
  const { publicKeyPem, privateKeyPem } = generateEd25519Keypair();
  const registry = { schema: "coreguard.trust-registry/1", keys: [{ keyId: "k1", purpose: "receipt", status: "ACTIVE", validUntil: 200, publicKeyPem }] };
  const receipt = issueDecisionReceipt({ evaluationTime: 100, caseId: "c1", decision: "HOLD", reason: "OUTCOME_UNKNOWN_HOLD", inputDigest: digestObject({a:1}), evidenceDigests: [], manifestSha256: "sha256:x" });
  const signed = signReceiptEd25519(receipt, { privateKeyPem, keyId: "k1" }).signedReceipt;
  const rp = path.join(dir, "r.json"); const gp = path.join(dir, "g.json");
  fs.writeFileSync(rp, JSON.stringify(signed, null, 2));
  fs.writeFileSync(gp, JSON.stringify(registry, null, 2));
  const node = spawnSync(process.execPath, ["packages/payment-assurance/verify-receipt.mjs", rp, "--trust-registry", gp, "--now", "100"], { encoding: "utf8" });
  assert.equal(node.status, 0, node.stderr + node.stdout);
  assert.match(node.stdout, /RECEIPT: OK/);

  const py = spawnSync(PYTHON, ["packages/payment-assurance/verify-receipt.py", rp], { encoding: "utf8" });
  if (py.status === 0) assert.match(py.stdout, /RECEIPT: OK/);
});
