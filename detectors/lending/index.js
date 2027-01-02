// PROTOTYPE: deterministic loan decision-to-disbursement, repayment and
// collateral-safety gate. Does not make credit decisions or replace AML/KYC.
// Fail-closed: missing, malformed, negative, non-integer, or unverified context -> NOT_VERIFIED.
function isUint(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

export function detectLending(input = {}) {
  const unknown = () => ({
    status: "PROTOTYPE",
    verdict: "NOT_VERIFIED",
    not_verified: ["Missing, invalid, or untrusted lending context"],
    reasons: [],
  });
  if (!input || typeof input !== "object") return unknown();
  const { contextVerified, decision, disbursement, repayments, collateral } = input;
  if (
    contextVerified !== true ||
    !decision ||
    typeof decision !== "object" ||
    !nonEmptyString(decision.loanId) ||
    !isUint(decision.principal) ||
    !disbursement ||
    typeof disbursement !== "object" ||
    !nonEmptyString(disbursement.loanId) ||
    !isUint(disbursement.principal) ||
    !Array.isArray(repayments) ||
    !repayments.every(
      (r) =>
        r &&
        typeof r === "object" &&
        nonEmptyString(r.repaymentId) &&
        isUint(r.amount)
    ) ||
    new Set(repayments.map((r) => r.repaymentId)).size !== repayments.length ||
    !collateral ||
    typeof collateral !== "object" ||
    !isUint(collateral.value) ||
    !isUint(collateral.debt) ||
    !Number.isSafeInteger(collateral.liquidationThresholdBps) ||
    collateral.liquidationThresholdBps < 1 ||
    collateral.liquidationThresholdBps > 10000
  ) {
    return unknown();
  }
  const reasons = [];
  if (disbursement.loanId !== decision.loanId) reasons.push("LOAN_ID_MISMATCH");
  if (disbursement.principal !== decision.principal) reasons.push("PRINCIPAL_MISMATCH");
  const repaid = repayments.reduce((sum, r) => sum + BigInt(r.amount), 0n);
  if (repaid > BigInt(decision.principal)) reasons.push("REPAYMENT_EXCEEDS_PRINCIPAL");
  const collateralValue = BigInt(collateral.value);
  const debt = BigInt(collateral.debt);
  const threshold = BigInt(collateral.liquidationThresholdBps);
  if (collateralValue * 10000n < debt * threshold) {
    reasons.push("COLLATERAL_BELOW_LIQUIDATION_THRESHOLD");
  }
  return {
    status: "PROTOTYPE",
    verdict: reasons.length ? "REJECTED" : "VERIFIED",
    not_verified: [],
    reasons,
  };
}
