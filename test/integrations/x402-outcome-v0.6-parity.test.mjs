/**
 * x402 settlement-outcome v0.6 comparability matrix — cross-runtime parity.
 *
 * The Node leg (`scripts/x402-outcome-v0.6-matrix.mjs`) and the stdlib-only
 * Python port (`implementations/python/x402_settlement_outcome_v06.py`) read
 * the same frozen packet and the same additive precedence ladder, each through
 * its own implementation of the rules. Their stdout bytes must be identical
 * for both `--json` and text output, including on a mutated packet where both
 * must print the same failing case id and the same Drift line.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
const PYTHON3 = process.platform === "win32" ? "python" : "python3";
process.env.PYTHONIOENCODING = process.env.PYTHONIOENCODING || "utf-8";
const normNL = (s) => (typeof s === 'string' ? s.replace(/\r\n/g, '\n') : s);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const NODE_MATRIX = join(ROOT, "scripts", "x402-outcome-v0.6-matrix.mjs");
const PY_MATRIX = join(ROOT, "implementations", "python", "x402_settlement_outcome_v06.py");
const PACKET = join(ROOT, "spec", "x402-settlement-outcome-v0.6.json");
const PACKET_DIGEST = "4949685664439df79c5311104010bb34353e86fd711dba6124465aab71581b0e";
const tmp = mkdtempSync(join(tmpdir(), "x402-outcome-v06-parity-"));

function runNode(args) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [NODE_MATRIX, ...args], { cwd: ROOT, encoding: "utf8", env });
}

function runPython(args) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(PYTHON3, [PY_MATRIX, ...args], { cwd: ROOT, encoding: "utf8", env });
}

test.after(() => rmSync(tmp, { recursive: true, force: true }));

test("x402 outcome v0.6 matrix: Node and Python print the same bytes on the frozen packet and precedence ladder", () => {
  const nodeJson = runNode(["--json"]);
  const pyJson = runPython(["--json"]);
  assert.equal(nodeJson.status, 0, nodeJson.stderr);
  assert.equal(pyJson.status, 0, pyJson.stderr);
  assert.equal(normNL(nodeJson.stdout), normNL(pyJson.stdout), "Node and Python JSON reports differ");

  const report = JSON.parse(nodeJson.stdout);
  assert.equal(report.schema, "x402-outcome-v0.6-matrix/1");
  assert.equal(report.packet, "x402-settlement-outcome-v0.6");
  assert.equal(report.packetDigest, PACKET_DIGEST);
  assert.equal(report.packetDigestOk, true);
  assert.equal(report.packetBytes, 28699);
  assert.equal(report.precedenceFixture, "x402-outcome-v0.6-precedence");
  assert.deepEqual(report.vectorSummary, { cases: 22, match: 22, mismatch: 0, mismatches: [] });
  assert.deepEqual(report.precedenceSummary, { cases: 20, match: 20, mismatch: 0, mismatches: [] });
  assert.equal(report.invariantSummary.checks, 7);
  assert.equal(report.invariantSummary.ok, 7);
  assert.deepEqual(report.invariantSummary.failed, []);
  assert.equal(report.passed, true);

  const byId = Object.fromEntries(report.precedenceCases.map((c) => [c.id, c]));
  assert.equal(byId["trailing-newline-position-is-malformed"].observed.lag.lagBoundProvenanceDowngrade, "position_malformed");
  assert.equal(byId["missing-beats-malformed-unit-and-rail-mismatch"].observed.lag.lagBoundProvenanceDowngrade, "positions_missing");
  assert.equal(byId["malformed-beats-unit-and-rail-mismatch"].observed.lag.lagBoundProvenanceDowngrade, "position_malformed");
  assert.equal(byId["unit-mismatch-beats-one-sided-rail-missing"].observed.lag.lagBoundProvenanceDowngrade, "position_unit_mismatch");
  assert.equal(byId["rail-missing-beats-other-side-rail-label"].observed.lag.lagBoundProvenanceDowngrade, "rail_missing");
  assert.equal(byId["both-rails-present-different-is-rail-mismatch"].observed.lag.lagBoundProvenanceDowngrade, "rail_mismatch");
  assert.equal(byId["comparable-positions-equal-rails-earns-observed"].observed.lag.lagBoundProvenance, "observed_by_client");
  assert.equal(byId["comparable-positions-equal-rails-earns-observed"].observed.nextCheckHint, "recheck_after_lag_bound");
  assert.equal(byId["unknown-distance-with-no-measurement-stays-unknown"].observed.lag.known, false);
  assert.equal(byId["both-absent-never-asserted-claimed-no-downgrade"].observed.lag.lagBoundProvenanceDowngrade, undefined);

  const nodeText = runNode([]);
  const pyText = runPython([]);
  assert.equal(nodeText.status, 0, nodeText.stderr);
  assert.equal(pyText.status, 0, pyText.stderr);
  assert.equal(normNL(nodeText.stdout), normNL(pyText.stdout), "Node and Python text reports differ");
  assert.match(nodeText.stdout, /X402-OUTCOME-V0\.6-MATRIX 22\/22 vector cases · 20\/20 precedence cases · 7\/7 invariants · packet sha256 4949685664439df79c5311104010bb34353e86fd711dba6124465aab71581b0e/);
  assert.match(nodeText.stdout, /OUTCOME-V0\.6-MATRIX OK/);
});

test("x402 outcome v0.6 matrix: a mutated expected reason fails identically in both runtimes", () => {
  const packet = JSON.parse(readFileSync(PACKET, "utf8"));
  const bound = packet.vectors.find((v) => v.id === "indexer-lag-bound-provenance");
  const malformed = bound.cases.find((c) => c.expected?.lag?.lagBoundProvenanceDowngrade === "position_malformed");
  assert.ok(malformed, "the malformed provenance case must exist in the frozen packet");
  malformed.expected.lag.lagBoundProvenanceDowngrade = "rail_mismatch";
  const mutated = join(tmp, "mutated-packet.json");
  writeFileSync(mutated, JSON.stringify(packet, null, 2) + "\n", "utf8");

  const nodeJson = runNode(["--packet", mutated, "--json"]);
  const pyJson = runPython(["--packet", mutated, "--json"]);
  assert.equal(nodeJson.status, 1);
  assert.equal(pyJson.status, 1);
  assert.equal(normNL(nodeJson.stdout), normNL(pyJson.stdout), "failed JSON reports differ between runtimes");

  const report = JSON.parse(nodeJson.stdout);
  assert.equal(report.packetDigestOk, false);
  assert.deepEqual(report.vectorSummary.mismatches, ["indexer-lag-bound-provenance#6"]);
  assert.equal(report.precedenceSummary.mismatch, 0);
  assert.equal(report.passed, false);

  const nodeText = runNode(["--packet", mutated]);
  const pyText = runPython(["--packet", mutated]);
  assert.equal(nodeText.status, 1);
  assert.equal(pyText.status, 1);
  assert.equal(normNL(nodeText.stdout), normNL(pyText.stdout), "failed text reports differ between runtimes");
  assert.match(nodeText.stdout, /FAIL packet_digest observed/);
  assert.match(nodeText.stdout, /FAIL vector indexer-lag-bound-provenance#6/);
  assert.match(nodeText.stdout, /OUTCOME-V0\.6-MATRIX DRIFT/);
  assert.doesNotMatch(nodeText.stdout, /FAIL precedence/);
});
