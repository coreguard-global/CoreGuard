import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const EVAL_DIR = path.join(ROOT, "examples", "vaultfire-model-a-eval-v1");
const FIXTURE = path.join(EVAL_DIR, "synthetic-fixture");
const PIPELINE = path.join(EVAL_DIR, "pipeline.mjs");
const sha = (buf) => "sha256:" + createHash("sha256").update(buf).digest("hex");
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const writeJson = (p, value) => fs.writeFileSync(p, JSON.stringify(value, null, 2) + "\n");
const revPin = () => sha(fs.readFileSync(path.join(EVAL_DIR, "manifest.json")));

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
function runPipeline(args) {
  return spawnSync(process.execPath, [PIPELINE, ...args], { cwd: ROOT, encoding: "utf8", timeout: 180000 });
}
function baseEvalArgs(outDir, exp = readJson(path.join(FIXTURE, "expectations.json"))) {
  return [
    "evaluate",
    "--receiver", path.join(FIXTURE, "receiver-expectations.json"),
    "--receiver-sha256", exp.receiver_fixture_sha256,
    "--evidence", path.join(FIXTURE, "evidence-package.json"),
    "--evidence-sha256", exp.evidence_sha256,
    "--case-mapping", path.join(EVAL_DIR, "case-mapping-v1.json"),
    "--case-mapping-sha256", exp.case_mapping_sha256,
    "--expected-revision-manifest-sha256", revPin(),
    "--out-dir", outDir,
  ];
}
function freezePin(dir) {
  return fs.readFileSync(path.join(dir, "freeze-manifest.sha256"), "utf8").trim().split(/\s+/)[0];
}

test("Model A eval-v1 pipeline: deterministic freeze, 34 cases, verify and rerun", () => {
  const root = tmpDir("cg-vf-pipeline-test-");
  try {
    const a = path.join(root, "a");
    const b = path.join(root, "b");
    const ra = runPipeline(baseEvalArgs(a));
    assert.equal(ra.status, 0, ra.stdout + ra.stderr);
    assert.match(ra.stdout, /EVALUATION PIPELINE: OK \(34 cases: 2 REVIEW_ONLY, 32 HOLD, 0 NOT_EVALUATED/);
    assert.match(ra.stdout, /FREEZE: sha256:[0-9a-f]{64}/);
    const rb = runPipeline(baseEvalArgs(b));
    assert.equal(rb.status, 0, rb.stdout + rb.stderr);
    assert.equal(freezePin(a), freezePin(b), "same inputs must produce the same freeze pin");
    assert.equal(fs.readFileSync(path.join(a, "freeze-manifest.json")).toString(), fs.readFileSync(path.join(b, "freeze-manifest.json")).toString());

    const freeze = readJson(path.join(a, "freeze-manifest.json"));
    assert.equal(freeze.schema, "coreguard.vf-model-a.evidence-freeze/1");
    assert.equal(freeze.report.cases_total, 34);
    assert.equal(freeze.report.review_only, 2);
    assert.equal(freeze.report.hold, 32);
    assert.equal(freeze.report.not_evaluated, 0);
    assert.deepEqual(Object.keys(freeze.files).sort(), [
      "inputs/case-mapping-v1.json",
      "inputs/evidence-package.json",
      "inputs/receiver-expectations.json",
      "outputs/report.json",
    ]);
    const report = readJson(path.join(a, "outputs/report.json"));
    assert.equal(report.cases.length, 34);
    assert.equal(report.input_status, "ACCEPTED");
    assert.equal(JSON.stringify(report).includes("expected_outcome"), false);

    const verify = runPipeline(["verify", "--freeze-dir", a, "--expected-freeze-sha256", freezePin(a), "--rerun"]);
    assert.equal(verify.status, 0, verify.stdout + verify.stderr);
    assert.match(verify.stdout, /REPRODUCED: report bytes identical/);
    assert.match(verify.stdout, /FREEZE VERIFIED \(4 files/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Model A eval-v1 pipeline: base64 intake verifies raw-byte SHA-256 before parse and validates schema without editing bytes", () => {
  const root = tmpDir("cg-vf-intake-test-");
  try {
    const exp = readJson(path.join(FIXTURE, "expectations.json"));
    const receiverBytes = fs.readFileSync(path.join(FIXTURE, "receiver-expectations.json"));
    const b64 = path.join(root, "receiver.b64");
    // Wrapped base64 with whitespace is accepted and decodes to the exact bytes.
    fs.writeFileSync(b64, receiverBytes.toString("base64").replace(/.{1,48}/g, "$&\n"));
    const intakeDir = path.join(root, "intake");
    const ok = runPipeline(["intake", "--role", "receiver-expectations", "--input", b64, "--encoding", "base64", "--sha256", exp.receiver_fixture_sha256, "--out-dir", intakeDir]);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /INTAKE OK role=receiver-expectations/);
    assert.ok(fs.readFileSync(path.join(intakeDir, "receiver-expectations.json")).equals(receiverBytes), "frozen bytes must be unchanged");

    // Wrong pin on a non-JSON payload fails at the hash check, before JSON parsing.
    const notJson = path.join(root, "not-json.bin");
    fs.writeFileSync(notJson, "this is not json");
    const wrong = runPipeline(["intake", "--role", "receiver-expectations", "--input", notJson, "--sha256", exp.receiver_fixture_sha256, "--out-dir", path.join(root, "wrong")]);
    assert.equal(wrong.status, 2);
    assert.match(wrong.stderr, /INTAKE_PIN_MISMATCH/);
    assert.equal(fs.existsSync(path.join(root, "wrong", "receiver-expectations.json")), false);

    // Truncated base64 is rejected.
    const badB64 = path.join(root, "bad.b64");
    fs.writeFileSync(badB64, receiverBytes.toString("base64").replace(/=+$/, ""));
    const bad = runPipeline(["intake", "--role", "receiver-expectations", "--input", badB64, "--encoding", "base64", "--sha256", exp.receiver_fixture_sha256, "--out-dir", path.join(root, "bad")]);
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /BASE64_INVALID/);

    // Non-canonical padding: regex and length are valid and the decoded bytes
    // (and pin) are identical, but decode->re-encode differs, so it is rejected.
    const canonical = receiverBytes.toString("base64");
    assert.ok(canonical.endsWith("=="));
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const idx = canonical.length - 3;
    const badPadChar = alphabet[(alphabet.indexOf(canonical[idx]) & ~0x0F) | 1];
    const nonCanonical = canonical.slice(0, idx) + badPadChar + canonical.slice(idx + 1);
    assert.notEqual(nonCanonical, canonical);
    assert.ok(Buffer.from(nonCanonical, "base64").equals(receiverBytes), "decoded bytes stay identical");
    const nonCanonicalB64 = path.join(root, "noncanonical.b64");
    fs.writeFileSync(nonCanonicalB64, nonCanonical);
    const nonCanonicalOut = path.join(root, "noncanonical");
    const nc = runPipeline(["intake", "--role", "receiver-expectations", "--input", nonCanonicalB64, "--encoding", "base64", "--sha256", exp.receiver_fixture_sha256, "--out-dir", nonCanonicalOut]);
    assert.equal(nc.status, 2);
    assert.match(nc.stderr, /BASE64_INVALID/);
    assert.equal(fs.existsSync(path.join(nonCanonicalOut, "receiver-expectations.json")), false);

    // Correct hash but schema-invalid content fails schema validation without touching the original bytes.
    const receiver = readJson(path.join(FIXTURE, "receiver-expectations.json"));
    receiver.extra_top_level = true;
    const badJson = path.join(root, "bad-schema.json");
    writeJson(badJson, receiver);
    const badPin = sha(fs.readFileSync(badJson));
    const schemaRun = runPipeline(["intake", "--role", "receiver-expectations", "--input", badJson, "--sha256", badPin, "--out-dir", path.join(root, "schema")]);
    assert.equal(schemaRun.status, 2);
    assert.match(schemaRun.stderr, /SCHEMA_INVALID/);
    assert.equal(fs.existsSync(path.join(root, "schema", "receiver-expectations.json")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Model A eval-v1 pipeline: missing evidence case is frozen as NOT_EVALUATED, never as a pass", () => {
  const root = tmpDir("cg-vf-pipeline-not-eval-");
  try {
    const evidence = readJson(path.join(FIXTURE, "evidence-package.json"));
    evidence.cases = evidence.cases.filter((c) => c.case_id !== "A01");
    const evidencePath = path.join(root, "evidence-package.json");
    writeJson(evidencePath, evidence);
    const evidencePin = sha(fs.readFileSync(evidencePath));
    const outDir = path.join(root, "freeze");
    const args = baseEvalArgs(outDir);
    const i = args.indexOf("--evidence");
    args[i + 1] = evidencePath;
    const j = args.indexOf("--evidence-sha256");
    args[j + 1] = evidencePin;
    const r = runPipeline(args);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /34 cases: 1 REVIEW_ONLY, 32 HOLD, 1 NOT_EVALUATED/);
    const report = readJson(path.join(outDir, "outputs/report.json"));
    const a01 = report.cases.find((c) => c.case_id === "A01");
    assert.equal(a01.execution_status, "NOT_EVALUATED");
    assert.equal(a01.decision, null);
    assert.equal(a01.reason_code, "MISSING_EVIDENCE");
    const freeze = readJson(path.join(outDir, "freeze-manifest.json"));
    assert.equal(freeze.report.not_evaluated, 1);
    const verify = runPipeline(["verify", "--freeze-dir", outDir, "--expected-freeze-sha256", freezePin(outDir)]);
    assert.equal(verify.status, 0, verify.stdout + verify.stderr);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Model A eval-v1 pipeline: schema, hash, freeze pin, file and sidecar tampering fail closed", () => {
  const root = tmpDir("cg-vf-pipeline-tamper-");
  try {
    // Schema-invalid receiver with a matching raw-byte pin: the pipeline rejects it before evaluation.
    const receiver = readJson(path.join(FIXTURE, "receiver-expectations.json"));
    receiver.extra_top_level = true;
    const badReceiver = path.join(root, "receiver-extra.json");
    writeJson(badReceiver, receiver);
    const badPin = sha(fs.readFileSync(badReceiver));
    const missingOut = path.join(root, "should-not-exist");
    const evalArgs = baseEvalArgs(missingOut);
    const ri = evalArgs.indexOf("--receiver");
    evalArgs[ri + 1] = badReceiver;
    const rpi = evalArgs.indexOf("--receiver-sha256");
    evalArgs[rpi + 1] = badPin;
    const schemaReject = runPipeline(evalArgs);
    assert.equal(schemaReject.status, 2);
    assert.match(schemaReject.stderr, /RECEIVER_SCHEMA_INVALID/);
    assert.equal(fs.existsSync(missingOut), false);

    // Wrong receiver pin: rejected before writing anything.
    const wrongPinArgs = baseEvalArgs(path.join(root, "wrong-pin-out"));
    wrongPinArgs[wrongPinArgs.indexOf("--receiver-sha256") + 1] = "sha256:" + "0".repeat(64);
    const wrongPin = runPipeline(wrongPinArgs);
    assert.equal(wrongPin.status, 2);
    assert.match(wrongPin.stderr, /RECEIVER_PIN_MISMATCH/);
    assert.equal(fs.existsSync(path.join(root, "wrong-pin-out")), false);

    const outDir = path.join(root, "freeze");
    const ok = runPipeline(baseEvalArgs(outDir));
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    const pin = freezePin(outDir);

    const wrongFreezePin = runPipeline(["verify", "--freeze-dir", outDir, "--expected-freeze-sha256", "sha256:" + "1".repeat(64)]);
    assert.equal(wrongFreezePin.status, 2);
    assert.match(wrongFreezePin.stderr, /FREEZE_PIN_MISMATCH/);

    const sidecar = path.join(outDir, "freeze-manifest.sha256");
    const sidecarBytes = fs.readFileSync(sidecar);
    fs.writeFileSync(sidecar, "sha256:" + "2".repeat(64) + "  freeze-manifest.json\n");
    const badSidecar = runPipeline(["verify", "--freeze-dir", outDir, "--expected-freeze-sha256", pin]);
    assert.equal(badSidecar.status, 2);
    assert.match(badSidecar.stderr, /FREEZE_SIDECAR_MISMATCH/);
    fs.writeFileSync(sidecar, sidecarBytes);

    const reportPath = path.join(outDir, "outputs/report.json");
    const reportBytes = fs.readFileSync(reportPath);
    const report = JSON.parse(reportBytes.toString("utf8"));
    report.cases[0].decision = "HOLD";
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
    const tamperedReport = runPipeline(["verify", "--freeze-dir", outDir, "--expected-freeze-sha256", pin]);
    assert.equal(tamperedReport.status, 2);
    assert.match(tamperedReport.stderr, /FREEZE_FILE_DIGEST_MISMATCH/);
    fs.writeFileSync(reportPath, reportBytes);

    fs.writeFileSync(path.join(outDir, "extra.txt"), "smuggled\n");
    const extra = runPipeline(["verify", "--freeze-dir", outDir, "--expected-freeze-sha256", pin]);
    assert.equal(extra.status, 2);
    assert.match(extra.stderr, /FREEZE_FILE_SET_MISMATCH/);
    fs.rmSync(path.join(outDir, "extra.txt"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Model A eval-v1 pipeline: canonical freeze refuses --replay-store, and verify --rerun reproduces without one", () => {
  const root = tmpDir("cg-vf-pipeline-replay-");
  try {
    const outDir = path.join(root, "freeze");
    const store = path.join(root, "replay-store.json");
    const rejected = runPipeline([...baseEvalArgs(outDir), "--replay-store", store]);
    assert.equal(rejected.status, 2, rejected.stdout + rejected.stderr);
    assert.match(rejected.stderr, /REPLAY_STORE_NOT_ALLOWED_IN_FREEZE/);
    assert.equal(fs.existsSync(outDir), false, "no freeze directory is created");
    assert.equal(fs.existsSync(store), false, "no replay store is created");

    // The canonical freeze path reproduces with replayStorePath = null.
    const ok = runPipeline(baseEvalArgs(outDir));
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    const verify = runPipeline(["verify", "--freeze-dir", outDir, "--expected-freeze-sha256", freezePin(outDir), "--rerun"]);
    assert.equal(verify.status, 0, verify.stdout + verify.stderr);
    assert.match(verify.stdout, /REPRODUCED: report bytes identical/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
