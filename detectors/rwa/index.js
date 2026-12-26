// PROTOTYPE: deterministic tokenized real-world-asset invariant gate.
// Checks supply cap, mint/burn conservation, cross-chain supply consistency, and
// reserve-data sufficiency. Reserve DATA is not a physical reserve audit.
// Fail-closed: missing, malformed, negative, non-integer, or unverified context -> NOT_VERIFIED.
function isUint(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

export function detectRwa(input = {}) {
  const unknown = () => ({
    status: "PROTOTYPE",
    verdict: "NOT_VERIFIED",
    not_verified: ["Missing, invalid, or untrusted RWA context"],
    reasons: [],
  });
  if (!input || typeof input !== "object") return unknown();
  const { contextVerified, totalSupply, cap, totalMinted, totalBurned, reserves, chainSupplies } = input;
  if (
    contextVerified !== true ||
    ![totalSupply, cap, totalMinted, totalBurned].every(isUint) ||
    !Array.isArray(reserves) ||
    !reserves.every(
      (r) =>
        r &&
        typeof r === "object" &&
        nonEmptyString(r.reserveId) &&
        nonEmptyString(r.asset) &&
        isUint(r.amount)
    ) ||
    new Set(reserves.map((r) => r.reserveId)).size !== reserves.length ||
    !Array.isArray(chainSupplies) ||
    !chainSupplies.every((c) => c && typeof c === "object" && nonEmptyString(String(c.chainId ?? "")) && isUint(c.supply)) ||
    new Set(chainSupplies.map((c) => String(c.chainId))).size !== chainSupplies.length
  ) {
    return unknown();
  }
  const reasons = [];
  const supply = BigInt(totalSupply);
  if (supply > BigInt(cap)) reasons.push("SUPPLY_CAP_EXCEEDED");
  if (BigInt(totalMinted) - BigInt(totalBurned) !== supply) reasons.push("SUPPLY_CONSERVATION_VIOLATION");
  if (chainSupplies.length === 0) {
    reasons.push("CROSS_CHAIN_SUPPLY_MISSING");
  } else {
    const crossChainSum = chainSupplies.reduce((sum, c) => sum + BigInt(c.supply), 0n);
    if (crossChainSum !== supply) reasons.push("CROSS_CHAIN_SUPPLY_MISMATCH");
  }
  if (reserves.length === 0) {
    reasons.push("RESERVE_NOT_REPORTED");
  } else {
    const reserveSum = reserves.reduce((sum, r) => sum + BigInt(r.amount), 0n);
    if (reserveSum < supply) reasons.push("RESERVE_SHORTFALL");
  }
  return {
    status: "PROTOTYPE",
    verdict: reasons.length ? "REJECTED" : "VERIFIED",
    not_verified: [],
    reasons,
  };
}
