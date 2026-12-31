// AER-1 x CoreGuard Milestone 2 — native decision, three independent axes,
// single-use replay under concurrency, and a reciprocal offline bundle.
// Synthetic fixtures only; no network, no account, no customer data.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

import {
  assessAxes,
  claimSingleUse,
  emitNativeDecision,
  exportReciprocalBundle,
  nativeDecisionRequest,
  signWitness,
} from "../../examples/aer1-milestone2/m2.mjs";
import { keypairFromSeed } from "../../examples/execution-assurance/assurance.mjs";

const ROOT = process.cwd();
const PACK = path.join(ROOT, "examples", "execution-assurance", "pack");
const ANCHOR = path.join(ROOT, "examples", "execution-assurance", "anchor", "trust-anchor.json");
const EXPECT = JSON.parse(fs.readFileSync(path.join(ROOT, "examples", "execution-assurance", "expectations.json"), "utf8"));
const M2_URL = "file://" + path.join(ROOT, "examples", "aer1-milestone2", "m2.mjs").replaceAll("\\", "/");
const WITNESS_KEY = keypairFromSeed("22".repeat(32));

function packFacts() {
  const decisionBytes = fs.readFileSync(path.join(PACK, "decision.json"));
  const decision = JSON.parse(decisionBytes.toString("utf8"));
  const execution = JSON.parse(fs.readFileSync(path.join(PACK, "execution.json"), "utf8"));
  const decisionHash = "sha256:" + crypto.createHash("sha256").update(decisionBytes).digest("hex");
  return { decision, execution, decisionHash };
}

function witnessAt(observedAt) {
  const { decision, execution, decisionHash } = packFacts();
  return signWitness({
    decisionId: decision.id,
    decisionHash,
    executionId: execution.id,
    executionHash: execution.output_hash,
    observedAt,
    privateKey: WITNESS_KEY.privateKey,
  });
}

test("native CoreGuard decision comes from the CG-DECIDE/1 table and only ALLOW becomes allow", () => {
  const allow = nativeDecisionRequest({ outcome: "VERIFIED" });
  assert.equal(allow.coreDecision.schema, "coreguard.decision/1");
  assert.equal(allow.coreDecision.decision, "ALLOW");
  assert.equal(allow.decisionRequest.verdict, "allow");

  const failed = nativeDecisionRequest({ outcome: "VERIFICATION_FAILED" });
  assert.equal(failed.coreDecision.decision, "DECLINE");
  assert.equal(failed.decisionRequest.verdict, "hold");

  const absent = nativeDecisionRequest({ outcome: "ABSENT", decisionPolicy: "availability" });
  assert.equal(absent.coreDecision.decision, "ALLOW_UNVERIFIED");
  assert.equal(absent.decisionRequest.verdict, "hold", "ALLOW_UNVERIFIED never becomes allow");

  const emitted = emitNativeDecision({ outcome: "VERIFIED" });
  assert.equal(emitted.outputHash, "sha256:1b20387527f1e152c82d1f7312129d8927bf099b08b6cc1a51a9d9bed228d5ec");
  assert.equal(emitted.decision.verdict, "allow");
});

test("three axes are independent: chain and signatures verify while Temporal stays UNVERIFIED without a witness", () => {
  const noWitness = assessAxes({ packDir: PACK, anchorPath: ANCHOR });
  assert.equal(noWitness.axes.Binding.result, "VERIFIED");
  assert.equal(noWitness.axes.Attribution.result, "VERIFIED");
  assert.equal(noWitness.axes.Temporal.result, "UNVERIFIED");
  assert.equal(noWitness.fullyVerified, false);
  assert.match(noWitness.overall, /^NOT FULLY VERIFIED/);
  assert.doesNotMatch(noWitness.overall, /^FULLY VERIFIED/);
});

test("an independent witness inside the authorization window makes all three axes VERIFIED; an expired witness fails only Temporal", () => {
  const inside = assessAxes({ packDir: PACK, anchorPath: ANCHOR, witness: witnessAt("2026-12-29T00:25:00Z"), witnessPublicKey: WITNESS_KEY.publicKeyB64u });
  assert.equal(inside.axes.Temporal.result, "VERIFIED", JSON.stringify(inside.axes));
  assert.equal(inside.fullyVerified, true);
  assert.equal(inside.overall, "FULLY VERIFIED");

  const expired = assessAxes({ packDir: PACK, anchorPath: ANCHOR, witness: witnessAt("2026-12-30T02:00:00Z"), witnessPublicKey: WITNESS_KEY.publicKeyB64u });
  assert.equal(expired.axes.Binding.result, "VERIFIED");
  assert.equal(expired.axes.Attribution.result, "VERIFIED");
  assert.equal(expired.axes.Temporal.result, "FAILED");
  assert.equal(expired.fullyVerified, false);
  assert.match(expired.axes.Temporal.detail, /expired/);

  // A witness signed by a different key than the pinned one must not verify.
  const wrongKey = assessAxes({ packDir: PACK, anchorPath: ANCHOR, witness: witnessAt("2026-12-29T00:25:00Z"), witnessPublicKey: keypairFromSeed("33".repeat(32)).publicKeyB64u });
  assert.equal(wrongKey.axes.Temporal.result, "FAILED");
  assert.match(wrongKey.axes.Temporal.detail, /signature/);
});

test("single-use claim is atomic: concurrent processes cannot spend one decision twice", async () => {
  const ledger = fs.mkdtempSync(path.join(os.tmpdir(), "cg-m2-ledger-"));
  assert.equal(claimSingleUse(ledger, { decisionId: "d-1", nonce: "n-1" }).claimed, true);
  const second = claimSingleUse(ledger, { decisionId: "d-1", nonce: "n-1" });
  assert.equal(second.claimed, false);
  assert.equal(second.reason, "ALREADY_CONSUMED");

  const racers = 8;
  const script = `import { claimSingleUse } from ${JSON.stringify(M2_URL)}; console.log(JSON.stringify(claimSingleUse(${JSON.stringify(ledger)}, { decisionId: "d-2", nonce: "n-2" })));`;
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => (code === 0 ? resolve(JSON.parse(out.trim())) : reject(new Error(err))));
  });
  const results = await Promise.all(Array.from({ length: racers }, run));
  assert.equal(results.filter((r) => r.claimed === true).length, 1, "exactly one concurrent claimant wins");
  assert.equal(results.filter((r) => r.claimed === false && r.reason === "ALREADY_CONSUMED").length, racers - 1);
});

test("reciprocal bundle runs with node alone and exits 0 under the pinned anchor", () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "cg-m2-bundle-"));
  const bundle = exportReciprocalBundle(out);
  assert.ok(bundle.files >= 15);
  assert.ok(fs.existsSync(path.join(out, "MANIFEST.sha256")));
  const run = spawnSync(process.execPath, [
    path.join(out, "verify.mjs"), path.join(out, "pack"),
    "--trust-anchor", path.join(out, "anchor", "trust-anchor.json"),
    "--trust-anchor-pin", EXPECT.trust_anchor_pin,
    "--expected-manifest-sha256", EXPECT.manifest_pin,
    "--now", EXPECT.evaluation_time,
  ], { cwd: out, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + "\n" + run.stderr);
  assert.match(run.stdout, /EXECUTION ASSURANCE VERIFIED/);
});
