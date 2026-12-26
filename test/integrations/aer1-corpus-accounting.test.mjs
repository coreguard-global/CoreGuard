import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_CORPUS, normalizeCorpusPath, resolveCorpusFile, runCorpus } from "../../scripts/aer1-corpus.mjs";

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

function writeJson(file, value) {
  mkdirSync(join(file, ".."), { recursive: true });
  const text = JSON.stringify(value, null, 2) + "\n";
  writeFileSync(file, text);
  return Buffer.from(text, "utf8");
}

function buildMiniCorpus(files) {
  // files: [{path, content (object/string Buffer), vectors, checks}]
  const dir = mkdtempSync(join(tmpdir(), "cg-aer1-acct-"));
  const manifestFiles = [];
  for (const f of files) {
    const abs = join(dir, ...f.path.split("/"));
    mkdirSync(join(abs, ".."), { recursive: true });
    const buf = Buffer.isBuffer(f.content) ? f.content : Buffer.from(typeof f.content === "string" ? f.content : JSON.stringify(f.content, null, 2) + "\n", "utf8");
    writeFileSync(abs, buf);
    manifestFiles.push({ path: f.path, sha256: sha256(buf), vectors: f.vectors ?? 1, checks: f.checks ?? 1 });
  }
  manifestFiles.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const concat = manifestFiles.map((f) => `${f.path}\u0000${f.sha256}\n`).join("");
  const evaluated_set_digest = `sha256:${sha256(Buffer.from(concat, "utf8"))}`;
  const manifest = { files: manifestFiles, evaluated_set_digest, vectors: manifestFiles.reduce((n,f)=>n+f.vectors,0), checks: manifestFiles.reduce((n,f)=>n+f.checks,0) };
  writeFileSync(join(dir, "corpus-index.json"), JSON.stringify(manifest, null, 2));
  return { dir, manifest };
}

function valid04(name) {
  // minimal schema-0.4 record shaped to be parsed; use a real corpus record for safety
  const src = JSON.parse(readFileSync(join(DEFAULT_CORPUS, "base/test-vectors/valid/bound-04.json"), "utf8"));
  return { ...src, id: name.replace(/[^a-f0-9-]/gi, "a").slice(0,36).padEnd(36,'0') };
}

function invalid04() {
  return JSON.parse(readFileSync(join(DEFAULT_CORPUS, "base/test-vectors/invalid/unknown-version.json"), "utf8"));
}

test("G-008: path normalization rejects traversal/absolute/empty", () => {
  assert.equal(normalizeCorpusPath("base/test-vectors/valid/x.json"), "base/test-vectors/valid/x.json");
  assert.throws(() => normalizeCorpusPath("../x.json"));
  assert.throws(() => normalizeCorpusPath("base/../x.json"));
  assert.throws(() => normalizeCorpusPath("/abs/x.json"));
  assert.throws(() => normalizeCorpusPath("C:\\abs\\x.json"));
  assert.throws(() => normalizeCorpusPath(""));
  assert.throws(() => normalizeCorpusPath("a//b.json"));
  assert.throws(() => normalizeCorpusPath("a/./b.json"));
  assert.throws(() => resolveCorpusFile(process.cwd(), "../escape.json"));
});

test("G-008: same basename in different directories gets distinct path identities", () => {
  // Real corpus has no same-basename collision; synthetic proves the invariant distinguishes them.
  const a = JSON.parse(readFileSync(join(DEFAULT_CORPUS, "base/test-vectors/valid/bound-04.json"), "utf8"));
  const b = JSON.parse(readFileSync(join(DEFAULT_CORPUS, "base/test-vectors/invalid/input-hash-key-order-20.json"), "utf8"));
  // place same basename in two dirs (both schema 0.4)
  const { dir } = buildMiniCorpus([
    { path: "base/test-vectors/valid/same.json", content: a },
    { path: "base/test-vectors/invalid/same.json", content: b },
  ]);
  try {
    const report = runCorpus(dir);
    // both are judged single records (schema 0.4). they must both be accounted for with distinct paths.
    const paths = report.accounting.map((r) => r.path).sort();
    assert.deepEqual(paths, ["base/test-vectors/invalid/same.json", "base/test-vectors/valid/same.json"]);
    assert.equal(report.accountingProblems.length, 0);
    // each path has its own row
    const schema04 = report.alsoEvaluated.find((f) => f.family === "schema-0.4");
    const rowPaths = schema04.rows.map((r) => r.sourcePath).sort();
    assert.deepEqual(rowPaths, ["base/test-vectors/invalid/same.json", "base/test-vectors/valid/same.json"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("G-008: duplicate manifest path fails with structured diagnostic", () => {
  const a = readFileSync(join(DEFAULT_CORPUS, "base/test-vectors/valid/bound-04.json"));
  const { dir, manifest } = buildMiniCorpus([{ path: "base/test-vectors/valid/bound-04.json", content: a }]);
  try {
    // inject duplicate
    manifest.files.push({ ...manifest.files[0] });
    writeFileSync(join(dir, "corpus-index.json"), JSON.stringify(manifest));
    const report = runCorpus(dir);
    assert.equal(report.ok, false);
    assert.ok(report.integrity.problems.some((p) => p.includes("duplicate manifest path")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("G-008: discovered judged fixture with no evaluation row (silent skip) fails", () => {
  // Use omitDispatchPaths to simulate a discovered+judged record that was not dispatched.
  const report = runCorpus(DEFAULT_CORPUS, { omitDispatchPaths: ["base/test-vectors/valid/legacy-real-2.json"] });
  assert.equal(report.ok, false);
  assert.ok(report.accountingProblems.some((p) => p.includes("legacy-real-2.json") && p.includes("no evaluation row emitted")));
  const row = report.accounting.find((r) => r.path === "base/test-vectors/valid/legacy-real-2.json");
  assert.equal(row.outcome, "BLOCKED");
});

test("G-008: discovered family file omitted from dispatch fails", () => {
  const report = runCorpus(DEFAULT_CORPUS, { omitDispatchPaths: ["base/merkle-vectors.json"] });
  assert.equal(report.ok, false);
  assert.ok(report.accountingProblems.some((p) => p.includes("base/merkle-vectors.json") && p.includes("no evaluator result")));
});

test("G-008: not-evaluated record omitted from notEvaluated accounting fails (silent omission)", () => {
  // synthetic: manifest contains a file that is not a judged single record and not an evaluated family
  const { dir } = buildMiniCorpus([
    { path: "base/notes/readme.json", content: {"vectors":[]}, vectors: 0, checks: 0 },
  ]);
  try {
    // readme.json is not in EVALUATED_FAMILIES and not judged; runCorpus should report it notEvaluated.
    // omit it from dispatch/notEvaluated to simulate silent omission.
    const report = runCorpus(dir, { omitDispatchPaths: ["base/notes/readme.json"] });
    assert.equal(report.ok, false);
    assert.ok(report.accountingProblems.some((p) => p.includes("base/notes/readme.json") && (p.includes("not evaluated and not reported notEvaluated") || p.includes("no terminal accounting outcome"))));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("G-008: path traversal manifest path is rejected", () => {
  const a = readFileSync(join(DEFAULT_CORPUS, "base/test-vectors/valid/bound-04.json"));
  const dir = mkdtempSync(join(tmpdir(), "cg-aer1-trav-"));
  try {
    const abs = join(dir, "nonce-04.json");
    writeFileSync(abs, a);
    const manifest = { files: [{ path: "../escape.json", sha256: sha256(a), vectors: 1, checks: 1 }], evaluated_set_digest: "sha256:" + "0".repeat(64) };
    writeFileSync(join(dir, "corpus-index.json"), JSON.stringify(manifest));
    const report = runCorpus(dir);
    assert.equal(report.ok, false);
    assert.ok(report.integrity.problems.some((p) => p.includes("invalid manifest path") || p.includes("traversal")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("G-008: invalid JSON in judged-candidate record yields explicit error (no silent omission)", () => {
  const { dir } = buildMiniCorpus([
    { path: "base/test-vectors/valid/broken.json", content: "{not json", vectors: 1, checks: 1 },
  ]);
  try {
    const report = runCorpus(dir);
    assert.equal(report.ok, false);
    // Must not be silently omitted; must have explicit diagnostic.
    assert.ok(report.accountingProblems.some((p) => p.includes("broken.json") && (p.includes("JSON parse error") || p.includes("classification mismatch") || p.includes("invalid JSON") || p.includes("contradictory accounting"))));
    // And it must be accounted for (row or terminal outcome exists)
    const acct = report.accounting.find((r) => r.path === "base/test-vectors/valid/broken.json");
    assert.ok(acct, "broken.json must appear in accounting");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("G-008: real v1.6.2 corpus has zero accounting problems and all 4 former silent-skips evaluated by path", () => {
  const report = runCorpus(DEFAULT_CORPUS);
  assert.equal(report.ok, true);
  assert.deepEqual(report.accountingProblems, []);
  const byPath = new Map(report.accounting.map((r) => [r.path, r]));
  for (const name of ["legacy-real-2.json", "real-1-bare.json", "receipt-02.json", "receipt-03-live.json"]) {
    const p = `base/test-vectors/valid/${name}`;
    const row = byPath.get(p);
    assert.ok(row, `missing accounting row for ${p}`);
    assert.equal(row.outcome, "EVALUATED_MATCH");
    assert.equal(row.evaluator, "single-record-non-0.4");
  }
});
