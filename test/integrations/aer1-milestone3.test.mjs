// AER-1 x CoreGuard Milestone 3 — Native Record Bridge.
// Native CG-DECIDE/1 capture, exact bytes, signature attribution, full tool-call
// binding, single-use replay, trusted-time honesty and cold independent
// reproduction. Synthetic fixtures and test keys only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

import {
  NativeBridgeError,
  buildMilestone3Fixture,
  buildNativeChain,
  captureNativeDecision,
  claimNativeSingleUse,
  sealNativePack,
  signNativeDecisionBytes,
  signNativeWitness,
  writeFixtureBundle,
} from "../../examples/aer1-milestone3/m3.mjs";
import {
  OUTCOME_FULLY_VERIFIED,
  OUTCOME_UNVERIFIED_TIME,
  canonicalJson,
  digest,
  verifyNativeBundle,
} from "../../examples/aer1-milestone3/standalone-verify.mjs";
import { decidePayment } from "../../packages/agent-commerce/decision.mjs";
import { SYNTHETIC_SEEDS, defaultAnchor, keypairFromSeed } from "../../examples/execution-assurance/assurance.mjs";

const ROOT = process.cwd();
const BASE = buildMilestone3Fixture();
const M3_URL = "file://" + path.join(ROOT, "examples", "aer1-milestone3", "m3.mjs").replaceAll("\\", "/");
const WITNESS_KEY = keypairFromSeed("22".repeat(32));

function jsonBytes(value) {
  return Buffer.from(JSON.stringify(value, null, 2) + "\n", "utf8");
}

function verifyFixture(fixture, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-m3-verify-"));
  try {
    fs.mkdirSync(path.join(dir, "pack"), { recursive: true });
    fs.mkdirSync(path.join(dir, "anchor"), { recursive: true });
    for (const [name, bytes] of Object.entries(fixture.packFiles)) {
      fs.writeFileSync(path.join(dir, "pack", name), Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes));
    }
    const anchorBytes = opts.anchorBytes ?? fixture.anchorBytes;
    fs.writeFileSync(path.join(dir, "anchor", "trust-anchor.json"), anchorBytes);
    return verifyNativeBundle({
      packDir: path.join(dir, "pack"),
      anchorPath: path.join(dir, "anchor", "trust-anchor.json"),
      anchorPin: opts.anchorPin ?? digest(anchorBytes),
      manifestPin: opts.manifestPin ?? digest(fixture.packFiles["manifest.json"]),
      now: opts.now ?? fixture.times.evaluationTime,
      seenDecisions: opts.seenDecisions ?? null,
      witness: opts.witness ?? null,
      witnessPublicKey: opts.witnessPublicKey ?? null,
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function withNativeBytes(fixture, bytes) {
  const sealed = sealNativePack({ ...fixture.packFiles, "native_decision.json": bytes });
  return { ...fixture, packFiles: sealed.files };
}

function withSignature(fixture, signature) {
  const sealed = sealNativePack({ ...fixture.packFiles, "native_decision.signature.json": jsonBytes(signature) });
  return { ...fixture, packFiles: sealed.files };
}

test("native record is computed by the real CG-DECIDE/1 path and preserved byte for byte", () => {
  const direct = decidePayment({ outcome: "VERIFIED", policy: "strict" });
  assert.deepEqual(BASE.native.record.decision, direct, "record decision equals decidePayment output");
  assert.equal(BASE.native.record.provenance.module, "packages/agent-commerce/decision.mjs");
  assert.equal(BASE.native.record.provenance.function, "decidePayment");
  assert.equal(BASE.native.record.provenance.decision_version, "CG-DECIDE/1");
  assert.equal(BASE.native.bytes.toString("utf8"), canonicalJson(BASE.native.record));
  assert.equal(BASE.native.outputHash, digest(BASE.native.bytes));
  assert.ok(BASE.packFiles["native_decision.json"].equals(BASE.native.bytes), "pack stores the exact captured bytes");

  const res = verifyFixture(BASE);
  assert.equal(res.exitCode, 0, JSON.stringify(res.failures) + JSON.stringify(res.rejection));
  assert.equal(res.outcome, OUTCOME_UNVERIFIED_TIME);
  assert.equal(res.axes.Binding.result, "VERIFIED");
  assert.equal(res.axes.Attribution.result, "VERIFIED");
  assert.equal(res.axes.Temporal.result, "UNVERIFIED");

  // A hand-edited decision that contradicts the real table must fail even with a valid issuer signature.
  const forgedRecord = JSON.parse(BASE.native.bytes.toString("utf8"));
  forgedRecord.decision.decision = "ALLOW";
  forgedRecord.decision.outcome = "ABSENT";
  forgedRecord.decision.decision = "ALLOW";
  const forgedBytes = Buffer.from(canonicalJson(forgedRecord), "utf8");
  const issuer = keypairFromSeed(SYNTHETIC_SEEDS.issuer);
  const forgedSig = signNativeDecisionBytes({ bytes: forgedBytes, privateKey: issuer.privateKey, keyId: "cg-issuer-1" });
  const forged = withNativeBytes(withSignature(BASE, forgedSig), forgedBytes);
  const forgedRes = verifyFixture(forged);
  assert.equal(forgedRes.exitCode, 1);
  assert.ok(forgedRes.failures.some((f) => f.code === "NATIVE_DECISION_TABLE"), JSON.stringify(forgedRes.failures));
});

test("HOLD, DECLINE and ALLOW_UNVERIFIED produce no offer or execution", () => {
  const common = {
    id: "7d3f5a1e-2b4c-4d5e-8f6a-9b0c1d2e3f40",
    nonce: "nonce-hold-test",
    createdAt: BASE.times.issuedAt,
    expiresAt: BASE.times.expiresAt,
    toolCall: { name: "pay_merchant", arguments: { merchant: "m1", amountMinor: 500, currency: "USD" } },
  };
  const cases = [
    { outcome: "UNRESOLVABLE_RECORD", policy: "strict", expected: "HOLD" },
    { outcome: "VERIFICATION_FAILED", policy: "strict", expected: "DECLINE" },
    { outcome: "ABSENT", policy: "availability", expected: "ALLOW_UNVERIFIED" },
  ];
  for (const c of cases) {
    const native = captureNativeDecision({ ...common, outcome: c.outcome, policy: c.policy });
    assert.equal(native.record.decision.decision, c.expected);
    assert.throws(
      () => buildNativeChain({ native, issuer: BASE.issuer, executor: BASE.executor, times: BASE.times }),
      (error) => error instanceof NativeBridgeError && error.code === "DECISION_NOT_EXECUTABLE",
      `${c.expected} must not produce an offer or execution`
    );
  }
});

test("tampering with the decision bytes after issue fails exact bytes and signature attribution", () => {
  const original = BASE.packFiles["native_decision.json"].toString("utf8");
  const tampered = Buffer.from(original.replace("CoreGuard", "CoreGuarD"), "utf8");
  assert.notDeepEqual(tampered, BASE.native.bytes);

  const unsealed = verifyFixture({ ...BASE, packFiles: { ...BASE.packFiles, "native_decision.json": tampered } });
  assert.equal(unsealed.exitCode, 1);
  assert.ok(unsealed.failures.some((f) => f.code === "FILE_HASH_MISMATCH"), JSON.stringify(unsealed.failures));

  const resealed = verifyFixture(withNativeBytes(BASE, tampered));
  assert.equal(resealed.exitCode, 1);
  assert.ok(resealed.failures.some((f) => ["NATIVE_SIGNATURE_BYTES", "NATIVE_SIGNATURE_INVALID"].includes(f.code)), JSON.stringify(resealed.failures));
  assert.equal(resealed.axes.Attribution.result, "FAILED");
});

test("signature attribution rejects wrong key, corrupted signature, revoked key, wrong role and wrong anchor pin", () => {
  const wrongPin = verifyFixture(BASE, { anchorPin: "sha256:" + "0".repeat(64) });
  assert.equal(wrongPin.exitCode, 1);
  assert.ok(wrongPin.failures.some((f) => f.code === "ANCHOR_PIN_MISMATCH"), JSON.stringify(wrongPin.failures));

  const corrupted = withSignature(BASE, { ...BASE.signature, signature: "A".repeat(86) });
  const corruptedRes = verifyFixture(corrupted);
  assert.equal(corruptedRes.exitCode, 1);
  assert.ok(corruptedRes.failures.some((f) => f.code === "NATIVE_SIGNATURE_INVALID"), JSON.stringify(corruptedRes.failures));

  const unknown = withSignature(BASE, { ...BASE.signature, key_id: "ghost-key" });
  const unknownRes = verifyFixture(unknown);
  assert.equal(unknownRes.exitCode, 1);
  assert.ok(unknownRes.failures.some((f) => f.code === "NATIVE_SIGNATURE_INVALID"), JSON.stringify(unknownRes.failures));

  const executorSigned = signNativeDecisionBytes({ bytes: BASE.native.bytes, privateKey: BASE.executor.privateKey, keyId: "zg-executor-1" });
  const wrongRole = verifyFixture(withSignature(BASE, executorSigned));
  assert.equal(wrongRole.exitCode, 1);
  assert.ok(wrongRole.failures.some((f) => f.code === "KEY_ROLE_MISMATCH"), JSON.stringify(wrongRole.failures));

  const revokedAnchor = defaultAnchor({ revoked_key_ids: ["cg-issuer-1"] });
  const revokedBytes = Buffer.from(JSON.stringify(revokedAnchor, null, 2) + "\n", "utf8");
  const revokedRes = verifyFixture(BASE, { anchorBytes: revokedBytes });
  assert.equal(revokedRes.exitCode, 1);
  assert.ok(revokedRes.failures.some((f) => f.code === "KEY_REVOKED"), JSON.stringify(revokedRes.failures));
});

test("full tool-call arguments are bound: changing a nested argument is rejected even with valid signatures", () => {
  const changedArgs = {
    name: BASE.native.record.tool_call.name,
    arguments: {
      ...BASE.native.record.tool_call.arguments,
      options: { ...BASE.native.record.tool_call.arguments.options, depth: 3 },
    },
  };
  const attack = buildMilestone3Fixture({ toolCallOverride: changedArgs });
  assert.deepEqual(attack.native.record.tool_call, BASE.native.record.tool_call, "native decision still names the original arguments");
  const res = verifyFixture(attack);
  assert.equal(res.exitCode, 2, JSON.stringify(res.failures) + JSON.stringify(res.rejection));
  assert.equal(res.failures.length, 0, "all signatures can be valid and the binding still rejects");
  assert.ok(res.checks.some((c) => c.code === "OFFER_DECISION_MISMATCH"), JSON.stringify(res.checks.filter((c) => !c.ok)));
  assert.ok(res.checks.some((c) => c.code === "EXECUTION_DECISION_MISMATCH"), JSON.stringify(res.checks.filter((c) => !c.ok)));
  assert.match(res.outcome, /^REJECTED:/);
});

test("single-use replay claim is atomic and consumed-set replay is rejected", async () => {
  const ledger = fs.mkdtempSync(path.join(os.tmpdir(), "cg-m3-ledger-"));
  const claim = { decisionId: BASE.native.record.id, nonce: BASE.native.record.nonce, recordHash: BASE.native.outputHash };
  assert.equal(claimNativeSingleUse(ledger, claim).claimed, true);
  const second = claimNativeSingleUse(ledger, claim);
  assert.equal(second.claimed, false);
  assert.equal(second.reason, "ALREADY_CONSUMED");

  const racers = 8;
  const script = `import { claimNativeSingleUse } from ${JSON.stringify(M3_URL)}; console.log(JSON.stringify(claimNativeSingleUse(${JSON.stringify(ledger)}, { decisionId: "d-race", nonce: "n-race", recordHash: "sha256:race" })));`;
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

  const consumedPath = path.join(ledger, "consumed.json");
  fs.writeFileSync(consumedPath, JSON.stringify({ consumed: [{ decision_id: BASE.native.record.id }] }));
  const replay = verifyFixture(BASE, { seenDecisions: consumedPath });
  assert.equal(replay.exitCode, 2);
  assert.equal(replay.replay.state, "CONSUMED");
  assert.ok(replay.rejection.some((r) => /replay/i.test(r)), JSON.stringify(replay.rejection));

  const otherPath = path.join(ledger, "other.json");
  fs.writeFileSync(otherPath, JSON.stringify({ consumed: [{ decision_id: "other-decision" }] }));
  const clean = verifyFixture(BASE, { seenDecisions: otherPath });
  assert.equal(clean.exitCode, 0);
  assert.equal(clean.replay.state, "NOT_CONSUMED");
});

test("trusted time stays UNVERIFIED without an independent witness and verifies only with a valid signed witness", () => {
  const noWitness = verifyFixture(BASE);
  assert.equal(noWitness.exitCode, 0);
  assert.equal(noWitness.outcome, OUTCOME_UNVERIFIED_TIME);
  assert.equal(noWitness.trustedTime, "UNVERIFIED");
  assert.equal(noWitness.axes.Temporal.result, "UNVERIFIED");
  assert.match(noWitness.axes.Temporal.detail, /plain timestamps are not a trusted clock/);

  const execution = BASE.chain.execution;
  const witness = signNativeWitness({
    decisionId: BASE.native.record.id,
    decisionHash: BASE.native.outputHash,
    executionId: execution.id,
    executionHash: execution.output_hash,
    observedAt: "2026-12-29T00:25:00Z",
    privateKey: WITNESS_KEY.privateKey,
  });
  const verified = verifyFixture(BASE, { witness, witnessPublicKey: WITNESS_KEY.publicKeyB64u });
  assert.equal(verified.exitCode, 0, JSON.stringify(verified.failures) + JSON.stringify(verified.rejection));
  assert.equal(verified.outcome, OUTCOME_FULLY_VERIFIED);
  assert.equal(verified.trustedTime, "VERIFIED_BY_WITNESS");
  assert.equal(verified.axes.Temporal.result, "VERIFIED");

  const wrongKey = verifyFixture(BASE, { witness, witnessPublicKey: keypairFromSeed("33".repeat(32)).publicKeyB64u });
  assert.notEqual(wrongKey.exitCode, 0);
  assert.equal(wrongKey.trustedTime, "FAILED");
  assert.equal(wrongKey.axes.Temporal.result, "FAILED");
  assert.match(wrongKey.axes.Temporal.detail, /signature/);

  const expiredWitness = signNativeWitness({
    decisionId: BASE.native.record.id,
    decisionHash: BASE.native.outputHash,
    executionId: execution.id,
    executionHash: execution.output_hash,
    observedAt: "2026-12-30T02:00:00Z",
    privateKey: WITNESS_KEY.privateKey,
  });
  const expired = verifyFixture(BASE, { witness: expiredWitness, witnessPublicKey: WITNESS_KEY.publicKeyB64u });
  assert.notEqual(expired.exitCode, 0);
  assert.equal(expired.trustedTime, "FAILED");
  assert.match(expired.axes.Temporal.detail, /after the decision expired/);
});

test("exported bundle runs cold with node alone and reproduces the committed fixture byte for byte", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cg-m3-bundle-"));
  try {
    writeFixtureBundle(tmp, BASE);
    assert.ok(fs.existsSync(path.join(tmp, "verify.mjs")));
    assert.ok(fs.existsSync(path.join(tmp, "pack", "native_decision.json")));
    assert.ok(fs.existsSync(path.join(tmp, "anchor", "trust-anchor.json")));
    const verifierText = fs.readFileSync(path.join(tmp, "verify.mjs"), "utf8");
    assert.doesNotMatch(verifierText, /from\s+["']\.\.?\//, "bundle verifier must not import repository modules");

    const run = spawnSync(process.execPath, [
      path.join(tmp, "verify.mjs"),
      path.join(tmp, "pack"),
      "--trust-anchor", path.join(tmp, "anchor", "trust-anchor.json"),
      "--trust-anchor-pin", BASE.expectations.trust_anchor_pin,
      "--expected-manifest-sha256", BASE.expectations.manifest_pin,
      "--now", BASE.expectations.evaluation_time,
    ], { cwd: tmp, encoding: "utf8" });
    assert.equal(run.status, 0, run.stdout + "\n" + run.stderr);
    assert.match(run.stdout, new RegExp(`OUTCOME: ${OUTCOME_UNVERIFIED_TIME.replace(/[()]/g, "\\$&")}`));
    assert.match(run.stdout, /TRUSTED TIME: UNVERIFIED/);
    assert.match(run.stdout, /REPLAY: NOT_CHECKED/);

    // The committed reproduction bundle verifies with its own committed pins.
    const committed = path.join(ROOT, "interop", "aer1-native-record-bridge", "bundle");
    const expectations = JSON.parse(fs.readFileSync(path.join(committed, "expectations.json"), "utf8"));
    const cold = spawnSync(process.execPath, [
      path.join(committed, "verify.mjs"),
      path.join(committed, "pack"),
      "--trust-anchor", path.join(committed, "anchor", "trust-anchor.json"),
      "--trust-anchor-pin", expectations.trust_anchor_pin,
      "--expected-manifest-sha256", expectations.manifest_pin,
      "--now", expectations.evaluation_time,
    ], { cwd: committed, encoding: "utf8" });
    assert.equal(cold.status, 0, cold.stdout + "\n" + cold.stderr);
    assert.match(cold.stdout, new RegExp(`OUTCOME: ${expectations.expected_outcome.replace(/[()]/g, "\\$&")}`));

    // A fresh build matches the committed bundle byte for byte.
    const ids = [
      "pack/native_decision.json",
      "pack/native_decision.signature.json",
      "pack/offer.json",
      "pack/acceptance.json",
      "pack/execution.json",
      "pack/handover.json",
      "pack/scope.json",
      "pack/manifest.json",
      "anchor/trust-anchor.json",
      "expectations.json",
      "verify.mjs",
    ];
    for (const rel of ids) {
      const fresh = fs.readFileSync(path.join(tmp, rel));
      const old = fs.readFileSync(path.join(committed, rel));
      assert.ok(fresh.equals(old), `committed bundle differs at ${rel}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("committed reproduction script check passes", () => {
  const run = spawnSync(process.execPath, [path.join(ROOT, "scripts", "aer1-milestone3-repro.mjs"), "--check"], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(run.status, 0, run.stdout + "\n" + run.stderr);
  const parsed = JSON.parse(run.stdout);
  assert.equal(parsed.ok, true, JSON.stringify(parsed.problems));
  assert.equal(parsed.verified_outcome, OUTCOME_UNVERIFIED_TIME);
  assert.equal(parsed.replay_exit_code, 2);
  assert.match(parsed.replay_outcome, /^REJECTED: decision already consumed/);
  assert.match(parsed.checks, /^\d+ passed, 0 failed$/);
  const replayReport = JSON.parse(fs.readFileSync(path.join(ROOT, "interop", "aer1-native-record-bridge", "replay-report.json"), "utf8"));
  assert.equal(replayReport.exit_code, 2);
  assert.match(replayReport.replay_state, /^CONSUMED/);
  assert.equal(replayReport.matches_expected, true);
  assert.ok(fs.existsSync(path.join(ROOT, "interop", "aer1-native-record-bridge", "replay", "consumed-decisions.json")));
});
