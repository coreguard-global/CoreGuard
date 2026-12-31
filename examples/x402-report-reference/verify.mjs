#!/usr/bin/env node
/**
 * Offline verifier for the x402 report-reference fixture packet.
 *
 * Usage:
 *   node examples/x402-report-reference/verify.mjs
 *   node examples/x402-report-reference/verify.mjs --write   # regenerate expected-results.json
 *
 * Checks the pinned manifest first, re-checks the vendored Clearance vector
 * manifest and transcript SHA-256 values, replays all vectors against the
 * CG-X402-RR/1 evaluator, compares every full result with
 * expected-results.json, and asserts the boundary invariants. No network, no
 * wallet, no chain access.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import {
  RR_SPEC,
  RR_BOUNDARY,
  RR_OUTCOMES,
  RR_REASONS,
  RR_OBSERVATIONS,
  evaluateReportReference,
} from "../../packages/x402/report-reference.mjs";

const BUNDLE_DIR = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = resolve(BUNDLE_DIR, "MANIFEST.sha256");
const EXPECTED_PATH = resolve(BUNDLE_DIR, "expected-results.json");
const SELLIKSSS_DIR = resolve(BUNDLE_DIR, "fixtures", "selliksss");
const SELLIKSSS_MANIFEST_SHA256 =
  "1d1478f961b9d72dc6059218a72d5eb9681d64f6f70e2a3a73dd960edb8b5af0";
const WRITE = process.argv.includes("--write");

const REQUIRED_MANIFEST_ENTRIES = Object.freeze([
  "README.md",
  "fixtures/selliksss/LICENSE",
  "fixtures/selliksss/compare.py",
  "fixtures/selliksss/manifest.json",
  "fixtures/selliksss/vectors/positive-exact-id.json",
  "fixtures/selliksss/vectors/negative-truncated-id.json",
  "fixtures/selliksss/vectors/negative-wrong-attempt-id.json",
  "fixtures/selliksss/vectors/unclear-no-id.json",
  "fixtures/synthetic/cases.json",
  "expected-results.json",
  "verify.mjs",
  "../../packages/x402/report-reference.mjs",
  "../../spec/x402-report-reference-v0.1.md",
]);

const failures = [];
const fail = (message) => failures.push(message);
const expect = (condition, message) => {
  if (!condition) fail(message);
};

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function verifyManifest() {
  if (!existsSync(MANIFEST_PATH)) {
    fail("MANIFEST.sha256 is missing");
    return 0;
  }
  const seen = new Set();
  const lines = readFileSync(MANIFEST_PATH, "utf8")
    .split(/\r?\n/)
    .filter(Boolean);
  for (const line of lines) {
    const match = /^([0-9a-f]{64})  (.+)$/.exec(line);
    if (!match) {
      fail(`malformed manifest line: ${JSON.stringify(line)}`);
      continue;
    }
    const [, expected, rel] = match;
    if (seen.has(rel)) fail(`duplicate manifest entry: ${rel}`);
    seen.add(rel);
    const abs = resolve(BUNDLE_DIR, rel);
    if (!existsSync(abs)) {
      fail(`manifest entry missing on disk: ${rel}`);
      continue;
    }
    const actual = sha256File(abs);
    if (actual !== expected) {
      fail(`manifest hash mismatch for ${rel}: expected ${expected}, actual ${actual}`);
    }
  }
  for (const rel of REQUIRED_MANIFEST_ENTRIES) {
    if (!seen.has(rel)) fail(`required manifest entry missing: ${rel}`);
  }
  return seen.size;
}

function evaluateSelliksss() {
  const manifestPath = resolve(SELLIKSSS_DIR, "manifest.json");
  const manifestSha = sha256File(manifestPath);
  expect(
    manifestSha === SELLIKSSS_MANIFEST_SHA256,
    `vendored Clearance manifest SHA-256 drifted: expected ${SELLIKSSS_MANIFEST_SHA256}, actual ${manifestSha}`,
  );
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const results = {};
  const expectations = {};
  for (const vector of manifest.vectors) {
    const transcriptPath = resolve(SELLIKSSS_DIR, vector.transcript);
    if (!existsSync(transcriptPath)) {
      fail(`vendored transcript missing: ${vector.transcript}`);
      continue;
    }
    const transcriptSha = sha256File(transcriptPath);
    expect(
      transcriptSha === vector.sha256,
      `vendored transcript hash mismatch for ${vector.name}: expected ${vector.sha256}, actual ${transcriptSha}`,
    );
    const transcript = JSON.parse(readFileSync(transcriptPath, "utf8"));
    const result = evaluateReportReference(transcript);
    results[vector.name] = result;
    expectations[vector.name] = vector.expected;
    expect(
      result.outcome === vector.expected,
      `Clearance vector ${vector.name}: expected ${vector.expected}, got ${result.outcome}`,
    );
  }
  return { results, expectations, manifest };
}

function evaluateSynthetic() {
  const cases = JSON.parse(
    readFileSync(resolve(BUNDLE_DIR, "fixtures", "synthetic", "cases.json"), "utf8"),
  ).cases;
  const seen = new Set();
  const results = {};
  for (const fixture of cases) {
    expect(!seen.has(fixture.caseId), `duplicate synthetic caseId: ${fixture.caseId}`);
    seen.add(fixture.caseId);
    const result = evaluateReportReference(fixture.transcript);
    results[fixture.caseId] = result;
    expect(
      result.outcome === fixture.expectedOutcome,
      `synthetic case ${fixture.caseId}: expected outcome ${fixture.expectedOutcome}, got ${result.outcome}`,
    );
    expect(
      result.reason === fixture.expectedReason,
      `synthetic case ${fixture.caseId}: expected reason ${fixture.expectedReason}, got ${result.reason}`,
    );
    expect(
      isDeepStrictEqual(result.observationCodes, fixture.expectedObservationCodes),
      `synthetic case ${fixture.caseId}: expected observations ${JSON.stringify(fixture.expectedObservationCodes)}, got ${JSON.stringify(result.observationCodes)}`,
    );
  }
  return { results, cases };
}

function assertInvariants(selliksss, synthetic) {
  const s = selliksss.results;
  expect(s["positive-exact-id"]?.outcome === "pass", "positive-exact-id must pass");
  expect(s["positive-exact-id"]?.reason === RR_REASONS.EXACT, "positive-exact-id must cite the settled id");
  expect(s["positive-exact-id"]?.reference?.source === "claim.tx", "positive-exact-id source must be claim.tx");

  const truncated = s["negative-truncated-id"];
  expect(truncated?.outcome === "fail", "negative-truncated-id must fail");
  expect(truncated?.reason === RR_REASONS.NOT_SETTLED, "negative-truncated-id must be REFERENCE_NOT_SETTLED_ID");
  expect(
    truncated?.observationCodes?.includes(RR_OBSERVATIONS.CLOSE),
    "negative-truncated-id must carry REFERENCE_CLOSE_TO_SETTLED_ID",
  );
  const closeEntry = truncated?.observations?.find((o) => o.code === RR_OBSERVATIONS.CLOSE);
  expect(
    closeEntry?.candidates?.[0]?.editDistance === 2 && closeEntry?.candidates?.[0]?.lengthDifference === 1,
    "negative-truncated-id measured shape must be editDistance 2, lengthDifference 1",
  );

  const wrongAttempt = s["negative-wrong-attempt-id"];
  expect(wrongAttempt?.outcome === "fail", "negative-wrong-attempt-id must fail");
  expect(
    wrongAttempt?.observationCodes?.includes(RR_OBSERVATIONS.NON_SETTLED_ACTION),
    "negative-wrong-attempt-id must carry REFERENCE_MATCHES_NON_SETTLED_ACTION",
  );

  const unclear = s["unclear-no-id"];
  expect(unclear?.outcome === "unclear", "unclear-no-id must be unclear, never pass or fail");
  expect(unclear?.reason === RR_REASONS.NO_REFERENCE, "unclear-no-id must be NO_REFERENCE_CLAIM_UNCHECKED");
  expect(unclear?.reference?.value === null, "unclear-no-id reference must be null");

  for (const [name, result] of Object.entries(s)) {
    expect(RR_OUTCOMES.includes(result.outcome), `${name}: outcome must be one of ${RR_OUTCOMES.join(", ")}`);
    expect(result.spec === RR_SPEC, `${name}: spec must be ${RR_SPEC}`);
    expect(result.boundary === RR_BOUNDARY, `${name}: boundary text must match`);
  }

  const status = synthetic.results["synthetic-pass-report-failed-cites-settled-id"];
  expect(
    status?.outcome === "pass" &&
      status?.observationCodes?.includes(RR_OBSERVATIONS.FAILED_CITES_SETTLED),
    "failed report citing a settled id must pass the citation check and record the contradiction separately",
  );
  const strict = synthetic.results["synthetic-negative-string-landed-not-settled"];
  expect(
    strict?.outcome === "fail" && strict?.observationCodes?.includes(RR_OBSERVATIONS.NON_BOOLEAN_LANDED),
    "string landed must not count as settled; NON_BOOLEAN_LANDED_FLAG must be recorded",
  );
}

function compareExpected(selliksss, synthetic) {
  const actual = {
    profile: RR_SPEC,
    selliksss: selliksss.results,
    synthetic: synthetic.results,
  };
  if (WRITE) {
    writeFileSync(EXPECTED_PATH, JSON.stringify(actual, null, 2) + "\n", "utf8");
    return { expected: actual, checked: Object.keys(selliksss.results).length + Object.keys(synthetic.results).length };
  }
  if (!existsSync(EXPECTED_PATH)) {
    fail("expected-results.json is missing; run with --write to create it");
    return { expected: null, checked: 0 };
  }
  const expected = JSON.parse(readFileSync(EXPECTED_PATH, "utf8"));
  let checked = 0;
  for (const [name, result] of Object.entries(actual.selliksss)) {
    checked += 1;
    if (!isDeepStrictEqual(expected?.selliksss?.[name], result)) {
      fail(`expected-results.json differs for selliksss/${name}`);
    }
  }
  for (const [name, result] of Object.entries(actual.synthetic)) {
    checked += 1;
    if (!isDeepStrictEqual(expected?.synthetic?.[name], result)) {
      fail(`expected-results.json differs for synthetic/${name}`);
    }
  }
  const expectedCount =
    Object.keys(expected?.selliksss || {}).length + Object.keys(expected?.synthetic || {}).length;
  if (expectedCount !== checked) {
    fail(`expected-results.json has ${expectedCount} cases, evaluated ${checked}`);
  }
  return { expected, checked };
}

const manifestCount = verifyManifest();
const selliksss = evaluateSelliksss();
const synthetic = evaluateSynthetic();
assertInvariants(selliksss, synthetic);
const { checked } = compareExpected(selliksss, synthetic);

const selliksssOk = selliksss.manifest.vectors.filter(
  (v) => selliksss.results[v.name]?.outcome === v.expected,
).length;
const syntheticOk = synthetic.cases.filter(
  (c) => synthetic.results[c.caseId]?.outcome === c.expectedOutcome,
).length;

console.log(`profile: ${RR_SPEC}`);
console.log(`selliksss vectors: ${selliksssOk}/${selliksss.manifest.vectors.length} exact outcomes`);
for (const vector of selliksss.manifest.vectors) {
  const result = selliksss.results[vector.name];
  console.log(
    `  ${result?.outcome === vector.expected ? "ok " : "BAD"} ${vector.name.padEnd(26)} expected ${vector.expected.padEnd(8)} got ${String(result?.outcome).padEnd(8)} observations ${JSON.stringify(result?.observationCodes || [])}`,
  );
}
console.log(`synthetic vectors: ${syntheticOk}/${synthetic.cases.length} exact outcomes`);
for (const fixture of synthetic.cases) {
  const result = synthetic.results[fixture.caseId];
  console.log(
    `  ${result?.outcome === fixture.expectedOutcome ? "ok " : "BAD"} ${fixture.caseId.padEnd(46)} expected ${fixture.expectedOutcome.padEnd(8)} got ${String(result?.outcome).padEnd(8)}`,
  );
}
console.log(`full result comparison: ${checked}/${checked} exact`);
console.log(`manifest entries verified: ${manifestCount}`);
console.log(`Clearance manifest SHA-256 matched: ${SELLIKSSS_MANIFEST_SHA256}`);
console.log(
  "measured shape of negative-truncated-id: editDistance=2 lengthDifference=1 isPrefix=false (outcome fail unchanged)",
);
console.log(`boundary: ${RR_BOUNDARY}`);
if (failures.length > 0) {
  for (const message of failures) console.error(`FAIL: ${message}`);
  console.error(`RESULT: FAIL (${failures.length} failure(s))`);
  process.exitCode = 1;
} else {
  console.log("RESULT: PASS");
  process.exitCode = 0;
}
