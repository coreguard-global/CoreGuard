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

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
export const DEFAULT_CORPUS = join(REPO, "test", "fixtures", "aer1-corpus-v1.5.7");

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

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
  const indexPath = join(dir, "corpus-index.json");
  if (!existsSync(indexPath)) return { ok: false, problems: ["corpus-index.json is missing"] };
  const index = JSON.parse(readFileSync(indexPath, "utf8"));
  const files = Array.isArray(index.files) ? index.files : [];
  const problems = [];
  let vectors = 0;
  let checks = 0;
  const onDisk = [];
  for (const file of files) {
    const abs = join(dir, file.path);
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
  // recomputed from what is on disk — not from the digests the index claims.
  // Computing it from the index made a tampered file fail one check instead of
  // two, and made the negative control a sentence with no teeth.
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
    files: files.length,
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

function runSchema03Records(dir) {
  const index = JSON.parse(readFileSync(join(dir, "corpus-index.json"), "utf8"));
  const rows = [];
  const problems = [];
  for (const entry of index.files ?? []) {
    if (!entry.path.startsWith("base/test-vectors/")) continue;
    const file = join(dir, entry.path);
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    const record = JSON.parse(text);
    const v = record.receipt_schema_version;
    if (v !== "0.3" && v !== "0.2") continue;
    // Only skip anchored records that the anchored runner explicitly evaluates.
    const baseName = entry.path.split("/").pop();
    if (record.anchor !== undefined && Object.prototype.hasOwnProperty.call(ANCHORED_EXPECTED, baseName)) continue;
    const expected = (entry.path.includes("/invalid/") || entry.path.includes("/invalid-profile/")) ? "invalid" : "verified";
    const parsed = parseAer1Record(record, { rawText: text });
    const observed = parsed.supportedVersion ? (parsed.verdict === "pass" ? "verified" : "invalid") : "not_checked";
    const ok = expected === observed;
    rows.push({ name: entry.path.split("/").pop(), path: entry.path, schema: v, expected, observed, ok, reason: (parsed.structure || []).filter((c) => !c.ok).map((c) => c.name) });
    if (!ok) problems.push(`${entry.path}: expected ${expected} got ${observed}`);
  }
  return { family: "schema-0.3/0.2", rows, problems, ok: rows.length > 0 && problems.length === 0 };
}

function runChainVectorsV1(dir) {
  const file = join(dir, "base/chain-vectors.json");
  const vectors = JSON.parse(readFileSync(file, "utf8")).vectors ?? [];
  const rows = []; const problems = [];
  for (const v of vectors) {
    const r = verifyAer1Chain(v.timeline, { version: "v1" });
    const observed = r.ok ? "valid" : "invalid";
    const expected = v.expected_verdict;
    const ok = observed === expected;
    rows.push({ name: v.name, expected, observed, ok, reason: (r.checks || []).filter(c => !c.ok).map(c => c.name) });
    if (!ok) problems.push(`${v.name}: expected ${expected} got ${observed}`);
  }
  return { family: "chain-vectors-v1", rows, problems, ok: problems.length === 0 };
}

function runChainVectorsV07(dir) {
  const file = join(dir, "base/chain-vectors-v07.json");
  const vectors = JSON.parse(readFileSync(file, "utf8")).vectors ?? [];
  const rows = []; const problems = [];
  for (const v of vectors) {
    const r = verifyAer1Chain(v.timeline, { version: "v07" });
    const observed = r.ok ? "valid" : "invalid";
    const expected = v.expected_verdict;
    const ok = observed === expected;
    rows.push({ name: v.name, expected, observed, ok, reason: (r.checks || []).filter(c => !c.ok).map(c => c.name) });
    if (!ok) problems.push(`${v.name}: expected ${expected} got ${observed}`);
  }
  return { family: "chain-vectors-v07", rows, problems, ok: problems.length === 0 };
}

function runCommitmentVectors(dir) {
  const file = join(dir, "base/commitment-vectors.json");
  const raw = readFileSync(file, "utf8");
  const vectors = JSON.parse(raw).vectors ?? [];
  const rows = []; const problems = [];
  for (const v of vectors) {
    // Preserve raw lexeme check for entry_count (JSON.parse collapses 5.0 -> 5).
    let entryCountLexeme = v.commitment?.entry_count;
    // Try to extract raw lexeme from source for this vector's commitment.entry_count
    const nameIdx = raw.indexOf(JSON.stringify(v.name));
    if (nameIdx >= 0) {
      const chunk = raw.slice(nameIdx, nameIdx + 8000);
      const m = chunk.match(/"entry_count"\s*:\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/);
      if (m) entryCountLexeme = m[1]; // string lexeme preserves float form
    }
    const r = verifyAer1Commitment(v.timeline, v.commitment, { entryCountLexeme });
    const observed = r.ok ? "valid" : "invalid";
    const expected = v.expected_verdict;
    const ok = observed === expected;
    rows.push({ name: v.name, expected, observed, ok, reason: (r.checks || []).filter(c => !c.ok).map(c => c.name) });
    if (!ok) problems.push(`${v.name}: expected ${expected} got ${observed}`);
  }
  return { family: "commitment-vectors", rows, problems, ok: problems.length === 0 };
}

function runWorkflowMerkleVectors(dir) {
  const file = join(dir, "workflow-merkle-seq-output-v1.json");
  const vectors = JSON.parse(readFileSync(file, "utf8")).vectors ?? [];
  const rows = []; const problems = [];
  for (const v of vectors) {
    const r = verifyAer1WorkflowMerkle({ steps: v.steps, merkleRoot: v.merkle_root, merkleVersion: v.merkle_version, merkleVersionPresent: v.merkle_version !== undefined });
    const observed = r.ok ? "valid" : "invalid";
    const expected = v.expected_verdict;
    const ok = observed === expected;
    rows.push({ name: v.name, expected, observed, ok, reason: (r.checks || []).filter(c => !c.ok).map(c => c.name) });
    if (!ok) problems.push(`${v.name}: expected ${expected} got ${observed}`);
  }
  return { family: "workflow-merkle-seq-output-v1", rows, problems, ok: problems.length === 0 };
}

/** Every schema 0.4 record, valid and invalid, against the parser. */
function runSchema04Records(dir) {
  const index = JSON.parse(readFileSync(join(dir, "corpus-index.json"), "utf8"));
  const rows = [];
  const problems = [];
  const kit = String(index.kit_version || "");
  const allowOptionalInnerProvenance = /^1\.(6\.|[7-9]|[1-9][0-9])/.test(kit); // draft-26 / v1.6.2+
  for (const entry of index.files ?? []) {
    if (!entry.path.startsWith("base/test-vectors/")) continue;
    const file = join(dir, entry.path);
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    const record = JSON.parse(text);
    if (record.receipt_schema_version !== "0.4") continue;
    const expected = entry.path.includes("/invalid/") ? "invalid" : "verified";
    const parsed = parseAer1Record(record, { rawText: text, allowOptionalInnerProvenance });
    const observed = parsed.supportedVersion ? (parsed.verdict === "pass" ? "verified" : "invalid") : "not_checked";
    const ok = expected === observed;
    rows.push({ name: entry.path.split("/").pop(), expected, observed, ok, reason: parsed.structure.filter((c) => !c.ok).map((c) => c.name) });
    if (!ok) problems.push(`${entry.path}: expected ${expected} got ${observed}`);
  }
  return { family: "schema-0.4", rows, problems, ok: rows.length >= 21 && problems.length === 0, allowOptionalInnerProvenance };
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
    rows.push({ name, expected, observed: got.outcome, ok, reason: got.reason });
    if (!ok) problems.push(`${name}: expected ${expected} got ${got.outcome}`);
  }
  return { family: "anchored", rows, problems, ok: rows.length === 6 && problems.length === 0 };
}

function isJudgedRecord(dir, relPath) {
  if (!relPath.startsWith("base/test-vectors/")) return false;
  const file = join(dir, relPath);
  if (!existsSync(file)) return false;
  try {
    const record = JSON.parse(readFileSync(file, "utf8"));
    const v = record.receipt_schema_version;
    // schema 0.4 judged by runSchema04Records.
    // schema 0.3/0.2 judged by runSchema03Records (non-anchored) or runAnchoredRecords (anchored).
    if (v === "0.4" || v === "0.3" || v === "0.2") return true;
    return record.anchor !== undefined;
  } catch {
    return false;
  }
}

/** The full picture: integrity, the judged families, and the families not run. */
export function runCorpus(dir = DEFAULT_CORPUS) {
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
        runSchema03Records(dir),
        runChainVectorsV1(dir),
        runChainVectorsV07(dir),
        runCommitmentVectors(dir),
        runWorkflowMerkleVectors(dir),
      ]
    : [];
  const skipped = (integrity.ok ? readFamilies(dir) : []).filter(
    (f) => !EVALUATED_FAMILIES.includes(f.path) && !isJudgedRecord(dir, f.path),
  );
  return {
    parserVersion: AER1_PARSER_VERSION,
    integrity,
    evaluated: { family: "id-binding", ...idBinding },
    alsoEvaluated,
    notEvaluated: skipped,
    notEvaluatedVectors: skipped.reduce((n, f) => n + f.vectors, 0),
    ok: integrity.ok && idBinding.ok && alsoEvaluated.every((f) => f.ok),
  };
}

function readFamilies(dir) {
  const index = JSON.parse(readFileSync(join(dir, "corpus-index.json"), "utf8"));
  return (index.files ?? []).map((f) => ({ path: f.path, family: familyOf(f.path), vectors: Number(f.vectors) || 0 }));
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
