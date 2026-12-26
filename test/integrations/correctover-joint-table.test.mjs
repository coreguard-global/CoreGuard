import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  CORRECTOVER_COMMIT,
  CORRECTOVER_CREDIT_COMMENT,
  CORRECTOVER_EVIDENCE_KIND,
  CREDIT_PATH as CORRECTOVER_CREDIT_PATH,
  CREDIT_REL as CORRECTOVER_CREDIT_REL,
  checkCreditSpec as checkCorrectoverCredit,
  checkMatrixLink as checkCorrectoverMatrixLink,
  treeDigest as correctoverTreeDigest,
  verifyCheckout as verifyCorrectoverCheckout,
} from "../../examples/three-way-boundary/correctover-vectors.mjs";
import {
  CREDIT_PATH as PROKURA_CREDIT_PATH,
  CREDIT_REL as PROKURA_CREDIT_REL,
  treeDigest as prokuraTreeDigest,
} from "../../examples/three-way-boundary/prokura-fixtures.mjs";
import {
  checkMatrix,
  MATRIX_PATH,
} from "../../examples/three-way-boundary/run.mjs";
import {
  LAYER,
  TABLE_PATH,
  TABLE_SPEC,
  checkJointTable,
  summarize,
} from "../../examples/three-way-boundary/joint-fixture-table.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..", "..");
const RUN_CLI = path.join(REPO, "examples", "three-way-boundary", "run.mjs");
const CORRECTOVER_CLI = path.join(REPO, "examples", "three-way-boundary", "correctover-vectors.mjs");
const JOINT_CLI = path.join(REPO, "examples", "three-way-boundary", "joint-fixture-table.mjs");
const DOC = path.join(REPO, "docs", "THREE-WAY-BOUNDARY-MATRIX.md");
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const run = (args) => spawnSync(process.execPath, args, { cwd: REPO, encoding: "utf8" });

const correctoverSpec = () => readJson(CORRECTOVER_CREDIT_PATH);
const prokuraSpec = () => readJson(PROKURA_CREDIT_PATH);
const jointTable = () => readJson(TABLE_PATH);
const matrixSpec = () => readJson(MATRIX_PATH);
const jointInputs = (table = jointTable()) => ({
  prokuraCredit: prokuraSpec(),
  correctoverCredit: correctoverSpec(),
  matrix: matrixSpec(),
  table,
});

test("correctover vector credit: thirteen rows, CC0/MIT, divergence evidence, offline only, no bytes vendored", () => {
  const spec = correctoverSpec();
  const matrix = matrixSpec();
  assert.deepEqual(checkCorrectoverCredit(spec, matrix), []);
  assert.equal(spec.spec, "CG-CORRECTOVER-VECTOR-CREDIT/1");
  assert.equal(spec.upstream.repo, "DSHCorrectover/ccs-conformance-vectors");
  assert.equal(spec.upstream.commit, CORRECTOVER_COMMIT);
  assert.equal(spec.upstream.version, "1.4.3");
  assert.equal(spec.upstream.license_vector_data, "CC0-1.0");
  assert.equal(spec.upstream.license_checker, "MIT");
  assert.equal(spec.layer, "offline_signature_integrity");
  assert.equal(spec.evidence_kind, CORRECTOVER_EVIDENCE_KIND);
  assert.equal(spec.native_var1_fixture, false);
  assert.equal(spec.feeds, "three_way_boundary_tests");
  assert.equal(spec.rows.length, 13);
  assert.equal(spec.vectors_tree_files, 633);
  assert.equal(spec.rows.reduce((sum, r) => sum + r.files, 0), 633);
  assert.deepEqual(spec.unassigned_files, []);
  assert.equal(spec.divergence_annotations.length, 7);
  assert.ok(Object.hasOwn(spec.credit.comments, CORRECTOVER_CREDIT_COMMENT));
  assert.ok(Object.hasOwn(spec.credit.comments, "8022709872"));
  assert.equal(spec.measured.commit, CORRECTOVER_COMMIT);
  assert.equal(spec.measured.checks.filter((c) => c.exit === 0).length, 4);
  assert.ok(spec.measured.checks.some((c) => c.exit === 1 && /no expected\.json/i.test(c.note)));

  for (const row of spec.rows) {
    assert.equal(row.layer, spec.layer);
    assert.equal(row.stack, "Correctover");
    assert.equal(row.evidence_kind, CORRECTOVER_EVIDENCE_KIND);
    assert.equal(row.native_var1_fixture, false);
    assert.equal(row.feeds, "three_way_boundary_tests");
    assert.match(row.tree_sha256, /^[0-9a-f]{64}$/);
    assert.equal(row.files, row.file_paths.length);
    assert.match(row.license, /CC0-1\.0/);
    assert.match(row.license, /MIT/);
    assert.ok(row.credit.includes("dfdc80d4"));
    assert.ok(row.credit.includes(CORRECTOVER_CREDIT_COMMENT));
    assert.ok(row.does_not_cover.some((s) => /native VAR\/1/i.test(s)));
    assert.ok(row.does_not_cover.some((s) => /hosted gate/i.test(s)));
    assert.ok(row.does_not_cover.some((s) => /independent clock/i.test(s)));
    for (const manifest of row.manifests) assert.ok(row.file_paths.includes(manifest));
    for (const file of row.file_paths) {
      assert.equal(fs.existsSync(path.join(REPO, file)), false, "Correctover vector must not be vendored: " + file);
    }
  }
  assert.deepEqual(spec.rows.filter((r) => r.manifests.length === 0).map((r) => r.discussion).sort(), ["envelope-tamper-v1", "genuine-allow-v0.1"]);

  for (const annotation of spec.divergence_annotations) {
    assert.equal(annotation.evidence_kind, CORRECTOVER_EVIDENCE_KIND);
    assert.equal(annotation.native_var1_fixture, false);
    assert.equal(annotation.feeds, "three_way_boundary_tests");
    assert.notEqual(annotation.expected, undefined);
    assert.match(annotation.sha256, /^[0-9a-f]{64}$/);
    const row = spec.rows.find((r) => annotation.path.startsWith(r.path));
    assert.ok(row, "annotation must sit under a credited row: " + annotation.id);
    assert.ok(row.file_paths.includes(annotation.path));
  }
  assert.ok(spec.divergence_annotations.some((a) => a.id === "cv-div-identity-accept" && a.sha256.startsWith("155ca1e6e418")));
  assert.ok(spec.divergence_annotations.some((a) => a.id === "cv-div-envelope-tampered-receipt" && /1\.8\.1/.test(a.divergence)));

  const doc = fs.readFileSync(DOC, "utf8");
  assert.ok(doc.includes(spec.credit_line), "doc must carry the Correctover credit line");
  assert.ok(doc.includes(CORRECTOVER_CREDIT_COMMENT));
  assert.ok(doc.includes("8022709872"));
  assert.ok(doc.includes("CC0-1.0") || doc.includes("CC0 1.0 Universal"));
  assert.ok(doc.includes("MIT"));
  assert.ok(doc.includes("node examples/three-way-boundary/correctover-vectors.mjs"));
  for (const row of spec.rows) {
    assert.ok(doc.includes("`" + row.id + "`"), "doc must name row " + row.id);
    assert.ok(doc.includes(row.tree_sha256.slice(0, 12)), "doc must pin prefix for " + row.id);
  }
  for (const annotation of spec.divergence_annotations) {
    assert.ok(doc.includes("`" + annotation.id + "`"), "doc must name annotation " + annotation.id);
    assert.ok(doc.includes(annotation.sha256.slice(0, 12)), "doc must pin annotation prefix for " + annotation.id);
  }

  const cli = run([CORRECTOVER_CLI, "--json"]);
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  const parsed = JSON.parse(cli.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.rows.length, 13);
  assert.equal(parsed.files, 633);
  assert.equal(parsed.divergence_annotations.length, 7);
  assert.equal(parsed.upstream.commit, CORRECTOVER_COMMIT);
  assert.equal(parsed.native_var1_fixture, false);
  assert.equal(parsed.checkout, null);
  assert.match(parsed.boundary, /never native VAR\/1 fixtures/);
  const text = run([CORRECTOVER_CLI]);
  assert.equal(text.status, 0, text.stdout + text.stderr);
  assert.match(text.stdout, /CORRECTOVER-VECTOR-CREDIT: PASS/);
  assert.match(text.stdout, /13 \(633 files, tree digests only\), annotations: 7/);
  assert.equal(run([CORRECTOVER_CLI, "--bogus"]).status, 2);

  const runCli = run([RUN_CLI, "--json"]);
  assert.equal(runCli.status, 0, runCli.stdout + runCli.stderr);
  const runParsed = JSON.parse(runCli.stdout);
  assert.equal(runParsed.correctover_fixture_credit.rows, 13);
  assert.equal(runParsed.correctover_fixture_credit.files, 633);
  assert.equal(runParsed.correctover_fixture_credit.commit, CORRECTOVER_COMMIT);
  assert.equal(runParsed.correctover_fixture_credit.evidence_kind, CORRECTOVER_EVIDENCE_KIND);
  assert.equal(runParsed.correctover_fixture_credit.native_var1_fixture, false);
  assert.equal(runParsed.correctover_fixture_credit.divergence_annotations, 7);
});

test("correctover vector credit: every overclaim, missing field or matrix drift fails by name", () => {
  const spec = correctoverSpec();
  const matrix = matrixSpec();

  const nativeRow = structuredClone(spec);
  nativeRow.rows[0].native_var1_fixture = true;
  assert.ok(checkCorrectoverCredit(nativeRow).includes("ROW_CLAIMS_NATIVE_VAR1:cv-v141-conformance"));

  const gateLayer = structuredClone(spec);
  gateLayer.rows[0].layer = "gate_decision";
  assert.ok(checkCorrectoverCredit(gateLayer).includes("ROW_LAYER_NOT_OFFLINE:cv-v141-conformance"));

  const wrongKind = structuredClone(spec);
  wrongKind.rows[0].evidence_kind = "native_var1_fixture";
  assert.ok(checkCorrectoverCredit(wrongKind).includes("ROW_EVIDENCE_KIND_MISMATCH:cv-v141-conformance"));

  const wrongFeeds = structuredClone(spec);
  wrongFeeds.rows[0].feeds = "gate_decision";
  assert.ok(checkCorrectoverCredit(wrongFeeds).includes("ROW_FEEDS_MISMATCH:cv-v141-conformance"));

  const wrongLicense = structuredClone(spec);
  wrongLicense.rows[0].license = "MIT";
  assert.ok(checkCorrectoverCredit(wrongLicense).includes("ROW_LICENSE_MISSING:cv-v141-conformance"));

  const noNativeExclusion = structuredClone(spec);
  noNativeExclusion.rows[0].does_not_cover = ["hosted gate decision", "independent clock knowledge"];
  assert.ok(checkCorrectoverCredit(noNativeExclusion).includes("ROW_NATIVE_VAR1_NOT_EXCLUDED:cv-v141-conformance"));

  const noCreditComment = structuredClone(spec);
  noCreditComment.rows[0].credit = "DSHCorrectover/ccs-conformance-vectors @ dfdc80d4";
  assert.ok(checkCorrectoverCredit(noCreditComment).includes("ROW_CREDIT_SOURCE_MISSING:cv-v141-conformance"));

  const missingSource = structuredClone(spec);
  delete missingSource.credit.comments[CORRECTOVER_CREDIT_COMMENT];
  assert.ok(checkCorrectoverCredit(missingSource).includes("CREDIT_SOURCE_MISSING:" + CORRECTOVER_CREDIT_COMMENT));

  const unexplained = structuredClone(spec);
  delete unexplained.measured.checks.find((c) => c.exit === 1).note;
  assert.ok(checkCorrectoverCredit(unexplained).some((i) => i.startsWith("MEASURED_NONZERO_EXIT_UNEXPLAINED:")));

  const wrongMeasuredCommit = structuredClone(spec);
  wrongMeasuredCommit.measured.commit = "b".repeat(40);
  assert.ok(checkCorrectoverCredit(wrongMeasuredCommit).includes("MEASURED_COMMIT_MISMATCH"));

  const inventedFile = structuredClone(spec);
  inventedFile.rows[0].file_paths.push("vectors/invented.json");
  assert.ok(checkCorrectoverCredit(inventedFile).includes("ROW_FILES_COUNT_MISMATCH:cv-v141-conformance"));

  const undeclaredManifest = structuredClone(spec);
  undeclaredManifest.rows[0].manifests = [];
  assert.ok(checkCorrectoverCredit(undeclaredManifest).some((i) => i.startsWith("ROW_MANIFEST_NOT_DECLARED:")));

  const manifestOutsideFiles = structuredClone(spec);
  manifestOutsideFiles.rows[0].manifests.push("vectors/other/manifest.json");
  assert.ok(checkCorrectoverCredit(manifestOutsideFiles).includes("ROW_MANIFEST_NOT_LISTED:cv-v141-conformance:vectors/other/manifest.json"));

  const vendored = structuredClone(spec);
  vendored.rows[0].files = 1;
  vendored.rows[0].file_paths = ["package.json"];
  vendored.rows[0].manifests = [];
  assert.ok(checkCorrectoverCredit(vendored).some((i) => i.startsWith("CORRECTOVER_VECTOR_VENDORED:package.json")));

  const annotationNative = structuredClone(spec);
  annotationNative.divergence_annotations[0].native_var1_fixture = true;
  assert.ok(checkCorrectoverCredit(annotationNative).includes("ANNOTATION_CLAIMS_NATIVE_VAR1:cv-div-identity-accept"));

  const annotationKind = structuredClone(spec);
  annotationKind.divergence_annotations[0].evidence_kind = "native_var1_fixture";
  assert.ok(checkCorrectoverCredit(annotationKind).includes("ANNOTATION_EVIDENCE_KIND_MISMATCH:cv-div-identity-accept"));

  const annotationOutside = structuredClone(spec);
  annotationOutside.divergence_annotations[0].path = "vectors/elsewhere.json";
  assert.ok(checkCorrectoverCredit(annotationOutside).includes("ANNOTATION_PATH_NOT_IN_ROWS:cv-div-identity-accept"));

  const duplicateRow = structuredClone(spec);
  duplicateRow.rows[1].id = duplicateRow.rows[0].id;
  assert.ok(checkCorrectoverCredit(duplicateRow).includes("DUPLICATE_ROW_ID"));

  const duplicateAnnotation = structuredClone(spec);
  duplicateAnnotation.divergence_annotations[1].id = duplicateAnnotation.divergence_annotations[0].id;
  assert.ok(checkCorrectoverCredit(duplicateAnnotation).includes("DUPLICATE_ANNOTATION_ID"));

  const noAnnotations = structuredClone(spec);
  noAnnotations.divergence_annotations = [];
  assert.ok(checkCorrectoverCredit(noAnnotations).includes("DIVERGENCE_ANNOTATIONS_MISSING"));

  const matrixNoCredit = structuredClone(matrix);
  delete matrixNoCredit.layers.find((l) => l.id === "offline_signature_integrity").participants.find((p) => p.stack === "Correctover").fixture_credit;
  assert.ok(checkCorrectoverMatrixLink(spec, matrixNoCredit).includes("MATRIX_CREDIT_REF_MISMATCH"));

  const matrixNative = structuredClone(matrix);
  matrixNative.layers.find((l) => l.id === "offline_signature_integrity").participants.find((p) => p.stack === "Correctover").native_var1_fixture = true;
  assert.ok(checkCorrectoverMatrixLink(spec, matrixNative).includes("MATRIX_CLAIMS_NATIVE_VAR1"));

  const matrixKind = structuredClone(matrix);
  matrixKind.layers.find((l) => l.id === "offline_signature_integrity").participants.find((p) => p.stack === "Correctover").evidence_kind = "native_var1_fixture";
  assert.ok(checkCorrectoverMatrixLink(spec, matrixKind).includes("MATRIX_EVIDENCE_KIND_MISMATCH"));

  const matrixRows = structuredClone(matrix);
  matrixRows.layers.find((l) => l.id === "offline_signature_integrity").participants.find((p) => p.stack === "Correctover").fixture_rows = 12;
  assert.ok(checkCorrectoverMatrixLink(spec, matrixRows).includes("MATRIX_CREDIT_ROW_COUNT_MISMATCH"));

  const matrixSource = structuredClone(matrix);
  matrixSource.layers.find((l) => l.id === "offline_signature_integrity").participants.find((p) => p.stack === "Correctover").source = "agentic-commerce-protocol#329 comment 8022709872";
  assert.ok(checkCorrectoverMatrixLink(spec, matrixSource).includes("MATRIX_CREDIT_SOURCE_MISSING"));

  const matrixGate = structuredClone(matrix);
  const gate = matrixGate.layers.find((l) => l.id === "gate_decision");
  gate.participants.push({ stack: "Correctover hosted gate", covered_by_offline_verifiers: true, source: "x" });
  assert.ok(checkCorrectoverMatrixLink(spec, matrixGate).includes("MATRIX_HOSTED_GATE_CREDITED"));
  assert.ok(checkMatrix(matrixGate).some((i) => /GATE_CREDIT_NOT_FALSE|ILLEGAL_OFFLINE_CREDIT/.test(i)));
});

test("correctover vector credit: --dir checkout pins bytes, licences, version, commit and annotations", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "cv-credit-"));
  const files = {
    LICENSE: "Creative Commons Legal Code\n\nCC0 1.0 Universal\n",
    "checkers/LICENSE": "MIT License\n\nPermission is hereby granted.\n",
    "pyproject.toml": '[project]\nname = "ccs-conformance-checker"\nversion = "1.4.3"\nlicense = "MIT"\n',
    "vectors/set-a/a.json": '{"a":1}\n',
    "vectors/set-a/manifest.json": '{"a":"PASS"}\n',
  };
  const make = () => {
    const dir = fs.mkdtempSync(path.join(base, "co-"));
    for (const [rel, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), content);
    }
    return dir;
  };
  const digestOf = (rel) => correctoverTreeDigest([{ path: rel, bytes: Buffer.from(files[rel]) }]).digest;
  const setDigest = correctoverTreeDigest([
    { path: "vectors/set-a/a.json", bytes: Buffer.from(files["vectors/set-a/a.json"]) },
    { path: "vectors/set-a/manifest.json", bytes: Buffer.from(files["vectors/set-a/manifest.json"]) },
  ]).digest;
  const annDigest = crypto.createHash("sha256").update(Buffer.from(files["vectors/set-a/a.json"])).digest("hex");
  assert.equal(setDigest, correctoverTreeDigest([
    { path: "vectors/set-a/manifest.json", bytes: Buffer.from(files["vectors/set-a/manifest.json"]) },
    { path: "vectors/set-a/a.json", bytes: Buffer.from(files["vectors/set-a/a.json"]) },
  ]).digest);
  const miniSpec = {
    upstream: {
      commit: "a".repeat(40),
      version: "1.4.3",
      license_file: "LICENSE",
      checker_license_file: "checkers/LICENSE",
      manifest_file: "pyproject.toml",
      paths: ["vectors/"],
    },
    unassigned_files: [],
    rows: [
      {
        id: "mini-set",
        path: "vectors/set-a/",
        files: 2,
        tree_sha256: setDigest,
        file_paths: ["vectors/set-a/a.json", "vectors/set-a/manifest.json"],
        manifests: ["vectors/set-a/manifest.json"],
      },
    ],
    divergence_annotations: [{ id: "mini-ann", path: "vectors/set-a/a.json", sha256: annDigest }],
  };
  try {
    const dir = make();
    const ok = verifyCorrectoverCheckout(dir, miniSpec, { requireCommit: false });
    assert.deepEqual(ok.issues, []);
    assert.equal(ok.facts.rows, 1);
    assert.equal(ok.facts.files, 2);
    assert.equal(ok.facts.annotations, 1);
    assert.equal(ok.facts.vectorTreeFiles, 2);
    assert.equal(ok.facts.version, "1.4.3");
    assert.equal(ok.facts.commitCheck, "skipped");

    const tampered = make();
    fs.writeFileSync(path.join(tampered, "vectors/set-a/a.json"), '{"a":2}\n');
    const tamperedIssues = verifyCorrectoverCheckout(tampered, miniSpec, { requireCommit: false }).issues;
    assert.ok(tamperedIssues.includes("ROW_TREE_DIGEST_MISMATCH:mini-set"));
    assert.ok(tamperedIssues.includes("ANNOTATION_DIGEST_MISMATCH:mini-ann"));

    const extra = make();
    fs.writeFileSync(path.join(extra, "vectors/set-a/extra.json"), "{}\n");
    assert.ok(verifyCorrectoverCheckout(extra, miniSpec, { requireCommit: false }).issues.includes("ROW_EXTRA_FILE:mini-set:vectors/set-a/extra.json"));

    const missing = make();
    fs.rmSync(path.join(missing, "vectors/set-a/a.json"));
    assert.ok(verifyCorrectoverCheckout(missing, miniSpec, { requireCommit: false }).issues.includes("ROW_FILE_MISSING:mini-set:vectors/set-a/a.json"));

    const unassigned = make();
    fs.writeFileSync(path.join(unassigned, "vectors/other.json"), "{}\n");
    assert.ok(verifyCorrectoverCheckout(unassigned, miniSpec, { requireCommit: false }).issues.includes("UNASSIGNED_VECTOR_FILE:vectors/other.json"));

    const wrongVersion = make();
    fs.writeFileSync(path.join(wrongVersion, "pyproject.toml"), '[project]\nname = "ccs-conformance-checker"\nversion = "1.4.2"\nlicense = "MIT"\n');
    assert.ok(verifyCorrectoverCheckout(wrongVersion, miniSpec, { requireCommit: false }).issues.includes("UPSTREAM_VERSION_MISMATCH"));

    const wrongManifestLicense = make();
    fs.writeFileSync(path.join(wrongManifestLicense, "pyproject.toml"), '[project]\nname = "ccs-conformance-checker"\nversion = "1.4.3"\nlicense = "Apache-2.0"\n');
    assert.ok(verifyCorrectoverCheckout(wrongManifestLicense, miniSpec, { requireCommit: false }).issues.includes("UPSTREAM_MANIFEST_LICENSE_MISMATCH"));

    const wrongLicense = make();
    fs.writeFileSync(path.join(wrongLicense, "LICENSE"), "All rights reserved\n");
    assert.ok(verifyCorrectoverCheckout(wrongLicense, miniSpec, { requireCommit: false }).issues.includes("UPSTREAM_LICENSE_TEXT_MISMATCH"));

    const wrongCheckerLicense = make();
    fs.writeFileSync(path.join(wrongCheckerLicense, "checkers/LICENSE"), "Apache License 2.0\n");
    assert.ok(verifyCorrectoverCheckout(wrongCheckerLicense, miniSpec, { requireCommit: false }).issues.includes("UPSTREAM_CHECKER_LICENSE_TEXT_MISMATCH"));

    const missingAnnotation = make();
    fs.rmSync(path.join(missingAnnotation, "vectors/set-a/a.json"));
    assert.ok(verifyCorrectoverCheckout(missingAnnotation, miniSpec, { requireCommit: false }).issues.includes("ANNOTATION_FILE_MISSING:mini-ann"));

    const noGit = make();
    assert.ok(verifyCorrectoverCheckout(noGit, miniSpec, { requireCommit: true }).issues.includes("UPSTREAM_COMMIT_UNAVAILABLE"));

    assert.deepEqual(verifyCorrectoverCheckout(path.join(base, "absent"), miniSpec, { requireCommit: false }).issues, ["UPSTREAM_DIR_MISSING"]);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("joint fixture table: 22 rows, only CoreGuard native VAR/1, Correctover rows annotated divergence evidence", () => {
  const table = jointTable();
  assert.deepEqual(checkJointTable(table, jointInputs(table)), []);
  assert.equal(table.spec, TABLE_SPEC);
  assert.equal(table.layer, LAYER);
  assert.equal(table.rows.length, 22);
  const counts = summarize(table);
  assert.equal(counts.rows, 22);
  assert.deepEqual(counts.by_participant, { coreguard: 1, prokura: 8, correctover: 13 });
  assert.deepEqual(counts.by_evidence_kind, {
    native_var1_fixture: 1,
    native_prokura_format_fixture: 8,
    verifier_divergence_evidence: 13,
  });
  assert.deepEqual(counts.native_var1_rows, ["cg-var1-receipt"]);
  assert.deepEqual(counts.native_var1_rows_outside_coreguard, []);
  assert.equal(counts.correctover_rows, 13);
  assert.equal(counts.correctover_native_var1_rows, 0);
  assert.equal(counts.divergence_annotations, 7);

  const pv = prokuraSpec();
  const cv = correctoverSpec();
  for (const row of table.rows) {
    assert.equal(row.layer, "offline_signature_integrity");
    assert.equal(row.feeds, "three_way_boundary_tests");
    if (row.participant === "prokura") {
      const creditRow = pv.rows.find((r) => r.path === row.fixture);
      assert.ok(creditRow, "Prokura row must pin a credit row: " + row.id);
      assert.equal(row.tree_sha256, creditRow.tree_sha256);
      assert.equal(row.files, creditRow.files);
      assert.equal(row.native_var1_fixture, false);
    }
    if (row.participant === "correctover") {
      const creditRow = cv.rows.find((r) => r.path === row.fixture);
      assert.ok(creditRow, "Correctover row must pin a credit row: " + row.id);
      assert.equal(row.tree_sha256, creditRow.tree_sha256);
      assert.equal(row.files, creditRow.files);
      assert.equal(row.evidence_kind, "verifier_divergence_evidence");
      assert.equal(row.native_var1_fixture, false);
      assert.match(row.annotation, /not\b.*native VAR\/1 fixture/i);
      assert.equal(row.credit, creditRow.credit);
    }
    if (row.participant === "coreguard") {
      assert.equal(row.native_var1_fixture, true);
      assert.equal(row.evidence_kind, "native_var1_fixture");
      assert.ok(fs.existsSync(path.join(REPO, row.fixture)));
    }
  }
  assert.equal(table.correctover_divergence_annotations.length, 7);
  for (const annotation of table.correctover_divergence_annotations) {
    assert.equal(annotation.native_var1_fixture, false);
    assert.equal(annotation.evidence_kind, "verifier_divergence_evidence");
    assert.ok(cv.divergence_annotations.some((a) => a.id === annotation.id && a.sha256 === annotation.sha256));
  }

  const cli = run([JOINT_CLI, "--json"]);
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  const parsed = JSON.parse(cli.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.spec, TABLE_SPEC);
  assert.equal(parsed.counts.rows, 22);
  assert.equal(parsed.counts.correctover_native_var1_rows, 0);
  assert.equal(parsed.counts.divergence_annotations, 7);
  assert.equal(parsed.checkouts.prokura, null);
  assert.equal(parsed.checkouts.correctover, null);
  assert.match(parsed.boundary, /not native VAR\/1 fixtures/);
  assert.match(parsed.boundary, /not endorsement/);
  const text = run([JOINT_CLI]);
  assert.equal(text.status, 0, text.stdout + text.stderr);
  assert.match(text.stdout, /JOINT-FIXTURE-TABLE: PASS/);
  assert.match(text.stdout, /rows: 22 \(coreguard=1, prokura=8, correctover=13\)/);
  assert.match(text.stdout, /Correctover rows: 13 divergence evidence \(7 per-vector annotations\), native VAR\/1 rows: 0/);
  assert.equal(run([JOINT_CLI, "--bogus"]).status, 2);

  const missingDir = run([JOINT_CLI, "--prokura-dir", path.join(os.tmpdir(), "no-such-prokura-dir-xyz"), "--correctover-dir", path.join(os.tmpdir(), "no-such-correctover-dir-xyz")]);
  assert.equal(missingDir.status, 1);
  assert.match(missingDir.stdout, /UPSTREAM_DIR_MISSING/);

  const doc = fs.readFileSync(DOC, "utf8");
  assert.ok(doc.includes("## Joint replayable fixture table"));
  assert.ok(doc.includes("node examples/three-way-boundary/joint-fixture-table.mjs"));
  assert.ok(doc.includes("spec/three-way-joint-fixture-table-v0.1.json"));
  assert.ok(doc.includes("native_var1_fixture"));
  assert.ok(doc.includes("cg-var1-receipt"));
  const matrix = matrixSpec();
  for (const cmd of matrix.runnable_checks) assert.ok(doc.includes(cmd), "doc must list runnable check: " + cmd);
  assert.ok(matrix.runnable_checks.includes("node examples/three-way-boundary/correctover-vectors.mjs"));
  assert.ok(matrix.runnable_checks.includes("node examples/three-way-boundary/joint-fixture-table.mjs"));
});

test("joint fixture table: non-native VAR/1 claims, missing annotations, pin drift and gate credit fail by name", () => {
  const table = jointTable();
  const check = (mutated) => checkJointTable(mutated, jointInputs(mutated));

  const nativeCorrectover = structuredClone(table);
  const cvRow = nativeCorrectover.rows.find((r) => r.id === "cv-row-cv-v141-conformance");
  cvRow.native_var1_fixture = true;
  cvRow.evidence_kind = "native_var1_fixture";
  const nativeCvIssues = check(nativeCorrectover);
  assert.ok(nativeCvIssues.includes("NON_NATIVE_CLAIMS_VAR1:cv-row-cv-v141-conformance"), nativeCvIssues.join(","));
  assert.ok(nativeCvIssues.includes("CORRECTOVER_EVIDENCE_KIND_MISMATCH:cv-row-cv-v141-conformance"));
  assert.ok(nativeCvIssues.includes("CORRECTOVER_ROW_CLAIMS_NATIVE_VAR1:cv-row-cv-v141-conformance"));

  const nativeProkura = structuredClone(table);
  nativeProkura.rows.find((r) => r.id === "pv-row-pv-core").native_var1_fixture = true;
  assert.ok(check(nativeProkura).includes("NON_NATIVE_CLAIMS_VAR1:pv-row-pv-core"));

  const cgNotNative = structuredClone(table);
  cgNotNative.rows.find((r) => r.id === "cg-var1-receipt").native_var1_fixture = false;
  const cgIssues = check(cgNotNative);
  assert.ok(cgIssues.includes("CORE_GUARD_ROW_NOT_NATIVE_VAR1:cg-var1-receipt"));
  assert.ok(cgIssues.includes("NATIVE_VAR1_ROW_MISSING"));

  const cvKind = structuredClone(table);
  cvKind.rows.find((r) => r.id === "cv-row-cv-canonicalization-v1").evidence_kind = "native_prokura_format_fixture";
  assert.ok(check(cvKind).includes("CORRECTOVER_EVIDENCE_KIND_MISMATCH:cv-row-cv-canonicalization-v1"));

  const cvNoAnnotation = structuredClone(table);
  cvNoAnnotation.rows.find((r) => r.id === "cv-row-cv-canonicalization-v1").annotation = "offline vector rows";
  assert.ok(check(cvNoAnnotation).includes("CORRECTOVER_ROW_ANNOTATION_MISSING:cv-row-cv-canonicalization-v1"));

  const cvDigest = structuredClone(table);
  cvDigest.rows.find((r) => r.id === "cv-row-cv-mustfail-v1").tree_sha256 = "c".repeat(64);
  assert.ok(check(cvDigest).includes("CORRECTOVER_ROW_PIN_MISMATCH:cv-row-cv-mustfail-v1"));

  const cvCredit = structuredClone(table);
  cvCredit.rows.find((r) => r.id === "cv-row-cv-mustfail-v1").credit = "someone else";
  assert.ok(check(cvCredit).includes("CORRECTOVER_ROW_CREDIT_MISSING:cv-row-cv-mustfail-v1"));

  const cvSource = structuredClone(table);
  cvSource.rows.find((r) => r.id === "cv-row-cv-mustfail-v1").source_spec = PROKURA_CREDIT_REL;
  assert.ok(check(cvSource).includes("CORRECTOVER_ROW_SOURCE_SPEC_MISMATCH:cv-row-cv-mustfail-v1"));

  const cvDropped = structuredClone(table);
  cvDropped.rows = cvDropped.rows.filter((r) => r.id !== "cv-row-cv-mustfail-v1");
  assert.ok(check(cvDropped).includes("CORRECTOVER_ROW_COUNT_MISMATCH"));

  const pvDigest = structuredClone(table);
  pvDigest.rows.find((r) => r.id === "pv-row-pv-core").tree_sha256 = "d".repeat(64);
  assert.ok(check(pvDigest).includes("PROKURA_ROW_PIN_MISMATCH:pv-row-pv-core"));

  const pvCount = structuredClone(table);
  pvCount.rows = pvCount.rows.filter((r) => r.id !== "pv-row-pv-core");
  assert.ok(check(pvCount).includes("PROKURA_ROW_COUNT_MISMATCH"));

  const gateLayer = structuredClone(table);
  gateLayer.rows.find((r) => r.id === "cv-row-cv-mustfail-v1").layer = "gate_decision";
  assert.ok(check(gateLayer).includes("ROW_LAYER_NOT_OFFLINE:cv-row-cv-mustfail-v1"));

  const wrongFeeds = structuredClone(table);
  wrongFeeds.rows.find((r) => r.id === "cv-row-cv-mustfail-v1").feeds = "gate_decision";
  assert.ok(check(wrongFeeds).includes("ROW_FEEDS_MISMATCH:cv-row-cv-mustfail-v1"));

  const unknownParticipant = structuredClone(table);
  unknownParticipant.rows.find((r) => r.id === "cv-row-cv-mustfail-v1").participant = "someone";
  assert.ok(check(unknownParticipant).includes("ROW_PARTICIPANT_UNKNOWN:cv-row-cv-mustfail-v1"));

  const cgFixture = structuredClone(table);
  cgFixture.rows.find((r) => r.id === "cg-var1-receipt").fixture = "examples/missing.json";
  assert.ok(check(cgFixture).includes("CORE_GUARD_FIXTURE_MISSING:cg-var1-receipt"));

  const annNative = structuredClone(table);
  annNative.correctover_divergence_annotations[0].native_var1_fixture = true;
  assert.ok(check(annNative).includes("DIVERGENCE_ANNOTATION_CLAIMS_NATIVE_VAR1:cv-div-identity-accept"));

  const annDigest = structuredClone(table);
  annDigest.correctover_divergence_annotations[0].sha256 = "e".repeat(64);
  assert.ok(check(annDigest).includes("DIVERGENCE_ANNOTATION_MISMATCH:cv-div-identity-accept"));

  const annDropped = structuredClone(table);
  annDropped.correctover_divergence_annotations.pop();
  assert.ok(check(annDropped).includes("DIVERGENCE_ANNOTATION_COUNT_MISMATCH"));

  const annOutside = structuredClone(table);
  annOutside.correctover_divergence_annotations[0].path = "vectors/elsewhere/input.json";
  assert.ok(check(annOutside).includes("DIVERGENCE_ANNOTATION_NOT_IN_ROWS:cv-div-identity-accept"));

  const annOwner = structuredClone(table);
  annOwner.correctover_divergence_annotations[0].path = "fixtures/a.json";
  const ownerIssues = check(annOwner);
  assert.ok(ownerIssues.includes("DIVERGENCE_ANNOTATION_MISMATCH:cv-div-identity-accept"));
  assert.ok(ownerIssues.includes("DIVERGENCE_ANNOTATION_NOT_IN_ROWS:cv-div-identity-accept"));

  const cvParticipant = structuredClone(table);
  const cvPart = cvParticipant.participants.find((p) => p.id === "correctover");
  cvPart.native_var1_fixture = true;
  cvPart.annotation = "native approval receipts";
  delete cvPart.credit_spec;
  const partIssues = check(cvParticipant);
  assert.ok(partIssues.includes("PARTICIPANT_CLAIMS_NATIVE_VAR1:correctover"));
  assert.ok(partIssues.includes("PARTICIPANT_ANNOTATION_MISSING:correctover"));
  assert.ok(partIssues.includes("PARTICIPANT_CREDIT_SPEC_MISMATCH:correctover"));

  const pvCommit = structuredClone(table);
  pvCommit.participants.find((p) => p.id === "prokura").commit = "f".repeat(40);
  assert.ok(check(pvCommit).includes("PARTICIPANT_COMMIT_MISMATCH:prokura"));

  const missingCvParticipant = structuredClone(table);
  missingCvParticipant.participants = missingCvParticipant.participants.filter((p) => p.id !== "correctover");
  assert.ok(check(missingCvParticipant).includes("PARTICIPANT_MISSING:correctover"));
  assert.ok(check(missingCvParticipant).includes("CORRECTOVER_ROW_CREDIT_MISSING:cv-row-cv-mustfail-v1") === false);

  const badStatus = structuredClone(table);
  badStatus.status = "A joint table";
  const statusIssues = check(badStatus);
  assert.ok(statusIssues.includes("TABLE_SOURCE_MISSING"));
  assert.ok(statusIssues.includes("TABLE_NO_COPY_NOTE_MISSING"));

  const noRules = structuredClone(table);
  noRules.annotation_rules = ["rows are pinned"];
  assert.ok(check(noRules).includes("TABLE_ANNOTATION_RULE_MISSING"));

  const wrongLayer = structuredClone(table);
  wrongLayer.layer = "gate_decision";
  assert.ok(check(wrongLayer).includes("TABLE_LAYER_NOT_OFFLINE"));

  const matrix = matrixSpec();
  const matrixNative = structuredClone(matrix);
  matrixNative.layers.find((l) => l.id === "offline_signature_integrity").participants.find((p) => p.stack === "Correctover").native_var1_fixture = true;
  assert.ok(checkJointTable(table, { ...jointInputs(table), matrix: matrixNative }).includes("MATRIX_CORRECTOVER_CLAIMS_NATIVE_VAR1"));

  const matrixGate = structuredClone(matrix);
  matrixGate.layers.find((l) => l.id === "gate_decision").participants.find((p) => p.stack === "Prokura hosted gate").covered_by_offline_verifiers = true;
  assert.ok(checkJointTable(table, { ...jointInputs(table), matrix: matrixGate }).includes("MATRIX_HOSTED_GATE_CREDITED:Prokura hosted gate"));

  const matrixCredit = structuredClone(matrix);
  delete matrixCredit.layers.find((l) => l.id === "offline_signature_integrity").participants.find((p) => p.stack === "Correctover").fixture_credit;
  assert.ok(checkJointTable(table, { ...jointInputs(table), matrix: matrixCredit }).includes("MATRIX_CORRECTOVER_CREDIT_MISMATCH"));

  const matrixProkura = structuredClone(matrix);
  delete matrixProkura.layers.find((l) => l.id === "offline_signature_integrity").participants.find((p) => p.stack === "Prokura").fixture_credit;
  assert.ok(checkJointTable(table, { ...jointInputs(table), matrix: matrixProkura }).includes("MATRIX_PROKURA_CREDIT_MISMATCH"));
});

test("joint fixture table: tree digest rule is path-order independent and shared by both credit checkers", () => {
  const entriesA = [{ path: "b.json", bytes: Buffer.from("b") }, { path: "a.json", bytes: Buffer.from("a") }];
  const entriesB = [...entriesA].reverse();
  const a = correctoverTreeDigest(entriesA);
  const b = prokuraTreeDigest(entriesB);
  assert.equal(a.digest, b.digest);
  assert.deepEqual(a.filePaths, ["a.json", "b.json"]);
  assert.equal(a.files, 2);
  assert.equal(CORRECTOVER_CREDIT_REL, "spec/correctover-vector-credit-v0.1.json");
  assert.equal(PROKURA_CREDIT_REL, "spec/prokura-verify-fixture-credit-v0.1.json");
});
