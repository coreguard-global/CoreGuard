import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  checkBoundaryReport,
  checkMatrix,
  checkRecordNamespaces,
  checkSettlementSplitRows,
  evaluateSettlementSplitRows,
  MATRIX_PATH,
  MATRIX_SPEC,
} from "../../examples/three-way-boundary/run.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..", "..");
const CLI = path.join(REPO, "examples", "three-way-boundary", "run.mjs");
const BASELINE = path.join(REPO, "examples", "var1-offline-assurance", "baseline.json");
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const run = (args) => spawnSync(process.execPath, args, { cwd: REPO, encoding: "utf8" });

test("three-way boundary: baseline keeps gap names disjoint from probe verdicts", () => {
  const report = readJson(BASELINE);
  const issues = checkBoundaryReport(report);
  assert.deepEqual(issues, []);
  for (const [name, record] of Object.entries(report.records)) {
    const probeNames = new Set(record.probes.map((p) => p.name));
    for (const gap of record.not_established_offline) {
      assert.equal(probeNames.has(gap.code), false, name + " gap " + gap.code + " must not be a probe name");
      assert.equal(Object.hasOwn(gap, "ok"), false, name + " gap must not carry probe verdict field");
      assert.equal(Object.hasOwn(gap, "expected"), false);
    }
  }
  const cli = run([CLI, "--json"]);
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  const parsed = JSON.parse(cli.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.spec, MATRIX_SPEC);
  assert.match(parsed.gap_namespace_rule, /separate namespaces/);
  assert.equal(parsed.profiles.var1.gap_names_disjoint_from_probes, true);
  assert.equal(parsed.profiles.nachweis_v1.gap_names_disjoint_from_probes, true);
  assert.match(parsed.boundary, /not executed or consumed/);
});

test("three-way boundary: collapsed namespaces and matrix overclaims fail by name", () => {
  const report = readJson(BASELINE);
  const mutated = structuredClone(report);
  mutated.records.var1.not_established_offline[0].code = mutated.records.var1.probes[0].name;
  const reportIssues = checkBoundaryReport(mutated);
  assert.ok(reportIssues.some((i) => /GAP_NAMES_COLLAPSE_INTO_PROBES/.test(i)), reportIssues.join(","));

  const badField = structuredClone(report);
  badField.records.nachweis_v1.probes[0].code = "CLOCK_ANCHOR_MISSING";
  assert.ok(checkRecordNamespaces(badField.records.nachweis_v1, "nachweis/v1").some((i) => /PROBE_HAS_GAP_FIELD/.test(i)));
  const badGap = structuredClone(report);
  badGap.records.var1.not_established_offline[0].ok = true;
  assert.ok(checkRecordNamespaces(badGap.records.var1, "var1").some((i) => /GAP_HAS_PROBE_FIELD/.test(i)));
  assert.ok(checkBoundaryReport({}).includes("REPORT_RECORDS_MISSING"));

  const matrix = readJson(MATRIX_PATH);
  assert.deepEqual(checkMatrix(matrix), []);

  const noProkuraGate = structuredClone(matrix);
  noProkuraGate.layers.find((l) => l.id === "gate_decision").participants = [
    noProkuraGate.layers.find((l) => l.id === "gate_decision").participants[0],
  ];
  assert.ok(checkMatrix(noProkuraGate).includes("GATE_ROW_MISSING:Prokura hosted gate"));

  const noProkuraOffline = structuredClone(matrix);
  noProkuraOffline.layers.find((l) => l.id === "offline_signature_integrity").participants =
    noProkuraOffline.layers.find((l) => l.id === "offline_signature_integrity").participants.filter((p) => p.stack !== "Prokura");
  assert.ok(checkMatrix(noProkuraOffline).includes("OFFLINE_PARTICIPANT_MISSING:Prokura prokura-verify"));

  const noProkuraArtifact = structuredClone(matrix);
  noProkuraArtifact.layers.find((l) => l.id === "offline_signature_integrity").participants.find((p) => p.stack === "Prokura").artifact =
    "offline checks (Apache-2.0)";
  assert.ok(checkMatrix(noProkuraArtifact).includes("PROKURA_OFFLINE_ARTIFACT_MISSING"));

  const noProkuraHostedSeparation = structuredClone(matrix);
  noProkuraHostedSeparation.layers.find((l) => l.id === "offline_signature_integrity").participants.find((p) => p.stack === "Prokura").does_not_cover =
    ["independent clock correctness"];
  assert.ok(checkMatrix(noProkuraHostedSeparation).includes("PROKURA_HOSTED_GATE_NOT_SEPARATED"));

  const noCorrectoverOffline = structuredClone(matrix);
  noCorrectoverOffline.layers.find((l) => l.id === "offline_signature_integrity").participants =
    noCorrectoverOffline.layers.find((l) => l.id === "offline_signature_integrity").participants.filter((p) => p.stack !== "Correctover");
  assert.ok(checkMatrix(noCorrectoverOffline).includes("OFFLINE_PARTICIPANT_MISSING:Correctover verifier-divergence corpus"));

  const offlineGateCredit = structuredClone(matrix);
  offlineGateCredit.layers.find((l) => l.id === "gate_decision").participants[0].covered_by_offline_verifiers = true;
  assert.ok(checkMatrix(offlineGateCredit).some((i) => /GATE_CREDIT_NOT_FALSE|ILLEGAL_OFFLINE_CREDIT/.test(i)));

  const missingRule = structuredClone(matrix);
  missingRule.gap_namespace_rule = "gap names may be merged into verdicts";
  assert.ok(checkMatrix(missingRule).includes("GAP_NAMESPACE_RULE_MISSING"));

  const missingLayer = structuredClone(matrix);
  missingLayer.layers = missingLayer.layers.filter((l) => l.id !== "clock_anchoring");
  assert.ok(checkMatrix(missingLayer).includes("LAYER_MISSING:clock_anchoring"));
});

test("three-way boundary: CG-SPLIT/1 R1/R2 rows are executable and age-sensitive", () => {
  const matrix = readJson(MATRIX_PATH);
  const rows = matrix.settlement_split_rows?.rows ?? [];
  const evaluated = evaluateSettlementSplitRows(rows);
  assert.deepEqual(evaluated.issues, []);
  assert.deepEqual(evaluated.results.map((r) => r.id), ["R1", "R2"]);
  const r1 = evaluated.results.find((r) => r.id === "R1");
  assert.equal(r1.evaluations.length, 1);
  assert.equal(r1.evaluations[0].verdict, "VERIFIED");
  assert.equal(r1.evaluations[0].namedSignal, "SPLIT_VERIFIED");
  const r2 = evaluated.results.find((r) => r.id === "R2");
  assert.equal(r2.evaluations.length, 2);
  assert.ok(r2.evaluations.every((e) => e.verdict === "INCOMPLETE"));
  assert.ok(r2.evaluations.every((e) => e.namedSignal === "OBLIGATION_OUTSTANDING"));
  assert.notEqual(r2.evaluations[0].obligationAgeSeconds, r2.evaluations[1].obligationAgeSeconds);
  assert.equal(r2.evaluations[0].overdue, false);
  assert.equal(r2.evaluations[1].overdue, true);

  const mutated = structuredClone(matrix);
  mutated.settlement_split_rows.rows.find((r) => r.id === "R2").evaluations[0].expected.verdict = "FAILED";
  const bad = checkSettlementSplitRows(mutated.settlement_split_rows.rows);
  assert.ok(bad.some((i) => /R2\[0\]: VERDICT INCOMPLETE != FAILED/.test(i)), bad.join(","));

  const dropped = structuredClone(matrix);
  dropped.settlement_split_rows.rows.find((r) => r.id === "R2").evaluations.pop();
  assert.ok(checkSettlementSplitRows(dropped.settlement_split_rows.rows).includes("R2: INCOMPLETE_AGE_NOT_DISTINCT"));

  const doc = fs.readFileSync(path.join(REPO, "docs", "THREE-WAY-BOUNDARY-MATRIX.md"), "utf8");
  assert.match(doc, /CG-SPLIT\/1 pre-registered rows/);
  assert.match(doc, /R1[^\n]*VERIFIED[^\n]*SPLIT_VERIFIED/);
  assert.match(doc, /R2[^\n]*INCOMPLETE[^\n]*OBLIGATION_OUTSTANDING/);
  assert.match(doc, /10 minutes/);
  assert.match(doc, /10 days/);

  const cli = run([CLI, "--json"]);
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  const parsed = JSON.parse(cli.stdout);
  assert.equal(parsed.settlement_split_rows.spec, "CG-SPLIT-R1-R2/1");
  assert.equal(parsed.settlement_split_rows.rows.length, 2);
});

test("three-way boundary: doc, matrix and runnable commands agree; no overclaim or relicensing", () => {
  const doc = fs.readFileSync(path.join(REPO, "docs", "THREE-WAY-BOUNDARY-MATRIX.md"), "utf8");
  const matrix = readJson(MATRIX_PATH);
  assert.equal(matrix.spec, "CG-THREE-WAY-BOUNDARY-MATRIX/1");
  assert.match(doc, /Gap names must never collapse into probe verdicts\. Probe outcomes and gap\n> names are separate namespaces\./);
  assert.match(doc, /No stack is credited for a layer its\noffline artifact cannot check/);
  assert.match(doc, /CoreGuard hosted gate/);
  assert.match(doc, /Prokura hosted gate/);
  assert.match(doc, /10\.5281\/zenodo\.24618874/);
  assert.match(doc, /does not relicense/i);
  assert.match(doc, /Nothing here is an\nendorsement, adoption, certification, partnership or standardization-body\naffiliation/i);
  assert.match(doc, /clock-anchor-evidence-20261224T02Z\.json/);
  assert.match(doc, /efca21082edbe4474732dbfcfda595f75a3387253525cad80632e8e241513674/);
  for (const cmd of matrix.runnable_checks) assert.ok(doc.includes(cmd), "doc must list runnable check: " + cmd);

  const textRun = run([CLI]);
  assert.equal(textRun.status, 0, textRun.stdout + textRun.stderr);
  assert.match(textRun.stdout, /THREE-WAY-BOUNDARY: PASS/);
  assert.match(textRun.stdout, /offline_signature_integrity/);
  assert.match(textRun.stdout, /gate_decision/);
  assert.match(textRun.stdout, /clock_anchoring/);
  assert.equal(run([CLI, "--bogus"]).status, 2);
});
