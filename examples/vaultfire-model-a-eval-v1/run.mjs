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

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASELINE = path.join(HERE, "..", "vaultfire-model-a");
const FIXTURE = path.join(HERE, "synthetic-fixture");
const MAPPING = path.join(HERE, "case-mapping-v1.json");
const sha = (buf) => "sha256:" + createHash("sha256").update(buf).digest("hex");
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const writeJson = (p, value) => fs.writeFileSync(p, JSON.stringify(value, null, 2) + "\n");
const copyDir = (src, dst) => fs.cpSync(src, dst, { recursive: true });

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cg-vf-eval-"));
let failed = 0;
const pass = (msg) => console.log(`OK   ${msg}`);
const fail = (msg) => { failed += 1; console.log(`FAIL ${msg}`); };

const GO = process.env.GO || "go";
const hasGo = spawnSync(GO, ["version"], { encoding: "utf8" }).status === 0;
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
else console.log("SKIP go evaluator in this environment (Go not installed); report parity is checked for available evaluators");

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

fs.rmSync(tmpRoot, { recursive: true, force: true });
console.log("");
console.log(`EVAL-V1-REGRESSION: ${failed === 0 ? "OK" : "FAIL"} (${failed} failure(s))`);
console.log("Boundary: synthetic fixtures only; evaluator never reads baseline bundle/receiver or expected outcomes; NOT_EVALUATED is never a pass.");
process.exit(failed === 0 ? 0 : 1);
