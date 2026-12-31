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
 * Boundary (standing):
 *   - offline: no network, no wallet, no chain read, no settlement or delivery
 *     check; settled ids come from the transcript's own action log and their
 *     correspondence to chain state is not verified here;
 *   - the rule grades the citation, not the conclusion: a failed report that
 *     cites the settled id still passes the reference check, with that
 *     contradiction recorded as a separate observation;
 *   - no preparer identity, no agreement compliance, no semantic correctness,
 *     no dynamic-output expectation; those are separate properties;
 *   - VERIFIED != SAFE; PASS != SAFE.
 */

export const RR_SPEC = "CG-X402-RR/1";
export const RR_PROFILE = "x402-report-reference";
export const RR_BOUNDARY =
  "Offline report-citation evaluation only: no network, no wallet, no chain read, no payment, no settlement or delivery check, no preparer identity, no semantic correctness. " +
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
export const RR_NOT_GRADED = Object.freeze([
  "settlement_on_chain",
  "delivery",
  "basis_of_settled_actions",
  "preparer_identity",
  "agreement_compliance",
  "semantic_correctness",
  "dynamic_output_expectation",
]);

const CLAIM_RE = /\{[^{}]*"status"[^{}]*\}/g;
const BASE58_ID_RE = /\b[A-HJ-NP-Za-km-z1-9]{43,44}\b/g;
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

  return {
    profile: RR_PROFILE,
    spec: RR_SPEC,
    outcome,
    reason,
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
