#!/usr/bin/env node
/**
 * Runnable boundary check for the proposed three-way comparison workspace.
 *
 * It checks two things on CoreGuard's own committed output:
 *   1. Gap names and probe verdicts are separate namespaces in the baseline
 *      report (no gap code is a probe name; the fields remain separate).
 *   2. The proposed matrix does not credit an offline artifact for a hosted
 *      gate or independent clock, and the gate row names both hosted gates.
 *
 * It does not run Prokura or Correctover code, does not consume their
 * fixtures, and does not claim their endorsement. Prokura's credited fixture
 * rows are checked on names, commands, licence and tree digests only.
 *
 * Usage: node examples/three-way-boundary/run.mjs [--json]
 * Exit: 0 OK, 1 boundary violation, 2 usage/read error.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifySettlementSplit } from "../../packages/agent-commerce/settlement-split.mjs";
import { CREDIT_PATH, checkCreditSpec } from "./prokura-fixtures.mjs";
import {
  CREDIT_PATH as CORRECTOVER_CREDIT_PATH,
  checkCreditSpec as checkCorrectoverCreditSpec,
} from "./correctover-vectors.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..", "..");
export const MATRIX_PATH = path.join(REPO, "spec", "three-way-boundary-matrix-v0.1.json");
export const BASELINE_PATH = path.join(REPO, "examples", "var1-offline-assurance", "baseline.json");
export const MATRIX_SPEC = "CG-THREE-WAY-BOUNDARY-MATRIX/1";

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

/** Check one profile record for separate gap and probe namespaces. */
export function checkRecordNamespaces(record, label) {
  const issues = [];
  if (!record || typeof record !== "object") return [label + ": RECORD_MISSING"];
  const probes = record.probes;
  const gaps = record.not_established_offline;
  if (!Array.isArray(probes) || probes.length === 0) issues.push(label + ": PROBES_MISSING");
  if (!Array.isArray(gaps) || gaps.length === 0) issues.push(label + ": GAPS_MISSING");
  if (!Array.isArray(probes) || !Array.isArray(gaps)) return issues;
  const probeNames = probes.map((p) => p?.name);
  const gapCodes = gaps.map((g) => g?.code);
  if (probeNames.some((n) => typeof n !== "string" || n.length === 0)) issues.push(label + ": PROBE_NAME_INVALID");
  if (gapCodes.some((c) => typeof c !== "string" || c.length === 0)) issues.push(label + ": GAP_CODE_INVALID");
  if (new Set(probeNames).size !== probeNames.length) issues.push(label + ": DUPLICATE_PROBE_NAME");
  if (new Set(gapCodes).size !== gapCodes.length) issues.push(label + ": DUPLICATE_GAP_CODE");
  for (const p of probes) {
    if (Object.hasOwn(p, "code") || Object.hasOwn(p, "needs")) issues.push(label + ": PROBE_HAS_GAP_FIELD:" + p.name);
  }
  for (const g of gaps) {
    if (Object.hasOwn(g, "ok") || Object.hasOwn(g, "expected") || Object.hasOwn(g, "actual")) issues.push(label + ": GAP_HAS_PROBE_FIELD:" + g.code);
  }
  const overlap = gapCodes.filter((c) => probeNames.includes(c));
  if (overlap.length > 0) issues.push(label + ": GAP_NAMES_COLLAPSE_INTO_PROBES:" + overlap.join(","));
  return issues;
}

/** Check the full baseline report. */
export function checkBoundaryReport(report) {
  const issues = [];
  if (!report || typeof report !== "object") return ["REPORT_MISSING"];
  const records = report.records;
  if (!records || typeof records !== "object") return ["REPORT_RECORDS_MISSING"];
  for (const [name, record] of Object.entries(records)) {
    issues.push(...checkRecordNamespaces(record, name));
    const probeNames = (record.probes ?? []).map((p) => p?.name);
    const gapCodes = (record.not_established_offline ?? []).map((g) => g?.code);
    for (const key of ["established_offline", "not_established_offline", "probes"]) {
      if (!Object.hasOwn(record, key)) issues.push(name + ": FIELD_MISSING_" + key.toUpperCase());
    }
    if (gapCodes.length > 0 && probeNames.length > 0 && JSON.stringify(probeNames) === JSON.stringify(gapCodes)) {
      issues.push(name + ": PROBES_REPLACE_GAPS");
    }
  }
  return issues;
}

/** Check the proposed matrix's scope symmetry and non-overclaiming rows. */
export function checkMatrix(matrix) {
  const issues = [];
  if (!matrix || typeof matrix !== "object") return ["MATRIX_MISSING"];
  if (matrix.spec !== MATRIX_SPEC) issues.push("MATRIX_SPEC");
  if (typeof matrix.gap_namespace_rule !== "string" || !/never collapse into probe verdicts/i.test(matrix.gap_namespace_rule)) {
    issues.push("GAP_NAMESPACE_RULE_MISSING");
  }
  const layers = Array.isArray(matrix.layers) ? matrix.layers : [];
  for (const id of ["offline_signature_integrity", "gate_decision", "clock_anchoring"]) {
    if (!layers.some((l) => l.id === id)) issues.push("LAYER_MISSING:" + id);
  }
  const offline = layers.find((l) => l.id === "offline_signature_integrity");
  if (offline && offline.offline_artifact !== true) issues.push("OFFLINE_LAYER_NOT_MARKED_OFFLINE");
  if (offline) {
    const offlineParticipants = Array.isArray(offline.participants) ? offline.participants : [];
    const prokuraOffline = offlineParticipants.find((p) => p.stack === "Prokura");
    if (!prokuraOffline) {
      issues.push("OFFLINE_PARTICIPANT_MISSING:Prokura prokura-verify");
    } else {
      if (typeof prokuraOffline.artifact !== "string" || !/prokura-verify/i.test(prokuraOffline.artifact)) {
        issues.push("PROKURA_OFFLINE_ARTIFACT_MISSING");
      }
      if (typeof prokuraOffline.artifact !== "string" || !/Apache-2\.0/.test(prokuraOffline.artifact)) {
        issues.push("PROKURA_OFFLINE_LICENSE_MISSING");
      }
      if (!Array.isArray(prokuraOffline.does_not_cover) || !prokuraOffline.does_not_cover.some((s) => /hosted Prokura gate/i.test(s))) {
        issues.push("PROKURA_HOSTED_GATE_NOT_SEPARATED");
      }
      if (prokuraOffline.fixture_credit !== "spec/prokura-verify-fixture-credit-v0.1.json") {
        issues.push("PROKURA_FIXTURE_CREDIT_MISSING");
      }
      if (prokuraOffline.fixture_repo !== "prokura-network/prokura-verify") {
        issues.push("PROKURA_FIXTURE_REPO_MISSING");
      }
      if (prokuraOffline.fixture_rows !== 8) {
        issues.push("PROKURA_FIXTURE_ROWS_MISSING");
      }
      for (const key of ["typescript", "python"]) {
        const expected = key === "typescript" ? "verifier/typescript" : "verifier/python";
        const command = prokuraOffline.fixture_commands?.[key];
        if (typeof command !== "string" || !command.includes(expected)) {
          issues.push("PROKURA_FIXTURE_COMMAND_MISSING:" + key);
        }
      }
    }
    const correctoverOffline = offlineParticipants.find((p) => p.stack === "Correctover");
    if (!correctoverOffline) {
      issues.push("OFFLINE_PARTICIPANT_MISSING:Correctover verifier-divergence corpus");
    } else {
      if (correctoverOffline.fixture_credit !== "spec/correctover-vector-credit-v0.1.json") {
        issues.push("CORRECTOVER_FIXTURE_CREDIT_MISSING");
      }
      if (correctoverOffline.fixture_repo !== "DSHCorrectover/ccs-conformance-vectors") {
        issues.push("CORRECTOVER_FIXTURE_REPO_MISSING");
      }
      if (correctoverOffline.fixture_rows !== 13) {
        issues.push("CORRECTOVER_FIXTURE_ROWS_MISSING");
      }
      if (correctoverOffline.fixture_files !== 633) {
        issues.push("CORRECTOVER_FIXTURE_FILES_MISSING");
      }
      if (correctoverOffline.evidence_kind !== "verifier_divergence_evidence") {
        issues.push("CORRECTOVER_EVIDENCE_KIND_MISSING");
      }
      if (correctoverOffline.native_var1_fixture !== false) {
        issues.push("CORRECTOVER_CLAIMS_NATIVE_VAR1");
      }
      if (correctoverOffline.feeds !== "three_way_boundary_tests") {
        issues.push("CORRECTOVER_FEEDS_MISSING");
      }
      if (typeof correctoverOffline.source !== "string" || !correctoverOffline.source.includes("8093579243")) {
        issues.push("CORRECTOVER_CREDIT_SOURCE_MISSING");
      }
      if (!Array.isArray(correctoverOffline.does_not_cover) || !correctoverOffline.does_not_cover.some((s) => /native VAR\/1/i.test(s))) {
        issues.push("CORRECTOVER_NATIVE_VAR1_NOT_SEPARATED");
      }
    }
    if (!offlineParticipants.some((p) => p.stack === "CoreGuard")) {
      issues.push("OFFLINE_PARTICIPANT_MISSING:CoreGuard VAR/1 verifier");
    }
  }
  for (const layer of layers) {
    const participants = Array.isArray(layer.participants) ? layer.participants : [];
    if (participants.length === 0) issues.push("LAYER_HAS_NO_PARTICIPANTS:" + layer.id);
    for (const p of participants) {
      if (!p.stack) issues.push("PARTICIPANT_STACK_MISSING:" + layer.id);
      if (layer.id !== "offline_signature_integrity" && layer.offline_artifact === false) {
        if (p.covered_by_offline_verifiers === true) issues.push("ILLEGAL_OFFLINE_CREDIT:" + layer.id + ":" + p.stack);
      }
      if (layer.id === "gate_decision" && p.covered_by_offline_verifiers !== false) {
        issues.push("GATE_CREDIT_NOT_FALSE:" + p.stack);
      }
    }
  }
  const gate = layers.find((l) => l.id === "gate_decision");
  if (gate) {
    const names = (gate.participants ?? []).map((p) => p.stack);
    for (const required of ["CoreGuard hosted gate", "Prokura hosted gate"]) {
      if (!names.includes(required)) issues.push("GATE_ROW_MISSING:" + required);
    }
  }
  return issues;
}

const sameCodeSet = (actual, expected) =>
  Array.isArray(actual) &&
  Array.isArray(expected) &&
  actual.length === expected.length &&
  [...actual].sort().join(",") === [...expected].sort().join(",");

function splitSignal(result) {
  if (result.verdict === "VERIFIED") return "SPLIT_VERIFIED";
  if (result.verdict === "INCOMPLETE" && (result.codes ?? []).includes("OBLIGATION_OUTSTANDING")) {
    return "OBLIGATION_OUTSTANDING";
  }
  return (result.codes ?? [])[0] ?? null;
}

function checkSplitEvaluation(row, evaluation, label) {
  const issues = [];
  const result = verifySettlementSplit(
    { approved: row.approved, execution: row.execution },
    { now: evaluation.now, clockSource: "caller-supplied" },
  );
  const expected = evaluation.expected ?? {};
  if (result.evaluationInstant !== evaluation.now) {
    issues.push(`${label}: EVALUATION_INSTANT ${result.evaluationInstant} != ${evaluation.now}`);
  }
  if (result.clockSource !== "caller-supplied") {
    issues.push(`${label}: CLOCK_SOURCE ${result.clockSource} != caller-supplied`);
  }
  if (result.verdict !== expected.verdict) issues.push(`${label}: VERDICT ${result.verdict} != ${expected.verdict}`);
  if (result.ok !== expected.ok) issues.push(`${label}: OK ${result.ok} != ${expected.ok}`);
  const signal = splitSignal(result);
  if (signal !== expected.namedSignal) issues.push(`${label}: SIGNAL ${signal} != ${expected.namedSignal}`);
  if (!sameCodeSet(result.codes, expected.codes)) {
    issues.push(`${label}: CODES ${JSON.stringify(result.codes)} != ${JSON.stringify(expected.codes)}`);
  }
  if (expected.obligationAgeSeconds !== undefined && result.obligationAgeSeconds !== expected.obligationAgeSeconds) {
    issues.push(`${label}: AGE ${result.obligationAgeSeconds} != ${expected.obligationAgeSeconds}`);
  }
  if (expected.overdue !== undefined && result.overdue !== expected.overdue) {
    issues.push(`${label}: OVERDUE ${result.overdue} != ${expected.overdue}`);
  }
  if (result.verdict === "INCOMPLETE" && !Number.isInteger(result.obligationAgeSeconds)) {
    issues.push(`${label}: INCOMPLETE_AGE_MISSING`);
  }
  return { issues, result };
}

/** Run the committed R1/R2 split rows and compare every printed field. */
export function evaluateSettlementSplitRows(rows) {
  const issues = [];
  const results = [];
  if (!Array.isArray(rows) || rows.length === 0) {
    return { issues: ["SPLIT_ROWS_MISSING"], results };
  }
  for (const row of rows) {
    if (!row || typeof row !== "object" || typeof row.id !== "string") {
      issues.push("SPLIT_ROW_ID_MISSING");
      continue;
    }
    const evaluations =
      Array.isArray(row.evaluations) && row.evaluations.length > 0
        ? row.evaluations
        : [{ now: row.now, expected: row.expected }];
    const rowSummary = { id: row.id, title: row.title ?? null, evaluations: [] };
    for (const [index, evaluation] of evaluations.entries()) {
      const label = `${row.id}[${index}]`;
      if (!evaluation || typeof evaluation !== "object" || typeof evaluation.now !== "string") {
        issues.push(`${label}: EVALUATION_MALFORMED`);
        continue;
      }
      const { issues: evalIssues, result } = checkSplitEvaluation(row, evaluation, label);
      issues.push(...evalIssues);
      rowSummary.evaluations.push({
        now: evaluation.now,
        evaluationInstant: result.evaluationInstant,
        clockSource: result.clockSource,
        verdict: result.verdict,
        namedSignal: splitSignal(result),
        codes: result.codes,
        obligationAgeSeconds: result.obligationAgeSeconds ?? null,
        overdue: result.overdue ?? null,
      });
    }
    if (evaluations.some((e) => e?.expected?.verdict === "INCOMPLETE")) {
      const ages = rowSummary.evaluations.map((e) => e.obligationAgeSeconds).filter((v) => Number.isInteger(v));
      if (ages.length < 2 || new Set(ages).size < 2) {
        issues.push(`${row.id}: INCOMPLETE_AGE_NOT_DISTINCT`);
      }
    }
    results.push(rowSummary);
  }
  return { issues, results };
}

export function checkSettlementSplitRows(rows) {
  return evaluateSettlementSplitRows(rows).issues;
}

function main(argv) {
  if (argv.length > 1 || (argv.length === 1 && argv[0] !== "--json")) {
    process.stderr.write("usage: three-way-boundary/run.mjs [--json]\n");
    return 2;
  }
  let report;
  let matrix;
  let credit;
  let correctoverCredit;
  try {
    report = readJson(BASELINE_PATH);
    matrix = readJson(MATRIX_PATH);
    credit = readJson(CREDIT_PATH);
    correctoverCredit = readJson(CORRECTOVER_CREDIT_PATH);
  } catch (error) {
    process.stderr.write("cannot read input: " + error.message + "\n");
    return 2;
  }
  const reportIssues = checkBoundaryReport(report);
  const matrixIssues = checkMatrix(matrix);
  const creditIssues = checkCreditSpec(credit, matrix);
  const correctoverIssues = checkCorrectoverCreditSpec(correctoverCredit, matrix);
  const split = evaluateSettlementSplitRows(matrix.settlement_split_rows?.rows ?? []);
  const issues = [...reportIssues, ...matrixIssues, ...creditIssues, ...correctoverIssues, ...split.issues];
  const result = {
    ok: issues.length === 0,
    issues,
    spec: MATRIX_SPEC,
    gap_namespace_rule: matrix.gap_namespace_rule ?? null,
    profiles: Object.fromEntries(
      Object.entries(report.records ?? {}).map(([name, record]) => [
        name,
        {
          probes: (record.probes ?? []).length,
          established_offline: (record.established_offline ?? []).length,
          named_gaps: (record.not_established_offline ?? []).length,
          gap_names_disjoint_from_probes:
            (record.not_established_offline ?? []).every((g) => !(record.probes ?? []).some((p) => p.name === g.code)),
        },
      ]),
    ),
    matrix: (matrix.layers ?? []).map((l) => ({
      id: l.id,
      name: l.name,
      offline_artifact: l.offline_artifact,
      stacks: (l.participants ?? []).map((p) => p.stack),
    })),
    prokura_fixture_credit: {
      spec: credit.spec,
      repo: credit.upstream?.repo ?? null,
      commit: credit.upstream?.commit ?? null,
      license: credit.upstream?.license ?? null,
      layer: credit.layer ?? null,
      rows: (credit.rows ?? []).length,
      files: (credit.rows ?? []).reduce((sum, r) => sum + (r.files ?? 0), 0),
      commands: credit.commands ?? null,
    },
    correctover_fixture_credit: {
      spec: correctoverCredit.spec,
      repo: correctoverCredit.upstream?.repo ?? null,
      commit: correctoverCredit.upstream?.commit ?? null,
      license: correctoverCredit.upstream?.license ?? null,
      layer: correctoverCredit.layer ?? null,
      evidence_kind: correctoverCredit.evidence_kind ?? null,
      native_var1_fixture: correctoverCredit.native_var1_fixture ?? null,
      feeds: correctoverCredit.feeds ?? null,
      rows: (correctoverCredit.rows ?? []).length,
      files: (correctoverCredit.rows ?? []).reduce((sum, r) => sum + (r.files ?? 0), 0),
      divergence_annotations: (correctoverCredit.divergence_annotations ?? []).length,
    },
    settlement_split_rows: {
      spec: matrix.settlement_split_rows?.spec ?? null,
      rows: split.results,
    },
    boundary:
      "Checks CoreGuard's own output and the proposed matrix only. Prokura and Correctover artifacts are not executed or consumed here; their scope statements are attributed to their public comments, not endorsed or relicensed.",
  };
  if (argv[0] === "--json") process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  else {
    process.stdout.write(
      "THREE-WAY-BOUNDARY: " + (result.ok ? "PASS" : "FAIL") + "\n" +
        "  gap namespace rule: " + result.gap_namespace_rule + "\n" +
        (result.ok ? "" : "  issues: " + issues.join("; ") + "\n") +
        "  profiles: " + Object.entries(result.profiles).map(([k, v]) => k + "(" + v.probes + " probes, " + v.named_gaps + " gaps)").join(", ") + "\n" +
        "  layers: " + result.matrix.map((l) => l.id + " [" + l.stacks.join(" | ") + "]").join("; ") + "\n" +
        "  prokura fixture credit: " + result.prokura_fixture_credit.rows + " rows, " + result.prokura_fixture_credit.files +
        " files (" + result.prokura_fixture_credit.repo + "@" + String(result.prokura_fixture_credit.commit).slice(0, 8) +
        ", " + result.prokura_fixture_credit.license + ", " + result.prokura_fixture_credit.layer + ")\n" +
        "  correctover fixture credit: " + result.correctover_fixture_credit.rows + " rows, " + result.correctover_fixture_credit.files +
        " files (" + result.correctover_fixture_credit.repo + "@" + String(result.correctover_fixture_credit.commit).slice(0, 8) +
        ", " + result.correctover_fixture_credit.license + ", " + result.correctover_fixture_credit.evidence_kind +
        ", native_var1_fixture=" + result.correctover_fixture_credit.native_var1_fixture + ")\n" +
        "  split rows: " + result.settlement_split_rows.rows.map((r) => r.id + "(" + r.evaluations.map((e) => e.verdict + "/" + e.namedSignal + "@" + e.obligationAgeSeconds + "s").join(",") + ")").join("; ") + "\n",
    );
  }
  return result.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
