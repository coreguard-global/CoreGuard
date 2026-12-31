/**
 * sigma-range-bench.test.mjs — the measurement artifact backs the claims.
 *
 * The backend's benchmark is not run in the test suite (it is a measurement,
 * not an assertion). This test holds the committed artifact to the honesty
 * rules: it must exist, carry its full environment block, respect the
 * pre-registered run count, publish its verdict (including a REJECT), and
 * never raise the protocol status above RESEARCH.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import { PREREGISTERED_THRESHOLDS } from "../../scripts/zk-measure-harness.mjs";

const REPO = process.cwd();
const ARTIFACT = join(REPO, "research", "zk", "sigma-range-measurements.json");

test("the measurement artifact exists and its check command passes", () => {
  assert.equal(existsSync(ARTIFACT), true);
  const run = spawnSync(process.execPath, [join(REPO, "scripts", "zk-sigma-range-bench.mjs"), "--check"], { cwd: REPO, encoding: "utf8" });
  assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  assert.match(run.stdout, /artifact present/);
});

test("the artifact carries a complete environment block and at least the pre-registered run count", () => {
  const artifact = JSON.parse(readFileSync(ARTIFACT, "utf8"));
  assert.equal(artifact.system, "SIGMA_RANGE_MODP14");
  assert.equal(artifact.status, "MEASURED");
  assert.equal(artifact.rows.length, 1);
  const [row] = artifact.rows;
  for (const field of ["hardware", "toolchain", "circuitVersion", "command", "runs"]) {
    assert.ok(row.environment[field], `environment.${field} is required`);
  }
  assert.ok(row.environment.runs >= PREREGISTERED_THRESHOLDS.minMeasuredRuns);
  assert.ok(Number.isFinite(row.metrics.proofBytes) && row.metrics.proofBytes > 0);
  assert.ok(Number.isFinite(row.proverPercentiles.p50) && Number.isFinite(row.proverPercentiles.p95));
  assert.ok(Number.isFinite(row.verifierPercentiles.p50) && Number.isFinite(row.verifierPercentiles.p95));
  assert.ok(row.proverPercentiles.p95 >= row.proverPercentiles.p50);
});

test("the verdict is judged against the pre-registered thresholds, not adjusted after the fact", () => {
  const artifact = JSON.parse(readFileSync(ARTIFACT, "utf8"));
  assert.ok(["ACCEPT", "REJECT"].includes(artifact.judged.verdict));
  assert.equal(artifact.judged.id, artifact.rows[0].id);
  if (artifact.rows[0].metrics.proofBytes > PREREGISTERED_THRESHOLDS.maxProofBytes) {
    assert.equal(artifact.judged.verdict, "REJECT", "an over-threshold proof size must be published as REJECT");
    assert.ok(artifact.judged.reasons.some((reason) => reason.includes("proofBytes")));
  }
  // No on-chain gas/instruction claim is allowed without a verifier contract.
  assert.equal(artifact.rows[0].metrics.verifyGas, null);
  assert.equal(artifact.rows[0].metrics.verifyInstructions, null);
});

test("the artifact keeps the claim boundary: RESEARCH, self-reviewed only, zkClaim NONE", () => {
  const artifact = JSON.parse(readFileSync(ARTIFACT, "utf8"));
  assert.equal(artifact.protocolStatus, "RESEARCH");
  assert.equal(artifact.zkClaim, "NONE");
  assert.equal(artifact.selfReviewedOnly, true);
  assert.ok(artifact.boundaries.some((b) => /independent cryptographic review/i.test(b)));
  assert.ok(artifact.boundaries.some((b) => /on-chain/i.test(b)));
});
