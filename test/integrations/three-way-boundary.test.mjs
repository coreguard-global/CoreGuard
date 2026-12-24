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
