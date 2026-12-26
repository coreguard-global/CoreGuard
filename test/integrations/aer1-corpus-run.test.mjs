/**
 * The published AER-1 corpus, run — and the part we do not run, named.
 *
 * Two claims, kept apart because merging them is how "we run their corpus"
 * becomes a sentence nobody can check:
 *
 *   INTEGRITY  72 vendored files reproduce the published per-file sha256 and the
 *              published `evaluated_set_digest` — offline, no network.
 *   SEMANTICS  the judged families are replayed through CG-AER1/1 and compared
 *              to each vector's pin; the remaining 84 vectors are enumerated
 *              and reported NOT_CHECKED with a reason, never green.
 *
 * A negative control is included: flipping one byte in one vendored file must
 * fail integrity and name the file. Without it, "integrity PASS" is a sentence
 * with no teeth.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_CORPUS, EVALUATED_FAMILIES, runCorpus, verifyCorpus } from "../../scripts/aer1-corpus.mjs";
import { parseAer1Record, aer1Outcome } from "../../packages/agent-commerce/aer1.mjs";

test("the vendored corpus reproduces the published set digest, offline", () => {
  const integrity = verifyCorpus(DEFAULT_CORPUS);
  assert.deepEqual(integrity.problems, []);
  assert.equal(integrity.ok, true);
  assert.equal(integrity.files, 73);
  assert.equal(integrity.vectors, 144);
  assert.equal(integrity.checks, 147);
  assert.equal(integrity.digest, integrity.expected);
  assert.match(integrity.digest, /^sha256:[0-9a-f]{64}$/);
});

test("the id-binding family matches every published pin", () => {
  const report = runCorpus(DEFAULT_CORPUS);
  assert.equal(report.ok, true);
  assert.equal(report.evaluated.rows.length, 6);
  for (const row of report.evaluated.rows) {
    assert.equal(row.ok, true, `${row.name}: expected ${JSON.stringify(row.expected)} got ${JSON.stringify(row.actual)}`);
  }
  assert.deepEqual(
    report.evaluated.rows.map((r) => r.actual.idVerdict),
    ["unverified", "matched", "mismatched", "resolved", "mismatched", "absent"],
  );
});

test("the families this build does not judge are counted, not claimed", () => {
  const report = runCorpus(DEFAULT_CORPUS);
  assert.equal(report.notEvaluatedVectors, 0);
  assert.deepEqual(report.notEvaluated, []);
});

test("the newly judged families are replayed, not merely listed", () => {
  const report = runCorpus(DEFAULT_CORPUS);
  assert.equal(report.ok, true);
  assert.deepEqual(report.accountingProblems, []);
  assert.deepEqual(
    report.alsoEvaluated.map((f) => [f.family, f.rows.length, f.rows.filter((r) => r.ok).length]),
    [
      ["merkle", 9, 9],
      ["unicode", 5, 5],
      ["anchor", 8, 8],
      ["anchored", 6, 6],
      ["schema-0.4", 22, 22],
      ["single-record-non-0.4", 36, 36],
      ["invalid-profile", 1, 1],
      ["chain-vectors", 7, 7],
      ["chain-vectors-v07", 28, 28],
      ["commitment-vectors", 8, 8],
      ["workflow-merkle-seq-output-v1", 8, 8],
    ],
  );
  // G-004A: invalid-profile path must exercise the profile resolver, not only parseAer1Record.
  const invalidProfile = report.alsoEvaluated.find((f) => f.family === "invalid-profile");
  assert.equal(invalidProfile.rows[0].profileOutcome, "verification_failed");
  assert.equal(invalidProfile.rows[0].profileReason, "STRUCTURE_INVALID");
});

test("integrity has teeth: one flipped byte fails by path", () => {
  const temp = mkdtempSync(join(tmpdir(), "cg-aer1-"));
  try {
    cpSync(DEFAULT_CORPUS, temp, { recursive: true });
    const target = join(temp, "base", "id-binding-vectors.json");
    const bytes = readFileSync(target);
    const mutated = Buffer.from(bytes);
    mutated[mutated.length - 2] = mutated[mutated.length - 2] ^ 0x01;
    writeFileSync(target, mutated);

    const integrity = verifyCorpus(temp);
    assert.equal(integrity.ok, false);
    assert.ok(
      integrity.problems.some((p) => p.startsWith("base/id-binding-vectors.json: sha256")),
      `expected a named sha256 failure, got ${JSON.stringify(integrity.problems)}`,
    );
    assert.ok(integrity.problems.some((p) => p.startsWith("evaluated_set_digest")));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});


test("G-007: anchored records in valid/ are evaluated (no silent skip)", () => {
  const report = runCorpus(DEFAULT_CORPUS);
  const legacy = report.alsoEvaluated.find((f) => f.family === "single-record-non-0.4");
  for (const name of ["legacy-real-2.json", "real-1-bare.json", "receipt-02.json", "receipt-03-live.json"]) {
    const row = legacy.rows.find((r) => r.name === name);
    assert.ok(row, `missing row for ${name}`);
    assert.equal(row.ok, true, `${name} not ok`);
    assert.equal(row.expected, "verified");
    assert.equal(row.observed, "verified");
  }
  assert.equal(report.accountingProblems.length, 0);
});

test("G-007: accounting invariant reconciles discovered manifest entries (no silent omission)", () => {
  const report = runCorpus(DEFAULT_CORPUS);
  assert.deepEqual(report.accountingProblems, []);
  // Every manifest file is either in a judged/evaluated family or explicitly notEvaluated.
  const manifest = JSON.parse(readFileSync(join(DEFAULT_CORPUS, "corpus-index.json"), "utf8"));
  const notEval = new Set(report.notEvaluated.map((f) => f.path));
  // all 4 formerly-silent fixtures must be evaluated (not notEvaluated)
  for (const name of ["legacy-real-2.json", "real-1-bare.json", "receipt-02.json", "receipt-03-live.json"]) {
    const entry = manifest.files.find((f) => f.path.endsWith("/" + name));
    assert.ok(entry, "manifest entry missing");
    assert.equal(notEval.has(entry.path), false, `${name} must not be notEvaluated`);
  }
  // no silent omissions: notEvaluated + evaluated families cover manifest
  assert.equal(report.ok, true);
});

test("an AER-1 schema this build does not implement is NOT_CHECKED, version named", () => {
  const bytes = Buffer.from(JSON.stringify({ receipt_schema_version: "9.9", output: { text: "x" } }), "utf8");
  const record = {
    id: "11111111-1111-4111-8111-111111111111",
    receipt_schema_version: "9.9",
    canonical_byte_length: bytes.length,
    canonical_bytes: bytes.toString("base64"),
    output_hash: `sha256:${"0".repeat(64)}`,
  };
  const parsed = parseAer1Record(record);
  assert.equal(parsed.supportedVersion, false);
  const outcome = aer1Outcome(parsed);
  assert.equal(outcome.outcome, "NOT_CHECKED");
  assert.equal(outcome.blocks, false);
  assert.match(outcome.reason, /9\.9/);
});
