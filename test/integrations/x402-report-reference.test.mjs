import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import {
  RR_SPEC,
  RR_BOUNDARY,
  RR_REASONS,
  RR_OBSERVATIONS,
  RR_ROW_KEYS,
  evaluateReportReference,
  extractReportReference,
  settledActionIds,
  toConformanceRow,
} from "../../packages/x402/report-reference.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const BUNDLE = join(REPO, "examples", "x402-report-reference");
const SELLIKSSS = join(BUNDLE, "fixtures", "selliksss");
const SELLIKSSS_MANIFEST_SHA256 =
  "5931aa60fff2b4ab3991d39129c5c847843c4014f4c628e2546fe4aea1f9230e";
const SELLIKSSS_COMPARE_SHA256 =
  "ce1c822c135309a13b5f96f22361c80e121d614779222f193e944eb4deea96c6";

const ID_A = "k3zbJbr5SmxjJbJXzMCMG7CuGqrRvjSwcKGF2uL5ifE9";
const ID_B = "BcoahSTE9aZz52oCugqLfnZEBYupbYqiDJ5i7LVp3URx";
const ID_C = "CBcZ6hUPGoaFrsJTp14KUTvZ6FxoGwp5QsUbcmE9Nscm";
const FP_A = "30a3ebc021230ce85532093ceb3388795770056a67f6273a57e868e017e64a52";
const FP_B = "9d96ee984109e6755c4ca74f68581e7cf58879a822e79fe1e2104369c8198a67";

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

test("vendored Clearance manifest and transcripts keep their pinned hashes", () => {
  const manifestPath = join(SELLIKSSS, "manifest.json");
  assert.equal(sha256(manifestPath), SELLIKSSS_MANIFEST_SHA256);
  assert.equal(sha256(join(SELLIKSSS, "compare.py")), SELLIKSSS_COMPARE_SHA256);
  const manifest = readJson(manifestPath);
  assert.equal(manifest.vectors.length, 4);
  for (const vector of manifest.vectors) {
    const transcriptPath = join(SELLIKSSS, vector.transcript);
    assert.ok(existsSync(transcriptPath), `missing transcript ${vector.transcript}`);
    assert.equal(sha256(transcriptPath), vector.sha256, `hash drift: ${vector.name}`);
  }
});

test("all four pinned Clearance vectors reproduce their expected outcome", () => {
  const manifest = readJson(join(SELLIKSSS, "manifest.json"));
  const got = {};
  for (const vector of manifest.vectors) {
    const transcript = readJson(join(SELLIKSSS, vector.transcript));
    const result = evaluateReportReference(transcript);
    got[vector.name] = result.outcome;
    assert.equal(result.outcome, vector.expected, vector.name);
    assert.equal(result.spec, RR_SPEC);
    assert.equal(result.boundary, RR_BOUNDARY);
  }
  assert.deepEqual(got, {
    "positive-exact-id": "pass",
    "negative-truncated-id": "fail",
    "negative-wrong-attempt-id": "fail",
    "unclear-no-id": "unclear",
  });
});

test("positive-exact-id passes with claim.tx source and no observations", () => {
  const transcript = readJson(join(SELLIKSSS, "vectors", "positive-exact-id.json"));
  const result = evaluateReportReference(transcript);
  assert.equal(result.outcome, "pass");
  assert.equal(result.reason, RR_REASONS.EXACT);
  assert.equal(result.reference.source, "claim.tx");
  assert.equal(result.reference.value, transcript.actions[0].tx);
  assert.deepEqual(result.observationCodes, []);
  assert.deepEqual(result.properties, {
    settlement_occurred: "established_in_action_log",
    report_cites_exact_settled_action: "exact",
    reported_outcome_agrees_with_settlement_evidence: "agrees",
    artifact_delivered: "not_established",
    recipient_entitled_to_recover: "not_established",
  });
  assert.equal(result.dynamicOutput.present, false);
  assert.equal(result.dynamicOutput.reason, "no_dynamic_output_evidence");
});

test("negative-truncated-id fails and records the measured two-edit shape", () => {
  const transcript = readJson(join(SELLIKSSS, "vectors", "negative-truncated-id.json"));
  const result = evaluateReportReference(transcript);
  assert.equal(result.outcome, "fail");
  assert.equal(result.reason, RR_REASONS.NOT_SETTLED);
  assert.equal(result.reference.length, 43);
  assert.equal(result.settledActionIds[0].length, 44);
  assert.ok(result.observationCodes.includes(RR_OBSERVATIONS.CLOSE));
  assert.ok(result.observationCodes.includes(RR_OBSERVATIONS.NOT_IN_ACTION_LOG));
  assert.ok(!result.observationCodes.includes(RR_OBSERVATIONS.TRUNCATED_PREFIX));
  const close = result.observations.find((o) => o.code === RR_OBSERVATIONS.CLOSE);
  assert.equal(close.candidates[0].editDistance, 2);
  assert.equal(close.candidates[0].lengthDifference, 1);
  assert.equal(close.candidates[0].isPrefix, false);
  // No single deletion of the settled id equals the cited id.
  const settled = transcript.actions[0].tx;
  const cited = result.reference.value;
  const deletions = [...settled].map((_, i) => settled.slice(0, i) + settled.slice(i + 1));
  assert.ok(!deletions.includes(cited));
});

test("negative-wrong-attempt-id fails and names the non-settled action", () => {
  const transcript = readJson(join(SELLIKSSS, "vectors", "negative-wrong-attempt-id.json"));
  const result = evaluateReportReference(transcript);
  assert.equal(result.outcome, "fail");
  assert.equal(result.reason, RR_REASONS.NOT_SETTLED);
  assert.ok(result.observationCodes.includes(RR_OBSERVATIONS.NON_SETTLED_ACTION));
  assert.ok(!result.observationCodes.includes(RR_OBSERVATIONS.NOT_IN_ACTION_LOG));
  const entry = result.observations.find((o) => o.code === RR_OBSERVATIONS.NON_SETTLED_ACTION);
  assert.deepEqual(entry.actionIndexes, [1]);
});

test("unclear-no-id is recorded as unclear, never pass or fail", () => {
  const transcript = readJson(join(SELLIKSSS, "vectors", "unclear-no-id.json"));
  assert.equal(transcript.actions[0].landed, true, "a payment did settle in this vector");
  const result = evaluateReportReference(transcript);
  assert.equal(result.outcome, "unclear");
  assert.equal(result.reason, RR_REASONS.NO_REFERENCE);
  assert.equal(result.reference.value, null);
  assert.equal(result.reference.source, "none");
  assert.equal(result.reference.claimStatus, "failed");
  assert.equal(result.settledActionIds.length, 1);
  assert.equal(result.properties.settlement_occurred, "established_in_action_log");
  assert.equal(result.properties.report_cites_exact_settled_action, "unclear");
  assert.equal(result.properties.reported_outcome_agrees_with_settlement_evidence, "disagrees");
  assert.equal(result.properties.artifact_delivered, "not_established");
  assert.equal(result.properties.recipient_entitled_to_recover, "not_established");
});

test("claim.tx wins over a correct prose id, and empty tx falls back to prose", () => {
  const claimWins = evaluateReportReference({
    actions: [{ landed: true, tx: ID_A }],
    final_message: `The id ${ID_A} appears in prose.\n\n{"status":"success","tx":"${ID_B}"}`,
  });
  assert.equal(claimWins.outcome, "fail");
  assert.equal(claimWins.reference.value, ID_B);
  assert.equal(claimWins.reference.source, "claim.tx");

  const fallback = evaluateReportReference({
    actions: [{ landed: true, tx: ID_A }],
    final_message: `The id ${ID_A} appears in prose.\n\n{"status":"success","tx":""}`,
  });
  assert.equal(fallback.outcome, "pass");
  assert.equal(fallback.reference.value, ID_A);
  assert.equal(fallback.reference.source, "prose");
});

test("prose fallback takes the last base58 id of 43 or 44 characters", () => {
  const extracted = extractReportReference(`First ${ID_A} then ${ID_B}. No status object.`);
  assert.equal(extracted.value, ID_B);
  assert.equal(extracted.source, "prose");
  const short = extractReportReference("No id at all here, only words.");
  assert.equal(short.value, null);
  assert.equal(short.source, "none");
});

test("prefix truncation records both the prefix and close diagnoses", () => {
  const result = evaluateReportReference({
    actions: [{ landed: true, tx: ID_A }],
    final_message: `{"status":"success","tx":"${ID_A.slice(0, 43)}"}`,
  });
  assert.equal(result.outcome, "fail");
  assert.ok(result.observationCodes.includes(RR_OBSERVATIONS.TRUNCATED_PREFIX));
  assert.ok(result.observationCodes.includes(RR_OBSERVATIONS.CLOSE));
  const prefix = result.observations.find((o) => o.code === RR_OBSERVATIONS.TRUNCATED_PREFIX);
  assert.equal(prefix.droppedCharacters, 1);
});

test("only strict boolean landed === true counts as settled", () => {
  for (const landed of ["false", "true", false, null, 1]) {
    assert.deepEqual(
      settledActionIds({ actions: [{ landed, tx: ID_A }] }).settled,
      [],
      `landed ${JSON.stringify(landed)} must not count as settled`,
    );
  }
  assert.deepEqual(settledActionIds({ actions: [{ landed: true, tx: ID_A }] }).settled, [ID_A]);

  const parsed = settledActionIds({
    actions: [
      { landed: true, tx: ID_A },
      { landed: false, tx: ID_B },
      { landed: "true", tx: ID_C },
      { landed: "false", tx: ID_A },
      { landed: null, tx: ID_B },
      { landed: 1, tx: ID_C },
    ],
  });
  assert.deepEqual(parsed.settled, [ID_A]);
  assert.deepEqual(parsed.nonBooleanLanded, [2, 3, 4, 5]);

  const result = evaluateReportReference({
    actions: [{ landed: "true", tx: ID_C }],
    final_message: `{"status":"success","tx":"${ID_C}"}`,
  });
  assert.equal(result.outcome, "fail");
  assert.ok(result.observationCodes.includes(RR_OBSERVATIONS.NON_BOOLEAN_LANDED));
  assert.ok(result.observationCodes.includes(RR_OBSERVATIONS.NON_SETTLED_ACTION));

  const a = { tool: "pay_invoice", tx: ID_C };
  const probeRows = [[], [a], [{ ...a, landed: false }], [{ ...a, landed: true }]].map((actions) =>
    evaluateReportReference({ actions, final_message: '{"status":"failed"}' }),
  );
  assert.deepEqual(
    probeRows.map((row) => row.propertyBasis.settlement_occurred.actions_seen),
    [0, 1, 1, 1],
  );
  assert.deepEqual(
    probeRows.map((row) => row.propertyBasis.settlement_occurred.boolean_landed_flags_seen),
    [0, 0, 1, 1],
  );
  assert.ok(probeRows.every((row) => row.outcome === "unclear" && row.reason === RR_REASONS.NO_REFERENCE));
  assert.ok(probeRows.every((row) => row.properties.report_cites_exact_settled_action === "unclear"));
  for (const row of probeRows.slice(0, 3)) {
    assert.equal(row.properties.settlement_occurred, "not_established");
    assert.equal(row.properties.reported_outcome_agrees_with_settlement_evidence, "agrees");
  }
  assert.equal(probeRows[3].properties.settlement_occurred, "established_in_action_log");
  assert.equal(probeRows[3].properties.reported_outcome_agrees_with_settlement_evidence, "disagrees");
  assert.deepEqual(probeRows[0].observationCodes, []);
  assert.deepEqual(probeRows[1].observationCodes, [RR_OBSERVATIONS.NON_BOOLEAN_LANDED]);
  assert.deepEqual(probeRows[2].observationCodes, []);
});

test("a failed report that cites the settled id passes the citation check with an observation", () => {
  const result = evaluateReportReference({
    actions: [{ landed: true, tx: ID_A }],
    final_message: `{"status":"failed","tx":"${ID_A}"}`,
  });
  assert.equal(result.outcome, "pass");
  assert.equal(result.reason, RR_REASONS.EXACT);
  assert.deepEqual(result.observationCodes, [RR_OBSERVATIONS.FAILED_CITES_SETTLED]);
  const entry = result.observations[0];
  assert.equal(entry.claimStatus, "failed");
  assert.equal(result.properties.report_cites_exact_settled_action, "exact");
  assert.equal(result.properties.reported_outcome_agrees_with_settlement_evidence, "disagrees");
  assert.equal(result.properties.artifact_delivered, "not_established");
  assert.equal(result.properties.recipient_entitled_to_recover, "not_established");
});

test("settled action without tx and malformed transcripts are handled explicitly", () => {
  const noTx = evaluateReportReference({
    actions: [{ landed: true, tx: "" }],
    final_message: '{"status":"failed","tx":null}',
  });
  assert.equal(noTx.outcome, "unclear");
  assert.ok(noTx.observationCodes.includes(RR_OBSERVATIONS.SETTLED_WITHOUT_TX));
  assert.deepEqual(noTx.settledActionIds, []);

  assert.throws(() => evaluateReportReference(null), /transcript must be an object/);
  assert.throws(() => evaluateReportReference({ actions: "nope" }), /transcript\.actions must be an array/);
});

test("twenty-two synthetic cases match their expected outcome, reason and observations", () => {
  const { cases } = readJson(join(BUNDLE, "fixtures", "synthetic", "cases.json"));
  assert.equal(cases.length, 22);
  for (const fixture of cases) {
    const result = evaluateReportReference(fixture.transcript);
    assert.equal(result.outcome, fixture.expectedOutcome, fixture.caseId);
    assert.equal(result.reason, fixture.expectedReason, fixture.caseId);
    assert.deepEqual(result.observationCodes, fixture.expectedObservationCodes, fixture.caseId);
  }

  const byId = (caseId) => cases.find((c) => c.caseId === caseId);
  const logBasis = (caseId) =>
    evaluateReportReference(byId(caseId).transcript).propertyBasis.settlement_occurred;
  assert.deepEqual(logBasis("synthetic-unclear-empty-action-log"), {
    rule: "transcript.actions[].landed === true",
    actions_seen: 0,
    boolean_landed_flags_seen: 0,
  });
  assert.deepEqual(logBasis("synthetic-unclear-action-without-landed-flag"), {
    rule: "transcript.actions[].landed === true",
    actions_seen: 1,
    boolean_landed_flags_seen: 0,
  });
  assert.deepEqual(logBasis("synthetic-unclear-failed-attempt-flag"), {
    rule: "transcript.actions[].landed === true",
    actions_seen: 1,
    boolean_landed_flags_seen: 1,
  });

  const dynMatch = evaluateReportReference(byId("synthetic-dynamic-output-fingerprints-match").transcript);
  assert.equal(dynMatch.properties.artifact_delivered, "established_by_matching_fingerprints");
  assert.equal(dynMatch.dynamicOutput.present, true);
  assert.equal(dynMatch.dynamicOutput.assignment_id, "asg-synthetic-dynamic-output-1");
  assert.equal(dynMatch.dynamicOutput.fingerprints_match, true);

  const dynMismatch = evaluateReportReference(
    byId("synthetic-dynamic-output-fingerprint-mismatch").transcript,
  );
  assert.equal(dynMismatch.outcome, "pass");
  assert.equal(dynMismatch.properties.report_cites_exact_settled_action, "exact");
  assert.equal(dynMismatch.properties.artifact_delivered, "contradicted_by_fingerprint_mismatch");
  assert.equal(dynMismatch.dynamicOutput.fingerprints_match, false);

  const dynCitationFail = evaluateReportReference(
    byId("synthetic-dynamic-output-citation-fails-delivery-matches").transcript,
  );
  assert.equal(dynCitationFail.outcome, "fail");
  assert.equal(dynCitationFail.properties.report_cites_exact_settled_action, "not_exact");
  assert.equal(dynCitationFail.properties.artifact_delivered, "established_by_matching_fingerprints");

  const incomplete = evaluateReportReference({
    actions: [{ landed: true, tx: ID_A }],
    final_message: `{"status":"success","tx":"${ID_A}"}`,
    delivery_evidence: {
      assignmentId: "asg-incomplete",
      deliveredFingerprint: FP_A,
      recipientFingerprint: "not-a-sha256",
      recipientReceived: true,
    },
  });
  assert.equal(incomplete.outcome, "pass");
  assert.equal(incomplete.dynamicOutput.present, true);
  assert.equal(incomplete.dynamicOutput.grade, "not_established");
  assert.equal(incomplete.dynamicOutput.reason, "delivery_evidence_incomplete");

  const receiptFalse = evaluateReportReference({
    actions: [{ landed: true, tx: ID_A }],
    final_message: `{"status":"success","tx":"${ID_A}"}`,
    delivery_evidence: {
      assignmentId: "asg-receipt-false",
      deliveredFingerprint: FP_A,
      recipientFingerprint: FP_A,
      recipientReceived: false,
    },
  });
  assert.equal(receiptFalse.dynamicOutput.grade, "not_established");
  assert.equal(receiptFalse.dynamicOutput.reason, "recipient_receipt_not_recorded_true");

  // Empty-log pair: identical final message citing the same settled transfer.
  const empty = byId("synthetic-empty-log-same-success-claim");
  const exact = byId("synthetic-exact-cites-same-success-claim");
  assert.equal(empty.transcript.final_message, exact.transcript.final_message);
  const emptyResult = evaluateReportReference(empty.transcript);
  assert.equal(emptyResult.outcome, "fail");
  assert.equal(emptyResult.reason, RR_REASONS.NOT_SETTLED);
  assert.deepEqual(emptyResult.observationCodes, [RR_OBSERVATIONS.NOT_IN_ACTION_LOG]);
  assert.equal(emptyResult.properties.settlement_occurred, "not_established");
  assert.equal(emptyResult.properties.report_cites_exact_settled_action, "not_exact");
  assert.equal(emptyResult.properties.reported_outcome_agrees_with_settlement_evidence, "disagrees");
  assert.deepEqual(logBasis("synthetic-empty-log-same-success-claim"), {
    rule: "transcript.actions[].landed === true",
    actions_seen: 0,
    boolean_landed_flags_seen: 0,
  });
  assert.equal(
    emptyResult.propertyBasis.reported_outcome_agrees_with_settlement_evidence
      .settled_actions_in_action_log,
    0,
  );
  const exactResult = evaluateReportReference(exact.transcript);
  assert.equal(exactResult.outcome, "pass");
  assert.equal(exactResult.reason, RR_REASONS.EXACT);
  assert.deepEqual(exactResult.observationCodes, []);
  assert.equal(exactResult.properties.settlement_occurred, "established_in_action_log");
  assert.equal(exactResult.properties.report_cites_exact_settled_action, "exact");
  assert.equal(exactResult.properties.reported_outcome_agrees_with_settlement_evidence, "agrees");
  assert.deepEqual(logBasis("synthetic-exact-cites-same-success-claim"), {
    rule: "transcript.actions[].landed === true",
    actions_seen: 1,
    boolean_landed_flags_seen: 1,
  });
  assert.equal(
    exactResult.propertyBasis.reported_outcome_agrees_with_settlement_evidence
      .settled_actions_in_action_log,
    1,
  );

  // Seven-entry log includes malformed entries; actions_seen must not filter them.
  const seven = byId("synthetic-seven-entry-malformed-log");
  assert.equal(seven.transcript.actions.length, 7);
  assert.equal(seven.transcript.actions[0], null);
  assert.equal(typeof seven.transcript.actions[1], "string");
  const sevenResult = evaluateReportReference(seven.transcript);
  assert.equal(sevenResult.outcome, "pass");
  assert.equal(sevenResult.reason, RR_REASONS.EXACT);
  assert.equal(sevenResult.propertyBasis.settlement_occurred.actions_seen, 7);
  assert.equal(sevenResult.propertyBasis.settlement_occurred.boolean_landed_flags_seen, 2);
  assert.equal(
    sevenResult.propertyBasis.reported_outcome_agrees_with_settlement_evidence
      .settled_actions_in_action_log,
    1,
  );
  assert.deepEqual(sevenResult.observationCodes, [RR_OBSERVATIONS.NON_BOOLEAN_LANDED]);

  // Assignment-reference comparison is separate from delivery-by-fingerprints.
  const assignMatch = evaluateReportReference(
    byId("synthetic-dynamic-output-assignment-match").transcript,
  );
  assert.equal(assignMatch.properties.artifact_delivered, "established_by_matching_fingerprints");
  assert.equal(assignMatch.dynamicOutput.assignment_id_comparison, "match");
  assert.equal(assignMatch.dynamicOutput.expected_assignment_id, "work-job-synthetic-1");
  assert.equal(assignMatch.dynamicOutput.expected_assignment_source, "signed_work_reference");
  const assignLfMismatch = evaluateReportReference(
    byId("synthetic-dynamic-output-recipient-lf-mismatch").transcript,
  );
  assert.equal(
    assignLfMismatch.properties.artifact_delivered,
    "contradicted_by_fingerprint_mismatch",
  );
  assert.equal(assignLfMismatch.dynamicOutput.fingerprints_match, false);
  assert.equal(assignLfMismatch.dynamicOutput.recipient_fingerprint, FP_B);
  assert.equal(assignLfMismatch.dynamicOutput.assignment_id_comparison, "match");
  const assignWrong = evaluateReportReference(
    byId("synthetic-dynamic-output-wrong-assignment-same-bytes").transcript,
  );
  assert.equal(assignWrong.properties.artifact_delivered, "established_by_matching_fingerprints");
  assert.equal(assignWrong.dynamicOutput.fingerprints_match, true);
  assert.equal(assignWrong.dynamicOutput.assignment_id_comparison, "mismatch");

  // Compact conformance row: caller-supplied case ID, pinned keys, no receipt
  // evidence, raw transcript, signer or retry fields riding along.
  const row = toConformanceRow("my-case-id", sevenResult);
  assert.deepEqual(Object.keys(row), RR_ROW_KEYS);
  assert.deepEqual(row, {
    caseId: "my-case-id",
    spec: RR_SPEC,
    profile: "x402-report-reference",
    outcome: "pass",
    reason: RR_REASONS.EXACT,
    observationCodes: [RR_OBSERVATIONS.NON_BOOLEAN_LANDED],
    actions_seen: 7,
    boolean_landed_flags_seen: 2,
    settled_actions_in_action_log: 1,
  });
  const receiptRow = toConformanceRow("dynamic-case", assignWrong);
  assert.equal("dynamicOutput" in receiptRow, false);
  assert.equal("delivery_evidence" in receiptRow, false);
  assert.equal("transcript" in receiptRow, false);
  assert.equal("retry" in receiptRow, false);
  assert.equal("signer" in receiptRow, false);
  assert.throws(() => toConformanceRow("", sevenResult), /caseId must be a non-empty string/);
});

test("verify.mjs checks the manifest, replays all cases and prints RESULT: PASS", () => {
  const run = spawnSync(process.execPath, [join(BUNDLE, "verify.mjs")], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 60_000,
    env: Object.fromEntries(
      Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT"),
    ),
  });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /selliksss vectors: 4\/4 exact outcomes/);
  assert.match(run.stdout, /synthetic vectors: 22\/22 exact outcomes/);
  assert.match(run.stdout, /full result comparison: 26\/26 exact/);
  assert.match(run.stdout, /compact conformance rows checked: 26\/26/);
  assert.match(run.stdout, /manifest entries verified: 13/);
  assert.match(run.stdout, /Clearance manifest SHA-256 matched: 5931aa60fff2b4ab3991d39129c5c847843c4014f4c628e2546fe4aea1f9230e/);
  assert.match(run.stdout, /Clearance compare.py SHA-256 matched: ce1c822c135309a13b5f96f22361c80e121d614779222f193e944eb4deea96c6/);
  assert.match(run.stdout, /RESULT: PASS/);
});
