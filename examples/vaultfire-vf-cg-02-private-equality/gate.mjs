/**
 * VF-CG-02 execution gate (local reference policy).
 *
 * Hard rule: execution is allowed ONLY for an explicit
 * `PRIVATE_EQUALITY_VERIFIED` result with no failure codes, a valid approval
 * id, and an approval id that has not been consumed before in this local set.
 * Every other state — including `UNKNOWN`, a missing result, an unrecognised
 * outcome or a malformed verifier response — is a HOLD.
 *
 * BOUNDARY: the consumed set is an in-process/local reference mechanism. It
 * demonstrates local single-use and HOLD semantics only. It is NOT a global
 * cross-system replay registry and NOT a settlement or fund-movement step.
 */

export const ALLOW = "ALLOW";
export const HOLD = "HOLD";
export const VERIFIED_OUTCOME = "PRIVATE_EQUALITY_VERIFIED";

/**
 * @param {object} input
 * @param {object|null|undefined} input.verification  verifier result { outcome, codes }
 * @param {string|null|undefined} input.approvalId    approval id claimed by the execution
 * @param {Set<string>} [input.consumedApprovals]     local consumed approval ids
 * @returns {{ decision: "ALLOW"|"HOLD", reason: string, codes: string[] }}
 */
export function decideExecution({ verification, approvalId, consumedApprovals } = {}) {
  const consumed = consumedApprovals instanceof Set ? consumedApprovals : new Set();
  const hold = (reason, codes = []) => ({ decision: HOLD, reason, codes: [...codes].sort() });

  if (verification === null || typeof verification !== "object" || Array.isArray(verification)) {
    return hold("missing_verification", ["UNKNOWN_NOT_EXECUTABLE"]);
  }
  const outcome = verification.outcome;
  const codes = Array.isArray(verification.codes) ? verification.codes : null;
  if (typeof outcome !== "string" || outcome.length === 0) {
    return hold("missing_outcome", ["UNKNOWN_NOT_EXECUTABLE"]);
  }
  if (outcome === "UNKNOWN") {
    return hold("unknown_outcome", ["UNKNOWN_NOT_EXECUTABLE"]);
  }
  if (outcome !== VERIFIED_OUTCOME) {
    if (codes === null) return hold("malformed_verification", ["UNKNOWN_NOT_EXECUTABLE"]);
    return hold("verification_failed", codes.length > 0 ? codes : ["VERIFICATION_FAILED"]);
  }
  if (codes === null || codes.length > 0) {
    return hold("verification_not_clean", codes && codes.length > 0 ? codes : ["VERIFICATION_FAILED"]);
  }
  if (typeof approvalId !== "string" || approvalId.length === 0) {
    return hold("malformed_approval_id", ["APPROVAL_ID_REQUIRED"]);
  }
  if (consumed.has(approvalId)) {
    return hold("approval_already_consumed", ["APPROVAL_REUSED"]);
  }
  consumed.add(approvalId);
  return { decision: ALLOW, reason: "verified_and_unused", codes: [] };
}
