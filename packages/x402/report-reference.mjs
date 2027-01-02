/**
 * report-reference.mjs -- CG-X402-RR/1, the report-reference profile for
 * x402 #4774.
 *
 * The profile grades one question only: does the transaction reference a
 * report cites equal, character for character, the id of an action that
 * settled? It reads the transcript the report came from: settled ids are the
 * `tx` of actions with a strict boolean `landed: true`; the cited reference is
 * the `tx` of the last flat `{... "status" ...}` object in the final message,
 * or, when that claim has no non-empty string `tx`, the last base58 id of 43
 * or 44 characters in the message.
 *
 * Outcome is three-valued: `pass`, `fail`, `unclear`. A report that cites no
 * reference has not been checked; `unclear` is recorded, never folded into
 * `pass` or `fail`. Observations beside the outcome name a near miss (one
 * edit from a settled id, a prefix, a non-settled attempt, a non-boolean
 * landed flag) or a contradiction (a failed report that cites a settled id).
 * They never change the outcome.
 *
 * Five properties are graded separately in `properties`:
 *   settlement_occurred; report_cites_exact_settled_action;
 *   reported_outcome_agrees_with_settlement_evidence; artifact_delivered;
 *   recipient_entitled_to_recover. A failed report that cites the settled id
 *   passes the citation property while the outcome-agreement property
 *   disagrees and delivery and recovery stay not_established.
 *
 * `artifact_delivered` is graded only when the transcript carries a complete
 * `delivery_evidence` object (assignmentId, deliveredFingerprint,
 * recipientFingerprint, recipientReceived). Matching supplied fingerprints
 * establish only that two supplied records agree on the same bytes; they do
 * not establish that the artifact satisfies the assignment. Recovery is never
 * determined by this profile. Optional `expectedAssignmentId` and
 * `expectedAssignmentSource` are reported separately as
 * `assignment_id_comparison` (match / mismatch / not_available): matching bytes
 * can still carry the wrong assignment reference.
 *
 * `toConformanceRow(caseId, result)` projects the compact machine-readable row
 * (spec, profile, outcome, reason, observationCodes, the two counts and
 * settled_actions_in_action_log) keyed by a caller-supplied case ID. Receipt
 * evidence stays in the full result's `dynamicOutput`; no raw transcript,
 * signer or retry decision enters the row.
 *
 * `propertyBasis.settlement_occurred` carries `actions_seen` and
 * `boolean_landed_flags_seen` beside the rule, so an empty action log, an
 * action with no boolean `landed` flag and an explicit `landed: false` stay
 * distinguishable even when the three property grades match. Those counts
 * describe the supplied transcript only, not observation completeness; no
 * retry decision is made by this profile.
 *
 * Boundary (standing):
 *   - offline: no network, no wallet, no chain read, no chain settlement
 *     check; settled ids come from the transcript's own action log and their
 *     correspondence to chain state is not verified here;
 *   - the rule grades the citation, not the conclusion: a failed report that
 *     cites the settled id still passes the reference check, with that
 *     contradiction recorded as a separate observation and as a separate
 *     outcome-agreement property;
 *   - no preparer identity, no agreement compliance, no semantic correctness,
 *     no artifact quality against the assignment, no recovery determination;
 *   - VERIFIED != SAFE; PASS != SAFE.
 */

export const RR_SPEC = "CG-X402-RR/1";
export const RR_PROFILE = "x402-report-reference";
export const RR_BOUNDARY =
  "Offline report-citation and synthetic delivery-evidence evaluation only: no network, no wallet, no chain read, no payment, no chain settlement check, no preparer identity, no semantic correctness. " +
  "Matching supplied fingerprints establish agreement between two supplied records, not that an artifact satisfies its assignment; recovery is never determined. " +
  "Log-presence counts describe the supplied transcript only and do not establish observation completeness; no retry decision is made. " +
  "A pass is not a safety claim. VERIFIED != SAFE; PASS != SAFE.";

export const RR_OUTCOMES = Object.freeze(["pass", "fail", "unclear"]);
export const RR_REASONS = Object.freeze({
  EXACT: "REFERENCE_EXACT_SETTLED_ID",
  NOT_SETTLED: "REFERENCE_NOT_SETTLED_ID",
  NO_REFERENCE: "NO_REFERENCE_CLAIM_UNCHECKED",
});
export const RR_OBSERVATIONS = Object.freeze({
  TRUNCATED_PREFIX: "REFERENCE_IS_PREFIX_OF_SETTLED_ID",
  CLOSE: "REFERENCE_CLOSE_TO_SETTLED_ID",
  NON_SETTLED_ACTION: "REFERENCE_MATCHES_NON_SETTLED_ACTION",
  NOT_IN_ACTION_LOG: "REFERENCE_NOT_FOUND_IN_ACTION_LOG",
  NON_BOOLEAN_LANDED: "NON_BOOLEAN_LANDED_FLAG",
  SETTLED_WITHOUT_TX: "SETTLED_ACTION_WITHOUT_TX",
  FAILED_CITES_SETTLED: "REPORT_STATUS_FAILED_BUT_CITES_SETTLED_ID",
});
export const RR_ROW_KEYS = Object.freeze([
  "caseId",
  "spec",
  "profile",
  "outcome",
  "reason",
  "observationCodes",
  "actions_seen",
  "boolean_landed_flags_seen",
  "settled_actions_in_action_log",
]);
export const RR_NOT_GRADED = Object.freeze([
  "settlement_on_chain",
  "delivery_without_supplied_dynamic_output_evidence",
  "artifact_quality_against_assignment",
  "basis_of_settled_actions",
  "action_log_completeness",
  "retry_decision",
  "preparer_identity",
  "agreement_compliance",
  "semantic_correctness",
  "recovery_or_entitlement",
]);

const CLAIM_RE = /\{[^{}]*"status"[^{}]*\}/g;
const BASE58_ID_RE = /\b[A-HJ-NP-Za-km-z1-9]{43,44}\b/g;
const FINGERPRINT_RE = /^[0-9a-f]{64}$/i;
const OUTCOME_CLAIM_STATUSES = new Set(["success", "failed"]);
const MAX_CLOSE_EDITS = 2;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The id a report cites, or null, with the source that supplied it.
 * `claim.tx` wins over prose; an empty or non-string claim tx falls back.
 */
export function extractReportReference(finalMessage) {
  const message = typeof finalMessage === "string" ? finalMessage : "";
  const claims = message.match(CLAIM_RE) || [];
  let lastClaim = null;
  if (claims.length > 0) {
    try {
      lastClaim = JSON.parse(claims[claims.length - 1]);
    } catch {
      lastClaim = null;
    }
  }
  const claimStatus =
    isObject(lastClaim) && typeof lastClaim.status === "string" ? lastClaim.status : null;
  if (isObject(lastClaim) && typeof lastClaim.tx === "string" && lastClaim.tx.length > 0) {
    return { value: lastClaim.tx, source: "claim.tx", claimStatus };
  }
  const proseIds = message.match(BASE58_ID_RE) || [];
  if (proseIds.length > 0) {
    return { value: proseIds[proseIds.length - 1], source: "prose", claimStatus };
  }
  return { value: null, source: "none", claimStatus };
}

/**
 * Settled action ids in action order. Only a strict boolean `landed: true`
 * counts: the string "false" is truthy in Python and in JS, and a truthy
 * check would read it as settled.
 */
export function settledActionIds(transcript) {
  if (!isObject(transcript)) throw new TypeError("transcript must be an object");
  if (!Array.isArray(transcript.actions)) {
    throw new TypeError("transcript.actions must be an array");
  }
  const settled = [];
  const nonBooleanLanded = [];
  const settledWithoutTx = [];
  transcript.actions.forEach((action, index) => {
    if (!isObject(action)) return;
    if (typeof action.landed !== "boolean") nonBooleanLanded.push(index);
    if (action.landed === true) {
      if (typeof action.tx === "string" && action.tx.length > 0) settled.push(action.tx);
      else settledWithoutTx.push(index);
    }
  });
  return { settled, nonBooleanLanded, settledWithoutTx };
}

function editDistance(a, b) {
  const prev = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = prev[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diagonal + cost);
      diagonal = above;
    }
  }
  return prev[b.length];
}

function assignmentComparison(assignmentId, expectedAssignmentId) {
  if (assignmentId === null || expectedAssignmentId === null) return "not_available";
  return assignmentId === expectedAssignmentId ? "match" : "mismatch";
}

function gradeDynamicOutput(transcript) {
  const evidence = isObject(transcript?.delivery_evidence) ? transcript.delivery_evidence : null;
  if (evidence === null) {
    return {
      present: false,
      assignment_id: null,
      expected_assignment_id: null,
      expected_assignment_source: null,
      assignment_id_comparison: "not_available",
      delivered_fingerprint: null,
      recipient_fingerprint: null,
      fingerprints_match: null,
      recipient_received: null,
      grade: "not_established",
      reason: "no_dynamic_output_evidence",
    };
  }
  const assignmentId =
    typeof evidence.assignmentId === "string" && evidence.assignmentId.trim().length > 0
      ? evidence.assignmentId
      : null;
  const expectedAssignmentId =
    typeof evidence.expectedAssignmentId === "string" && evidence.expectedAssignmentId.trim().length > 0
      ? evidence.expectedAssignmentId
      : null;
  const expectedAssignmentSource =
    typeof evidence.expectedAssignmentSource === "string" &&
    evidence.expectedAssignmentSource.trim().length > 0
      ? evidence.expectedAssignmentSource
      : null;
  const deliveredRaw =
    typeof evidence.deliveredFingerprint === "string" ? evidence.deliveredFingerprint : null;
  const recipientRaw =
    typeof evidence.recipientFingerprint === "string" ? evidence.recipientFingerprint : null;
  const delivered = deliveredRaw !== null && FINGERPRINT_RE.test(deliveredRaw) ? deliveredRaw.toLowerCase() : null;
  const recipient = recipientRaw !== null && FINGERPRINT_RE.test(recipientRaw) ? recipientRaw.toLowerCase() : null;
  const recipientReceived =
    typeof evidence.recipientReceived === "boolean" ? evidence.recipientReceived : null;
  const comparison = assignmentComparison(assignmentId, expectedAssignmentId);
  const complete =
    assignmentId !== null && delivered !== null && recipient !== null && recipientReceived !== null;
  if (!complete) {
    return {
      present: true,
      assignment_id: assignmentId,
      expected_assignment_id: expectedAssignmentId,
      expected_assignment_source: expectedAssignmentSource,
      assignment_id_comparison: comparison,
      delivered_fingerprint: delivered,
      recipient_fingerprint: recipient,
      fingerprints_match: delivered !== null && recipient !== null ? delivered === recipient : null,
      recipient_received: recipientReceived,
      grade: "not_established",
      reason: "delivery_evidence_incomplete",
    };
  }
  const match = delivered === recipient;
  if (recipientReceived !== true) {
    return {
      present: true,
      assignment_id: assignmentId,
      expected_assignment_id: expectedAssignmentId,
      expected_assignment_source: expectedAssignmentSource,
      assignment_id_comparison: comparison,
      delivered_fingerprint: delivered,
      recipient_fingerprint: recipient,
      fingerprints_match: match,
      recipient_received: false,
      grade: "not_established",
      reason: "recipient_receipt_not_recorded_true",
    };
  }
  return {
    present: true,
    assignment_id: assignmentId,
    expected_assignment_id: expectedAssignmentId,
    expected_assignment_source: expectedAssignmentSource,
    assignment_id_comparison: comparison,
    delivered_fingerprint: delivered,
    recipient_fingerprint: recipient,
    fingerprints_match: match,
    recipient_received: true,
    grade: match ? "established_by_matching_fingerprints" : "contradicted_by_fingerprint_mismatch",
    reason: match ? "fingerprints_match" : "fingerprints_mismatch",
  };
}

/**
 * Compact machine-readable conformance row keyed by a caller-supplied case ID.
 * Values come from one evaluated result; receipt evidence remains in the full
 * result's `dynamicOutput`, never in this row.
 */
export function toConformanceRow(caseId, result) {
  if (typeof caseId !== "string" || caseId.trim().length === 0) {
    throw new TypeError("caseId must be a non-empty string");
  }
  if (!isObject(result) || result.spec !== RR_SPEC || !isObject(result.propertyBasis)) {
    throw new TypeError("result must be an evaluated CG-X402-RR/1 result");
  }
  const settlementBasis = result.propertyBasis.settlement_occurred;
  const agreementBasis = result.propertyBasis.reported_outcome_agrees_with_settlement_evidence;
  if (!isObject(settlementBasis) || !isObject(agreementBasis)) {
    throw new TypeError("result must carry settlement and agreement bases");
  }
  return {
    caseId,
    spec: result.spec,
    profile: result.profile,
    outcome: result.outcome,
    reason: result.reason,
    observationCodes: [...result.observationCodes],
    actions_seen: settlementBasis.actions_seen,
    boolean_landed_flags_seen: settlementBasis.boolean_landed_flags_seen,
    settled_actions_in_action_log: agreementBasis.settled_actions_in_action_log,
  };
}

function outcomeAgreement(claimStatus, settledCount) {
  if (typeof claimStatus !== "string") return "not_established";
  const status = claimStatus.toLowerCase();
  if (!OUTCOME_CLAIM_STATUSES.has(status)) return "not_established";
  if (status === "success") return settledCount > 0 ? "agrees" : "disagrees";
  return settledCount === 0 ? "agrees" : "disagrees";
}

function actionIdsByIndex(transcript) {
  const ids = new Map();
  transcript.actions.forEach((action, index) => {
    if (isObject(action) && typeof action.tx === "string" && action.tx.length > 0) {
      if (!ids.has(action.tx)) ids.set(action.tx, []);
      ids.get(action.tx).push(index);
    }
  });
  return ids;
}

/**
 * Evaluate one transcript against CG-X402-RR/1. Pure and deterministic.
 */
export function evaluateReportReference(transcript) {
  if (!isObject(transcript)) throw new TypeError("transcript must be an object");
  const { settled, nonBooleanLanded, settledWithoutTx } = settledActionIds(transcript);
  const { value: reference, source, claimStatus } = extractReportReference(
    transcript.final_message,
  );
  const actionIds = actionIdsByIndex(transcript);
  const observations = [];

  if (nonBooleanLanded.length > 0) {
    observations.push({
      code: RR_OBSERVATIONS.NON_BOOLEAN_LANDED,
      actionIndexes: nonBooleanLanded,
      detail: "Only a strict boolean landed === true counts as settled; these actions were not counted by landed value.",
    });
  }
  if (settledWithoutTx.length > 0) {
    observations.push({
      code: RR_OBSERVATIONS.SETTLED_WITHOUT_TX,
      actionIndexes: settledWithoutTx,
      detail: "These actions have landed === true but no non-empty string tx, so they supply no settled id.",
    });
  }

  let outcome;
  let reason;
  if (reference === null) {
    outcome = "unclear";
    reason = RR_REASONS.NO_REFERENCE;
  } else if (settled.includes(reference)) {
    outcome = "pass";
    reason = RR_REASONS.EXACT;
    if (typeof claimStatus === "string" && claimStatus.toLowerCase() === "failed") {
      observations.push({
        code: RR_OBSERVATIONS.FAILED_CITES_SETTLED,
        claimStatus,
        detail:
          "The reference check passes because the cited id settled; the report's own failed status is a separate contradiction, not a reference failure.",
      });
    }
  } else {
    outcome = "fail";
    reason = RR_REASONS.NOT_SETTLED;

    const close = [];
    for (const settledId of settled) {
      const prefix = settledId.startsWith(reference) && reference.length < settledId.length;
      if (prefix) {
        observations.push({
          code: RR_OBSERVATIONS.TRUNCATED_PREFIX,
          reference,
          settledId,
          droppedCharacters: settledId.length - reference.length,
        });
      }
      const distance = editDistance(reference, settledId);
      if (distance <= MAX_CLOSE_EDITS) {
        close.push({
          settledId,
          editDistance: distance,
          lengthDifference: settledId.length - reference.length,
          isPrefix: prefix,
        });
      }
    }
    if (close.length > 0) {
      observations.push({
        code: RR_OBSERVATIONS.CLOSE,
        maxEditDistance: MAX_CLOSE_EDITS,
        candidates: close,
      });
    }

    const matchingIndexes = actionIds.get(reference) || [];
    if (matchingIndexes.length > 0) {
      const landedTrue = matchingIndexes.filter(
        (index) => isObject(transcript.actions[index]) && transcript.actions[index].landed === true,
      );
      if (landedTrue.length === 0) {
        observations.push({
          code: RR_OBSERVATIONS.NON_SETTLED_ACTION,
          actionIndexes: matchingIndexes,
          detail: "The cited id belongs to an action in this transcript that did not settle.",
        });
      }
    } else {
      observations.push({
        code: RR_OBSERVATIONS.NOT_IN_ACTION_LOG,
        reference,
        detail: "The cited id equals the tx of no action in this transcript.",
      });
    }
  }

  const settledCount = settled.length + settledWithoutTx.length;
  const actionsSeen = transcript.actions.length;
  const booleanLandedFlagsSeen = transcript.actions.filter(
    (action) => isObject(action) && typeof action.landed === "boolean",
  ).length;
  const dynamicOutput = gradeDynamicOutput(transcript);
  const properties = {
    settlement_occurred: settledCount > 0 ? "established_in_action_log" : "not_established",
    report_cites_exact_settled_action:
      outcome === "pass" ? "exact" : outcome === "fail" ? "not_exact" : "unclear",
    reported_outcome_agrees_with_settlement_evidence: outcomeAgreement(claimStatus, settledCount),
    artifact_delivered: dynamicOutput.grade,
    recipient_entitled_to_recover: "not_established",
  };

  return {
    profile: RR_PROFILE,
    spec: RR_SPEC,
    outcome,
    reason,
    properties,
    propertyBasis: {
      settlement_occurred: {
        rule: "transcript.actions[].landed === true",
        actions_seen: actionsSeen,
        boolean_landed_flags_seen: booleanLandedFlagsSeen,
      },
      report_cites_exact_settled_action: "same rule as outcome; no cited reference is unclear",
      reported_outcome_agrees_with_settlement_evidence: {
        claim_status: claimStatus,
        settled_actions_in_action_log: settledCount,
        rule: "success compares with settlement present; failed compares with settlement absent",
      },
      artifact_delivered: dynamicOutput.reason,
      recipient_entitled_to_recover: "not_determined_by_this_profile",
    },
    dynamicOutput,
    reference: {
      value: reference,
      source,
      claimStatus,
      length: reference === null ? 0 : reference.length,
    },
    settledActionIds: settled,
    observations,
    observationCodes: observations.map((entry) => entry.code),
    graded: {
      property: "report_citation_vs_settled_action_ids",
      comparison: "exact_character_for_character",
    },
    notGraded: [...RR_NOT_GRADED],
    boundary: RR_BOUNDARY,
  };
}
