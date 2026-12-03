// PROTOTYPE: pure deterministic spending-policy gate for autonomous agents.
// Fail-closed: any missing, malformed, negative, non-integer, or unverified context -> NOT_VERIFIED.
export function detectAgentPay(input = {}) {
  const unknown = () => ({
    status: "PROTOTYPE",
    verdict: "NOT_VERIFIED",
    not_verified: ["Missing, invalid, or untrusted spending context"],
    reasons: [],
  });
  if (!input || typeof input !== "object") return unknown();
  const {
    amount, dailySpent, sessionSpent,
    perTransactionLimit, dailyLimit, sessionLimit,
    recipient, recipientAllowlist, contextVerified,
  } = input;
  const values = [amount, dailySpent, sessionSpent, perTransactionLimit, dailyLimit, sessionLimit];
  if (
    contextVerified !== true ||
    !values.every((v) => Number.isSafeInteger(v) && v >= 0) ||
    !Number.isSafeInteger(dailySpent + amount) ||
    !Number.isSafeInteger(sessionSpent + amount) ||
    typeof recipient !== "string" || !recipient.trim() ||
    !Array.isArray(recipientAllowlist) ||
    !recipientAllowlist.every((v) => typeof v === "string" && v.trim())
  ) {
    return unknown();
  }
  const reasons = [];
  if (amount > perTransactionLimit) reasons.push("PER_TRANSACTION_LIMIT");
  if (dailySpent + amount > dailyLimit) reasons.push("DAILY_LIMIT");
  if (sessionSpent + amount > sessionLimit) reasons.push("SESSION_LIMIT");
  if (!recipientAllowlist.includes(recipient)) reasons.push("RECIPIENT");
  return {
    status: "PROTOTYPE",
    verdict: reasons.length ? "REJECTED" : "VERIFIED",
    not_verified: [],
    reasons,
  };
}
