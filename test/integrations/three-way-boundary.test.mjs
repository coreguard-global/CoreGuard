import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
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
import {
  COMMANDS,
  CREDIT_PATH,
  CREDIT_REL,
  CREDIT_SPEC,
  checkCreditSpec,
  checkMatrixLink,
  treeDigest,
  verifyCheckout,
} from "../../examples/three-way-boundary/prokura-fixtures.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..", "..");
const CLI = path.join(REPO, "examples", "three-way-boundary", "run.mjs");
const PROKURA_CLI = path.join(REPO, "examples", "three-way-boundary", "prokura-fixtures.mjs");
const PROKURA_COMMIT = "ecd108b54449b21b4f4b23f435cfec0a83623231";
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

  for (const field of ["fixture_credit", "fixture_repo", "fixture_rows"]) {
    const missing = structuredClone(matrix);
    delete missing.layers.find((l) => l.id === "offline_signature_integrity").participants.find((p) => p.stack === "Prokura")[field];
    assert.ok(checkMatrix(missing).some((i) => /PROKURA_FIXTURE_CREDIT_MISSING|PROKURA_FIXTURE_REPO_MISSING|PROKURA_FIXTURE_ROWS_MISSING/.test(i)), field);
  }
  const missingCommand = structuredClone(matrix);
  delete missingCommand.layers.find((l) => l.id === "offline_signature_integrity").participants.find((p) => p.stack === "Prokura").fixture_commands.python;
  assert.ok(checkMatrix(missingCommand).includes("PROKURA_FIXTURE_COMMAND_MISSING:python"));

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

test("prokura fixture credit: eight rows, Apache-2.0, offline only, no fixture bytes vendored", () => {
  const spec = readJson(CREDIT_PATH);
  const matrix = readJson(MATRIX_PATH);
  assert.equal(spec.spec, CREDIT_SPEC);
  assert.deepEqual(checkCreditSpec(spec, matrix), []);
  assert.equal(spec.upstream.repo, "prokura-network/prokura-verify");
  assert.equal(spec.upstream.commit, PROKURA_COMMIT);
  assert.equal(spec.upstream.license, "Apache-2.0");
  assert.equal(spec.layer, "offline_signature_integrity");
  assert.equal(spec.commands.typescript, COMMANDS.typescript);
  assert.equal(spec.commands.python, COMMANDS.python);
  assert.equal(spec.rows.length, 8);
  assert.equal(spec.rows.reduce((sum, r) => sum + r.files, 0), 82);
  assert.equal(spec.fixtures_tree_files, 83);
  assert.deepEqual(spec.unassigned_files, ["fixtures/interop/README.md"]);
  assert.equal(spec.measured.typescript.passing, 148);
  assert.equal(spec.measured.python.passing, 148);
  for (const row of spec.rows) {
    assert.equal(row.layer, spec.layer);
    assert.equal(row.stack, "Prokura");
    assert.equal(row.license, "Apache-2.0");
    assert.equal(row.files, row.file_paths.length);
    assert.match(row.tree_sha256, /^[0-9a-f]{64}$/);
    assert.ok(row.does_not_cover.some((s) => /hosted Prokura gate/i.test(s)));
    assert.ok(row.does_not_cover.some((s) => /independent clock/i.test(s)));
    assert.equal(row.credit, "agentic-commerce-protocol#329 comments 8038467484, 8089087256");
    for (const file of row.file_paths) {
      assert.equal(fs.existsSync(path.join(REPO, file)), false, "Prokura fixture must not be vendored: " + file);
    }
  }
  assert.ok(spec.rows.some((r) => r.path === "fixtures/" && r.files === 22));
  assert.equal(spec.rows.filter((r) => r.path.startsWith("fixtures/interop/")).length, 6);

  const doc = fs.readFileSync(path.join(REPO, "docs", "THREE-WAY-BOUNDARY-MATRIX.md"), "utf8");
  assert.ok(doc.includes(spec.credit_line), "doc must carry the credit line");
  assert.ok(doc.includes("8089087256"));
  assert.ok(doc.includes("8038467484"));
  assert.ok(doc.includes("node examples/three-way-boundary/prokura-fixtures.mjs"));
  assert.ok(doc.includes(COMMANDS.typescript));
  assert.ok(doc.includes(COMMANDS.python));
  for (const row of spec.rows) {
    assert.ok(doc.includes("`" + row.id + "`"), "doc must name row " + row.id);
    assert.ok(doc.includes(row.tree_sha256.slice(0, 12)), "doc must pin prefix for " + row.id);
  }

  const cli = run([PROKURA_CLI, "--json"]);
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  const parsed = JSON.parse(cli.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.rows.length, 8);
  assert.equal(parsed.files, 82);
  assert.equal(parsed.upstream.commit, PROKURA_COMMIT);
  assert.equal(parsed.checkout, null);
  assert.match(parsed.boundary, /not endorsement/);
  const text = run([PROKURA_CLI]);
  assert.equal(text.status, 0, text.stdout + text.stderr);
  assert.match(text.stdout, /PROKURA-FIXTURE-CREDIT: PASS/);
  assert.match(text.stdout, /8 \(82 files, tree digests only\)/);
  assert.equal(run([PROKURA_CLI, "--bogus"]).status, 2);

  const runCli = run([CLI, "--json"]);
  assert.equal(runCli.status, 0, runCli.stdout + runCli.stderr);
  const runParsed = JSON.parse(runCli.stdout);
  assert.equal(runParsed.prokura_fixture_credit.rows, 8);
  assert.equal(runParsed.prokura_fixture_credit.files, 82);
  assert.equal(runParsed.prokura_fixture_credit.commit, PROKURA_COMMIT);
  assert.equal(runParsed.prokura_fixture_credit.license, "Apache-2.0");
});

test("prokura fixture credit: every overclaim, missing credit field or vendored file fails by name", () => {
  const spec = readJson(CREDIT_PATH);
  const matrix = readJson(MATRIX_PATH);

  const wrongRepo = structuredClone(spec);
  wrongRepo.upstream.repo = "someone/else";
  assert.ok(checkCreditSpec(wrongRepo).includes("UPSTREAM_REPO_MISMATCH"));

  const wrongLicense = structuredClone(spec);
  wrongLicense.upstream.license = "MIT";
  assert.ok(checkCreditSpec(wrongLicense).includes("UPSTREAM_LICENSE_MISMATCH"));

  const wrongCommand = structuredClone(spec);
  wrongCommand.commands.typescript = "npm test";
  assert.ok(checkCreditSpec(wrongCommand).includes("PROKURA_COMMAND_MISMATCH:typescript"));

  const missingSource = structuredClone(spec);
  delete missingSource.credit.comments["8089087256"];
  assert.ok(checkCreditSpec(missingSource).includes("CREDIT_SOURCE_MISSING:8089087256"));

  const gateRow = structuredClone(spec);
  gateRow.rows[0].layer = "gate_decision";
  assert.ok(checkCreditSpec(gateRow).includes("ROW_LAYER_NOT_OFFLINE:pv-core"));

  const noGateSeparation = structuredClone(spec);
  noGateSeparation.rows[0].does_not_cover = ["independent clock correctness"];
  assert.ok(checkCreditSpec(noGateSeparation).includes("ROW_HOSTED_GATE_NOT_SEPARATED:pv-core"));

  const noClockSeparation = structuredClone(spec);
  noClockSeparation.rows[0].does_not_cover = ["hosted Prokura gate"];
  assert.ok(checkCreditSpec(noClockSeparation).includes("ROW_CLOCK_NOT_SEPARATED:pv-core"));

  const wrongLicenseRow = structuredClone(spec);
  wrongLicenseRow.rows[0].license = "MIT";
  assert.ok(checkCreditSpec(wrongLicenseRow).includes("ROW_LICENSE_MISSING:pv-core"));

  const inventedFile = structuredClone(spec);
  inventedFile.rows[0].file_paths.push("fixtures/invented.json");
  assert.ok(checkCreditSpec(inventedFile).includes("ROW_FILES_COUNT_MISMATCH:pv-core"));

  const vendored = structuredClone(spec);
  vendored.rows[0].file_paths[0] = "fixtures/aer1/cg-zk1-hop-binding-draft-02.jsonc";
  assert.ok(checkCreditSpec(vendored).some((i) => i.startsWith("PROKURA_FIXTURE_VENDORED:")));

  const failing = structuredClone(spec);
  failing.measured.python.failing = 1;
  assert.ok(checkCreditSpec(failing).includes("MEASURED_FAILING_NONZERO:python"));

  const duplicate = structuredClone(spec);
  duplicate.rows[1].id = duplicate.rows[0].id;
  assert.ok(checkCreditSpec(duplicate).includes("DUPLICATE_ROW_ID"));

  const noUnassigned = structuredClone(spec);
  noUnassigned.unassigned_files = [];
  assert.ok(checkCreditSpec(noUnassigned).includes("UNASSIGNED_FILES_NOT_DECLARED"));

  const badDigest = structuredClone(spec);
  badDigest.rows[0].tree_sha256 = "not-a-digest";
  assert.ok(checkCreditSpec(badDigest).includes("ROW_TREE_DIGEST_INVALID:pv-core"));

  const matrixNoRef = structuredClone(matrix);
  delete matrixNoRef.layers.find((l) => l.id === "offline_signature_integrity").participants.find((p) => p.stack === "Prokura").fixture_credit;
  assert.ok(checkMatrixLink(spec, matrixNoRef).includes("MATRIX_CREDIT_REF_MISMATCH"));

  const matrixGateCredit = structuredClone(matrix);
  matrixGateCredit.layers.find((l) => l.id === "gate_decision").participants.find((p) => p.stack === "Prokura hosted gate").covered_by_offline_verifiers = true;
  assert.ok(checkMatrixLink(spec, matrixGateCredit).includes("MATRIX_HOSTED_GATE_CREDITED"));

  const matrixNoSource = structuredClone(matrix);
  const pv = matrixNoSource.layers.find((l) => l.id === "offline_signature_integrity").participants.find((p) => p.stack === "Prokura");
  pv.source = "agentic-commerce-protocol#329 comment 8027628153";
  assert.ok(checkMatrixLink(spec, matrixNoSource).includes("MATRIX_CREDIT_SOURCE_MISSING"));
});

test("prokura fixture credit: --dir checkout pins bytes, version, licence and commit by name", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pv-credit-"));
  const files = {
    LICENSE: "Apache License\nVersion 2.0, January 2004\n",
    "verifier/typescript/package.json": JSON.stringify({ name: "@prokura/verify", version: "0.3.1", license: "Apache-2.0" }),
    "fixtures/a.json": '{"a":1}\n',
    "fixtures/interop/README.md": "interop index\n",
    "fixtures/interop/demo/b.json": '{"b":2}\n',
  };
  const make = () => {
    const dir = fs.mkdtempSync(path.join(base, "co-"));
    for (const [rel, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), content);
    }
    return dir;
  };
  const digestOf = (rel) => treeDigest([{ path: rel, bytes: Buffer.from(files[rel]) }]).digest;
  const miniSpec = {
    upstream: {
      commit: "a".repeat(40),
      version: "0.3.1",
      license: "Apache-2.0",
      license_file: "LICENSE",
      manifest_file: "verifier/typescript/package.json",
      paths: ["fixtures/", "fixtures/interop/"],
    },
    unassigned_files: ["fixtures/interop/README.md"],
    rows: [
      { id: "mini-core", path: "fixtures/", scope: "top-level-json", files: 1, tree_sha256: digestOf("fixtures/a.json"), file_paths: ["fixtures/a.json"] },
      { id: "mini-interop", path: "fixtures/interop/demo/", scope: "dir", files: 1, tree_sha256: digestOf("fixtures/interop/demo/b.json"), file_paths: ["fixtures/interop/demo/b.json"] },
    ],
  };
  try {
    const dir = make();
    const ok = verifyCheckout(dir, miniSpec, { requireCommit: false });
    assert.deepEqual(ok.issues, []);
    assert.equal(ok.facts.rows, 2);
    assert.equal(ok.facts.files, 2);
    assert.equal(ok.facts.fixtureTreeFiles, 3);
    assert.equal(ok.facts.version, "0.3.1");
    assert.equal(ok.facts.commitCheck, "skipped");

    const tampered = make();
    fs.writeFileSync(path.join(tampered, "fixtures/a.json"), '{"a":2}\n');
    assert.ok(verifyCheckout(tampered, miniSpec, { requireCommit: false }).issues.includes("ROW_TREE_DIGEST_MISMATCH:mini-core"));

    const extra = make();
    fs.writeFileSync(path.join(extra, "fixtures/interop/demo/extra.json"), "{}\n");
    assert.ok(verifyCheckout(extra, miniSpec, { requireCommit: false }).issues.includes("ROW_EXTRA_FILE:mini-interop:fixtures/interop/demo/extra.json"));

    const missing = make();
    fs.rmSync(path.join(missing, "fixtures/interop/demo/b.json"));
    assert.ok(verifyCheckout(missing, miniSpec, { requireCommit: false }).issues.includes("ROW_FILE_MISSING:mini-interop:fixtures/interop/demo/b.json"));

    const unassigned = make();
    fs.writeFileSync(path.join(unassigned, "fixtures/interop/other.json"), "{}\n");
    assert.ok(verifyCheckout(unassigned, miniSpec, { requireCommit: false }).issues.includes("UNASSIGNED_FIXTURE_FILE:fixtures/interop/other.json"));

    const oldVersion = make();
    fs.writeFileSync(path.join(oldVersion, "verifier/typescript/package.json"), JSON.stringify({ name: "@prokura/verify", version: "0.3.0", license: "Apache-2.0" }));
    assert.ok(verifyCheckout(oldVersion, miniSpec, { requireCommit: false }).issues.includes("UPSTREAM_VERSION_MISMATCH"));

    const otherLicense = make();
    fs.writeFileSync(path.join(otherLicense, "LICENSE"), "MIT License\n");
    assert.ok(verifyCheckout(otherLicense, miniSpec, { requireCommit: false }).issues.includes("UPSTREAM_LICENSE_TEXT_MISMATCH"));

    const noGit = make();
    assert.ok(verifyCheckout(noGit, miniSpec, { requireCommit: true }).issues.includes("UPSTREAM_COMMIT_UNAVAILABLE"));

    assert.deepEqual(verifyCheckout(path.join(base, "absent"), miniSpec, { requireCommit: false }).issues, ["UPSTREAM_DIR_MISSING"]);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
