// VF-CG-02-R2 end-to-end run on Vaultfire's incoming signed attestations:
//   0. verify the frozen four-file R2 set (raw-byte pins before parsing)
//   1. evidence  -> 34-case evidence package
//   2. evaluate  -> JS/Python/Go parity report + frozen evidence package
//   3. verify --rerun -> byte-identical reproduction from the freeze
//   4. compare   -> actual decisions vs Vaultfire's expected-outcome table
// The expected-outcome file is read only by the compare step, after the
// freeze digest is recorded. Any failure stops the handoff; nothing is faked.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const EVAL_DIR = path.join(ROOT, "examples", "vaultfire-model-a-eval-v1");
const PIPELINE = path.join(EVAL_DIR, "pipeline.mjs");
const COMPARE = path.join(EVAL_DIR, "compare.mjs");
const VERIFY_SET = path.join(HERE, "verify-r2-set.mjs");
const ORIGINAL_RECEIVER = path.join(ROOT, "examples", "vaultfire-model-a-receiver-fixture", "receiver-expectations.json");
const MAPPING = path.join(EVAL_DIR, "case-mapping-v1.json");
const FREEZE_SET = path.join(HERE, "freeze-set.json");
const FREEZE_SET_PIN = "sha256:0b05e4603381461acb34c3cfc2b537d1110a8a1d2dbb3ea94fefd64f80a3326a";
const PIN_RE = /^sha256:[0-9a-f]{64}$/;
const STEP_ENV = { ...process.env };

class RunError extends Error {
  constructor(code, detail = "") { super(detail || code); this.code = code; this.detail = detail; }
}
function fail(code, detail = "") { throw new RunError(code, detail); }
function sha256Hex(buf) { return "sha256:" + createHash("sha256").update(buf).digest("hex"); }
function runNode(script, args, timeout = 300000) {
  return spawnSync(process.execPath, [script, ...args], { cwd: ROOT, encoding: "utf8", timeout, env: STEP_ENV });
}
function tail(text, n = 6) { return (text || "").trim().split("\n").slice(-n).join("\n"); }
function readPinned(file, expectedPin, code) {
  let bytes;
  try { bytes = fs.readFileSync(file); } catch { fail(code, `unreadable: ${file}`); }
  const actual = sha256Hex(bytes);
  if (actual !== expectedPin) fail(code, `${path.basename(file)} has ${actual}`);
  return bytes;
}
function parseArgs(argv) {
  const out = { checkSet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--check-set") { out.checkSet = true; continue; }
    if (!a.startsWith("--") || i + 1 >= argv.length) fail("R2R_ARGS_INVALID", a);
    const key = a.slice(2);
    if (!["attestations", "attestations-sha256", "expected-outcomes", "expected-outcomes-sha256", "out-dir", "python", "go"].includes(key)) fail("R2R_ARGS_INVALID", `unknown flag --${key}`);
    out[key] = argv[++i];
  }
  return out;
}
function freezePins() {
  const bytes = readPinned(FREEZE_SET, FREEZE_SET_PIN, "R2R_FREEZE_SET_PIN_MISMATCH");
  const record = JSON.parse(bytes.toString("utf8"));
  return {
    receiver: record.files["receiver-expectations.json"].sha256,
    supplement: record.files["a07-supplement.json"].sha256,
    runManifest: record.files["r2-run-manifest.json"].sha256,
    signer: record.files["signer-contract.json"].sha256,
    upstream: record.upstream_revision_manifest_pin,
    baseline: record.baseline_manifest_pin,
    mapping: record.case_mapping_sha256,
    originalReceiver: record.original_receiver_sha256,
    worksheet: record.worksheet.sha256,
    commitment: record.payload_commitment.sha256,
    payloadSet: record.payload_commitment.payload_set_sha256,
  };
}
function r2Flags() {
  return [
    "--r2-manifest", path.join(HERE, "r2-run-manifest.json"),
    "--r2-manifest-sha256", pins.runManifest,
    "--a07-supplement", path.join(HERE, "a07-supplement.json"),
    "--a07-supplement-sha256", pins.supplement,
    "--original-receiver", ORIGINAL_RECEIVER,
    "--original-receiver-sha256", pins.originalReceiver,
  ];
}
function commonFlags() {
  return [
    "--receiver", path.join(HERE, "receiver-expectations.json"),
    "--receiver-sha256", pins.receiver,
    "--case-mapping", MAPPING,
    "--case-mapping-sha256", pins.mapping,
    "--expected-baseline-manifest-sha256", pins.baseline,
    "--expected-revision-manifest-sha256", pins.upstream,
  ];
}
function requirePin(value, code) {
  if (typeof value !== "string" || !PIN_RE.test(value)) fail(code, value ? String(value) : "missing pin");
  return value;
}
function step(name, fn) {
  console.log(`\n[R2] step: ${name}`);
  const started = Date.now();
  const result = fn();
  console.log(`[R2] step ok: ${name} (${Date.now() - started} ms)`);
  return result;
}
function extractPin(stdout, re, code) {
  const m = stdout.match(re);
  if (!m) fail(code, tail(stdout));
  return m[1];
}

let pins = null;

function printChecklist(extra = {}) {
  const rows = [
    ["freeze set record", FREEZE_SET_PIN],
    ["R2 receiver (2,035 B)", pins.receiver],
    ["A07 supplement (605 B)", pins.supplement],
    ["R2 run manifest (1,083 B)", pins.runManifest],
    ["signer contract (1,213 B)", pins.signer],
    ["upstream revision manifest", pins.upstream],
    ["frozen baseline manifest", pins.baseline],
    ["34-case mapping", pins.mapping],
    ["original receiver (lineage)", pins.originalReceiver],
    ["unsigned worksheet", pins.worksheet],
    ["payload commitment", pins.commitment],
    ["payload set digest", pins.payloadSet],
  ];
  if (extra.attestations) rows.push(["incoming signed attestations", extra.attestations]);
  if (extra.expected) rows.push(["expected outcomes (compare only)", extra.expected]);
  for (const [label, value] of rows) console.log(`  ${label.padEnd(32)} ${value}`);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  pins = freezePins();

  if (args.checkSet) {
    const v = runNode(VERIFY_SET, []);
    if (v.status !== 0) fail("R2R_FREEZE_SET_INVALID", tail(v.stderr || v.stdout));
    console.log(v.stdout.trim());
    console.log("R2 RUN CHECKLIST (all pinned, no incoming file needed yet):");
    printChecklist();
    console.log("R2 RUN: CHECK-SET OK");
    return;
  }

  for (const k of ["attestations", "attestations-sha256", "expected-outcomes", "expected-outcomes-sha256", "out-dir"]) {
    if (!args[k]) fail("R2R_ARGS_INVALID", `missing --${k}`);
  }
  const attestationsPin = requirePin(args["attestations-sha256"], "R2R_ATTESTATIONS_PIN_INVALID");
  const expectedPin = requirePin(args["expected-outcomes-sha256"], "R2R_EXPECTED_PIN_INVALID");
  const attestationsPath = path.resolve(args.attestations);
  const expectedPath = path.resolve(args["expected-outcomes"]);
  const outDir = path.resolve(args["out-dir"]);

  console.log("R2 RUN CHECKLIST:");
  printChecklist({ attestations: attestationsPin, expected: expectedPin });

  // Incoming raw-byte pins are checked before anything is parsed or written.
  readPinned(attestationsPath, attestationsPin, "R2R_ATTESTATIONS_PIN_MISMATCH");
  readPinned(expectedPath, expectedPin, "R2R_EXPECTED_PIN_MISMATCH");
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length > 0) fail("R2R_OUT_DIR_NOT_EMPTY", outDir);

  const record = {
    schema: "coreguard.vf-model-a.r2-evaluation-run/1",
    experiment: "VF-CG-02-R2",
    synthetic: true,
    started_at: new Date().toISOString(),
    layers: {
      inputs_frozen: "YES",
      worksheet_derived: "YES_33_READY_A13_UNSIGNED",
      incoming_pins_checked: "YES",
      evidence: "PENDING",
      evaluated: "PENDING",
      reproduced: "PENDING",
      compared: "PENDING",
    },
    pins: { ...pins, attestations: attestationsPin, expected_outcomes: expectedPin },
    artifacts: {},
  };
  const recordPath = path.join(outDir, "r2-evaluation-run.json");
  const saveRecord = () => fs.writeFileSync(recordPath, JSON.stringify(record, null, 2) + "\n", "utf8");

  step("verify frozen R2 set", () => {
    const v = runNode(VERIFY_SET, []);
    if (v.status !== 0) fail("R2R_FREEZE_SET_INVALID", tail(v.stderr || v.stdout));
    console.log(v.stdout.trim());
    fs.mkdirSync(outDir, { recursive: true });
    saveRecord();
  });

  const evidence = step("evidence", () => {
    const dir = path.join(outDir, "evidence");
    const r = runNode(PIPELINE, ["evidence", ...commonFlags(), ...r2Flags(), "--attestations", attestationsPath, "--attestations-sha256", attestationsPin, "--out-dir", dir]);
    process.stdout.write(r.stdout); process.stderr.write(r.stderr);
    if (r.status !== 0) fail("R2R_EVIDENCE_FAILED", tail(r.stderr || r.stdout));
    const pin = extractPin(r.stdout, /^EVIDENCE: (sha256:[0-9a-f]{64})$/m, "R2R_EVIDENCE_PIN_MISSING");
    const pkg = path.join(dir, "evidence-package.json");
    if (sha256Hex(fs.readFileSync(pkg)) !== pin) fail("R2R_EVIDENCE_SIDECAR_MISMATCH");
    record.layers.evidence = "YES";
    record.artifacts.evidence_package = { path: "evidence/evidence-package.json", sha256: pin, bytes: fs.statSync(pkg).size };
    saveRecord();
    return { pin };
  });

  const freeze = step("evaluate (JS + Python, plus Go when available)", () => {
    const dir = path.join(outDir, "freeze");
    const a = ["evaluate", ...commonFlags(), ...r2Flags(), "--evidence", path.join(outDir, "evidence", "evidence-package.json"), "--evidence-sha256", evidence.pin, "--out-dir", dir];
    if (args.python) a.push("--python", args.python);
    if (args.go) a.push("--go", args.go);
    const r = runNode(PIPELINE, a);
    process.stdout.write(r.stdout); process.stderr.write(r.stderr);
    if (r.status !== 0) fail("R2R_EVALUATE_FAILED", tail(r.stderr || r.stdout));
    const pin = extractPin(r.stdout, /^FREEZE: (sha256:[0-9a-f]{64})$/m, "R2R_FREEZE_PIN_MISSING");
    const manifestPath = path.join(dir, "freeze-manifest.json");
    const manifestBytes = fs.readFileSync(manifestPath);
    if (sha256Hex(manifestBytes) !== pin) fail("R2R_FREEZE_SIDECAR_MISMATCH");
    const sidecar = path.join(dir, "freeze-manifest.sha256");
    if (!fs.readFileSync(sidecar, "utf8").trim().startsWith(pin)) fail("R2R_FREEZE_SIDECAR_MISMATCH");
    const manifest = JSON.parse(manifestBytes.toString("utf8"));
    if (!manifest.r2 || manifest.r2.experiment !== "VF-CG-02-R2") fail("R2R_FREEZE_MISSING_R2_BLOCK");
    if (!manifest.report || manifest.report.cases_total !== 34) fail("R2R_FREEZE_CASE_COUNT", String(manifest.report && manifest.report.cases_total));
    if (process.env.REQUIRE_GO === "1" && (!manifest.parity.required.includes("go") || !manifest.parity.executed.includes("go"))) fail("R2R_GO_NOT_EXECUTED");
    record.layers.evaluated = "YES";
    record.artifacts.freeze_manifest = { path: "freeze/freeze-manifest.json", sha256: pin, bytes: manifestBytes.length };
    record.artifacts.report = { path: "freeze/outputs/report.json", sha256: manifest.report.sha256, bytes: manifest.report.bytes };
    record.layers.freeze_shared = "YES";
    record.report_summary = { cases_total: manifest.report.cases_total, review_only: manifest.report.review_only, hold: manifest.report.hold, not_evaluated: manifest.report.not_evaluated, parity_executed: manifest.parity.executed };
    saveRecord();
    // Record the freeze share before the expected-outcome file is ever used.
    fs.writeFileSync(path.join(outDir, "freeze-share.json"), JSON.stringify({ schema: "coreguard.vf-model-a.r2-freeze-share/1", experiment: "VF-CG-02-R2", freeze_sha256: pin, report_sha256: manifest.report.sha256 }, null, 2) + "\n", "utf8");
    return { pin, dir };
  });

  step("verify --rerun (JS + Python + Go reproduction)", () => {
    const a = ["verify", "--freeze-dir", freeze.dir, "--expected-freeze-sha256", freeze.pin, "--rerun"];
    if (args.python) a.push("--python", args.python);
    if (args.go) a.push("--go", args.go);
    const r = runNode(PIPELINE, a);
    process.stdout.write(r.stdout); process.stderr.write(r.stderr);
    if (r.status !== 0) fail("R2R_RERUN_FAILED", tail(r.stderr || r.stdout));
    if (!/REPRODUCED: report bytes identical/.test(r.stdout) || !/FREEZE VERIFIED/.test(r.stdout)) fail("R2R_RERUN_INCOMPLETE", tail(r.stdout));
    record.layers.reproduced = "YES";
    record.artifacts.reproduction_stdout = r.stdout.trim();
    saveRecord();
  });

  // Compare is the only step that reads the expected-outcome table, and it
  // runs only after the freeze digest above is recorded.
  const comparisonPath = path.join(outDir, "comparison-report.json");
  const compareArgs = ["--report", path.join(freeze.dir, "outputs", "report.json"), "--expected-outcomes", expectedPath, "--out", comparisonPath];
  const c = step("compare (after freeze share)", () => {
    const r = runNode(COMPARE, compareArgs);
    process.stdout.write(r.stdout); process.stderr.write(r.stderr);
    return { status: r.status, stdout: r.stdout };
  });
  const comp = c.status === 0 || c.status === 1 ? JSON.parse(fs.readFileSync(comparisonPath, "utf8")) : null;
  if (comp) {
    record.layers.compared = c.status === 0 ? "YES_ALL_MATCH" : "YES_NOT_ALL_MATCH";
    record.artifacts.comparison_report = { path: "comparison-report.json", sha256: sha256Hex(fs.readFileSync(comparisonPath)), bytes: fs.statSync(comparisonPath).size };
    record.comparison_summary = comp.summary;
  } else {
    record.layers.compared = "FAILED_INVALID_INPUT";
  }
  record.finished_at = new Date().toISOString();
  record.status = c.status === 0 ? "COMPLETE_ALL_MATCH" : c.status === 1 ? "COMPLETE_NOT_ALL_MATCH" : "FAILED_COMPARE";
  saveRecord();

  if (c.status === 0) {
    console.log(`\nR2 RUN: COMPLETE (all mapped cases match; freeze=${freeze.pin}; comparison=${record.artifacts.comparison_report.sha256})`);
  } else if (c.status === 1) {
    console.log(`\nR2 RUN: COMPLETE WITH MISMATCHES (see comparison-report.json; freeze=${freeze.pin})`);
    process.exitCode = 1;
  } else {
    fail("R2R_COMPARE_FAILED", tail(c.stdout));
  }
}

try {
  main();
} catch (e) {
  if (e instanceof RunError) {
    console.error(`R2 RUN: FAIL (${e.code})${e.detail ? ` — ${e.detail}` : ""}`);
    process.exitCode = 2;
  } else {
    console.error(`R2 RUN: FAIL (INTERNAL_ERROR) — ${e && e.message ? e.message : e}`);
    process.exitCode = 2;
  }
}
