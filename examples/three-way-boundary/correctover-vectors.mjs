#!/usr/bin/env node
/**
 * Credited Correctover vector rows (verifier-divergence evidence).
 *
 * Reads spec/correctover-vector-credit-v0.1.json and checks two things:
 *   1. The credit spec and the three-way boundary matrix agree: Correctover
 *      rows stay on the offline signature/integrity layer, carry the CC0/MIT
 *      licence pair and the public comment that supplied them, are annotated
 *      as verifier-divergence evidence feeding the three-way boundary tests,
 *      and are never credited as native VAR/1 approval fixtures. No Correctover
 *      vector bytes are copied into this repository.
 *   2. With --dir <checkout>, a local clone of
 *      DSHCorrectover/ccs-conformance-vectors matches the pinned commit,
 *      LICENSE / checkers/LICENSE headers, manifest version, row file lists,
 *      tree digests and per-vector divergence annotations.
 *
 * Optional check only; CoreGuard CI never clones upstream. It does not run
 * Correctover code and does not claim endorsement or partnership.
 *
 * Usage: node examples/three-way-boundary/correctover-vectors.mjs [--json]
 *          [--dir <ccs-conformance-vectors checkout>]
 * Exit: 0 OK, 1 mismatch, 2 usage/read error.
 */
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.join(HERE, "..", "..");
export const CREDIT_REL = "spec/correctover-vector-credit-v0.1.json";
export const CREDIT_PATH = path.join(REPO, CREDIT_REL);
export const MATRIX_PATH = path.join(REPO, "spec", "three-way-boundary-matrix-v0.1.json");
export const CREDIT_SPEC = "CG-CORRECTOVER-VECTOR-CREDIT/1";
export const CORRECTOVER_REPO = "DSHCorrectover/ccs-conformance-vectors";
export const CORRECTOVER_COMMIT = "dfdc80d423d98752c9b05bbd170c403d39848e23";
export const CORRECTOVER_CREDIT_COMMENT = "8093579243";
export const CORRECTOVER_EVIDENCE_KIND = "verifier_divergence_evidence";
export const CORRECTOVER_FEEDS = "three_way_boundary_tests";
const HEX64 = /^[0-9a-f]{64}$/;
const COMMIT_RE = /^[0-9a-f]{40}$/;

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const posix = (p) => p.split(path.sep).join("/");

/** Digest rule: sha256 of "<file sha256>  <repo-relative path>\n" lines, path-sorted. */
export function treeDigest(entries) {
  const sorted = [...entries]
    .map((e) => ({ path: posix(e.path), bytes: e.bytes }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const manifest = sorted.map((e) => `${sha256(e.bytes)}  ${e.path}\n`).join("");
  return {
    files: sorted.length,
    filePaths: sorted.map((e) => e.path),
    digest: sha256(Buffer.from(manifest, "utf8")),
  };
}

function listRowFiles(dir, row) {
  const abs = path.join(dir, row.path);
  if (!fs.existsSync(abs)) return null;
  const out = [];
  const walk = (folder) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(posix(path.relative(dir, full)));
    }
  };
  walk(abs);
  return out.sort();
}

/** Check the credit spec itself, optionally against the boundary matrix. */
export function checkCreditSpec(spec, matrix, { repo = REPO } = {}) {
  const issues = [];
  if (!spec || typeof spec !== "object") return ["CREDIT_SPEC_MISSING"];
  if (spec.spec !== CREDIT_SPEC) issues.push("CREDIT_SPEC_MISMATCH");
  const upstream = spec.upstream ?? {};
  if (upstream.repo !== CORRECTOVER_REPO) issues.push("UPSTREAM_REPO_MISMATCH");
  if (!COMMIT_RE.test(String(upstream.commit ?? ""))) issues.push("UPSTREAM_COMMIT_INVALID");
  if (upstream.license_vector_data !== "CC0-1.0") issues.push("UPSTREAM_DATA_LICENSE_MISMATCH");
  if (upstream.license_checker !== "MIT") issues.push("UPSTREAM_CHECKER_LICENSE_MISMATCH");
  if (spec.layer !== "offline_signature_integrity") issues.push("CREDIT_LAYER_NOT_OFFLINE");
  if (spec.evidence_kind !== CORRECTOVER_EVIDENCE_KIND) issues.push("CREDIT_EVIDENCE_KIND_MISMATCH");
  if (spec.native_var1_fixture !== false) issues.push("CREDIT_CLAIMS_NATIVE_VAR1");
  if (spec.feeds !== CORRECTOVER_FEEDS) issues.push("CREDIT_FEEDS_MISMATCH");
  if (typeof spec.credit_line !== "string" || !/not native VAR\/1/i.test(spec.credit_line) || !/not copied/i.test(spec.credit_line)) {
    issues.push("CREDIT_LINE_MISSING");
  }
  const comments = spec.credit?.comments ?? {};
  if (!Object.hasOwn(comments, CORRECTOVER_CREDIT_COMMENT)) issues.push("CREDIT_SOURCE_MISSING:" + CORRECTOVER_CREDIT_COMMENT);
  if (!Array.isArray(spec.does_not_cover) || !spec.does_not_cover.some((s) => /native VAR\/1/i.test(s))) {
    issues.push("NATIVE_VAR1_NOT_EXCLUDED");
  }
  if (!Array.isArray(spec.does_not_cover) || !spec.does_not_cover.some((s) => /hosted gate/i.test(s))) {
    issues.push("HOSTED_GATE_NOT_SEPARATED");
  }
  if (!Array.isArray(spec.does_not_cover) || !spec.does_not_cover.some((s) => /independent clock/i.test(s))) {
    issues.push("CLOCK_NOT_SEPARATED");
  }
  const measured = spec.measured ?? {};
  if (measured.commit !== upstream.commit) issues.push("MEASURED_COMMIT_MISMATCH");
  const checks = Array.isArray(measured.checks) ? measured.checks : [];
  if (checks.length === 0) issues.push("MEASURED_CHECKS_MISSING");
  for (const [index, check] of checks.entries()) {
    if (typeof check?.command !== "string" || !Number.isInteger(check?.exit)) {
      issues.push("MEASURED_CHECK_INVALID:" + index);
      continue;
    }
    if (check.exit !== 0 && (typeof check.note !== "string" || check.note.length === 0)) {
      issues.push("MEASURED_NONZERO_EXIT_UNEXPLAINED:" + check.command);
    }
  }

  const rows = Array.isArray(spec.rows) ? spec.rows : [];
  if (rows.length === 0) issues.push("ROWS_MISSING");
  const ids = rows.map((r) => r?.id);
  if (new Set(ids).size !== ids.length) issues.push("DUPLICATE_ROW_ID");
  const allRowFiles = new Set();
  for (const row of rows) {
    const label = String(row?.id ?? "?");
    for (const field of ["path", "covers", "tree_sha256", "license", "credit", "replay"]) {
      if (typeof row?.[field] !== "string" || row[field].length === 0) {
        issues.push(`ROW_FIELD_MISSING:${label}:${field}`);
      }
    }
    if (row?.layer !== "offline_signature_integrity") issues.push("ROW_LAYER_NOT_OFFLINE:" + label);
    if (row?.stack !== "Correctover") issues.push("ROW_STACK_NOT_CORRECTOVER:" + label);
    if (row?.evidence_kind !== CORRECTOVER_EVIDENCE_KIND) issues.push("ROW_EVIDENCE_KIND_MISMATCH:" + label);
    if (row?.native_var1_fixture !== false) issues.push("ROW_CLAIMS_NATIVE_VAR1:" + label);
    if (row?.feeds !== CORRECTOVER_FEEDS) issues.push("ROW_FEEDS_MISMATCH:" + label);
    if (typeof row?.license !== "string" || !/CC0-1\.0/.test(row.license) || !/MIT/.test(row.license)) {
      issues.push("ROW_LICENSE_MISSING:" + label);
    }
    if (!Array.isArray(row?.does_not_cover) || !row.does_not_cover.some((s) => /native VAR\/1/i.test(s))) {
      issues.push("ROW_NATIVE_VAR1_NOT_EXCLUDED:" + label);
    }
    if (!Array.isArray(row?.does_not_cover) || !row.does_not_cover.some((s) => /hosted gate/i.test(s))) {
      issues.push("ROW_HOSTED_GATE_NOT_SEPARATED:" + label);
    }
    if (!Array.isArray(row?.does_not_cover) || !row.does_not_cover.some((s) => /independent clock/i.test(s))) {
      issues.push("ROW_CLOCK_NOT_SEPARATED:" + label);
    }
    if (typeof row?.credit !== "string" || !row.credit.includes("dfdc80d4") || !row.credit.includes(CORRECTOVER_CREDIT_COMMENT)) {
      issues.push("ROW_CREDIT_SOURCE_MISSING:" + label);
    }
    const filePaths = Array.isArray(row?.file_paths) ? row.file_paths : null;
    if (!filePaths || filePaths.length === 0) issues.push("ROW_FILE_LIST_MISSING:" + label);
    if (filePaths && row.files !== filePaths.length) issues.push("ROW_FILES_COUNT_MISMATCH:" + label);
    if (!HEX64.test(String(row?.tree_sha256 ?? ""))) issues.push("ROW_TREE_DIGEST_INVALID:" + label);
    const manifests = Array.isArray(row?.manifests) ? row.manifests : [];
    if (!Array.isArray(row?.manifests)) issues.push("ROW_MANIFESTS_FIELD_MISSING:" + label);
    for (const manifest of manifests) {
      if (filePaths && !filePaths.includes(manifest)) issues.push(`ROW_MANIFEST_NOT_LISTED:${label}:${manifest}`);
    }
    for (const file of filePaths ?? []) {
      if (/(^|\/)(manifest\.json|vectors\.jsonl|SHA256SUMS\.txt)$/.test(file) && !manifests.includes(file)) {
        issues.push(`ROW_MANIFEST_NOT_DECLARED:${label}:${file}`);
      }
    }
    for (const file of filePaths ?? []) {
      allRowFiles.add(file);
      if (typeof row?.path !== "string" || !file.startsWith(row.path)) issues.push(`ROW_FILE_OUTSIDE_PATH:${label}:${file}`);
      if (fs.existsSync(path.join(repo, file))) issues.push("CORRECTOVER_VECTOR_VENDORED:" + file);
    }
  }

  const annotations = Array.isArray(spec.divergence_annotations) ? spec.divergence_annotations : [];
  if (annotations.length === 0) issues.push("DIVERGENCE_ANNOTATIONS_MISSING");
  const annIds = annotations.map((a) => a?.id);
  if (new Set(annIds).size !== annIds.length) issues.push("DUPLICATE_ANNOTATION_ID");
  for (const annotation of annotations) {
    const label = String(annotation?.id ?? "?");
    for (const field of ["set", "vector", "path", "divergence"]) {
      if (typeof annotation?.[field] !== "string" || annotation[field].length === 0) {
        issues.push(`ANNOTATION_FIELD_MISSING:${label}:${field}`);
      }
    }
    if (!HEX64.test(String(annotation?.sha256 ?? ""))) issues.push("ANNOTATION_DIGEST_INVALID:" + label);
    if (annotation?.evidence_kind !== CORRECTOVER_EVIDENCE_KIND) issues.push("ANNOTATION_EVIDENCE_KIND_MISMATCH:" + label);
    if (annotation?.native_var1_fixture !== false) issues.push("ANNOTATION_CLAIMS_NATIVE_VAR1:" + label);
    if (annotation?.feeds !== CORRECTOVER_FEEDS) issues.push("ANNOTATION_FEEDS_MISMATCH:" + label);
    if (typeof annotation?.path !== "string" || !allRowFiles.has(annotation.path)) issues.push("ANNOTATION_PATH_NOT_IN_ROWS:" + label);
  }

  if (matrix !== undefined && matrix !== null) issues.push(...checkMatrixLink(spec, matrix));
  return issues;
}

/** The boundary matrix must point at this credit spec on the offline layer only. */
export function checkMatrixLink(spec, matrix) {
  const issues = [];
  const offline = (matrix?.layers ?? []).find((l) => l.id === "offline_signature_integrity");
  const row = (offline?.participants ?? []).find((p) => p.stack === "Correctover");
  if (!row) return ["MATRIX_CORRECTOVER_OFFLINE_MISSING"];
  if (row.fixture_credit !== CREDIT_REL) issues.push("MATRIX_CREDIT_REF_MISMATCH");
  if (row.fixture_repo !== CORRECTOVER_REPO) issues.push("MATRIX_CREDIT_REPO_MISMATCH");
  if (row.fixture_rows !== (spec?.rows ?? []).length) issues.push("MATRIX_CREDIT_ROW_COUNT_MISMATCH");
  if (row.evidence_kind !== CORRECTOVER_EVIDENCE_KIND) issues.push("MATRIX_EVIDENCE_KIND_MISMATCH");
  if (row.native_var1_fixture !== false) issues.push("MATRIX_CLAIMS_NATIVE_VAR1");
  if (typeof row.source !== "string" || !row.source.includes(CORRECTOVER_CREDIT_COMMENT)) {
    issues.push("MATRIX_CREDIT_SOURCE_MISSING");
  }
  for (const layer of matrix?.layers ?? []) {
    if (layer.id === "offline_signature_integrity") continue;
    for (const participant of layer.participants ?? []) {
      if (/^Correctover/.test(participant.stack ?? "") && participant.covered_by_offline_verifiers === true) {
        issues.push("MATRIX_HOSTED_GATE_CREDITED");
      }
    }
  }
  for (const role of matrix?.layers ?? []) {
    for (const participant of role.participants ?? []) {
      if (role.id === "gate_decision" && /^Correctover/.test(participant.stack ?? "") && participant.covered_by_offline_verifiers !== false) {
        issues.push("MATRIX_GATE_CREDIT_NOT_FALSE");
      }
    }
  }
  return issues;
}

/**
 * Verify a local upstream checkout against the pinned credit spec.
 * Does not install dependencies and does not run upstream code.
 */
export function verifyCheckout(dir, spec, { requireCommit = true } = {}) {
  const issues = [];
  const facts = { dir, commit: null, version: null, rows: 0, files: 0, annotations: 0, commitCheck: "skipped" };
  if (!dir || !fs.existsSync(dir)) return { issues: ["UPSTREAM_DIR_MISSING"], facts };
  const upstream = spec?.upstream ?? {};
  const licenseFile = path.join(dir, upstream.license_file ?? "LICENSE");
  if (!fs.existsSync(licenseFile)) {
    issues.push("UPSTREAM_LICENSE_FILE_MISSING");
  } else {
    const text = fs.readFileSync(licenseFile, "utf8");
    if (!/Creative Commons/.test(text) || !/CC0 1\.0 Universal/.test(text)) issues.push("UPSTREAM_LICENSE_TEXT_MISMATCH");
  }
  const checkerLicenseFile = path.join(dir, upstream.checker_license_file ?? "checkers/LICENSE");
  if (!fs.existsSync(checkerLicenseFile)) {
    issues.push("UPSTREAM_CHECKER_LICENSE_MISSING");
  } else if (!/^MIT License/.test(fs.readFileSync(checkerLicenseFile, "utf8"))) {
    issues.push("UPSTREAM_CHECKER_LICENSE_TEXT_MISMATCH");
  }
  const manifestFile = path.join(dir, upstream.manifest_file ?? "pyproject.toml");
  if (!fs.existsSync(manifestFile)) {
    issues.push("UPSTREAM_MANIFEST_MISSING");
  } else {
    const text = fs.readFileSync(manifestFile, "utf8");
    const version = /^version\s*=\s*"([^"]+)"/m.exec(text)?.[1] ?? null;
    facts.version = version;
    if (version !== upstream.version) issues.push("UPSTREAM_VERSION_MISMATCH");
    if (!/^license\s*=\s*"MIT"/m.test(text)) issues.push("UPSTREAM_MANIFEST_LICENSE_MISMATCH");
  }
  if (requireCommit || fs.existsSync(path.join(dir, ".git"))) {
    const head = spawnSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" });
    const sha = (head.stdout ?? "").trim();
    if (head.status !== 0 || !COMMIT_RE.test(sha)) {
      issues.push("UPSTREAM_COMMIT_UNAVAILABLE");
      facts.commitCheck = "unavailable";
    } else {
      facts.commit = sha;
      facts.commitCheck = "checked";
      if (sha !== upstream.commit) issues.push("UPSTREAM_COMMIT_MISMATCH:" + sha);
    }
  }

  const rows = Array.isArray(spec?.rows) ? spec.rows : [];
  const assigned = new Set();
  for (const row of rows) {
    const label = String(row?.id ?? "?");
    const onDisk = listRowFiles(dir, row);
    if (onDisk === null) {
      issues.push("ROW_PATH_MISSING:" + label);
      continue;
    }
    const listed = [...(row.file_paths ?? [])].sort();
    const missing = listed.filter((f) => !onDisk.includes(f));
    const extra = onDisk.filter((f) => !listed.includes(f));
    for (const f of missing) issues.push(`ROW_FILE_MISSING:${label}:${f}`);
    for (const f of extra) issues.push(`ROW_EXTRA_FILE:${label}:${f}`);
    const entries = [];
    for (const f of listed) {
      const abs = path.join(dir, f);
      if (!fs.existsSync(abs)) continue;
      entries.push({ path: f, bytes: fs.readFileSync(abs) });
      assigned.add(f);
    }
    const computed = treeDigest(entries);
    if (computed.digest !== row.tree_sha256) issues.push("ROW_TREE_DIGEST_MISMATCH:" + label);
    if (entries.length !== row.files) issues.push("ROW_CHECKED_COUNT_MISMATCH:" + label);
    for (const manifest of row.manifests ?? []) {
      if (!fs.existsSync(path.join(dir, manifest))) issues.push(`ROW_MANIFEST_FILE_MISSING:${label}:${manifest}`);
    }
    facts.rows += 1;
    facts.files += entries.length;
  }

  for (const annotation of spec?.divergence_annotations ?? []) {
    const label = String(annotation?.id ?? "?");
    const abs = path.join(dir, annotation.path ?? "");
    if (!annotation.path || !fs.existsSync(abs)) {
      issues.push("ANNOTATION_FILE_MISSING:" + label);
      continue;
    }
    const digest = sha256(fs.readFileSync(abs));
    if (digest !== annotation.sha256) issues.push("ANNOTATION_DIGEST_MISMATCH:" + label);
    facts.annotations += 1;
  }

  const walkRoots = (folder, out = []) => {
    if (!fs.existsSync(folder)) return out;
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) walkRoots(full, out);
      else out.push(posix(path.relative(dir, full)));
    }
    return out;
  };
  const roots = Array.isArray(upstream.paths) && upstream.paths.length > 0 ? upstream.paths : ["vectors/"];
  const vectorFiles = [...new Set(roots.flatMap((root) => walkRoots(path.join(dir, root))))].sort();
  const unassigned = new Set(Array.isArray(spec?.unassigned_files) ? spec.unassigned_files : []);
  for (const f of vectorFiles) {
    if (!assigned.has(f) && !unassigned.has(f)) issues.push("UNASSIGNED_VECTOR_FILE:" + f);
  }
  for (const f of unassigned) {
    if (!vectorFiles.includes(f)) issues.push("DECLARED_UNASSIGNED_FILE_MISSING:" + f);
  }
  facts.vectorTreeFiles = vectorFiles.length;
  return { issues, facts };
}

export function loadSpec() {
  return JSON.parse(fs.readFileSync(CREDIT_PATH, "utf8"));
}

function usage() {
  process.stderr.write("usage: correctover-vectors.mjs [--json] [--dir <ccs-conformance-vectors checkout>]\n");
  return 2;
}

function main(argv) {
  let json = false;
  let dir = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") json = true;
    else if (arg === "--dir") {
      dir = argv[i + 1];
      i += 1;
      if (!dir) return usage();
    } else return usage();
  }
  let spec;
  let matrix;
  try {
    spec = loadSpec();
    matrix = JSON.parse(fs.readFileSync(MATRIX_PATH, "utf8"));
  } catch (error) {
    process.stderr.write("cannot read input: " + error.message + "\n");
    return 2;
  }
  const issues = checkCreditSpec(spec, matrix);
  let checkout = null;
  if (dir) {
    checkout = verifyCheckout(path.resolve(dir), spec);
    issues.push(...checkout.issues);
  }
  const rows = spec.rows ?? [];
  const result = {
    ok: issues.length === 0,
    issues,
    spec: spec.spec,
    upstream: {
      repo: spec.upstream?.repo,
      commit: spec.upstream?.commit,
      version: spec.upstream?.version,
      license: spec.upstream?.license,
    },
    layer: spec.layer,
    evidence_kind: spec.evidence_kind,
    native_var1_fixture: spec.native_var1_fixture,
    feeds: spec.feeds,
    rows: rows.map((r) => ({ id: r.id, path: r.path, files: r.files, tree_sha256: r.tree_sha256, evidence_kind: r.evidence_kind, native_var1_fixture: r.native_var1_fixture })),
    files: rows.reduce((sum, r) => sum + (r.files ?? 0), 0),
    divergence_annotations: (spec.divergence_annotations ?? []).map((a) => ({ id: a.id, vector: a.vector, path: a.path, sha256: a.sha256, native_var1_fixture: a.native_var1_fixture })),
    measured: spec.measured,
    checkout: checkout ? { dir: checkout.facts.dir, ok: checkout.issues.length === 0, ...checkout.facts } : null,
    boundary:
      "Pins Correctover vector names, hashes and annotations only. Rows are verifier-divergence evidence feeding the three-way boundary tests, never native VAR/1 fixtures. No vector bytes copied; no Correctover code run. Credit is not endorsement, adoption, certification or partnership.",
  };
  if (json) process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  else {
    process.stdout.write(
      "CORRECTOVER-VECTOR-CREDIT: " + (result.ok ? "PASS" : "FAIL") + "\n" +
        "  upstream: " + result.upstream.repo + "@" + String(result.upstream.commit).slice(0, 8) +
        " (" + result.upstream.license + ", v" + result.upstream.version + ")\n" +
        "  rows: " + rows.length + " (" + result.files + " files, tree digests only), annotations: " + result.divergence_annotations.length + "\n" +
        "  annotation: evidence_kind=" + result.evidence_kind + ", native_var1_fixture=" + result.native_var1_fixture + ", feeds=" + result.feeds + "\n" +
        (checkout
          ? "  checkout: " + (checkout.issues.length === 0 ? "MATCH" : "MISMATCH") + " (" + checkout.facts.rows + " rows, " +
            checkout.facts.files + " files, " + checkout.facts.annotations + " annotations, commit check " + checkout.facts.commitCheck + ")\n"
          : "") +
        (result.ok ? "" : "  issues: " + issues.join("; ") + "\n"),
    );
  }
  return result.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
