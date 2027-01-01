// Tests for examples/aer1-decision-binding: CoreGuard decision emitter, manifest pin,
// and the pinned pair verifier (Brennan Zambo's v2 checks + four Milestone 1 changes).
// All execution receipts and pair records here are synthetic test fixtures; no real
// Zambo pack files are copied into the repository.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { canonicalJson, sha256 } from "../../examples/aer1-decision-binding/emit.mjs";

// Synthetic test-only receipt/pair builders. Never a real execution or real receipt.
const RESULT_TEXT = "BTC-USD spot price 91234.50 (synthetic fixture)";
const SYNTHETIC_RECEIPT_ID = "5a17e71c-0000-4000-8000-000000000001";
const SYNTHETIC_PAIR_ID = "5a17e71c-0000-4000-8000-000000000002";
const SYNTHETIC_PROVENANCE_CLASS = "SYNTHETIC_TEST_FIXTURE";
const TOOL_VERSION = "0.0.0-synthetic";
const PAIR_TOOL = "bind_authorization_decision_to_execution_receipt";

function syntheticReceipt(
  decision,
  { execArgs = decision.tool_call.arguments, resultText = RESULT_TEXT, tamperSignature = false, omitAttribution = false, keys = null } = {}
) {
  const { publicKey, privateKey } = keys || generateKeyPairSync("ed25519");
  const jwk = publicKey.export({ format: "jwk" });
  const tool = { name: decision.tool_call.name, scope: "trial_or_pass", version: TOOL_VERSION };
  const execPayload = {
    caller: { id: "sha256:" + "1".repeat(64), type: "session" },
    issuer_claims: { provenance_class: SYNTHETIC_PROVENANCE_CLASS },
    output: { text: resultText },
    receipt_schema_version: "0.4",
    side_effects: { external: false, financial: false },
    tool,
  };
  const canonicalBytes = Buffer.from(canonicalJson(execPayload), "utf8");
  const outputHash = sha256(canonicalBytes);
  const receipt = {
    id: SYNTHETIC_RECEIPT_ID,
    canonical_bytes: canonicalBytes.toString("base64"),
    canonical_byte_length: canonicalBytes.length,
    output_hash: outputHash,
    receipt_schema_version: "0.4",
    tool: tool.name,
    tool_context: { name: tool.name, scope: tool.scope, version: tool.version },
    provenance: { request: execArgs, source: "synthetic.test.fixture" },
  };
  if (!omitAttribution) {
    const thumb = createHash("sha256").update(canonicalJson({ crv: "Ed25519", kty: "OKP", x: jwk.x })).digest("base64url");
    const commitment =
      `{"profile":"aer1-attribution/1","receipt_id":${JSON.stringify(receipt.id)},` +
      `"output_hash":${JSON.stringify(outputHash)},"caller_scope":"trial_or_pass",` +
      `"key_thumbprint":${JSON.stringify(thumb)}}`;
    const digest = createHash("sha256").update(Buffer.from(commitment, "utf8")).digest();
    const sig = sign(null, digest, privateKey);
    if (tamperSignature) sig[0] ^= 0x01;
    receipt.attribution = {
      profile: "aer1-attribution/1",
      alg: "Ed25519",
      key: { kty: "OKP", crv: "Ed25519", x: jwk.x },
      key_thumbprint: thumb,
      signature: sig.toString("base64url"),
    };
  }
  return receipt;
}

function syntheticZamboExecution(
  decision,
  { execArgs = decision.tool_call.arguments, resultText = RESULT_TEXT, note = "SYNTHETIC TEST FIXTURE — not a real execution", ...receiptOptions } = {}
) {
  return {
    note,
    receipt: syntheticReceipt(decision, { execArgs, resultText, ...receiptOptions }),
    result_text: resultText,
    session_goal_named_decision_id: decision.id,
  };
}

function pairRecord({ decision, decisionHash, receipt, resultText = RESULT_TEXT, provenanceClass = SYNTHETIC_PROVENANCE_CLASS, evidenceCitation = null }) {
  const inputs = {
    decision: { id: decision.id, output_hash: decisionHash },
    execution_receipt: { id: receipt.id, output_hash: receipt.output_hash },
    tool_call: decision.tool_call,
  };
  if (evidenceCitation) inputs.evidence = evidenceCitation;
  const outputs = {
    decision: { id: decision.id, output_hash: decisionHash },
    execution_receipt: { id: receipt.id, output_hash: receipt.output_hash },
    result_text: resultText,
    verdict: "pair_bound",
  };
  const payload = { inputs, outputs, tool: PAIR_TOOL };
  const payloadBytes = Buffer.from(canonicalJson(payload), "utf8");
  const meta = {
    created_at: "2026-12-29T00:00:01Z",
    id: SYNTHETIC_PAIR_ID,
    provenance_class: provenanceClass,
    tool: PAIR_TOOL,
  };
  return {
    id: meta.id,
    receipt_schema_version: "0.4",
    receipt_type: "execution",
    created_at: meta.created_at,
    provenance_class: meta.provenance_class,
    tool: meta.tool,
    hash_algorithm: "sha256",
    canonical_bytes: payloadBytes.toString("base64"),
    canonical_byte_length: payloadBytes.length,
    output_hash: sha256(payloadBytes),
    metadata_hash: sha256(Buffer.from(canonicalJson(meta), "utf8")),
  };
}

const ROOT = process.cwd();
const DIR = path.join(ROOT, "examples", "aer1-decision-binding");
const EMIT = path.join(DIR, "emit.mjs");
const VERIFY_PAIR = path.join(DIR, "verify_pair.py");
const PROVE = path.join(DIR, "prove.mjs");
const CASES_RUNNER = path.join(DIR, "cases.mjs");
const PYTHON = process.env.PYTHON || "python3";
const DECISION_ID = "7d3f5a1e-2b4c-4d5e-8f6a-9b0c1d2e3f40";
const MODEL_A_PIN = "sha256:30a9d2dd525dc593f01ade5a300d1f3572990ea8d1dd49b88c38201f8412ffff";

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runEmitter(args) {
  return spawnSync(process.execPath, [EMIT, ...args], { cwd: ROOT, encoding: "utf8" });
}

function runVerify(packDir, args) {
  return spawnSync(PYTHON, [VERIFY_PAIR, packDir, ...args], { cwd: ROOT, encoding: "utf8" });
}

function committedDecision() {
  const bytes = fs.readFileSync(path.join(DIR, "decision.json"));
  return { bytes, decision: JSON.parse(bytes.toString("utf8")) };
}

function packManifest(decisionBytes, extraFiles = {}) {
  const files = { "decision.json": { sha256: sha256(decisionBytes), bytes: decisionBytes.length }, ...extraFiles };
  const manifest = {
    suiteId: "CG-AER1-DECISION-BINDING",
    schema: "coreguard.aer1-decision-binding.manifest/1",
    files,
  };
  return Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8");
}

// Builds a synthetic pair pack directory. When `usePackageManifest` is true, the pack
// carries the committed package manifest.json so the pin is the committed package pin.
function buildPack({
  decisionBytes = committedDecision().bytes,
  decision = committedDecision().decision,
  execArgs = { symbol: "BTC" },
  manifestBytes = null,
  usePackageManifest = false,
  receiptOptions = {},
  evidenceCitation = null,
} = {}) {
  const dir = tmpDir("cg-aer1-pack-");
  fs.writeFileSync(path.join(dir, "decision.json"), decisionBytes);
  const zexec = syntheticZamboExecution(decision, { execArgs, resultText: RESULT_TEXT, ...receiptOptions });
  const pair = pairRecord({ decision, decisionHash: sha256(decisionBytes), receipt: zexec.receipt, evidenceCitation });
  fs.writeFileSync(path.join(dir, "zambo_execution.json"), JSON.stringify(zexec, null, 2) + "\n");
  fs.writeFileSync(path.join(dir, "pair.json"), JSON.stringify(pair, null, 2) + "\n");
  const mBytes = usePackageManifest ? fs.readFileSync(path.join(DIR, "manifest.json")) : (manifestBytes || packManifest(decisionBytes));
  fs.writeFileSync(path.join(dir, "manifest.json"), mBytes);
  return { dir, pin: sha256(mBytes) };
}

test("emitter reproduces the committed decision.json byte for byte", () => {
  const out = tmpDir("cg-aer1-emit-");
  const run = runEmitter(["--out-dir", out]);
  assert.equal(run.status, 0, run.stderr);
  const emitted = fs.readFileSync(path.join(out, "decision.json"));
  const committed = fs.readFileSync(path.join(DIR, "decision.json"));
  assert.deepEqual(emitted, committed);

  const decision = JSON.parse(committed.toString("utf8"));
  assert.equal(decision.schema, "coreguard.authorization-decision/1");
  assert.equal(decision.kind, "authorization_decision");
  assert.equal(decision.id, DECISION_ID);
  assert.equal(decision.created_at, "2026-12-29T00:00:00Z");
  assert.equal(decision.verdict, "allow");
  assert.deepEqual(decision.tool_call, { name: "live_price", arguments: { symbol: "BTC" } });
  assert.equal(Object.hasOwn(decision, "output_hash"), false, "output_hash lives outside the record");
  assert.equal(Object.hasOwn(decision, "issuer_attestation"), false, "signature field is reserved for step two");

  // The file bytes are the canonical bytes: compact, sorted keys, UTF-8, no trailing newline.
  assert.equal(committed[committed.length - 1], 0x7d);
  assert.equal(committed.toString("utf8"), canonicalJson(decision));
  assert.equal(sha256(committed), "sha256:1b20387527f1e152c82d1f7312129d8927bf099b08b6cc1a51a9d9bed228d5ec");
  assert.match(run.stdout, new RegExp(`decision output_hash: ${sha256(committed)}`));
});

test("manifest lists every package file with raw-byte hash and length, excludes itself, and the CLI pin matches", () => {
  const manifestBytes = fs.readFileSync(path.join(DIR, "manifest.json"));
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  assert.equal(manifest.schema, "coreguard.aer1-decision-binding.manifest/1");
  const dirFiles = fs.readdirSync(DIR)
    .filter((n) => n !== "manifest.json" && fs.statSync(path.join(DIR, n)).isFile())
    .sort();
  assert.deepEqual(Object.keys(manifest.files).sort(), dirFiles);
  assert.equal(Object.hasOwn(manifest.files, "manifest.json"), false);
  for (const name of dirFiles) {
    const buf = fs.readFileSync(path.join(DIR, name));
    assert.deepEqual(manifest.files[name], { sha256: sha256(buf), bytes: buf.length }, name);
  }
  assert.match(manifest.trustAnchor, /External manifest SHA-256 pin/);

  // Re-emitting in a copy of the package must reproduce the committed manifest and pin.
  const copy = tmpDir("cg-aer1-copy-");
  for (const name of dirFiles) fs.copyFileSync(path.join(DIR, name), path.join(copy, name));
  const run = runEmitter(["--out-dir", copy]);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(fs.readFileSync(path.join(copy, "manifest.json")), manifestBytes);
  assert.match(run.stdout, new RegExp(`manifest pin: ${sha256(manifestBytes)}`));

  // Round-trip of the emitter in an empty directory also produces a valid pinned manifest.
  const fresh = tmpDir("cg-aer1-fresh-");
  const freshRun = runEmitter(["--out-dir", fresh, "--created-at", "2026-12-30T12:00:00Z"]);
  assert.equal(freshRun.status, 0, freshRun.stderr);
  const freshManifest = JSON.parse(fs.readFileSync(path.join(fresh, "manifest.json"), "utf8"));
  assert.deepEqual(Object.keys(freshManifest.files), ["decision.json"]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(fresh, "decision.json"), "utf8")).created_at, "2026-12-30T12:00:00Z");
});

test("verify_pair.py fails closed without the external pin and on a wrong pin, missing manifest, or self-listed manifest", () => {
  const { dir, pin } = buildPack({ usePackageManifest: true });

  const noPin = runVerify(dir, []);
  assert.notEqual(noPin.status, 0);
  assert.match(noPin.stdout, /FAIL manifest -> MANIFEST_PIN_REQUIRED/);
  assert.match(noPin.stdout, /OVERALL: PAIR FAILED/);

  const wrongPin = runVerify(dir, ["--expected-manifest-sha256", "sha256:" + "0".repeat(64)]);
  assert.notEqual(wrongPin.status, 0);
  assert.match(wrongPin.stdout, /FAIL manifest -> MANIFEST_PIN_MISMATCH/);

  // --unpinned-synthetic is a labelled local demo only; it never prints plain PAIR VERIFIED.
  const demo = runVerify(dir, ["--unpinned-synthetic"]);
  assert.equal(demo.status, 0, demo.stdout + "\n" + demo.stderr);
  assert.match(demo.stdout, /\[DEMO\] UNPINNED SYNTHETIC: --expected-manifest-sha256 omitted; the manifest pin is NOT checked/);
  assert.match(demo.stdout, /\[PASS\] decision\.json matches its manifest entry/);
  assert.match(demo.stdout, /OVERALL: PAIR VERIFIED \(UNPINNED SYNTHETIC DEMO — manifest pin not checked; not verification\)/);
  assert.equal(/OVERALL: PAIR VERIFIED \(decision and execution receipt/.test(demo.stdout), false);

  const selfDir = tmpDir("cg-aer1-self-");
  fs.copyFileSync(path.join(DIR, "decision.json"), path.join(selfDir, "decision.json"));
  const selfManifest = packManifest(fs.readFileSync(path.join(DIR, "decision.json")), {
    "manifest.json": { sha256: "sha256:" + "0".repeat(64), bytes: 1 },
  });
  fs.writeFileSync(path.join(selfDir, "manifest.json"), selfManifest);
  for (const name of ["zambo_execution.json", "pair.json"]) fs.copyFileSync(path.join(dir, name), path.join(selfDir, name));
  const selfRun = runVerify(selfDir, ["--expected-manifest-sha256", sha256(selfManifest)]);
  assert.notEqual(selfRun.status, 0);
  assert.match(selfRun.stdout, /FAIL manifest -> MANIFEST_SELF_LISTED/);

  fs.rmSync(path.join(dir, "manifest.json"));
  const missing = runVerify(dir, ["--expected-manifest-sha256", pin]);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stdout, /FAIL manifest -> MANIFEST_MISSING/);
});

test("verify_pair.py verifies a synthetic pair pack pinned to the committed decision manifest", () => {
  const { dir, pin } = buildPack({ usePackageManifest: true });
  const run = runVerify(dir, ["--expected-manifest-sha256", pin]);
  assert.equal(run.status, 0, run.stdout + "\n" + run.stderr);
  for (const expected of [
    "[PASS] decision.json matches its manifest entry",
    "[PASS] decision hash recomputes to the value the pair commits to",
    "[PASS] pair output_hash recomputes",
    "[PASS] decision reference in pair outputs",
    "[PASS] decision reference in pair inputs",
    "[PASS] Zambo execution receipt output_hash recomputes",
    "[PASS] pair cites the execution receipt",
    "[PASS] pair payload result matches",
    "[PASS] decision covers this exact execution",
    "[PASS] pair metadata_hash recomputes",
    "[PASS] maker attribution",
  ]) {
    assert.ok(run.stdout.includes(expected), `missing: ${expected}\n${run.stdout}`);
  }
  assert.equal((run.stdout.match(/^\[PASS\]/gm) || []).length, 12);
  assert.equal(/^\[FAIL\]/m.test(run.stdout), false);
  assert.match(run.stdout, /OVERALL: PAIR VERIFIED/);
  // Synthetic fixtures use reserved, clearly synthetic UUIDs, never a real receipt/pair ID.
  const zexec = JSON.parse(fs.readFileSync(path.join(dir, "zambo_execution.json"), "utf8"));
  const pair = JSON.parse(fs.readFileSync(path.join(dir, "pair.json"), "utf8"));
  assert.equal(zexec.receipt.id, SYNTHETIC_RECEIPT_ID);
  assert.equal(pair.id, SYNTHETIC_PAIR_ID);
  assert.equal(SYNTHETIC_RECEIPT_ID, "5a17e71c-0000-4000-8000-000000000001");
  assert.equal(SYNTHETIC_PAIR_ID, "5a17e71c-0000-4000-8000-000000000002");
});

test("tampering decision.json breaks the manifest entry before any business check", () => {
  const { dir, pin } = buildPack({ usePackageManifest: true });
  const p = path.join(dir, "decision.json");
  fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace('"symbol":"BTC"', '"symbol":"ETH"'));
  const run = runVerify(dir, ["--expected-manifest-sha256", pin]);
  assert.notEqual(run.status, 0);
  assert.match(run.stdout, /FAIL manifest -> DECISION_MANIFEST_MISMATCH/);
  assert.match(run.stdout, /OVERALL: PAIR FAILED/);
  assert.equal(/decision hash recomputes/.test(run.stdout), false, "no business check ran after the manifest mismatch");
});

test("re-sealing the manifest for a changed decision does not rescue it: hash and coverage fail", () => {
  const original = committedDecision();
  const tampered = JSON.parse(original.bytes.toString("utf8"));
  tampered.tool_call.arguments.symbol = "ETH";
  const tamperedBytes = Buffer.from(canonicalJson(tampered), "utf8");
  // Receipt and pair still describe the original BTC decision and execution.
  const dir = tmpDir("cg-aer1-reseal-");
  const receipt = syntheticReceipt(original.decision, { execArgs: { symbol: "BTC" }, resultText: RESULT_TEXT });
  const pair = pairRecord({ decision: original.decision, decisionHash: sha256(original.bytes), receipt });
  const zexec = { receipt, result_text: RESULT_TEXT, session_goal_named_decision_id: original.decision.id };
  fs.writeFileSync(path.join(dir, "decision.json"), tamperedBytes);
  fs.writeFileSync(path.join(dir, "zambo_execution.json"), JSON.stringify(zexec, null, 2) + "\n");
  fs.writeFileSync(path.join(dir, "pair.json"), JSON.stringify(pair, null, 2) + "\n");
  const manifestBytes = packManifest(tamperedBytes);
  fs.writeFileSync(path.join(dir, "manifest.json"), manifestBytes);

  const run = runVerify(dir, ["--expected-manifest-sha256", sha256(manifestBytes)]);
  assert.notEqual(run.status, 0);
  assert.match(run.stdout, /\[PASS\] decision\.json matches its manifest entry/);
  assert.match(run.stdout, /\[FAIL\] decision hash recomputes to the value the pair commits to/);
  assert.match(run.stdout, /\[FAIL\] decision covers this exact execution/);
  assert.match(run.stdout, /OVERALL: PAIR FAILED/);
});

test("coverage compares the full canonical tool_call and every decision argument, not just the tool name", () => {
  const base = committedDecision().decision;
  const decision = {
    ...base,
    tool_call: { name: "live_price", arguments: { limit: 1, symbol: "BTC" } },
  };
  const decisionBytes = Buffer.from(canonicalJson(decision), "utf8");

  // Every argument matches: verified.
  const good = buildPack({ decision, decisionBytes, execArgs: { limit: 1, symbol: "BTC" } });
  const goodRun = runVerify(good.dir, ["--expected-manifest-sha256", good.pin]);
  assert.equal(goodRun.status, 0, goodRun.stdout + "\n" + goodRun.stderr);
  assert.match(goodRun.stdout, /\[PASS\] decision covers this exact execution/);
  assert.match(goodRun.stdout, /OVERALL: PAIR VERIFIED/);

  // Second argument differs: coverage fails even though the tool name and symbol match.
  const changed = buildPack({ decision, decisionBytes, execArgs: { limit: 2, symbol: "BTC" } });
  const changedRun = runVerify(changed.dir, ["--expected-manifest-sha256", changed.pin]);
  assert.notEqual(changedRun.status, 0);
  assert.match(changedRun.stdout, /\[FAIL\] decision covers this exact execution/);
  assert.match(changedRun.stdout, /OVERALL: PAIR FAILED/);

  // Committed pair tool_call differs from the decision: coverage fails.
  const pairDir = tmpDir("cg-aer1-paircall-");
  const receipt = syntheticReceipt(decision, { execArgs: { limit: 1, symbol: "BTC" }, resultText: RESULT_TEXT });
  const pair = pairRecord({ decision, decisionHash: sha256(decisionBytes), receipt });
  const payload = JSON.parse(Buffer.from(pair.canonical_bytes, "base64").toString("utf8"));
  payload.inputs.tool_call = { name: "live_price", arguments: { symbol: "BTC" } }; // dropped "limit"
  const pb = Buffer.from(canonicalJson(payload), "utf8");
  pair.canonical_bytes = pb.toString("base64");
  pair.canonical_byte_length = pb.length;
  pair.output_hash = sha256(pb);
  fs.writeFileSync(path.join(pairDir, "decision.json"), decisionBytes);
  fs.writeFileSync(path.join(pairDir, "zambo_execution.json"), JSON.stringify({ receipt, result_text: RESULT_TEXT }, null, 2));
  fs.writeFileSync(path.join(pairDir, "pair.json"), JSON.stringify(pair, null, 2));
  const m = packManifest(decisionBytes);
  fs.writeFileSync(path.join(pairDir, "manifest.json"), m);
  const pairRun = runVerify(pairDir, ["--expected-manifest-sha256", sha256(m)]);
  assert.notEqual(pairRun.status, 0);
  assert.match(pairRun.stdout, /\[FAIL\] decision covers this exact execution/);

  // Extra execution routing field is reported but does not broaden the decision.
  const extra = buildPack({ decision, decisionBytes, execArgs: { limit: 1, symbol: "BTC", upstream_url: "https://example.test/stats" } });
  const extraRun = runVerify(extra.dir, ["--expected-manifest-sha256", extra.pin]);
  assert.equal(extraRun.status, 0, extraRun.stdout + "\n" + extraRun.stderr);
  assert.match(extraRun.stdout, /\[PASS\] decision covers this exact execution/);
  assert.match(extraRun.stdout, /extra execution fields not authorized by the decision: \['upstream_url'\]/);
});

test("prove.mjs requires a real receipt, emits the decision, pins it, and verify_pair.py verifies the pair pack", () => {
  const noReceipt = spawnSync(process.execPath, [PROVE], { cwd: ROOT, encoding: "utf8" });
  assert.notEqual(noReceipt.status, 0);
  assert.match(noReceipt.stderr, /--zambo-execution <path> is required/);

  const receiptDir = tmpDir("cg-aer1-prove-receipt-");
  const decision = committedDecision().decision;
  const receiptFile = path.join(receiptDir, "zambo_execution.json");
  fs.writeFileSync(receiptFile, JSON.stringify(syntheticZamboExecution(decision), null, 2) + "\n");
  const run = spawnSync(process.execPath, [PROVE, "--zambo-execution", receiptFile], { cwd: ROOT, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + "\n" + run.stderr);
  assert.match(run.stdout, /emitter decision\.json: 420 bytes, output_hash sha256:1b20387527f1e152c82d1f7312129d8927bf099b08b6cc1a51a9d9bed228d5ec/);
  assert.match(run.stdout, /\[PASS\] manifest pin matches manifest\.json bytes/);
  assert.match(run.stdout, /\[PASS\] decision\.json matches its manifest entry/);
  assert.match(run.stdout, /\[PASS\] decision covers this exact execution \(full tool_call\)/);
  assert.match(run.stdout, /\[PASS\] maker attribution/);
  assert.equal((run.stdout.match(/^\[PASS\]/gm) || []).length, 12);
  assert.match(run.stdout, /OVERALL: PAIR VERIFIED \(decision and execution receipt check together as one chain\)/);
  assert.match(run.stdout, /PROVE: OK — emitter output is pinned and verify_pair\.py exited 0/);
});

test("34-case emitter conformance fixture passes and pins the committed default decision", () => {
  const fixture = JSON.parse(fs.readFileSync(path.join(DIR, "cases.json"), "utf8"));
  assert.equal(fixture.schema, "coreguard.aer1-decision-binding.cases/1");
  assert.equal(fixture.cases.length, 34);
  assert.equal(fixture.cases.filter((c) => c.expect.ok).length, 26);
  assert.equal(fixture.cases.filter((c) => !c.expect.ok).length, 8);
  const committed = committedDecision();
  assert.deepEqual(fixture.cases[0].request, {});
  assert.equal(fixture.cases[0].expect.bytes, committed.bytes.length);
  assert.equal(fixture.cases[0].expect.output_hash, sha256(committed.bytes));

  const run = spawnSync(process.execPath, [CASES_RUNNER], { cwd: ROOT, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + "\n" + run.stderr);
  assert.equal((run.stdout.match(/^OK C\d\d /gm) || []).length, 34);
  assert.match(run.stdout, /AER1-DECISION-EMITTER: OK \(34 cases: 26 emitted, 8 rejected\)/);
});

test("Model A v0.7 package: its own verifier passes 34 cases with the pin, and verify_pair.py fails closed because Model A is not a pair pack", () => {
  const pin = MODEL_A_PIN;
  const modelADir = path.join(ROOT, "examples", "vaultfire-model-a");
  assert.equal(sha256(fs.readFileSync(path.join(modelADir, "manifest.json"))), pin);

  const modelA = spawnSync(process.execPath, [path.join(modelADir, "verify.mjs"), "--expected-manifest-sha256", pin], {
    cwd: ROOT, encoding: "utf8",
  });
  assert.equal(modelA.status, 0, modelA.stdout + "\n" + modelA.stderr);
  assert.match(modelA.stdout, /VAULTFIRE-MODEL-A: OK \(34 cases, 12 conformance vectors, decision computed independently\)/);
  assert.ok(modelA.stdout.includes(`Manifest SHA-256: ${pin}`));

  // Model A ships bundle.json + verifiers, not decision.json/zambo_execution.json/pair.json.
  const noPin = runVerify(modelADir, []);
  assert.notEqual(noPin.status, 0);
  assert.match(noPin.stdout, /FAIL manifest -> MANIFEST_PIN_REQUIRED/);

  const withPin = runVerify(modelADir, ["--expected-manifest-sha256", pin]);
  assert.notEqual(withPin.status, 0);
  assert.ok(withPin.stdout.includes(`[PASS] manifest pin matches manifest.json bytes: ${pin}`));
  assert.match(withPin.stdout, /FAIL manifest -> DECISION_NOT_IN_MANIFEST decision\.json has no manifest entry/);
  assert.match(withPin.stdout, /OVERALL: PAIR FAILED/);
  assert.equal(/OVERALL: PAIR VERIFIED/.test(withPin.stdout), false);
});

test("optional inputs.evidence citation binds the pair payload to the untouched Model A v0.7 package", () => {
  const modelADir = path.join(ROOT, "examples", "vaultfire-model-a");
  const bundleHash = sha256(fs.readFileSync(path.join(modelADir, "bundle.json")));
  const citation = {
    schema: "coreguard.evidence-citation/1",
    package: "vaultfire-model-a",
    version: "0.7",
    manifest_sha256: MODEL_A_PIN,
    bundle_sha256: bundleHash,
  };

  // Without the member: reported as NOT CHECKED, verdict unchanged.
  const plain = buildPack({ usePackageManifest: true });
  const plainRun = runVerify(plain.dir, ["--expected-manifest-sha256", plain.pin]);
  assert.equal(plainRun.status, 0, plainRun.stdout + "\n" + plainRun.stderr);
  assert.match(plainRun.stdout, /\[NOT CHECKED\] evidence citation: pair payload has no inputs\.evidence citation/);
  assert.equal((plainRun.stdout.match(/^\[PASS\]/gm) || []).length, 12);

  // With the member and the cited package: checked and passing.
  const cited = buildPack({ usePackageManifest: true, evidenceCitation: citation });
  const pair = JSON.parse(fs.readFileSync(path.join(cited.dir, "pair.json"), "utf8"));
  const payload = JSON.parse(Buffer.from(pair.canonical_bytes, "base64").toString("utf8"));
  assert.deepEqual(payload.inputs.evidence, citation);
  const citedRun = runVerify(cited.dir, ["--expected-manifest-sha256", cited.pin, "--model-a-dir", modelADir]);
  assert.equal(citedRun.status, 0, citedRun.stdout + "\n" + citedRun.stderr);
  assert.ok(citedRun.stdout.includes(
    `[PASS] evidence citation: cited vaultfire-model-a 0.7 manifest ${MODEL_A_PIN} and bundle ${bundleHash} match the package bytes`
  ), citedRun.stdout);
  assert.equal((citedRun.stdout.match(/^\[PASS\]/gm) || []).length, 13);
  assert.match(citedRun.stdout, /OVERALL: PAIR VERIFIED/);

  // Without --model-a-dir the hashes are not checked against package bytes.
  const noDir = runVerify(cited.dir, ["--expected-manifest-sha256", cited.pin]);
  assert.equal(noDir.status, 0, noDir.stdout + "\n" + noDir.stderr);
  assert.match(noDir.stdout, /\[NOT CHECKED\] evidence citation: cited vaultfire-model-a 0\.7 manifest .*; --model-a-dir not supplied, package bytes not checked/);

  // Wrong cited bundle hash: separate FAIL result, pair verdict unchanged.
  const badCite = { ...citation, bundle_sha256: "sha256:" + "0".repeat(64) };
  const bad = buildPack({ usePackageManifest: true, evidenceCitation: badCite });
  const badRun = runVerify(bad.dir, ["--expected-manifest-sha256", bad.pin, "--model-a-dir", modelADir]);
  assert.equal(badRun.status, 0, badRun.stdout + "\n" + badRun.stderr);
  assert.match(badRun.stdout, /\[FAIL\] evidence citation: bundle\.json mismatch/);
  assert.equal(/^\[FAIL\] (?!evidence citation)/m.test(badRun.stdout), false);
  assert.match(badRun.stdout, /OVERALL: PAIR VERIFIED/);

  // prove.mjs carries the citation from the real Model A package and requires the pin.
  const receiptDir = tmpDir("cg-aer1-cite-receipt-");
  const decision = committedDecision().decision;
  const receiptFile = path.join(receiptDir, "zambo_execution.json");
  fs.writeFileSync(receiptFile, JSON.stringify(syntheticZamboExecution(decision), null, 2) + "\n");

  const noPin = spawnSync(process.execPath, [PROVE, "--zambo-execution", receiptFile, "--model-a", modelADir], { cwd: ROOT, encoding: "utf8" });
  assert.notEqual(noPin.status, 0);
  assert.match(noPin.stderr, /--model-a requires --model-a-pin <sha256:\.\.\.> \(external pin\)/);

  const badPin = spawnSync(process.execPath, [PROVE, "--zambo-execution", receiptFile, "--model-a", modelADir, "--model-a-pin", "sha256:" + "0".repeat(64)], { cwd: ROOT, encoding: "utf8" });
  assert.notEqual(badPin.status, 0);
  assert.match(badPin.stderr, /Model A manifest pin mismatch/);

  const packOut = tmpDir("cg-aer1-cite-pack-");
  const run = spawnSync(process.execPath, [
    PROVE, "--zambo-execution", receiptFile, "--pack-out", packOut, "--model-a", modelADir, "--model-a-pin", MODEL_A_PIN,
  ], { cwd: ROOT, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + "\n" + run.stderr);
  assert.match(run.stdout, /evidence citation: vaultfire-model-a 0\.7, manifest sha256:30a9d2dd/);
  assert.match(run.stdout, /\[PASS\] evidence citation: cited vaultfire-model-a 0\.7 manifest/);
  assert.equal((run.stdout.match(/^\[PASS\]/gm) || []).length, 13);
  assert.match(run.stdout, /PROVE: OK — emitter output is pinned and verify_pair\.py exited 0/);
  const emittedPair = JSON.parse(fs.readFileSync(path.join(packOut, "pair.json"), "utf8"));
  const emittedPayload = JSON.parse(Buffer.from(emittedPair.canonical_bytes, "base64").toString("utf8"));
  assert.deepEqual(emittedPayload.inputs.evidence, citation);
});

test("maker attribution is a separate result: bad or missing attribution does not change the pair verdict", () => {
  const badSig = buildPack({ usePackageManifest: true, receiptOptions: { tamperSignature: true } });
  const badRun = runVerify(badSig.dir, ["--expected-manifest-sha256", badSig.pin]);
  assert.equal(badRun.status, 0, badRun.stdout + "\n" + badRun.stderr);
  assert.match(badRun.stdout, /\[FAIL\] maker attribution: Ed25519 signature invalid/);
  assert.equal(/^\[FAIL\] (?!maker attribution)/m.test(badRun.stdout), false);
  assert.match(badRun.stdout, /OVERALL: PAIR VERIFIED/);

  const noAtt = buildPack({ usePackageManifest: true, receiptOptions: { omitAttribution: true } });
  const noAttRun = runVerify(noAtt.dir, ["--expected-manifest-sha256", noAtt.pin]);
  assert.equal(noAttRun.status, 0, noAttRun.stdout + "\n" + noAttRun.stderr);
  assert.match(noAttRun.stdout, /\[NOT CHECKED\] maker attribution: no attribution member/);
  assert.match(noAttRun.stdout, /OVERALL: PAIR VERIFIED/);

  // Approval-binding bridge: the committed decision record binds into an
  // AER-1 approval-binding chain (offer -> acceptance -> execution -> packet)
  // and all 18 vectors match their expected outcome class in Node and Python.
  const approval = spawnSync(process.execPath, [path.join(ROOT, "examples", "aer1-approval-binding", "run.mjs")], {
    cwd: ROOT, encoding: "utf8",
  });
  assert.equal(approval.status, 0, approval.stdout + "\n" + approval.stderr);
  assert.equal((approval.stdout.match(/^OK   v/gm) || []).length, 18);
  assert.match(approval.stdout, /BRIDGE CoreGuard decision -> offer -> acceptance -> execution -> packet: OK/);
  // Negative control: a deny decision must not produce an AER-1 offer. The
  // deny record is a synthetic out-of-schema fixture; the real emitter only
  // emits allow or hold. The bridge guard is what this assertion covers.
  assert.match(approval.stdout, /NEGATIVE deny decision: OK \(bridge refused to build an AER-1 offer: DECISION_NOT_ALLOW; synthetic out-of-schema fixture\)/);
  assert.match(approval.stdout, /AER1-APPROVAL-BINDING: OK \(18 vectors.*deny decision refused\)/);

  // Execution Assurance: signed decision attestation, external trust anchor,
  // HOLD/expiry/replay/identity adversarial suite and deterministic rebuild.
  const assurance = spawnSync(process.execPath, [path.join(ROOT, "examples", "execution-assurance", "run.mjs")], {
    cwd: ROOT, encoding: "utf8",
  });
  assert.equal(assurance.status, 0, assurance.stdout + "\n" + assurance.stderr);
  assert.match(assurance.stdout, /OK   committed fixture: EXECUTION ASSURANCE VERIFIED \(exit 0/);
  assert.match(assurance.stdout, /OK   deterministic rebuild matches committed bytes/);
  assert.match(assurance.stdout, /EXECUTION-ASSURANCE: OK \(fixture verified, deterministic rebuild, 28\/28 adversarial cases\)/);
});
