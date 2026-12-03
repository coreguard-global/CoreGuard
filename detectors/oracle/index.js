// PROTOTYPE: deterministic price-oracle freshness, quorum, and deviation gate.
// Fail-closed: missing, duplicate, non-positive, future-dated, or unverified observations -> NOT_VERIFIED.
export function detectOracle(input = {}) {
  const unknown = () => ({
    status: "PROTOTYPE",
    verdict: "NOT_VERIFIED",
    not_verified: ["Missing, invalid, or untrusted oracle context"],
    reasons: [],
  });
  if (!input || typeof input !== "object") return unknown();
  const { sources, nowSec, maxAgeSec, maxDeviationBps, minSources, contextVerified } = input;
  if (
    contextVerified !== true ||
    !Array.isArray(sources) ||
    ![nowSec, maxAgeSec, maxDeviationBps].every((v) => Number.isSafeInteger(v) && v >= 0) ||
    !Number.isSafeInteger(minSources) || minSources < 1 ||
    !sources.every((s) =>
      s && typeof s.id === "string" && s.id.trim() &&
      Number.isSafeInteger(s.price) && s.price > 0 &&
      Number.isSafeInteger(s.timestampSec) && s.timestampSec >= 0 && s.timestampSec <= nowSec
    ) ||
    new Set(sources.map((s) => s.id)).size !== sources.length
  ) {
    return unknown();
  }
  const reasons = [];
  if (sources.length < minSources) reasons.push("INSUFFICIENT_SOURCES");
  if (sources.some((s) => nowSec - s.timestampSec > maxAgeSec)) reasons.push("STALE_PRICE");
  if (sources.length) {
    const prices = sources.map((s) => BigInt(s.price));
    const low = prices.reduce((a, b) => (a < b ? a : b));
    const high = prices.reduce((a, b) => (a > b ? a : b));
    if ((high - low) * 10000n > BigInt(maxDeviationBps) * low) reasons.push("PRICE_DEVIATION");
  }
  return {
    status: "PROTOTYPE",
    verdict: reasons.length ? "REJECTED" : "VERIFIED",
    not_verified: [],
    reasons,
  };
}
