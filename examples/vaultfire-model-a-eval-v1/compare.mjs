// Compare an actual evaluation report against Vaultfire's separately held
// expected-outcome table. The evaluator never reads the expected table; this
// comparison tool runs beside it and preserves every MISMATCH and NOT_EVALUATED
// row. Exit 0 only when all mapped cases are MATCH. Synthetic/local reference.
import fs from "node:fs";

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(value).sort().map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}

export function compareReports({ report, expected, reportPath = null, expectedPath = null }) {
  const problems = [];
  if (!report || report.schema !== "coreguard.vf-model-a.evaluation-report/1") problems.push("REPORT_SCHEMA_INVALID");
  if (!expected || expected.schema !== "coreguard.vf-model-a.expected-outcomes/1") problems.push("EXPECTED_SCHEMA_INVALID");
  const reportReceiver = report?.inputs?.receiver_sha256 ?? null;
  const expectedReceiver = expected?.receiver_fixture_sha256 ?? null;
  const bindingMatch = Boolean(reportReceiver && expectedReceiver && reportReceiver === expectedReceiver);
  if (problems.length > 0 || !Array.isArray(report?.cases) || !Array.isArray(expected?.cases)) {
    return {
      exitCode: 2,
      comparison: {
        schema: "coreguard.vf-model-a.comparison-report/1",
        synthetic: true,
        report_schema_valid: problems.filter((p) => p.startsWith("REPORT")).length === 0,
        expected_schema_valid: problems.filter((p) => p.startsWith("EXPECTED")).length === 0,
        binding_match: bindingMatch,
        error: problems[0] || "CASES_INVALID",
        summary: { match: 0, mismatch: 0, not_evaluated: 0, missing_expected: 0, missing_actual: 0, total: 0, binding_mismatch: 0 },
        cases: [],
      },
    };
  }
  const expectedById = new Map();
  for (const e of expected.cases) expectedById.set(e.case_id, e);
  const reportById = new Map();
  for (const r of report.cases) reportById.set(r.case_id, r);
  const validExpected = expected.cases.every((e) => typeof e?.case_id === "string" && (e.expected_decision === "REVIEW_ONLY" || e.expected_decision === "HOLD") && typeof e.expected_reason === "string" && e.expected_reason.length > 0);
  if (!validExpected) {
    return {
      exitCode: 2,
      comparison: {
        schema: "coreguard.vf-model-a.comparison-report/1",
        synthetic: true,
        report_schema_valid: true,
        expected_schema_valid: false,
        binding_match: bindingMatch,
        error: "EXPECTED_CASE_INVALID",
        summary: { match: 0, mismatch: 0, not_evaluated: 0, missing_expected: 0, missing_actual: 0, total: 0, binding_mismatch: 0 },
        cases: [],
      },
    };
  }
  const ids = [...new Set([...report.cases.map((r) => r.case_id), ...expected.cases.map((e) => e.case_id)])].sort();
  const rows = [];
  const summary = { match: 0, mismatch: 0, not_evaluated: 0, missing_expected: 0, missing_actual: 0, total: ids.length, binding_mismatch: bindingMatch ? 0 : ids.length };
  for (const id of ids) {
    const r = reportById.get(id);
    const e = expectedById.get(id);
    let status;
    if (!bindingMatch) status = "BINDING_MISMATCH";
    else if (!r) status = "MISSING_ACTUAL";
    else if (r.execution_status === "NOT_EVALUATED") status = "NOT_EVALUATED";
    else if (!e) status = "MISSING_EXPECTED";
    else if (r.decision === e.expected_decision && r.reason_code === e.expected_reason) status = "MATCH";
    else status = "MISMATCH";
    const key = status.toLowerCase();
    if (key !== "binding_mismatch" && key in summary) summary[key] += 1;
    rows.push({
      case_id: id,
      status,
      execution_status: r ? r.execution_status : null,
      actual_decision: r ? r.decision : null,
      actual_reason: r ? r.reason_code : null,
      expected_decision: e ? e.expected_decision : null,
      expected_reason: e ? e.expected_reason : null,
    });
  }
  const allMatch = bindingMatch && rows.length > 0 && summary.match === rows.length && summary.mismatch === 0 && summary.not_evaluated === 0 && summary.missing_expected === 0 && summary.missing_actual === 0;
  const comparison = {
    schema: "coreguard.vf-model-a.comparison-report/1",
    synthetic: true,
    report_schema_valid: true,
    expected_schema_valid: true,
    binding_match: bindingMatch,
    receiver_fixture_sha256: reportReceiver,
    expected_receiver_fixture_sha256: expectedReceiver,
    summary,
    cases: rows,
  };
  return { exitCode: allMatch ? 0 : bindingMatch ? 1 : 2, comparison };
}

function parseArgs(argv) {
  const out = { reportPath: null, expectedPath: null, outPath: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--report") out.reportPath = argv[++i] ?? null;
    else if (a === "--expected-outcomes") out.expectedPath = argv[++i] ?? null;
    else if (a === "--out") out.outPath = argv[++i] ?? null;
    else throw new Error(`unknown argument ${a}`);
  }
  if (!out.reportPath || !out.expectedPath) throw new Error("--report and --expected-outcomes are required");
  return out;
}

function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); }
  catch (error) { console.log(`COMPARISON: ERROR (${error.message})`); process.exitCode = 2; return; }
  let report, expected;
  try { report = JSON.parse(fs.readFileSync(args.reportPath, "utf8")); expected = JSON.parse(fs.readFileSync(args.expectedPath, "utf8")); }
  catch (error) { console.log(`COMPARISON: ERROR (UNREADABLE: ${error.message})`); process.exitCode = 2; return; }
  const { exitCode, comparison } = compareReports({ report, expected });
  if (args.outPath) fs.writeFileSync(args.outPath, canonicalJson(comparison) + "\n");
  const s = comparison.summary;
  console.log(`COMPARISON: ${exitCode === 0 ? "ALL_MATCH" : "NOT_ALL_MATCH"} (match=${s.match} mismatch=${s.mismatch} not_evaluated=${s.not_evaluated} missing_expected=${s.missing_expected} missing_actual=${s.missing_actual} binding_mismatch=${s.binding_mismatch} total=${s.total})`);
  process.exitCode = exitCode;
}

main();
