// Regression driver for the Model A evaluation revision v1.
//
// Runs JS, Python and (when Go is installed) Go evaluators on the synthetic
// external fixture and on negative/edge mutations. Checks exit codes, input
// rejection codes, NOT_EVALUATED preservation, binding failures, evidence and
// receiver substitution, byte-identical reports and comparison output.
// Offline; synthetic fixtures only. No network, no account, no real data.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateSchema } from "./schema-validate.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASELINE = path.join(HERE, "..", "vaultfire-model-a");
const FIXTURE = path.join(HERE, "synthetic-fixture");
const MAPPING = path.join(HERE, "case-mapping-v1.json");
const MANIFEST = path.join(HERE, "manifest.json");
const sha = (buf) => "sha256:" + createHash("sha256").update(buf).digest("hex");
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const REVISION_PIN = sha(fs.readFileSync(MANIFEST));
const REPORT_SCHEMA = readJson(path.join(HERE, "report-schema-v1.json"));
const EXTERNAL_SCHEMA = readJson(path.join(HERE, "external-input-schema-v1.json"));
const writeJson = (p, value) => fs.writeFileSync(p, JSON.stringify(value, null, 2) + "\n");
const copyDir = (src, dst) => fs.cpSync(src, dst, { recursive: true });

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cg-vf-eval-"));
let failed = 0;
const pass = (msg) => console.log(`OK   ${msg}`);
const fail = (msg) => { failed += 1; console.log(`FAIL ${msg}`); };

const GO = process.env.GO || "go";
const REQUIRE_GO = process.env.REQUIRE_GO === "1";
const hasGo = spawnSync(GO, ["version"], { encoding: "utf8" }).status === 0;
if (!hasGo && REQUIRE_GO) fail("REQUIRE_GO=1 is set but the Go toolchain was not found; refusing to skip the Go evaluator");
const evalDir = path.join(tmpRoot, "eval");
copyDir(HERE, evalDir);
// Keep only evaluator code in the temp copy (avoid recursive fixture copies).
for (const name of fs.readdirSync(evalDir)) {
  if (name === "synthetic-fixture") fs.rmSync(path.join(evalDir, name), { recursive: true, force: true });
}
let goBinary = null;
if (hasGo) {
  goBinary = path.join(tmpRoot, "evaluate-go");
  const build = spawnSync(GO, ["build", "-o", goBinary, "evaluate.go"], { cwd: HERE, encoding: "utf8", timeout: 120000 });
  if (build.status !== 0) {
    fail(`go build evaluate.go failed: ${build.stderr || build.stdout}`);
    goBinary = null;
  }
}

const evaluators = [
  { name: "javascript", cmd: process.execPath, pre: [path.join(HERE, "evaluate.mjs")] },
  { name: "python", cmd: process.env.PYTHON || "python3", pre: [path.join(HERE, "evaluate.py")] },
];
if (goBinary) evaluators.push({ name: "go", cmd: goBinary, pre: [] });
else if (!REQUIRE_GO) console.log("SKIP go evaluator in this environment (Go not installed); set REQUIRE_GO=1 to make a missing Go toolchain a failure");

function runEval(ev, opts, args) {
  const reportPath = path.join(tmpRoot, `report-${ev.name}-${Math.random().toString(36).slice(2)}.json`);
  const argv = [
    ...ev.pre,
    "--baseline-dir", opts.baselineDir || BASELINE,
    "--expected-baseline-manifest-sha256", opts.baselinePin,
    "--receiver", opts.receiverPath,
    "--receiver-sha256", opts.receiverPin,
    "--evidence", opts.evidencePath,
    "--evidence-sha256", opts.evidencePin,
    "--case-mapping", opts.mappingPath || MAPPING,
    "--case-mapping-sha256", opts.mappingPin,
    ...(opts.revisionPin === null ? [] : ["--expected-revision-manifest-sha256", opts.revisionPin === undefined ? REVISION_PIN : opts.revisionPin]),
    "--revision-manifest", opts.revisionManifestPath || MANIFEST,
    ...(opts.replayStorePath ? ["--replay-store", opts.replayStorePath.replace("{eval}", ev.name)] : []),
    "--report", reportPath,
  ];
  const r = spawnSync(ev.cmd, argv, { encoding: "utf8", timeout: 120000 });
  const reportBytes = fs.existsSync(reportPath) ? fs.readFileSync(reportPath) : null;
  const report = reportBytes ? JSON.parse(reportBytes.toString("utf8")) : null;
  return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "", report, reportBytes };
}

function scenario(name, opts, expectFn) {
  const results = [];
  for (const ev of evaluators) results.push({ ev, ...runEval(ev, opts) });
  for (const r of results) {
    const schemaErrors = r.report ? validateSchema(REPORT_SCHEMA, r.report) : ["report missing"];
    if (schemaErrors.length > 0) {
      fail(`${name}: ${r.ev.name} report violates report-schema-v1.json: ${schemaErrors.slice(0, 3).join("; ")}`);
      return;
    }
  }
  try {
    expectFn(results);
  } catch (error) {
    fail(`${name}: ${error.message}`);
    return;
  }
  const bytes = results.map((r) => r.reportBytes);
  const parity = bytes.every((b) => b && b.equals(bytes[0]));
  const codes = results.map((r) => r.status).join(",");
  if (!parity) {
    fail(`${name}: reports are not byte-identical across evaluators (${results.map((r) => r.ev.name).join(", ")})`);
    return;
  }
  pass(`${name}: ${results.map((r) => r.ev.name).join("+")} parity, exit codes ${codes}`);
  results[0].__reports = results.map((r) => r.report);
  return results;
}

function expectRejected(name, code) {
  return (results) => {
    for (const r of results) {
      if (r.status !== 2) throw new Error(`${r.ev.name} expected exit 2, got ${r.status} (${r.stdout}${r.stderr})`);
      if (!r.report) throw new Error(`${r.ev.name} wrote no report`);
      if (r.report.input_status !== "REJECTED" || r.report.input_error !== code) throw new Error(`${r.ev.name} expected INPUT_REJECTED ${code}, got ${r.report.input_status}/${r.report.input_error}`);
      if (r.report.cases.length !== 34 || r.report.cases.some((c) => c.execution_status !== "NOT_EVALUATED" || c.decision !== null)) throw new Error(`${r.ev.name} rejected report must have 34 NOT_EVALUATED rows with decision null`);
    }
  };
}

function makeBaseOpts() {
  const exp = readJson(path.join(FIXTURE, "expectations.json"));
  return {
    baselinePin: exp.baseline_manifest_pin,
    receiverPath: path.join(FIXTURE, "receiver-expectations.json"),
    receiverPin: exp.receiver_fixture_sha256,
    evidencePath: path.join(FIXTURE, "evidence-package.json"),
    evidencePin: exp.evidence_sha256,
    mappingPath: MAPPING,
    mappingPin: exp.case_mapping_sha256,
    revisionPin: REVISION_PIN,
    revisionManifestPath: MANIFEST,
  };
}

function caseById(report, id) {
  return report.cases.find((c) => c.case_id === id);
}

// 1. Valid synthetic external fixture: accepted, 2 REVIEW_ONLY, 32 HOLD, parity, comparison all match.
{
  const res = scenario("valid synthetic external fixture", makeBaseOpts(), (results) => {
    for (const r of results) {
      if (r.status !== 0) throw new Error(`${r.ev.name} exit ${r.status}: ${r.stdout}${r.stderr}`);
      const rep = r.report;
      if (rep.input_status !== "ACCEPTED" || rep.input_error !== null) throw new Error(`${r.ev.name} input not accepted`);
      if (rep.cases.length !== 34) throw new Error(`${r.ev.name} expected 34 cases`);
      const counts = { REVIEW_ONLY: 0, HOLD: 0, NOT_EVALUATED: 0 };
      for (const row of rep.cases) {
        if (row.execution_status === "EXECUTED") counts[row.decision] += 1;
        else counts.NOT_EVALUATED += 1;
      }
      if (counts.REVIEW_ONLY !== 2 || counts.HOLD !== 32 || counts.NOT_EVALUATED !== 0) throw new Error(`${r.ev.name} counts ${JSON.stringify(counts)}`);
      if (caseById(rep, "A01").decision !== "REVIEW_ONLY" || caseById(rep, "A07b").decision !== "REVIEW_ONLY") throw new Error(`${r.ev.name} A01/A07b should be REVIEW_ONLY`);
    }
  });
  if (res) {
    const reportPath = path.join(tmpRoot, "valid-report.json");
    fs.writeFileSync(reportPath, res[0].reportBytes);
    const cmpJs = path.join(tmpRoot, "cmp-js.json");
    const cmpPy = path.join(tmpRoot, "cmp-py.json");
    const expectedPath = path.join(FIXTURE, "expected-outcomes.synthetic.json");
    const cj = spawnSync(process.execPath, [path.join(HERE, "compare.mjs"), "--report", reportPath, "--expected-outcomes", expectedPath, "--out", cmpJs], { encoding: "utf8" });
    const cp = spawnSync(process.env.PYTHON || "python3", [path.join(HERE, "compare.py"), "--report", reportPath, "--expected-outcomes", expectedPath, "--out", cmpPy], { encoding: "utf8" });
    if (cj.status === 0 && cp.status === 0 && fs.readFileSync(cmpJs).equals(fs.readFileSync(cmpPy)) && fs.readFileSync(cmpJs).toString().includes('"match":34')) pass("comparison tools: all 34 cases MATCH, JS+Python byte-identical");
    else fail(`comparison tools mismatch: js=${cj.status} py=${cp.status} out=${cj.stdout}${cp.stdout}${cj.stderr}${cp.stderr}`);

    // Compare mismatch detection: flip A01 expected.
    const exp = readJson(expectedPath);
    exp.cases.find((c) => c.case_id === "A01").expected_decision = "HOLD";
    exp.cases.find((c) => c.case_id === "A01").expected_reason = "AMOUNT_MISMATCH";
    const badExpected = path.join(tmpRoot, "expected-flip.json");
    writeJson(badExpected, exp);
    const cm = spawnSync(process.execPath, [path.join(HERE, "compare.mjs"), "--report", reportPath, "--expected-outcomes", badExpected, "--out", path.join(tmpRoot, "cmp-flip.json")], { encoding: "utf8" });
    const cmOut = readJson(path.join(tmpRoot, "cmp-flip.json"));
    if (cm.status === 1 && cmOut.summary.mismatch === 1 && cmOut.cases.find((c) => c.case_id === "A01").status === "MISMATCH") pass("comparison tool preserves MISMATCH");
    else fail(`comparison MISMATCH test failed: status=${cm.status} ${cm.stdout}`);
  }
}

// 2. Missing receiver input fails closed, no fallback to baseline receiver.
{
  const opts = makeBaseOpts();
  opts.receiverPath = path.join(tmpRoot, "does-not-exist-receiver.json");
  scenario("missing receiver file fails closed (no fallback)", opts, expectRejected("missing-receiver", "RECEIVER_UNREADABLE"));
}

// 3. Receiver digest mismatch fails closed.
{
  const opts = makeBaseOpts();
  opts.receiverPin = "sha256:" + "0".repeat(64);
  scenario("receiver pin mismatch fails closed", opts, expectRejected("receiver-pin", "RECEIVER_PIN_MISMATCH"));
}

// 4. Evidence digest mismatch fails closed.
{
  const opts = makeBaseOpts();
  opts.evidencePin = "sha256:" + "f".repeat(64);
  scenario("evidence pin mismatch fails closed", opts, expectRejected("evidence-pin", "EVIDENCE_PIN_MISMATCH"));
}

// 5. Baseline pin mismatch fails closed.
{
  const opts = makeBaseOpts();
  opts.baselinePin = "sha256:" + "a".repeat(64);
  scenario("baseline pin mismatch fails closed", opts, expectRejected("baseline-pin", "BASELINE_PIN_MISMATCH"));
}

// Helper for evidence/receiver mutations in temp.
function mutateEvidence(name, mutate) {
  const opts = makeBaseOpts();
  const dir = path.join(tmpRoot, name);
  fs.mkdirSync(dir, { recursive: true });
  const ev = readJson(opts.evidencePath);
  mutate(ev);
  const evPath = path.join(dir, "evidence-package.json");
  writeJson(evPath, ev);
  opts.evidencePath = evPath;
  opts.evidencePin = sha(fs.readFileSync(evPath));
  return opts;
}

// 6. Missing evidence case stays NOT_EVALUATED (never a pass).
{
  const opts = mutateEvidence("missing-case", (ev) => { ev.cases = ev.cases.filter((c) => c.case_id !== "A01"); });
  const res = scenario("missing evidence case stays NOT_EVALUATED", opts, (results) => {
    for (const r of results) {
      if (r.status !== 0) throw new Error(`${r.ev.name} exit ${r.status}: ${r.stdout}`);
      if (r.report.input_status !== "ACCEPTED") throw new Error(`${r.ev.name} input not accepted`);
      const a01 = caseById(r.report, "A01");
      if (a01.execution_status !== "NOT_EVALUATED" || a01.decision !== null || a01.reason_code !== "MISSING_EVIDENCE") throw new Error(`${r.ev.name} A01 ${JSON.stringify(a01)}`);
      if (caseById(r.report, "A07b").decision !== "REVIEW_ONLY") throw new Error(`${r.ev.name} A07b should still evaluate`);
    }
  });
  if (res) {
    const rp = path.join(tmpRoot, "missing-report.json");
    fs.writeFileSync(rp, res[0].reportBytes);
    const co = path.join(tmpRoot, "missing-cmp.json");
    const cmp = spawnSync(process.execPath, [path.join(HERE, "compare.mjs"), "--report", rp, "--expected-outcomes", path.join(FIXTURE, "expected-outcomes.synthetic.json"), "--out", co], { encoding: "utf8" });
    const out = readJson(co);
    const row = out.cases.find((c) => c.case_id === "A01");
    if (cmp.status === 1 && out.summary.not_evaluated === 1 && row.status === "NOT_EVALUATED" && row.actual_decision === null) pass("comparison tool preserves NOT_EVALUATED");
    else fail(`comparison NOT_EVALUATED test failed: status=${cmp.status} ${cmp.stdout}`);
  }
}

// 7. Evidence binding mismatch stays NOT_EVALUATED (binding to exact receiver expectation).
{
  const opts = mutateEvidence("binding-mismatch", (ev) => {
    ev.cases.find((c) => c.case_id === "A01").case_binding.request_id = "REQ-OTHER";
  });
  scenario("evidence receiver binding mismatch stays NOT_EVALUATED", opts, (results) => {
    for (const r of results) {
      if (r.status !== 0) throw new Error(`${r.ev.name} exit ${r.status}`);
      const a01 = caseById(r.report, "A01");
      if (a01.execution_status !== "NOT_EVALUATED" || a01.decision !== null || a01.reason_code !== "BINDING_MISMATCH" || !a01.evidence_digest) throw new Error(`${r.ev.name} A01 ${JSON.stringify(a01)}`);
    }
  });
}

// 8. Forbidden expected outcome key in evidence fails closed.
{
  const opts = mutateEvidence("forbidden-expected", (ev) => {
    ev.cases.find((c) => c.case_id === "A01").expected = { decision: "REVIEW_ONLY", reason: "ALL_CHECKS_MATCH" };
  });
  scenario("expected outcome inside evidence input fails closed", opts, expectRejected("forbidden-expected", "EXPECTED_OUTCOME_IN_INPUT"));
}

// 9. Evidence substitution: changed amount is executed against external evidence and HOLDs (baseline A01 would REVIEW_ONLY).
{
  const opts = mutateEvidence("evidence-substitution", (ev) => {
    ev.cases.find((c) => c.case_id === "A01").evidence.amount_minor = 250001;
  });
  scenario("changed external evidence is evaluated (A01 HOLD, not baseline REVIEW_ONLY)", opts, (results) => {
    for (const r of results) {
      if (r.status !== 0) throw new Error(`${r.ev.name} exit ${r.status}`);
      const a01 = caseById(r.report, "A01");
      if (a01.execution_status !== "EXECUTED" || a01.decision !== "HOLD" || a01.reason_code !== "AMOUNT_MISMATCH") throw new Error(`${r.ev.name} A01 ${JSON.stringify(a01)}`);
    }
  });
}

// 10. Receiver substitution: changed receiver expected amount must be used, not the baseline receiver.
{
  const base = makeBaseOpts();
  const dir = path.join(tmpRoot, "receiver-substitution");
  fs.mkdirSync(dir, { recursive: true });
  const receiver = readJson(base.receiverPath);
  receiver.expected.amount_minor = 250001;
  const receiverPath = path.join(dir, "receiver-expectations.json");
  writeJson(receiverPath, receiver);
  const receiverPin = sha(fs.readFileSync(receiverPath));
  const ev = readJson(base.evidencePath);
  ev.receiver_fixture_sha256 = receiverPin;
  for (const c of ev.cases) c.case_binding.receiver_fixture_sha256 = receiverPin;
  const evPath = path.join(dir, "evidence-package.json");
  writeJson(evPath, ev);
  const opts = { ...base, receiverPath, receiverPin, evidencePath: evPath, evidencePin: sha(fs.readFileSync(evPath)) };
  scenario("changed external receiver expectation is used (A01 HOLD, not baseline REVIEW_ONLY)", opts, (results) => {
    for (const r of results) {
      if (r.status !== 0) throw new Error(`${r.ev.name} exit ${r.status}: ${r.stdout}`);
      const a01 = caseById(r.report, "A01");
      if (a01.execution_status !== "EXECUTED" || a01.decision !== "HOLD" || a01.reason_code !== "AMOUNT_MISMATCH") throw new Error(`${r.ev.name} A01 ${JSON.stringify(a01)}`);
    }
  });
}

// 11. Mapping with one case omitted fails closed.
{
  const opts = makeBaseOpts();
  const map = readJson(MAPPING);
  map.cases = map.cases.filter((c) => c.case_id !== "A14");
  map.case_count = map.cases.length;
  const mp = path.join(tmpRoot, "mapping-omitted.json");
  writeJson(mp, map);
  opts.mappingPath = mp;
  opts.mappingPin = sha(fs.readFileSync(mp));
  scenario("case mapping with a case omitted fails closed", opts, expectRejected("mapping-omitted", "MAPPING_INVALID"));
}

// 12. Evidence case not in mapping fails closed.
{
  const opts = mutateEvidence("unmapped-evidence", (ev) => {
    ev.cases.push({ ...JSON.parse(JSON.stringify(ev.cases[0])), case_id: "EXTRA-1" });
  });
  scenario("unmapped evidence case fails closed", opts, expectRejected("unmapped-evidence", "EVIDENCE_UNMAPPED_CASE"));
}

// 13. Expected table receiver binding mismatch is caught by comparison.
{
  const reportPath = path.join(tmpRoot, "valid-report.json");
  if (fs.existsSync(reportPath)) {
    const exp = readJson(path.join(FIXTURE, "expected-outcomes.synthetic.json"));
    exp.receiver_fixture_sha256 = "sha256:" + "1".repeat(64);
    const ep = path.join(tmpRoot, "expected-wrong-receiver.json");
    writeJson(ep, exp);
    const outP = path.join(tmpRoot, "cmp-binding.json");
    const r = spawnSync(process.execPath, [path.join(HERE, "compare.mjs"), "--report", reportPath, "--expected-outcomes", ep, "--out", outP], { encoding: "utf8" });
    const out = readJson(outP);
    if (r.status === 2 && out.binding_match === false && out.summary.binding_mismatch === 34) pass("comparison tool rejects expected table bound to a different receiver fixture");
    else fail(`comparison binding test failed: status=${r.status} ${r.stdout}`);
  }
}

// 14. Revision manifest pin: mismatch, missing pin, and listed-file integrity.
{
  const opts = makeBaseOpts();
  opts.revisionPin = "sha256:" + "b".repeat(64);
  scenario("evaluation revision manifest pin mismatch fails closed", opts, expectRejected("revision-pin", "REVISION_MANIFEST_PIN_MISMATCH"));
}
{
  const opts = makeBaseOpts();
  opts.revisionPin = null;
  scenario("missing evaluation revision manifest pin fails closed", opts, expectRejected("revision-pin-missing", "REVISION_MANIFEST_PIN_REQUIRED"));
}
{
  const tampered = readJson(MANIFEST);
  const firstFile = Object.keys(tampered.files)[0];
  tampered.files[firstFile] = "sha256:" + "0".repeat(64);
  const tamperedPath = path.join(tmpRoot, "tampered-manifest.json");
  writeJson(tamperedPath, tampered);
  const opts = makeBaseOpts();
  opts.revisionManifestPath = tamperedPath;
  opts.revisionPin = sha(fs.readFileSync(tamperedPath));
  scenario("tampered evaluation revision manifest file fails closed", opts, expectRejected("revision-integrity", "REVISION_MANIFEST_INTEGRITY_FAILED"));
}

// 15. Strict Ed25519 key validation: malformed base64, wrong length, DER/SPKI, small-order points.
function mutateReceiverAndBind(name, mutate) {
  const base = makeBaseOpts();
  const dir = path.join(tmpRoot, name);
  fs.mkdirSync(dir, { recursive: true });
  const receiver = readJson(base.receiverPath);
  mutate(receiver);
  const receiverPath = path.join(dir, "receiver-expectations.json");
  writeJson(receiverPath, receiver);
  const receiverPin = sha(fs.readFileSync(receiverPath));
  const ev = readJson(base.evidencePath);
  ev.receiver_fixture_sha256 = receiverPin;
  for (const c of ev.cases) c.case_binding.receiver_fixture_sha256 = receiverPin;
  const evPath = path.join(dir, "evidence-package.json");
  writeJson(evPath, ev);
  return { ...base, receiverPath, receiverPin, evidencePath: evPath, evidencePin: sha(fs.readFileSync(evPath)) };
}
const baselineKeyB64 = readJson(path.join(FIXTURE, "receiver-expectations.json")).trustedIssuers[0].public_key_raw_base64;
const baselineKeyRaw = Buffer.from(baselineKeyB64, "base64");
const invalidKeys = [
  ["der-spki-44-bytes", Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), baselineKeyRaw]).toString("base64")],
  ["non-canonical-base64", baselineKeyB64.slice(0, 42) + "B="],
  ["urlsafe-base64", baselineKeyB64.replace(/\+/g, "-").replace(/\//g, "_")],
  ["short-31-bytes", baselineKeyRaw.subarray(0, 31).toString("base64")],
  ["long-33-bytes", Buffer.concat([baselineKeyRaw, Buffer.from([0])]).toString("base64")],
  ["small-order-identity", Buffer.alloc(32, 0).toString("base64")],
  ["small-order-torsion", Buffer.from("26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05", "hex").toString("base64")],
];
for (const [label, badKey] of invalidKeys) {
  const opts = mutateReceiverAndBind(`invalid-key-${label}`, (receiver) => {
    receiver.trustedIssuers[0].public_key_raw_base64 = badKey;
  });
  scenario(`invalid Ed25519 issuer key rejected (${label})`, opts, expectRejected(`invalid-key-${label}`, "RECEIVER_INVALID"));
}

// 16. Strict Ed25519 signature validation and tampered valid key.
const invalidSigs = [
  ["bad-base64", "!!!not-base64!!!"],
  ["short-63-bytes", Buffer.alloc(63, 1).toString("base64")],
  ["long-65-bytes", Buffer.alloc(65, 1).toString("base64")],
  ["all-zero-64-bytes", Buffer.alloc(64, 0).toString("base64")],
  ["non-canonical-padding", Buffer.alloc(64, 1).toString("base64").slice(0, 86) + "B=="],
];
for (const [label, badSig] of invalidSigs) {
  const opts = mutateEvidence(`invalid-sig-${label}`, (ev) => {
    ev.cases.find((c) => c.case_id === "A01").evidence.issuer_attestation.signature = badSig;
  });
  scenario(`invalid Ed25519 signature rejected (${label})`, opts, (results) => {
    for (const r of results) {
      const a01 = caseById(r.report, "A01");
      if (r.status !== 0) throw new Error(`${r.ev.name} exit ${r.status}: ${r.stdout}`);
      if (a01.execution_status !== "EXECUTED" || a01.decision !== "HOLD" || a01.reason_code !== "ISSUER_SIGNATURE_INVALID") throw new Error(`${r.ev.name} A01 ${JSON.stringify(a01)}`);
    }
  });
}
{
  const opts = mutateReceiverAndBind("tampered-valid-key", (receiver) => {
    const raw = Buffer.from(receiver.trustedIssuers[0].public_key_raw_base64, "base64");
    raw[0] ^= 0x01;
    receiver.trustedIssuers[0].public_key_raw_base64 = raw.toString("base64");
  });
  scenario("valid raw key that does not match the signature rejects issuer attestation", opts, (results) => {
    for (const r of results) {
      if (r.status !== 0) throw new Error(`${r.ev.name} exit ${r.status}: ${r.stdout}`);
      const a01 = caseById(r.report, "A01");
      if (a01.execution_status !== "EXECUTED" || a01.decision !== "HOLD" || a01.reason_code !== "ISSUER_SIGNATURE_INVALID") throw new Error(`${r.ev.name} A01 ${JSON.stringify(a01)}`);
    }
  });
}

// 17. Duplicate replay identity across two cases in the same package.
{
  const opts = mutateEvidence("within-run-replay", (ev) => {
    const a01 = ev.cases.find((c) => c.case_id === "A01").evidence;
    const a07b = ev.cases.find((c) => c.case_id === "A07b").evidence;
    a07b.handoff_id = a01.handoff_id;
  });
  scenario("duplicate replay identity within one run is held REPLAY_CONSUMED", opts, (results) => {
    for (const r of results) {
      if (r.status !== 0) throw new Error(`${r.ev.name} exit ${r.status}: ${r.stdout}`);
      const a01 = caseById(r.report, "A01");
      const a07b = caseById(r.report, "A07b");
      if (a01.decision !== "REVIEW_ONLY" || a01.reason_code !== "ALL_CHECKS_MATCH") throw new Error(`${r.ev.name} A01 ${JSON.stringify(a01)}`);
      if (a07b.execution_status !== "EXECUTED" || a07b.decision !== "HOLD" || a07b.reason_code !== "REPLAY_CONSUMED") throw new Error(`${r.ev.name} A07b ${JSON.stringify(a07b)}`);
      const counts = r.report.cases.reduce((acc, row) => { if (row.execution_status === "EXECUTED") acc[row.decision] += 1; return acc; }, { REVIEW_ONLY: 0, HOLD: 0 });
      if (counts.REVIEW_ONLY !== 1 || counts.HOLD !== 33) throw new Error(`${r.ev.name} counts ${JSON.stringify(counts)}`);
    }
  });
}

// 18. Replay store persistence across a restart.
{
  const firstBytes = [];
  const secondBytes = [];
  let restartOK = true;
  for (const ev of evaluators) {
    const storePath = path.join(tmpRoot, `replay-store-${ev.name}.json`);
    const opts = { ...makeBaseOpts(), replayStorePath: storePath };
    const run1 = runEval(ev, opts);
    const firstSchema = run1.report ? validateSchema(REPORT_SCHEMA, run1.report) : ["report missing"];
    if (run1.status !== 0 || firstSchema.length > 0 || !fs.existsSync(storePath)) {
      fail(`replay restart (${ev.name}) first run failed: exit=${run1.status} schema=${firstSchema.slice(0, 2).join("; ")} ${run1.stdout}${run1.stderr}`);
      restartOK = false;
      break;
    }
    const store = readJson(storePath);
    if (!Array.isArray(store.consumed_replay_digests) || store.consumed_replay_digests.length !== 2) {
      fail(`replay restart (${ev.name}) store expected 2 consumed digests, got ${JSON.stringify(store).slice(0, 200)}`);
      restartOK = false;
      break;
    }
    const run2 = runEval(ev, opts);
    const secondSchema = run2.report ? validateSchema(REPORT_SCHEMA, run2.report) : ["report missing"];
    if (run2.status !== 0 || secondSchema.length > 0) {
      fail(`replay restart (${ev.name}) second run failed: exit=${run2.status} schema=${secondSchema.slice(0, 2).join("; ")} ${run2.stdout}${run2.stderr}`);
      restartOK = false;
      break;
    }
    const a01 = caseById(run2.report, "A01");
    const a07b = caseById(run2.report, "A07b");
    const counts = run2.report.cases.reduce((acc, row) => { if (row.execution_status === "EXECUTED") acc[row.decision] += 1; return acc; }, { REVIEW_ONLY: 0, HOLD: 0 });
    if (counts.REVIEW_ONLY !== 0 || counts.HOLD !== 34 || a01.decision !== "HOLD" || a01.reason_code !== "REPLAY_CONSUMED" || a07b.decision !== "HOLD" || a07b.reason_code !== "REPLAY_CONSUMED") {
      fail(`replay restart (${ev.name}) second run did not consume replay: A01=${JSON.stringify(a01)} A07b=${JSON.stringify(a07b)} counts=${JSON.stringify(counts)}`);
      restartOK = false;
      break;
    }
    firstBytes.push(run1.reportBytes);
    secondBytes.push(run2.reportBytes);
  }
  if (restartOK && firstBytes.every((b) => b.equals(firstBytes[0])) && secondBytes.every((b) => b.equals(secondBytes[0]))) {
    pass(`replay store restart: ${evaluators.map((e) => e.name).join("+")} commit 2 digests, second run 34 HOLD / REPLAY_CONSUMED, parity`);
  } else if (restartOK) {
    fail("replay store restart: first or second run reports are not byte-identical across evaluators");
  }
}

// 19. Actual schema validation: positive fixtures, positive reports, negative constraints.
{
  const receiver = readJson(path.join(FIXTURE, "receiver-expectations.json"));
  const evidence = readJson(path.join(FIXTURE, "evidence-package.json"));
  const expected = readJson(path.join(FIXTURE, "expected-outcomes.synthetic.json"));
  const mapping = readJson(MAPPING);
  const positives = [
    ["receiver", EXTERNAL_SCHEMA.artifacts.receiver_expectations.json_schema, receiver],
    ["evidence", EXTERNAL_SCHEMA.artifacts.evidence_package.json_schema, evidence],
    ["expected outcomes", EXTERNAL_SCHEMA.artifacts.expected_outcomes.json_schema, expected],
    ["case mapping", EXTERNAL_SCHEMA.artifacts.case_mapping.json_schema, mapping],
  ];
  let schemaOK = true;
  for (const [label, schema, value] of positives) {
    const errs = validateSchema(schema, value);
    if (errs.length > 0) { fail(`schema validation: synthetic ${label} violates external schema: ${errs.slice(0, 3).join("; ")}`); schemaOK = false; }
  }
  const reportExample = readJson(path.join(HERE, "report-example-v1.json"));
  const reportErrs = validateSchema(REPORT_SCHEMA, reportExample);
  if (reportErrs.length > 0) { fail(`schema validation: report-example-v1.json violates report schema: ${reportErrs.slice(0, 3).join("; ")}`); schemaOK = false; }
  const badReceiver = JSON.parse(JSON.stringify(receiver));
  badReceiver.trustedIssuers[0].public_key_raw_base64 = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), baselineKeyRaw]).toString("base64");
  if (validateSchema(EXTERNAL_SCHEMA.artifacts.receiver_expectations.json_schema, badReceiver).length === 0) { fail("schema validation: DER/SPKI key was not rejected by external schema"); schemaOK = false; }
  const badReport = JSON.parse(JSON.stringify(reportExample));
  delete badReport.revision_manifest_pin;
  if (validateSchema(REPORT_SCHEMA, badReport).length === 0) { fail("schema validation: report missing revision_manifest_pin was not rejected"); schemaOK = false; }
  const extraReport = JSON.parse(JSON.stringify(reportExample));
  extraReport.expected_outcomes = [];
  if (validateSchema(REPORT_SCHEMA, extraReport).length === 0) { fail("schema validation: report with unexpected expected_outcomes property was not rejected"); schemaOK = false; }

  // A valid rejected report shape must pass; each weakening of it must fail.
  const rejectedReport = JSON.parse(JSON.stringify(reportExample));
  rejectedReport.input_status = "REJECTED";
  rejectedReport.input_error = "INPUT_REJECTED";
  rejectedReport.inputs = { baseline_manifest_sha256: null, revision_manifest_sha256: null, receiver_sha256: null, evidence_sha256: null, case_mapping_sha256: null };
  rejectedReport.conformance.vectors = [];
  rejectedReport.cases = rejectedReport.cases.map((c) => ({ case_id: c.case_id, evidence_case_id: null, execution_status: "NOT_EVALUATED", decision: null, reason_code: "INPUT_REJECTED", evidence_digest: null }));
  const rejectedErrs = validateSchema(REPORT_SCHEMA, rejectedReport);
  if (rejectedErrs.length > 0) { fail(`schema validation: valid rejected report shape was rejected: ${rejectedErrs.slice(0, 3).join("; ")}`); schemaOK = false; }

  const rejectedMutation = (label, mutate) => {
    const r = JSON.parse(JSON.stringify(reportExample));
    mutate(r);
    if (validateSchema(REPORT_SCHEMA, r).length === 0) { fail(`schema validation: ${label} was not rejected`); schemaOK = false; }
  };
  rejectedMutation("report with 33 cases", (r) => { r.cases.pop(); });
  rejectedMutation("report with duplicate case_id and one missing case", (r) => { r.cases[33] = JSON.parse(JSON.stringify(r.cases[0])); });
  rejectedMutation("report with unknown case_id", (r) => { r.cases[33].case_id = "ZZZ"; });
  rejectedMutation("ACCEPTED report with non-null input_error", (r) => { r.input_error = "SOMETHING"; });
  rejectedMutation("ACCEPTED report with null input digest", (r) => { r.inputs.evidence_sha256 = null; });
  rejectedMutation("ACCEPTED report with empty conformance vectors", (r) => { r.conformance.vectors = []; });
  rejectedMutation("EXECUTED row with null reason_code", (r) => { r.cases[0].reason_code = null; });
  rejectedMutation("EXECUTED row with null evidence_case_id", (r) => { r.cases[0].evidence_case_id = null; });
  rejectedMutation("EXECUTED row with null evidence_digest", (r) => { r.cases[0].evidence_digest = null; });
  const rejectedShapeMutation = (label, mutate) => {
    const r = JSON.parse(JSON.stringify(rejectedReport));
    mutate(r);
    if (validateSchema(REPORT_SCHEMA, r).length === 0) { fail(`schema validation: ${label} was not rejected`); schemaOK = false; }
  };
  rejectedShapeMutation("REJECTED report with null input_error", (r) => { r.input_error = null; });
  rejectedShapeMutation("REJECTED report with an EXECUTED row", (r) => { r.cases[0] = JSON.parse(JSON.stringify(reportExample.cases[0])); });
  rejectedShapeMutation("REJECTED report with a non-INPUT_REJECTED reason", (r) => { r.cases[0].reason_code = "MISSING_EVIDENCE"; });
  rejectedShapeMutation("REJECTED report with non-empty conformance vectors", (r) => { r.conformance.vectors = JSON.parse(JSON.stringify(reportExample.conformance.vectors)); });

  // The validator itself must fail closed on unknown or malformed schema keywords.
  if (validateSchema({ type: "object", $ref: "#/defs/x" }, {}).length === 0) { fail("schema validation: unsupported $ref keyword was silently ignored"); schemaOK = false; }
  if (validateSchema({ type: "object", notAJsonSchemaKeyword: true }, {}).length === 0) { fail("schema validation: unknown schema keyword was silently ignored"); schemaOK = false; }
  if (validateSchema({ type: "not-a-json-type" }, "x").length === 0) { fail("schema validation: invalid type name was accepted"); schemaOK = false; }
  if (validateSchema({ type: "array", contains: { const: 1 }, minContains: 2 }, [1, 2]).length === 0) { fail("schema validation: minContains was not enforced"); schemaOK = false; }
  if (schemaOK) pass("schema validation: positive receiver/evidence/expected/mapping/report pass; negative key/report/keyword constraints rejected");
}

fs.rmSync(tmpRoot, { recursive: true, force: true });
console.log("");
console.log(`EVAL-V1-REGRESSION: ${failed === 0 ? "OK" : "FAIL"} (${failed} failure(s))`);
console.log("Boundary: synthetic fixtures only; evaluator never reads baseline bundle/receiver or expected outcomes; NOT_EVALUATED is never a pass.");
process.exit(failed === 0 ? 0 : 1);
