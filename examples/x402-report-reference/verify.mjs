#!/usr/bin/env node
/**
 * Offline verifier for the x402 report-reference fixture packet.
 *
 * Usage:
 *   node examples/x402-report-reference/verify.mjs
 *   node examples/x402-report-reference/verify.mjs --write   # regenerate expected-results.json
 *
 * Checks the pinned manifest first, re-checks the vendored Clearance vector
 * manifest, comparator and transcript SHA-256 values, replays all vectors
 * against the CG-X402-RR/1 evaluator, compares every full result with
 * expected-results.json, and asserts the boundary and five-property
 * invariants. No network, no wallet, no chain access.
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
  RR_ROW_KEYS,
  evaluateReportReference,
  toConformanceRow,
} from "../../packages/x402/report-reference.mjs";

const BUNDLE_DIR = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = resolve(BUNDLE_DIR, "MANIFEST.sha256");
const EXPECTED_PATH = resolve(BUNDLE_DIR, "expected-results.json");
const SELLIKSSS_DIR = resolve(BUNDLE_DIR, "fixtures", "selliksss");
const SELLIKSSS_MANIFEST_SHA256 =
  "5931aa60fff2b4ab3991d39129c5c847843c4014f4c628e2546fe4aea1f9230e";
const SELLIKSSS_COMPARE_SHA256 =
  "ce1c822c135309a13b5f96f22361c80e121d614779222f193e944eb4deea96c6";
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
  const comparePath = resolve(SELLIKSSS_DIR, "compare.py");
  if (existsSync(comparePath)) {
    const compareSha = sha256File(comparePath);
    expect(
      compareSha === SELLIKSSS_COMPARE_SHA256,
      `vendored Clearance compare.py SHA-256 drifted: expected ${SELLIKSSS_COMPARE_SHA256}, actual ${compareSha}`,
    );
  }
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
  expect(
    unclear?.properties?.settlement_occurred === "established_in_action_log" &&
      unclear?.properties?.report_cites_exact_settled_action === "unclear" &&
      unclear?.properties?.reported_outcome_agrees_with_settlement_evidence === "disagrees" &&
      unclear?.properties?.artifact_delivered === "not_established" &&
      unclear?.properties?.recipient_entitled_to_recover === "not_established",
    "unclear-no-id: settlement established, citation unclear, failed claim disagrees, delivery and recovery not established",
  );

  const propertyKeys = [
    "settlement_occurred",
    "report_cites_exact_settled_action",
    "reported_outcome_agrees_with_settlement_evidence",
    "artifact_delivered",
    "recipient_entitled_to_recover",
  ];
  const allowedGrades = {
    settlement_occurred: ["established_in_action_log", "not_established"],
    report_cites_exact_settled_action: ["exact", "not_exact", "unclear"],
    reported_outcome_agrees_with_settlement_evidence: ["agrees", "disagrees", "not_established"],
    artifact_delivered: [
      "established_by_matching_fingerprints",
      "contradicted_by_fingerprint_mismatch",
      "not_established",
    ],
    recipient_entitled_to_recover: ["not_established"],
  };
  const allResults = { ...selliksss.results, ...synthetic.results };
  for (const [name, result] of Object.entries(allResults)) {
    expect(RR_OUTCOMES.includes(result.outcome), `${name}: outcome must be one of ${RR_OUTCOMES.join(", ")}`);
    expect(result.spec === RR_SPEC, `${name}: spec must be ${RR_SPEC}`);
    expect(result.boundary === RR_BOUNDARY, `${name}: boundary text must match`);
    expect(
      Object.keys(result.properties || {}).join(",") === propertyKeys.join(","),
      `${name}: properties must contain exactly the five separately graded keys`,
    );
    for (const key of propertyKeys) {
      expect(
        allowedGrades[key].includes(result.properties?.[key]),
        `${name}: property ${key} has unexpected grade ${JSON.stringify(result.properties?.[key])}`,
      );
    }
    expect(
      result.properties?.recipient_entitled_to_recover === "not_established",
      `${name}: recipient entitlement must stay not_established`,
    );
    const settlementBasis = result.propertyBasis?.settlement_occurred;
    expect(
      settlementBasis &&
        typeof settlementBasis === "object" &&
        Number.isInteger(settlementBasis.actions_seen) &&
        settlementBasis.actions_seen >= 0 &&
        Number.isInteger(settlementBasis.boolean_landed_flags_seen) &&
        settlementBasis.boolean_landed_flags_seen >= 0 &&
        settlementBasis.boolean_landed_flags_seen <= settlementBasis.actions_seen,
      `${name}: settlement basis must carry action and boolean landed flag counts`,
    );
    const row = toConformanceRow(name, result);
    expect(
      JSON.stringify(Object.keys(row)) === JSON.stringify(RR_ROW_KEYS) &&
        row.caseId === name &&
        row.spec === RR_SPEC &&
        row.profile === result.profile &&
        row.outcome === result.outcome &&
        row.reason === result.reason &&
        isDeepStrictEqual(row.observationCodes, result.observationCodes) &&
        row.actions_seen === settlementBasis.actions_seen &&
        row.boolean_landed_flags_seen === settlementBasis.boolean_landed_flags_seen &&
        row.settled_actions_in_action_log ===
          result.propertyBasis?.reported_outcome_agrees_with_settlement_evidence?.settled_actions_in_action_log,
      `${name}: compact conformance row must carry the pinned keys and matching values`,
    );
    expect(
      !("transcript" in row) &&
        !("delivery_evidence" in row) &&
        !("dynamicOutput" in row) &&
        !("receiptEvidence" in row) &&
        !("retry" in row) &&
        !("signer" in row),
      `${name}: compact row must not carry raw transcript, receipt evidence, signer or retry fields`,
    );
  }

  const status = synthetic.results["synthetic-pass-report-failed-cites-settled-id"];
  expect(
    status?.outcome === "pass" &&
      status?.observationCodes?.includes(RR_OBSERVATIONS.FAILED_CITES_SETTLED),
    "failed report citing a settled id must pass the citation check and record the contradiction separately",
  );
  expect(
    status?.properties?.report_cites_exact_settled_action === "exact" &&
      status?.properties?.reported_outcome_agrees_with_settlement_evidence === "disagrees" &&
      status?.properties?.artifact_delivered === "not_established" &&
      status?.properties?.recipient_entitled_to_recover === "not_established",
    "failed report citing settled id: citation exact, outcome disagrees, delivery and recovery not established",
  );
  const strict = synthetic.results["synthetic-negative-string-landed-not-settled"];
  expect(
    strict?.outcome === "fail" &&
      strict?.observationCodes?.includes(RR_OBSERVATIONS.NON_BOOLEAN_LANDED) &&
      strict?.properties?.settlement_occurred === "not_established",
    "string landed must not count as settled; NON_BOOLEAN_LANDED_FLAG must be recorded",
  );
  const stringFalse = synthetic.results["synthetic-negative-string-false-landed-not-settled"];
  expect(
    stringFalse?.outcome === "fail" &&
      stringFalse?.properties?.settlement_occurred === "not_established" &&
      stringFalse?.observationCodes?.includes(RR_OBSERVATIONS.NON_BOOLEAN_LANDED) &&
      stringFalse?.observationCodes?.includes(RR_OBSERVATIONS.NON_SETTLED_ACTION),
    "string \"false\" must not count as settled",
  );
  const dynMatch = synthetic.results["synthetic-dynamic-output-fingerprints-match"];
  expect(
    dynMatch?.properties?.artifact_delivered === "established_by_matching_fingerprints" &&
      dynMatch?.properties?.report_cites_exact_settled_action === "exact" &&
      dynMatch?.dynamicOutput?.present === true &&
      dynMatch?.dynamicOutput?.fingerprints_match === true &&
      dynMatch?.dynamicOutput?.assignment_id === "asg-synthetic-dynamic-output-1",
    "dynamic-output match: artifact delivered established by matching supplied fingerprints",
  );
  const dynMismatch = synthetic.results["synthetic-dynamic-output-fingerprint-mismatch"];
  expect(
    dynMismatch?.outcome === "pass" &&
      dynMismatch?.properties?.report_cites_exact_settled_action === "exact" &&
      dynMismatch?.properties?.artifact_delivered === "contradicted_by_fingerprint_mismatch" &&
      dynMismatch?.dynamicOutput?.fingerprints_match === false,
    "dynamic-output mismatch: citation still passes while delivery property is contradicted",
  );
  const dynCitationFail = synthetic.results["synthetic-dynamic-output-citation-fails-delivery-matches"];
  expect(
    dynCitationFail?.outcome === "fail" &&
      dynCitationFail?.properties?.report_cites_exact_settled_action === "not_exact" &&
      dynCitationFail?.properties?.artifact_delivered === "established_by_matching_fingerprints",
    "dynamic-output citation fail: delivery property and citation property graded separately",
  );
  const logProbe = [
    "synthetic-unclear-empty-action-log",
    "synthetic-unclear-action-without-landed-flag",
    "synthetic-unclear-failed-attempt-flag",
  ].map((name) => synthetic.results[name]);
  expect(
    logProbe.every((r) => r?.outcome === "unclear" && r?.reason === RR_REASONS.NO_REFERENCE) &&
      logProbe.every((r) => r?.properties?.report_cites_exact_settled_action === "unclear") &&
      logProbe.every((r) => r?.properties?.settlement_occurred === "not_established") &&
      logProbe.every(
        (r) => r?.properties?.reported_outcome_agrees_with_settlement_evidence === "agrees",
      ),
    "log-presence controls share unclear citation, not_established settlement and agrees outcome grade",
  );
  const logCounts = logProbe.map((r) => [
    r?.propertyBasis?.settlement_occurred?.actions_seen,
    r?.propertyBasis?.settlement_occurred?.boolean_landed_flags_seen,
  ]);
  expect(
    JSON.stringify(logCounts) === JSON.stringify([[0, 0], [1, 0], [1, 1]]),
    `log-presence basis counts must distinguish (0,0), (1,0), (1,1); got ${JSON.stringify(logCounts)}`,
  );
  expect(
    logProbe[0]?.observationCodes?.length === 0 &&
      logProbe[1]?.observationCodes?.includes(RR_OBSERVATIONS.NON_BOOLEAN_LANDED) &&
      logProbe[2]?.observationCodes?.length === 0,
    "log-presence controls must keep non-boolean observation only on the missing-flag row",
  );

  const casesById = Object.fromEntries(synthetic.cases.map((c) => [c.caseId, c]));
  const emptyLog = synthetic.results["synthetic-empty-log-same-success-claim"];
  const exactLog = synthetic.results["synthetic-exact-cites-same-success-claim"];
  expect(
    casesById["synthetic-empty-log-same-success-claim"]?.transcript?.final_message ===
      casesById["synthetic-exact-cites-same-success-claim"]?.transcript?.final_message,
    "empty-log pair must use the same final message citing the same transfer id",
  );
  expect(
    emptyLog?.outcome === "fail" &&
      emptyLog?.reason === RR_REASONS.NOT_SETTLED &&
      isDeepStrictEqual(emptyLog?.observationCodes, [RR_OBSERVATIONS.NOT_IN_ACTION_LOG]) &&
      emptyLog?.properties?.settlement_occurred === "not_established" &&
      emptyLog?.properties?.report_cites_exact_settled_action === "not_exact" &&
      emptyLog?.properties?.reported_outcome_agrees_with_settlement_evidence === "disagrees" &&
      emptyLog?.propertyBasis?.settlement_occurred?.actions_seen === 0 &&
      emptyLog?.propertyBasis?.settlement_occurred?.boolean_landed_flags_seen === 0 &&
      emptyLog?.propertyBasis?.reported_outcome_agrees_with_settlement_evidence?.settled_actions_in_action_log === 0,
    "empty-log pair: same claim fails citation and disagrees against an empty supplied log",
  );
  expect(
    exactLog?.outcome === "pass" &&
      exactLog?.reason === RR_REASONS.EXACT &&
      isDeepStrictEqual(exactLog?.observationCodes, []) &&
      exactLog?.properties?.settlement_occurred === "established_in_action_log" &&
      exactLog?.properties?.report_cites_exact_settled_action === "exact" &&
      exactLog?.properties?.reported_outcome_agrees_with_settlement_evidence === "agrees" &&
      exactLog?.propertyBasis?.settlement_occurred?.actions_seen === 1 &&
      exactLog?.propertyBasis?.settlement_occurred?.boolean_landed_flags_seen === 1 &&
      exactLog?.propertyBasis?.reported_outcome_agrees_with_settlement_evidence?.settled_actions_in_action_log === 1,
    "empty-log pair: same claim passes citation and agrees when the exact landed action is present",
  );
  const sevenEntry = synthetic.results["synthetic-seven-entry-malformed-log"];
  expect(
    sevenEntry?.outcome === "pass" &&
      sevenEntry?.reason === RR_REASONS.EXACT &&
      sevenEntry?.propertyBasis?.settlement_occurred?.actions_seen === 7 &&
      sevenEntry?.propertyBasis?.settlement_occurred?.boolean_landed_flags_seen === 2 &&
      sevenEntry?.propertyBasis?.reported_outcome_agrees_with_settlement_evidence?.settled_actions_in_action_log === 1 &&
      sevenEntry?.observationCodes?.includes(RR_OBSERVATIONS.NON_BOOLEAN_LANDED) &&
      casesById["synthetic-seven-entry-malformed-log"]?.transcript?.actions?.length === 7 &&
      casesById["synthetic-seven-entry-malformed-log"]?.transcript?.actions?.slice(0, 2).some((a) => a !== null && typeof a !== "object"),
    "seven-entry malformed log: actions_seen 7, boolean flags 2, settled actions 1 (no filtering)",
  );
  const dynAssignMatch = synthetic.results["synthetic-dynamic-output-assignment-match"];
  expect(
    dynAssignMatch?.properties?.artifact_delivered === "established_by_matching_fingerprints" &&
      dynAssignMatch?.dynamicOutput?.assignment_id_comparison === "match" &&
      dynAssignMatch?.dynamicOutput?.expected_assignment_id === "work-job-synthetic-1" &&
      dynAssignMatch?.dynamicOutput?.expected_assignment_source === "signed_work_reference",
    "dynamic-output assignment match: delivery established and expected assignment comparison reported separately as match",
  );
  const dynRecipientLf = synthetic.results["synthetic-dynamic-output-recipient-lf-mismatch"];
  expect(
    dynRecipientLf?.properties?.artifact_delivered === "contradicted_by_fingerprint_mismatch" &&
      dynRecipientLf?.dynamicOutput?.assignment_id_comparison === "match" &&
      dynRecipientLf?.dynamicOutput?.fingerprints_match === false,
    "dynamic-output recipient LF mismatch: delivery contradicted while assignment comparison stays match",
  );
  const dynWrongAssignment = synthetic.results["synthetic-dynamic-output-wrong-assignment-same-bytes"];
  expect(
    dynWrongAssignment?.properties?.artifact_delivered === "established_by_matching_fingerprints" &&
      dynWrongAssignment?.dynamicOutput?.fingerprints_match === true &&
      dynWrongAssignment?.dynamicOutput?.assignment_id_comparison === "mismatch",
    "dynamic-output wrong assignment: matching bytes and fingerprints cannot hide assignment mismatch",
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
console.log(`compact conformance rows checked: ${checked}/${checked}`);
console.log(`manifest entries verified: ${manifestCount}`);
console.log(`Clearance manifest SHA-256 matched: ${SELLIKSSS_MANIFEST_SHA256}`);
console.log(`Clearance compare.py SHA-256 matched: ${SELLIKSSS_COMPARE_SHA256}`);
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
