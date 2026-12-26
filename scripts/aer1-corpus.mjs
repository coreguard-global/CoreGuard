#!/usr/bin/env node
/**
 * aer1-corpus.mjs — run the published AER-1 corpus, and say what was not run.
 *
 * Two different things are claimed by "we run their corpus", and this file keeps
 * them apart on purpose:
 *
 *   INTEGRITY  every vendored file is bit-identical to the published artifact
 *              (per-file sha256 from the corpus index), and the whole set
 *              reproduces the published `evaluated_set_digest`. 72 files, 143
 *              vectors, one digest — offline, no network.
 *
 *   SEMANTICS  the families CG-AER1/1 actually judges are replayed and compared
 *              to each vector's pinned expectation: id-binding, the merkle and
 *              unicode families, and every record carrying schema 0.4. Every
 *              other family is enumerated, counted, and reported NOT_CHECKED
 *              with the reason. A verifier that half-implements a family and
 *              reports it green is the failure mode the corpus exists to catch.
 *
 * Usage:
 *   node scripts/aer1-corpus.mjs [--dir <corpus dir>] [--json] [--quiet]
 *
 * Exit: 0 = integrity ok and every evaluated vector matched, 1 = a mismatch
 * (integrity or semantics), 2 = corpus missing or unreadable.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  parseAer1Record,
  verifyAer1MerkleVector,
  verifyAer1UnicodeVector,
  reportAer1Anchor,
  verifyAer1Chain,
  verifyAer1Commitment,
  verifyAer1WorkflowMerkle,
  AER1_PARSER_VERSION,
} from "../packages/agent-commerce/aer1.mjs";
import { resolveAer1Profile } from "../packages/agent-commerce/aer1-profile.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
export const DEFAULT_CORPUS = join(REPO, "test", "fixtures", "aer1-corpus-v1.6.2");

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** Normalize a manifest/corpus-relative path to a stable canonical identity.
 * - posix separators only
 * - no absolute paths, no drive letters, no NUL
 * - no empty segments / '.' / '..' traversal
 * - must not escape corpus root
 */
export function normalizeCorpusPath(relPath) {
  if (typeof relPath !== "string" || relPath.length === 0) throw new Error("corpus path must be a non-empty string");
  if (relPath.includes("\0")) throw new Error(`corpus path contains NUL: ${JSON.stringify(relPath)}`);
  if (relPath.startsWith("/") || relPath.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(relPath)) {
    throw new Error(`corpus path must be repository/corpus-relative: ${relPath}`);
  }
  const normalized = relPath.replace(/\\/g, "/");
  if (normalized.startsWith("/")) throw new Error(`corpus path must be relative: ${relPath}`);
  const parts = normalized.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) {
    throw new Error(`corpus path contains invalid traversal/segment: ${relPath}`);
  }
  const out = parts.join("/");
  // defense in depth: resolved path must stay under corpus root (caller provides dir)
  return out;
}

export function resolveCorpusFile(dir, relPath) {
  const canonical = normalizeCorpusPath(relPath);
  const root = resolve(dir);
  const abs = resolve(root, ...canonical.split("/"));
  const rootPrefix = root.endsWith("\\") || root.endsWith("/") ? root : root + (process.platform === "win32" ? "\\" : "/");
  if (abs !== root && !abs.startsWith(rootPrefix)) {
    throw new Error(`corpus path escapes root: ${relPath}`);
  }
  return { canonical, abs };
}

function readCorpusIndex(dir) {
  const indexPath = join(dir, "corpus-index.json");
  if (!existsSync(indexPath)) return { ok: false, problems: ["corpus-index.json is missing"], index: null };
  const index = JSON.parse(readFileSync(indexPath, "utf8"));
  const files = Array.isArray(index.files) ? index.files : [];
  const problems = [];
  const seen = new Set();
  const entries = [];
  for (const file of files) {
    let canonical;
    try {
      canonical = normalizeCorpusPath(file.path);
    } catch (e) {
      problems.push(`invalid manifest path ${String(file.path)}: ${e.message}`);
      continue;
    }
    if (seen.has(canonical)) problems.push(`duplicate manifest path: ${canonical}`);
    seen.add(canonical);
    entries.push({ ...file, path: canonical });
  }
  return { ok: problems.length === 0, problems, index, entries };
}

/** Vector-file families this build judges end-to-end. */
export const EVALUATED_FAMILIES = Object.freeze([
  "base/id-binding-vectors.json",
  "base/merkle-vectors.json",
  "base/unicode-vectors.json",
  "base/anchor-vectors.json",
  "base/chain-vectors.json",
  "base/chain-vectors-v07.json",
  "base/commitment-vectors.json",
  "workflow-merkle-seq-output-v1.json",
]);

/** Human family name for a corpus path. */
export function familyOf(relPath) {
  if (relPath === "base/id-binding-vectors.json") return "id-binding";
  if (relPath.startsWith("base/test-vectors/")) return relPath.split("/")[2] ?? "test-vectors";
  return relPath.replace(/^base\//, "").replace(/\.json$/, "");
}

/**
 * Verify the vendored corpus against its own index.
 * Returns { ok, files, vectors, checks, digest, expected, problems }.
 */
export function verifyCorpus(dir = DEFAULT_CORPUS) {
  const indexRead = readCorpusIndex(dir);
  if (!indexRead.index) return { ok: false, problems: indexRead.problems };
  const { index, entries } = indexRead;
  const problems = [...indexRead.problems];
  let vectors = 0;
  let checks = 0;
  const onDisk = [];
  for (const file of entries) {
    let abs;
    try {
      abs = resolveCorpusFile(dir, file.path).abs;
    } catch (e) {
      problems.push(`${file.path}: ${e.message}`);
      continue;
    }
    if (!existsSync(abs)) {
      problems.push(`${file.path}: missing`);
      continue;
    }
    const bytes = readFileSync(abs);
    const actual = sha256(bytes);
    if (actual !== file.sha256) problems.push(`${file.path}: sha256 ${actual.slice(0, 12)} != published ${String(file.sha256).slice(0, 12)}`);
    onDisk.push({ path: file.path, actual });
    vectors += Number(file.vectors) || 0;
    checks += Number(file.checks) || 0;
  }
  // The published algorithm hashes the exact file bytes, so the set digest is
  // recomputed from what is on disk - not from the digests the index claims.
  const sorted = onDisk.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const concat = sorted.map((f) => `${f.path}\u0000${f.actual}\n`).join("");
  const digest = `sha256:${sha256(Buffer.from(concat, "utf8"))}`;
  if (index.evaluated_set_digest && digest !== index.evaluated_set_digest) {
    problems.push(`evaluated_set_digest ${digest} != published ${index.evaluated_set_digest}`);
  }
  return {
    ok: problems.length === 0,
    kitVersion: index.kit_version ?? null,
    draft: index.draft ?? null,
    files: entries.length,
    vectors,
    checks,
    digest,
    expected: index.evaluated_set_digest ?? null,
    problems,
  };
}

/** Replay the id-binding family and compare to its pins. */
export function runIdBindingFamily(dir = DEFAULT_CORPUS) {
  const file = join(dir, "base", "id-binding-vectors.json");
  if (!existsSync(file)) return { ok: false, rows: [], problems: ["base/id-binding-vectors.json is missing"] };
  const payload = JSON.parse(readFileSync(file, "utf8"));
  const vectors = Array.isArray(payload.vectors) ? payload.vectors : [];
  const rows = [];
  const problems = [];
  for (const vector of vectors) {
    const parsed = parseAer1Record(vector.receipt, {
      expectedId: vector.expected_id,
      resolvedRecord: vector.resolved_record,
    });
    // expected_digest is the artifact's structural verdict, not merely byte
    // equality: the id-absent vector keeps its bytes intact and still fails,
    // because an AER-1 artifact without an id is malformed. Reading it as
    // digest equality would pass a record the corpus marks fail.
    const digestOk = (vector.expected_digest === "pass") === parsed.structureOk;
    const stateOk = vector.expected_id_state === parsed.id.state;
    const idVerdictOk = vector.expected_id_verdict === parsed.id.verdict;
    const verdictOk = (vector.expected_verdict === "pass") === (parsed.verdict === "pass");
    const ok = digestOk && stateOk && idVerdictOk && verdictOk;
    rows.push(
      Object.freeze({
        name: vector.name,
        ok,
        expected: {
          digest: vector.expected_digest,
          idState: vector.expected_id_state,
          idVerdict: vector.expected_id_verdict,
          verdict: vector.expected_verdict,
        },
        actual: {
          digest: parsed.structureOk ? "pass" : "fail",
          idState: parsed.id.state,
          idVerdict: parsed.id.verdict,
          verdict: parsed.verdict,
        },
      }),
    );
    if (!ok) problems.push(`${vector.name}: expected ${JSON.stringify(rows.at(-1).expected)} got ${JSON.stringify(rows.at(-1).actual)}`);
  }
  return { ok: problems.length === 0, rows, problems };
}

/** Replay one vector family through a named verifier. */
function runVectorFamily(dir, relPath, family, verify, expectedOf) {
  const file = join(dir, relPath);
  if (!existsSync(file)) return { family, rows: [], problems: [`${relPath} is missing`], ok: false };
  const payload = JSON.parse(readFileSync(file, "utf8"));
  const rows = [];
  const problems = [];
  for (const v of payload.vectors ?? []) {
    const result = verify(v);
    const expected = expectedOf(v);
    const observed = result.ok ? "verified" : "invalid";
    const ok = expected === observed;
    rows.push({ name: v.name, expected, observed, ok, reason: result.checks.filter((c) => !c.ok).map((c) => c.name) });
    if (!ok) problems.push(`${v.name}: expected ${expected} got ${observed}`);
  }
  return { family, rows, problems, ok: problems.length === 0 };
}

/** Chain family (v1 or v07): verify timeline and compare expected_verdict. */
function runChainFamily(dir, relPath, version) {
  const file = join(dir, relPath);
  if (!existsSync(file)) return { family: relPath.replace(/^base\//, "").replace(/\.json$/, ""), rows: [], problems: [`${relPath} is missing`], ok: false };
  const payload = JSON.parse(readFileSync(file, "utf8"));
  const rows = [];
  const problems = [];
  for (const v of payload.vectors ?? []) {
    const result = verifyAer1Chain(v.timeline, { version });
    const expected = v.expected_verdict === "valid" ? "verified" : "invalid";
    const observed = result.ok ? "verified" : "invalid";
    const ok = expected === observed;
    rows.push({ name: v.name, expected, observed, ok, reason: ok ? [] : [result.code ?? "MISMATCH"] });
    if (!ok) problems.push(`${v.name}: expected ${expected} got ${observed}${result.code ? "/" + result.code : ""}`);
  }
  return { family: relPath.replace(/^base\//, "").replace(/\.json$/, ""), rows, problems, ok: problems.length === 0 && rows.length > 0 };
}

/** Commitment family: verify timeline+commitment binding and compare expected_verdict. */
function runCommitmentFamily(dir, relPath) {
  const file = join(dir, relPath);
  if (!existsSync(file)) return { family: "commitment-vectors", rows: [], problems: [`${relPath} is missing`], ok: false };
  const text = readFileSync(file, "utf8");
  const payload = JSON.parse(text);
  const rows = [];
  const problems = [];
  for (const v of payload.vectors ?? []) {
    // Preserve numeric lexeme for entry_count (e.g. 5.0) to detect non-integer encoding.
    const start = text.indexOf(`"name": "${v.name}"`);
    const next = text.indexOf('"name":', start + 8);
    const slice = start >= 0 ? text.slice(start, next === -1 ? text.length : next) : "";
    const entryCountLexeme = /"entry_count"\s*:\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(slice)?.[1] ?? null;
    const result = verifyAer1Commitment(v.timeline, v.commitment, { entryCountLexeme });
    const expected = v.expected_verdict === "valid" ? "verified" : "invalid";
    const observed = result.ok ? "verified" : "invalid";
    const ok = expected === observed;
    rows.push({ name: v.name, expected, observed, ok, reason: ok ? [] : [result.code ?? "MISMATCH"] });
    if (!ok) problems.push(`${v.name}: expected ${expected} got ${observed}${result.code ? "/" + result.code : ""}`);
  }
  return { family: "commitment-vectors", rows, problems, ok: problems.length === 0 && rows.length > 0 };
}

/** Workflow Merkle seq-output-v1 / receipt-id-v0 family. */
function runWorkflowMerkleFamily(dir, relPath) {
  const file = join(dir, relPath);
  if (!existsSync(file)) return { family: "workflow-merkle-seq-output-v1", rows: [], problems: [`${relPath} is missing`], ok: false };
  const payload = JSON.parse(readFileSync(file, "utf8"));
  const rows = [];
  const problems = [];
  for (const v of payload.vectors ?? []) {
    const result = verifyAer1WorkflowMerkle({
      steps: v.steps,
      merkleRoot: v.merkle_root,
      merkleVersion: v.merkle_version,
      merkleVersionPresent: Object.prototype.hasOwnProperty.call(v, "merkle_version"),
    });
    const expected = v.expected_verdict === "valid" ? "verified" : "invalid";
    const observed = result.ok ? "verified" : "invalid";
    const ok = expected === observed;
    rows.push({ name: v.name, expected, observed, ok, reason: ok ? [] : [result.code ?? "MISMATCH"] });
    if (!ok) problems.push(`${v.name}: expected ${expected} got ${observed}${result.code ? "/" + result.code : ""}`);
  }
  return { family: "workflow-merkle-seq-output-v1", rows, problems, ok: problems.length === 0 && rows.length > 0 };
}

/** Every schema 0.4 record, valid and invalid, against the parser. */
function runSchema04Records(dir) {
  const index = JSON.parse(readFileSync(join(dir, "corpus-index.json"), "utf8"));
  const rows = [];
  const problems = [];
  let expectedCount = 0;
  for (const entry of index.files ?? []) {
    if (!entry.path.startsWith("base/test-vectors/")) continue;
    const file = join(dir, entry.path);
    if (!existsSync(file)) {
      problems.push(`${entry.path}: missing (schema-0.4 scan)`);
      continue;
    }
    const text = readFileSync(file, "utf8");
    let record;
    try {
      record = JSON.parse(text);
    } catch (e) {
      // If we can't parse JSON we can't know schema version; treat as a schema-0.4 candidate failure only if path/name suggests?
      // Better: record an explicit evaluator error row only when this was expected to be a schema-0.4 record by manifest context is unknown.
      // Conservatively emit error row for test-vectors entries that are unparseable so accounting sees it.
      expectedCount += 1;
      const expected = entry.path.includes("/invalid/") ? "invalid" : "verified";
      rows.push({ name: entry.path.split("/").pop(), sourcePath: normalizeCorpusPath(entry.path), expected, observed: "rejected", ok: false, reason: [`JSON_PARSE_ERROR:${e.message}`] });
      problems.push(`${entry.path}: JSON parse error: ${e.message}`);
      continue;
    }
    if (record.receipt_schema_version !== "0.4") continue;
    expectedCount += 1;
    const expected = entry.path.includes("/invalid/") ? "invalid" : "verified";
    let parsed;
    try {
      parsed = parseAer1Record(record, { rawText: text });
    } catch (e) {
      rows.push({ name: entry.path.split("/").pop(), sourcePath: normalizeCorpusPath(entry.path), expected, observed: "rejected", ok: false, reason: [`EVALUATOR_EXCEPTION:${e.message}`] });
      problems.push(`${entry.path}: evaluator exception: ${e.message}`);
      continue;
    }
    const observed = parsed.supportedVersion ? (parsed.verdict === "pass" ? "verified" : "invalid") : "not_checked";
    const ok = expected === observed;
    rows.push({ name: entry.path.split("/").pop(), sourcePath: normalizeCorpusPath(entry.path), expected, observed, ok, reason: parsed.structure.filter((c) => !c.ok).map((c) => c.name) });
    if (!ok) problems.push(`${entry.path}: expected ${expected} got ${observed}`);
  }
  // Count must match discovered schema-0.4 records (no silent drops). The
  // integrity check also enforces manifest/file completeness.
  const countOk = rows.length === expectedCount && expectedCount > 0;
  if (!countOk) problems.push(`schema-0.4 row count mismatch: got ${rows.length} expected ${expectedCount}`);
  return { family: "schema-0.4", rows, problems, ok: problems.length === 0 && countOk };
}

/** Invalid-profile single-record vectors: profile-scoped corpus classification (expected invalid). */
function runInvalidProfileFamily(dir) {
  const index = JSON.parse(readFileSync(join(dir, "corpus-index.json"), "utf8"));
  const rows = [];
  const problems = [];
  for (const entry of index.files ?? []) {
    if (!entry.path.startsWith("base/test-vectors/invalid-profile/")) continue;
    const file = join(dir, entry.path);
    if (!existsSync(file)) {
      problems.push(`${entry.path}: missing (invalid-profile)`);
      continue;
    }
    const text = readFileSync(file, "utf8");
    const record = JSON.parse(text);
    const sv = String(record?.receipt_schema_version ?? "");
    // Oracle: corpus invalid-profile classification + interop mapping treat as invalid.
    // The record must be evaluated (not silently accepted). Profile-level parsing check applies.
    const expected = "invalid";
    const parsed = parseAer1Record(record, { rawText: text });
    const profile = resolveAer1Profile({ record, rawText: text });
    const parsedObserved = SUPPORTED_SINGLE_RECORD_VERSIONS.has(sv)
      ? (parsed.verdict === "pass" ? "verified" : "invalid")
      : "not_checked";
    // Profile resolver is the AER-1 profile path (A§6 mapping). It must agree with the record-level verdict.
    const profileObserved = profile.outcome === "verified"
      ? "verified"
      : (profile.outcome === "not_checked" ? "not_checked" : "invalid");
    const observed = parsedObserved;
    const ok = expected === observed && profileObserved === observed;
    rows.push({
      name: entry.path.split("/").pop(),
      sourcePath: normalizeCorpusPath(entry.path),
      schema: sv,
      expected,
      observed,
      profileOutcome: profile.outcome,
      profileReason: profile.reason ?? null,
      ok,
      reason: ok ? [] : (parsed.structure || []).filter((c) => !c.ok).map((c) => c.name),
    });
    if (!ok) {
      problems.push(`${entry.path}: expected ${expected} got ${observed} (profile=${profile.outcome}${profile.reason ? "/" + profile.reason : ""})`);
    }
  }
  return { family: "invalid-profile", rows, problems, ok: problems.length === 0 && rows.length > 0 };
}

/** Non-0.4 single-record test vectors (schema 0.1-0.3) judged by dir-based corpus outcome. */
function runLegacySingleRecords(dir) {
  const index = JSON.parse(readFileSync(join(dir, "corpus-index.json"), "utf8"));
  const rows = [];
  const problems = [];
  let expectedCount = 0;
  for (const entry of index.files ?? []) {
    if (!entry.path.startsWith("base/test-vectors/")) continue;
    if (entry.path.includes("/anchored/")) continue;
    if (entry.path.includes("/invalid-profile/")) continue; // Batch 1E scope
    const file = join(dir, entry.path);
    if (!existsSync(file)) {
      // only count if it's a target legacy record; missing handled by integrity
      continue;
    }
    let record;
    let text;
    try {
      text = readFileSync(file, "utf8");
      record = JSON.parse(text);
    } catch {
      continue;
    }
    const sv = String(record?.receipt_schema_version ?? "");
    if (!SUPPORTED_SINGLE_RECORD_VERSIONS.has(sv) || sv === "0.4") continue;
    expectedCount += 1;
    const expected = entry.path.includes("/invalid/") ? "invalid" : "verified";
    const parsed = parseAer1Record(record, { rawText: text });
    const observed = parsed.supportedVersion ? (parsed.verdict === "pass" ? "verified" : "invalid") : "not_checked";
    const ok = expected === observed;
    rows.push({
      name: entry.path.split("/").pop(),
      sourcePath: normalizeCorpusPath(entry.path),
      schema: sv,
      expected,
      observed,
      ok,
      reason: ok ? [] : (parsed.structure || []).filter((c) => !c.ok).map((c) => c.name),
    });
    if (!ok) problems.push(`${entry.path}: expected ${expected} got ${observed}${parsed.code ? "/" + parsed.code : ""}`);
  }
  const countOk = rows.length === expectedCount;
  if (!countOk) problems.push(`non-0.4 single-record count mismatch: got ${rows.length} expected ${expectedCount}`);
  return { family: "single-record-non-0.4", rows, problems, ok: problems.length === 0 && countOk };
}

const ANCHORED_EXPECTED = Object.freeze({
  "anchored-valid.json": "verified",
  "anchored-unresolvable-anchor.json": "rejected: unresolvable record",
  "anchored-bad-leaf-hash.json": "verification failed",
  "anchored-bad-timestamp.json": "verification failed",
  "anchored-missing-proof.json": "verification failed",
  "anchored-bad-id-version.json": "verification failed",
});

function runAnchorFamily(dir) {
  const file = join(dir, "base", "anchor-vectors.json");
  if (!existsSync(file)) return { family: "anchor", rows: [], problems: ["base/anchor-vectors.json is missing"], ok: false };
  const vectors = JSON.parse(readFileSync(file, "utf8")).vectors ?? [];
  const rows = [];
  const problems = [];
  for (const v of vectors) {
    const receipt = v.file ? JSON.parse(readFileSync(join(dir, "base", v.file), "utf8")) : v.receipt;
    const got = reportAer1Anchor(receipt, { evaluate: v.evaluate });
    const ok = got.outcome === v.expected_anchor_outcome && got.present === v.expected_present && got.evaluated === v.expected_evaluated;
    rows.push({ name: v.name, expected: v.expected_anchor_outcome, observed: got.outcome, ok, reason: got.reason });
    if (!ok) problems.push(`${v.name}: expected ${v.expected_anchor_outcome} got ${got.outcome}`);
  }
  return { family: "anchor", rows, problems, ok: problems.length === 0 };
}

function runAnchoredRecords(dir) {
  const base = join(dir, "base", "test-vectors", "anchored");
  const rows = [];
  const problems = [];
  for (const [name, expected] of Object.entries(ANCHORED_EXPECTED)) {
    const file = join(base, name);
    if (!existsSync(file)) {
      problems.push(`${name} is missing`);
      continue;
    }
    const got = reportAer1Anchor(JSON.parse(readFileSync(file, "utf8")));
    const ok = got.outcome === expected;
    const sourcePath = normalizeCorpusPath(`base/test-vectors/anchored/${name}`);
    rows.push({ name, sourcePath, expected, observed: got.outcome, ok, reason: got.reason });
    if (!ok) problems.push(`${name}: expected ${expected} got ${got.outcome}`);
  }
  return { family: "anchored", rows, problems, ok: rows.length === 6 && problems.length === 0 };
}

const SUPPORTED_SINGLE_RECORD_VERSIONS = new Set(["0.1", "0.2", "0.3", "0.4"]);

function isJudgedRecord(dir, relPath) {
  if (!relPath.startsWith("base/test-vectors/")) return false;
  const file = join(dir, relPath);
  if (!existsSync(file)) return false;
  try {
    const record = JSON.parse(readFileSync(file, "utf8"));
    if (record.anchor !== undefined) return true;
    if (relPath.includes("/invalid-profile/")) {
      // Profile-scoped record: judged as invalid-profile family (Batch 1E), not as generic record.
      return SUPPORTED_SINGLE_RECORD_VERSIONS.has(String(record.receipt_schema_version));
    }
    return SUPPORTED_SINGLE_RECORD_VERSIONS.has(String(record.receipt_schema_version));
  } catch {
    // unparseable/invalid record: not classifiable as a supported judged record here.
    // Runner/evaluator layers must surface parse errors explicitly.
    return false;
  }
}

/** The full picture: integrity, the judged families, and the families not run. */
export function runCorpus(dir = DEFAULT_CORPUS, opts = {}) {
  const integrity = verifyCorpus(dir);
  const idBinding = runIdBindingFamily(dir);
  const alsoEvaluated = integrity.ok
    ? [
        runVectorFamily(
          dir,
          "base/merkle-vectors.json",
          "merkle",
          verifyAer1MerkleVector,
          (v) => (v.expected_workflow_verdict === "invalid" || v.leaves !== undefined ? "invalid" : "verified"),
        ),
        runVectorFamily(dir, "base/unicode-vectors.json", "unicode", verifyAer1UnicodeVector, (v) => (v.expected === "match" ? "verified" : "invalid")),
        runAnchorFamily(dir),
        runAnchoredRecords(dir),
        runSchema04Records(dir),
        runLegacySingleRecords(dir),
        runInvalidProfileFamily(dir),
        runChainFamily(dir, "base/chain-vectors.json", "v1"),
        runChainFamily(dir, "base/chain-vectors-v07.json", "v07"),
        runCommitmentFamily(dir, "base/commitment-vectors.json"),
        runWorkflowMerkleFamily(dir, "workflow-merkle-seq-output-v1.json"),
      ]
    : [];
  const skipped = (integrity.ok ? readFamilies(dir) : []).filter(
    (f) => !EVALUATED_FAMILIES.includes(f.path) && !isJudgedRecord(dir, f.path),
  );

  // G-008 accounting invariant (path-level): every discovered manifest entry
  // must have exactly one terminal accounting outcome.
  // Outcomes (vocabulary): EVALUATED_MATCH | EVALUATED_DIVERGENCE | NOT_EVALUATED | BLOCKED | REJECTED
  // Runner-level mapping here: evaluated rows/family runs => EVALUATED_*; skipped => NOT_EVALUATED.
  // Any ambiguity/missing/duplicate => accountingProblems and ok=false.
  const accountingProblems = [];
  const accounting = [];
  if (integrity.ok) {
    const indexRead = readCorpusIndex(dir);
    for (const p of indexRead.problems) accountingProblems.push(`manifest: ${p}`);
    const manifestEntries = indexRead.entries ?? [];
    const seenPaths = new Set();
    for (const entry of manifestEntries) {
      if (seenPaths.has(entry.path)) accountingProblems.push(`${entry.path}: duplicate discovery (manifest path repeated)`);
      seenPaths.add(entry.path);
    }

    const omitDispatchPaths = new Set((opts.omitDispatchPaths ?? []).map((p) => normalizeCorpusPath(p)));

    const notEvalByPath = new Map();
    for (const f of skipped) {
      const p = normalizeCorpusPath(f.path);
      if (omitDispatchPaths.has(p)) continue; // test-only: simulate undispatched
      if (notEvalByPath.has(p)) accountingProblems.push(`${p}: duplicate notEvaluated record`);
      notEvalByPath.set(p, f);
    }

    const evaluatedFamilyPaths = new Set(EVALUATED_FAMILIES.map((p) => normalizeCorpusPath(p)));
    const familyResultsByPath = new Map();
    // map family file path => family result presence
    const familyPathMap = new Map([
      [normalizeCorpusPath("base/id-binding-vectors.json"), { family: "id-binding", result: idBinding }],
      [normalizeCorpusPath("base/merkle-vectors.json"), { family: "merkle", result: alsoEvaluated.find((f) => f.family === "merkle") }],
      [normalizeCorpusPath("base/unicode-vectors.json"), { family: "unicode", result: alsoEvaluated.find((f) => f.family === "unicode") }],
      [normalizeCorpusPath("base/anchor-vectors.json"), { family: "anchor", result: alsoEvaluated.find((f) => f.family === "anchor") }],
      [normalizeCorpusPath("base/chain-vectors.json"), { family: "chain-vectors", result: alsoEvaluated.find((f) => f.family === "chain-vectors") }],
      [normalizeCorpusPath("base/chain-vectors-v07.json"), { family: "chain-vectors-v07", result: alsoEvaluated.find((f) => f.family === "chain-vectors-v07") }],
      [normalizeCorpusPath("base/commitment-vectors.json"), { family: "commitment-vectors", result: alsoEvaluated.find((f) => f.family === "commitment-vectors") }],
      [normalizeCorpusPath("workflow-merkle-seq-output-v1.json"), { family: "workflow-merkle-seq-output-v1", result: alsoEvaluated.find((f) => f.family === "workflow-merkle-seq-output-v1") }],
    ]);
    for (const p of omitDispatchPaths) {
      if (familyPathMap.has(p)) familyPathMap.set(p, { ...familyPathMap.get(p), result: null });
    }

    // collect row coverage by canonical sourcePath (single-record fixtures)
    const rowsByPath = new Map();
    const rowsMissingSourcePath = [];
    for (const fam of [{ family: "id-binding", rows: idBinding.rows ?? [] }, ...alsoEvaluated]) {
      for (const row of fam.rows ?? []) {
        if (!row || typeof row !== "object") continue;
        if (typeof row.sourcePath === "string" && row.sourcePath.length > 0) {
          let canonical;
          try { canonical = normalizeCorpusPath(row.sourcePath); } catch (e) {
            accountingProblems.push(`${row.sourcePath}: invalid row sourcePath (${e.message})`);
            continue;
          }
          if (!omitDispatchPaths.has(canonical)) {
            const list = rowsByPath.get(canonical) ?? [];
            list.push({ family: fam.family, row });
            rowsByPath.set(canonical, list);
          }
        } else {
          // rows without sourcePath are allowed only for vector-family internal vectors
          // (they are identified by vector name inside a family file), not for single-record fixtures.
          rowsMissingSourcePath.push({ family: fam.family, name: row.name ?? null });
        }
      }
    }

    // ensure no row references unknown manifest path
    for (const [p, list] of rowsByPath.entries()) {
      if (!seenPaths.has(p)) {
        accountingProblems.push(`${p}: evaluation row references undiscovered fixture path`);
        for (const item of list) accounting.push({ path: p, outcome: "REJECTED", reason: "ROW_REFERENCES_UNDISCOVERED_FIXTURE", evaluator: item.family });
      }
    }

    for (const entry of manifestEntries) {
      const p = entry.path;
      const inNotEval = notEvalByPath.has(p);
      const isFamily = evaluatedFamilyPaths.has(p);
      let judgedSingle = false;
      let judgedError = null;
      if (!isFamily) {
        try { judgedSingle = isJudgedRecord(dir, p); } catch (e) { judgedError = e; }
      }

      const rowHits = rowsByPath.get(p) ?? [];
      const familyInfo = familyPathMap.get(p);

      const outcomes = [];
      if (inNotEval) outcomes.push("NOT_EVALUATED");
      if (isFamily) {
        // family file is evaluated if its runner executed (result object exists). Rows may be internal vectors.
        if (familyInfo && familyInfo.result) outcomes.push("EVALUATED");
        else outcomes.push("MISSING_EVALUATOR");
      }
      if (!isFamily && judgedSingle) {
        if (rowHits.length > 0) outcomes.push("EVALUATED");
        else outcomes.push("MISSING_ROW");
      }
      if (!isFamily && !judgedSingle && !inNotEval && rowHits.length === 0) outcomes.push("UNACCOUNTED");
      if (!isFamily && !judgedSingle && !inNotEval && rowHits.length > 0) outcomes.push("UNCLASSIFIED_BUT_EVALUATED");

      // detect contradictions / duplicates
      const terminal = [];
      if (inNotEval) terminal.push({ outcome: "NOT_EVALUATED", evaluator: null });
      if (isFamily && familyInfo && familyInfo.result) {
        const ok = familyInfo.result.ok === true;
        terminal.push({ outcome: ok ? "EVALUATED_MATCH" : "EVALUATED_DIVERGENCE", evaluator: familyInfo.family });
      }
      if (!isFamily && judgedSingle && rowHits.length > 0) {
        for (const hit of rowHits) terminal.push({ outcome: hit.row.ok === true ? "EVALUATED_MATCH" : "EVALUATED_DIVERGENCE", evaluator: hit.family });
      }
      if (!isFamily && !judgedSingle && !inNotEval && rowHits.length > 0) {
        for (const hit of rowHits) terminal.push({ outcome: hit.row.ok === true ? "EVALUATED_MATCH" : "EVALUATED_DIVERGENCE", evaluator: hit.family });
      }

      if (judgedError) {
        accountingProblems.push(`${p}: classification error (${judgedError.message})`);
        accounting.push({ path: p, outcome: "REJECTED", reason: "CLASSIFICATION_ERROR", evaluator: null });
        continue;
      }

      // uniqueness / completeness checks
      if (terminal.length === 0) {
        if (inNotEval) {
          // shouldn't happen
        } else {
          accountingProblems.push(`${p}: discovered but no terminal accounting outcome (silent omission/undispatched)`);
          accounting.push({ path: p, outcome: "BLOCKED", reason: "DISCOVERED_NO_TERMINAL_OUTCOME", evaluator: null });
        }
      }
      if (terminal.length > 1) {
        // Same-path duplicate terminal outcomes are always bad unless it's the same evaluated family reported twice; collapse identical family markers.
        const uniq = new Set(terminal.map((t) => `${t.outcome}|${t.evaluator}`));
        const hasNotEvalAndEval = inNotEval && terminal.some((t) => t.outcome.startsWith("EVALUATED"));
        if (hasNotEvalAndEval) {
          accountingProblems.push(`${p}: contradictory terminal outcomes (both NOT_EVALUATED and evaluated)`);
        } else if (uniq.size > 1 || rowHits.length > 1 || (isFamily && rowHits.length > 0)) {
          accountingProblems.push(`${p}: duplicate/conflicting terminal outcomes (${terminal.map((t) => t.outcome + ':' + t.evaluator).join(', ')})`);
        }
      }

      if (isFamily && inNotEval) {
        accountingProblems.push(`${p}: family is in EVALUATED_FAMILIES but also reported notEvaluated`);
      }
      if (!isFamily && judgedSingle && inNotEval) {
        accountingProblems.push(`${p}: judged single-record but also reported notEvaluated`);
      }
      if (!isFamily && !judgedSingle && inNotEval && rowHits.length > 0) {
        accountingProblems.push(`${p}: fixture reported notEvaluated but evaluation row(s) also exist (contradictory accounting)`);
      }
      if (isFamily && !(familyInfo && familyInfo.result)) {
        accountingProblems.push(`${p}: discovered family has no evaluator result (undispatched family)`);
      }
      if (!isFamily && judgedSingle && rowHits.length === 0) {
        accountingProblems.push(`${p}: discovered+judged but no evaluation row emitted (silent skip/undispatched)`);
      }
      if (!isFamily && !judgedSingle && !inNotEval && rowHits.length === 0) {
        accountingProblems.push(`${p}: not evaluated and not reported notEvaluated (silent omission)`);
      }
      if (!isFamily && !judgedSingle && !inNotEval && rowHits.length > 0) {
        accountingProblems.push(`${p}: evaluation row exists but fixture was not classified as judged/notEvaluated (classification mismatch)`);
      }
      // anchor/manifest cross-check: anchored fixture rows must point to anchored path
      if (!isFamily && judgedSingle && rowHits.length > 0) {
        for (const hit of rowHits) {
          if (hit.row.sourcePath && normalizeCorpusPath(hit.row.sourcePath) !== p) {
            accountingProblems.push(`${p}: row sourcePath mismatch (${hit.row.sourcePath})`);
          }
        }
      }

      // record canonical accounting row
      if (terminal.length === 1) {
        accounting.push({ path: p, outcome: terminal[0].outcome, evaluator: terminal[0].evaluator, rowCount: rowHits.length || (isFamily ? (familyInfo?.result?.rows?.length ?? 0) : 0) });
      } else if (inNotEval && terminal.length === 0) {
        accounting.push({ path: p, outcome: "NOT_EVALUATED", evaluator: null, rowCount: 0 });
      } else if (terminal.length > 1) {
        accounting.push({ path: p, outcome: "REJECTED", reason: "DUPLICATE_OR_CONTRADICTORY_TERMINAL_OUTCOME", evaluator: null, rowCount: rowHits.length });
      }
    }

    // verify notEvaluated entries all exist in manifest
    for (const p of notEvalByPath.keys()) {
      if (!seenPaths.has(p)) accountingProblems.push(`${p}: notEvaluated references undiscovered fixture path`);
    }
  }

  return {
    parserVersion: AER1_PARSER_VERSION,
    integrity,
    evaluated: { family: "id-binding", ...idBinding },
    alsoEvaluated,
    notEvaluated: skipped,
    notEvaluatedVectors: skipped.reduce((n, f) => n + f.vectors, 0),
    accounting,
    accountingProblems,
    ok: integrity.ok && idBinding.ok && alsoEvaluated.every((f) => f.ok) && accountingProblems.length === 0,
  };
}

function readFamilies(dir) {
  const { entries } = readCorpusIndex(dir);
  return (entries ?? []).map((f) => ({ path: f.path, family: familyOf(f.path), vectors: Number(f.vectors) || 0 }));
}

function main(argv) {
  const args = argv.slice(2);
  const json = args.includes("--json");
  const quiet = args.includes("--quiet");
  const dirArg = args.indexOf("--dir");
  const dir = dirArg >= 0 ? resolve(args[dirArg + 1]) : DEFAULT_CORPUS;

  let report;
  try {
    report = runCorpus(dir);
  } catch (error) {
    console.error(`AER1-CORPUS: ERROR ${error.message}`);
    process.exit(2);
  }

  if (json) {
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.ok ? 0 : 1);
  }

  if (!quiet) {
    console.log(
      `AER1-CORPUS (${report.parserVersion}) · kit ${report.integrity.kitVersion} · ${report.integrity.files} files · ${report.integrity.vectors} vectors · ${report.integrity.checks} checks`,
    );
    console.log(
      `integrity   ${report.integrity.ok ? "PASS" : "FAIL"} · evaluated_set_digest ${report.integrity.digest}`,
    );
    for (const p of report.integrity.problems) console.log(`  ! ${p}`);
    console.log("");
    console.log("family                         vectors  status");
    const matched = report.evaluated.rows.filter((r) => r.ok).length;
    console.log(
      `${"id-binding".padEnd(30)} ${String(report.evaluated.rows.length).padStart(7)}  EVALUATED ${matched}/${report.evaluated.rows.length} match`,
    );
    const byFamily = new Map();
    for (const f of report.notEvaluated) {
      const row = byFamily.get(f.family) ?? { vectors: 0 };
      row.vectors += f.vectors;
      byFamily.set(f.family, row);
    }
    for (const f of report.alsoEvaluated) {
      console.log(
        `${f.family.padEnd(30)} ${String(f.rows.length).padStart(7)}  EVALUATED ${f.rows.filter((r) => r.ok).length}/${f.rows.length} match`,
      );
    }
    for (const [family, row] of [...byFamily.entries()].sort((a, b) => b[1].vectors - a[1].vectors)) {
      console.log(`${family.padEnd(30)} ${String(row.vectors).padStart(7)}  NOT_CHECKED (family not implemented by ${report.parserVersion})`);
    }
    console.log("");
    for (const r of report.evaluated.rows) {
      const mark = r.ok ? "ok  " : "FAIL";
      console.log(`  ${mark} ${r.name.padEnd(28)} ${r.actual.digest}/${r.actual.idVerdict}/${r.actual.verdict}`);
    }
    for (const p of report.evaluated.problems) console.log(`  ! ${p}`);
  }

  const judged = [report.evaluated, ...report.alsoEvaluated];
  const matched = judged.reduce((n, f) => n + f.rows.filter((r) => r.ok).length, 0);
  const total = judged.reduce((n, f) => n + f.rows.length, 0);
  console.log(
    `AER1-CORPUS: ${report.ok ? "OK" : "FAIL"} — integrity ${report.integrity.ok ? "pass" : "fail"}, judged ${matched}/${total}, ${report.notEvaluatedVectors} vectors named not-checked`,
  );
  process.exit(report.ok ? 0 : 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv);
