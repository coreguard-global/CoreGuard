#!/usr/bin/env node
/**
 * Credited Prokura offline fixture rows.
 *
 * Reads spec/prokura-verify-fixture-credit-v0.1.json and checks two things:
 *   1. The credit spec and the three-way boundary matrix agree: Prokura's
 *      offline fixtures stay on the offline signature/integrity layer, carry
 *      the Apache-2.0 licence and the public comment that supplied them, and
 *      no Prokura fixture bytes are copied into this repository.
 *   2. With --dir <checkout>, a local clone of prokura-network/prokura-verify
 *      matches the pinned commit, licence, manifest version, file list and
 *      tree digests. Optional check only; CoreGuard CI never clones upstream.
 *
 * It does not run Prokura code and does not claim endorsement or partnership.
 *
 * Usage: node examples/three-way-boundary/prokura-fixtures.mjs [--json]
 *          [--dir <prokura-verify checkout>]
 * Exit: 0 OK, 1 mismatch, 2 usage/read error.
 */
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.join(HERE, "..", "..");
export const CREDIT_REL = "spec/prokura-verify-fixture-credit-v0.1.json";
export const CREDIT_PATH = path.join(REPO, CREDIT_REL);
export const MATRIX_PATH = path.join(REPO, "spec", "three-way-boundary-matrix-v0.1.json");
export const CREDIT_SPEC = "CG-PROKURA-FIXTURE-CREDIT/1";
export const PROKURA_REPO = "prokura-network/prokura-verify";
export const PROKURA_LICENSE = "Apache-2.0";
export const PROKURA_CREDIT_COMMENT = "8089087256";
export const PROKURA_FIXTURE_COMMENT = "8038467484";
export const COMMANDS = {
  typescript: "cd verifier/typescript && npm install && npm test",
  python: "cd verifier/python && pip install -e '.[test]' && pytest",
};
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

/** List row files on disk for one row scope. */
function listRowFiles(dir, row) {
  const abs = path.join(dir, row.path);
  if (!fs.existsSync(abs)) return null;
  const out = [];
  if (row.scope === "top-level-json") {
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".json")) out.push(posix(path.join(row.path, entry.name)));
    }
  } else {
    const walk = (folder) => {
      for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
        const full = path.join(folder, entry.name);
        if (entry.isDirectory()) walk(full);
        else out.push(posix(path.relative(dir, full)));
      }
    };
    walk(abs);
  }
  return out.sort();
}

/** Check the credit spec itself, optionally against the boundary matrix. */
export function checkCreditSpec(spec, matrix, { repo = REPO } = {}) {
  const issues = [];
  if (!spec || typeof spec !== "object") return ["CREDIT_SPEC_MISSING"];
  if (spec.spec !== CREDIT_SPEC) issues.push("CREDIT_SPEC_MISMATCH");
  const upstream = spec.upstream ?? {};
  if (upstream.repo !== PROKURA_REPO) issues.push("UPSTREAM_REPO_MISMATCH");
  if (upstream.license !== PROKURA_LICENSE) issues.push("UPSTREAM_LICENSE_MISMATCH");
  if (!COMMIT_RE.test(String(upstream.commit ?? ""))) issues.push("UPSTREAM_COMMIT_INVALID");
  if (spec.layer !== "offline_signature_integrity") issues.push("CREDIT_LAYER_NOT_OFFLINE");
  for (const key of ["typescript", "python"]) {
    if (spec.commands?.[key] !== COMMANDS[key]) issues.push("PROKURA_COMMAND_MISMATCH:" + key);
  }
  const comments = spec.credit?.comments ?? {};
  for (const id of [PROKURA_CREDIT_COMMENT, PROKURA_FIXTURE_COMMENT]) {
    if (!Object.hasOwn(comments, id)) issues.push("CREDIT_SOURCE_MISSING:" + id);
  }
  if (!Array.isArray(spec.does_not_cover) || !spec.does_not_cover.some((s) => /hosted Prokura gate/i.test(s))) {
    issues.push("HOSTED_GATE_NOT_SEPARATED");
  }
  if (!Array.isArray(spec.does_not_cover) || !spec.does_not_cover.some((s) => /independent clock/i.test(s))) {
    issues.push("CLOCK_NOT_SEPARATED");
  }
  if (typeof spec.credit_line !== "string" || !/not copied/i.test(spec.credit_line)) {
    issues.push("CREDIT_LINE_MISSING");
  }
  const measured = spec.measured ?? {};
  for (const key of ["typescript", "python"]) {
    const m = measured[key];
    if (!m || typeof m !== "object") {
      issues.push("MEASURED_MISSING:" + key);
      continue;
    }
    if (m.command !== COMMANDS[key]) issues.push("MEASURED_COMMAND_MISMATCH:" + key);
    if (!Number.isInteger(m.passing) || m.passing <= 0) issues.push("MEASURED_PASSING_INVALID:" + key);
    if (m.failing !== 0) issues.push("MEASURED_FAILING_NONZERO:" + key);
  }
  if (measured.commit !== upstream.commit) issues.push("MEASURED_COMMIT_MISMATCH");

  const rows = Array.isArray(spec.rows) ? spec.rows : [];
  if (rows.length === 0) issues.push("ROWS_MISSING");
  const ids = rows.map((r) => r?.id);
  if (new Set(ids).size !== ids.length) issues.push("DUPLICATE_ROW_ID");
  const unassigned = new Set(Array.isArray(spec.unassigned_files) ? spec.unassigned_files : []);
  if (unassigned.size === 0) issues.push("UNASSIGNED_FILES_NOT_DECLARED");
  for (const row of rows) {
    const label = String(row?.id ?? "?");
    for (const field of ["path", "discussion", "tree_sha256", "license", "credit"]) {
      if (typeof row?.[field] !== "string" || row[field].length === 0) {
        issues.push(`ROW_FIELD_MISSING:${label}:${field}`);
      }
    }
    if (row?.stack !== "Prokura") issues.push("ROW_STACK_NOT_PROKURA:" + label);
    if (row?.layer !== "offline_signature_integrity") issues.push("ROW_LAYER_NOT_OFFLINE:" + label);
    if (row?.license !== PROKURA_LICENSE) issues.push("ROW_LICENSE_MISSING:" + label);
    if (!Array.isArray(row?.does_not_cover) || !row.does_not_cover.some((s) => /hosted Prokura gate/i.test(s))) {
      issues.push("ROW_HOSTED_GATE_NOT_SEPARATED:" + label);
    }
    if (!Array.isArray(row?.does_not_cover) || !row.does_not_cover.some((s) => /independent clock/i.test(s))) {
      issues.push("ROW_CLOCK_NOT_SEPARATED:" + label);
    }
    if (typeof row?.credit !== "string" || !row.credit.includes(PROKURA_CREDIT_COMMENT)) {
      issues.push("ROW_CREDIT_SOURCE_MISSING:" + label);
    }
    if (!Array.isArray(row?.covers) || row.covers.length === 0) issues.push("ROW_COVERS_MISSING:" + label);
    const filePaths = Array.isArray(row?.file_paths) ? row.file_paths : null;
    if (!filePaths || filePaths.length === 0) issues.push("ROW_FILE_LIST_MISSING:" + label);
    if (filePaths && row.files !== filePaths.length) issues.push("ROW_FILES_COUNT_MISMATCH:" + label);
    if (!HEX64.test(String(row?.tree_sha256 ?? ""))) issues.push("ROW_TREE_DIGEST_INVALID:" + label);
    for (const key of ["typescript", "python"]) {
      if (row?.commands?.[key] !== COMMANDS[key]) issues.push(`ROW_COMMAND_MISMATCH:${label}:${key}`);
    }
    for (const file of filePaths ?? []) {
      if (typeof row?.path !== "string" || !file.startsWith(row.path)) {
        issues.push(`ROW_FILE_OUTSIDE_PATH:${label}:${file}`);
      }
      if (fs.existsSync(path.join(repo, file))) {
        issues.push("PROKURA_FIXTURE_VENDORED:" + file);
      }
      if (unassigned.has(file)) issues.push(`ROW_FILE_ALSO_UNASSIGNED:${label}:${file}`);
    }
  }
  for (const file of unassigned) {
    if (rows.some((r) => (r?.file_paths ?? []).includes(file))) {
      issues.push("UNASSIGNED_FILE_ALSO_IN_ROW:" + file);
    }
  }

  if (matrix !== undefined && matrix !== null) {
    issues.push(...checkMatrixLink(spec, matrix));
  }
  return issues;
}

/** The boundary matrix must point at this credit spec on the offline layer only. */
export function checkMatrixLink(spec, matrix) {
  const issues = [];
  const offline = (matrix?.layers ?? []).find((l) => l.id === "offline_signature_integrity");
  const prokura = (offline?.participants ?? []).find((p) => p.stack === "Prokura");
  if (!prokura) return ["MATRIX_PROKURA_OFFLINE_MISSING"];
  if (prokura.fixture_credit !== CREDIT_REL) issues.push("MATRIX_CREDIT_REF_MISMATCH");
  if (prokura.fixture_repo !== PROKURA_REPO) issues.push("MATRIX_CREDIT_REPO_MISMATCH");
  if (prokura.fixture_rows !== (spec?.rows ?? []).length) issues.push("MATRIX_CREDIT_ROW_COUNT_MISMATCH");
  for (const key of ["typescript", "python"]) {
    if (prokura.fixture_commands?.[key] !== COMMANDS[key]) issues.push("MATRIX_CREDIT_COMMAND_MISSING:" + key);
  }
  if (typeof prokura.source !== "string" || !prokura.source.includes(PROKURA_CREDIT_COMMENT)) {
    issues.push("MATRIX_CREDIT_SOURCE_MISSING");
  }
  const gate = (matrix?.layers ?? []).find((l) => l.id === "gate_decision");
  const gateProkura = (gate?.participants ?? []).find((p) => /^Prokura/.test(p.stack ?? ""));
  if (!gateProkura) issues.push("MATRIX_HOSTED_GATE_ROW_MISSING");
  else if (gateProkura.covered_by_offline_verifiers !== false) issues.push("MATRIX_HOSTED_GATE_CREDITED");
  return issues;
}

/**
 * Verify a local upstream checkout against the pinned credit spec.
 * Does not install dependencies and does not run upstream code.
 */
export function verifyCheckout(dir, spec, { requireCommit = true } = {}) {
  const issues = [];
  const facts = { dir, commit: null, version: null, rows: 0, files: 0, commitCheck: "skipped" };
  if (!dir || !fs.existsSync(dir)) {
    return { issues: ["UPSTREAM_DIR_MISSING"], facts };
  }
  const upstream = spec?.upstream ?? {};
  const licenseFile = path.join(dir, upstream.license_file ?? "LICENSE");
  if (!fs.existsSync(licenseFile)) {
    issues.push("UPSTREAM_LICENSE_FILE_MISSING");
  } else {
    const text = fs.readFileSync(licenseFile, "utf8");
    if (!/Apache License\s+Version 2\.0/.test(text)) issues.push("UPSTREAM_LICENSE_TEXT_MISMATCH");
  }
  const manifestFile = path.join(dir, upstream.manifest_file ?? "verifier/typescript/package.json");
  if (!fs.existsSync(manifestFile)) {
    issues.push("UPSTREAM_MANIFEST_MISSING");
  } else {
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    } catch {
      issues.push("UPSTREAM_MANIFEST_UNREADABLE");
    }
    if (manifest) {
      facts.version = manifest.version ?? null;
      if (manifest.license !== PROKURA_LICENSE) issues.push("UPSTREAM_MANIFEST_LICENSE_MISMATCH");
      if (manifest.version !== upstream.version) issues.push("UPSTREAM_VERSION_MISMATCH");
    }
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
    facts.rows += 1;
    facts.files += entries.length;
  }

  const walkFixtures = (folder, out = []) => {
    if (!fs.existsSync(folder)) return out;
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) walkFixtures(full, out);
      else out.push(posix(path.relative(dir, full)));
    }
    return out;
  };
  const coverageRoots = Array.isArray(upstream.paths) && upstream.paths.length > 0 ? upstream.paths : ["fixtures/", "fixtures/interop/"];
  const fixtureFiles = [...new Set(coverageRoots.flatMap((p) => walkFixtures(path.join(dir, p))))].sort();
  const unassigned = new Set(Array.isArray(spec?.unassigned_files) ? spec.unassigned_files : []);
  for (const f of fixtureFiles) {
    if (!assigned.has(f) && !unassigned.has(f)) issues.push("UNASSIGNED_FIXTURE_FILE:" + f);
  }
  for (const f of unassigned) {
    if (!fixtureFiles.includes(f)) issues.push("DECLARED_UNASSIGNED_FILE_MISSING:" + f);
  }
  facts.fixtureTreeFiles = fixtureFiles.length;
  return { issues, facts };
}

export function loadSpec() {
  return JSON.parse(fs.readFileSync(CREDIT_PATH, "utf8"));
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
    rows: rows.map((r) => ({ id: r.id, path: r.path, files: r.files, tree_sha256: r.tree_sha256 })),
    files: rows.reduce((sum, r) => sum + (r.files ?? 0), 0),
    commands: spec.commands,
    measured: spec.measured,
    checkout: checkout ? { dir: checkout.facts.dir, ok: checkout.issues.length === 0, ...checkout.facts } : null,
    boundary:
      "Pins Prokura offline fixture names and tree digests only. No Prokura fixture bytes are copied here; no Prokura code is run. Credit is not endorsement, adoption, certification or partnership.",
  };
  if (json) process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  else {
    process.stdout.write(
      "PROKURA-FIXTURE-CREDIT: " + (result.ok ? "PASS" : "FAIL") + "\n" +
        "  upstream: " + result.upstream.repo + "@" + String(result.upstream.commit).slice(0, 8) +
        " (Apache-2.0, v" + result.upstream.version + ")\n" +
        "  rows: " + rows.length + " (" + result.files + " files, tree digests only)\n" +
        "  commands: typescript [" + result.commands.typescript + "]; python [" + result.commands.python + "]\n" +
        (checkout
          ? "  checkout: " + (checkout.issues.length === 0 ? "MATCH" : "MISMATCH") + " (" + checkout.facts.rows + " rows, " +
            checkout.facts.files + " files, commit check " + checkout.facts.commitCheck + ")\n"
          : "") +
        (result.ok ? "" : "  issues: " + issues.join("; ") + "\n"),
    );
  }
  return result.ok ? 0 : 1;
}

function usage() {
  process.stderr.write("usage: prokura-fixtures.mjs [--json] [--dir <prokura-verify checkout>]\n");
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
