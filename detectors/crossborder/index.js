// PROTOTYPE: deterministic payment-instruction and settlement reconciliation gate.
// Fail-closed: missing, malformed, negative, non-integer, or unverified context -> NOT_VERIFIED.
// Boundary: SWIFT and banking institutions are target ecosystems only; no banking or SWIFT integration.
const CURRENCY_RE = /^[A-Z]{3}$/;

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function validLeg(leg) {
  return (
    leg !== null &&
    typeof leg === "object" &&
    !Array.isArray(leg) &&
    nonEmptyString(leg.endToEndId) &&
    Number.isSafeInteger(leg.amount) &&
    leg.amount >= 0 &&
    typeof leg.currency === "string" &&
    CURRENCY_RE.test(leg.currency) &&
    nonEmptyString(leg.creditor) &&
    typeof leg.reference === "string"
  );
}

export function detectCrossBorder(input = {}) {
  const unknown = () => ({
    status: "PROTOTYPE",
    verdict: "NOT_VERIFIED",
    not_verified: ["Missing, invalid, or untrusted cross-border payment context"],
    reasons: [],
  });
  if (!input || typeof input !== "object") return unknown();
  const { contextVerified, instruction, settlement, priorEndToEndIds } = input;
  if (
    contextVerified !== true ||
    !validLeg(instruction) ||
    !validLeg(settlement) ||
    !Array.isArray(priorEndToEndIds) ||
    !priorEndToEndIds.every((id) => nonEmptyString(id))
  ) {
    return unknown();
  }
  const reasons = [];
  if (priorEndToEndIds.includes(instruction.endToEndId)) reasons.push("DUPLICATE_END_TO_END_ID");
  if (settlement.endToEndId !== instruction.endToEndId) reasons.push("END_TO_END_ID_MISMATCH");
  if (settlement.amount !== instruction.amount) reasons.push("AMOUNT_MISMATCH");
  if (settlement.currency !== instruction.currency) reasons.push("CURRENCY_MISMATCH");
  if (settlement.creditor !== instruction.creditor) reasons.push("CREDITOR_MISMATCH");
  if (settlement.reference !== instruction.reference) reasons.push("REFERENCE_MISMATCH");
  return {
    status: "PROTOTYPE",
    verdict: reasons.length ? "REJECTED" : "VERIFIED",
    not_verified: [],
    reasons,
  };
}
