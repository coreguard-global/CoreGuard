import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createReplayGuard, createFileReplayGuard, verifyPinnedManifest, issueDecisionReceipt, digestObject } from "../../packages/payment-assurance/index.mjs";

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
