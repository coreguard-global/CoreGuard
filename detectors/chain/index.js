// PROTOTYPE: deterministic multi-chain adapter, signature-replay and
// upgrade-timelock gate. Complements (does not replace) the live anchor and
// verification modules elsewhere in this repository.
// Fail-closed: missing, malformed, negative, non-integer, or unverified context -> NOT_VERIFIED.
function isPositiveChainId(value) {
  return Number.isSafeInteger(value) && value >= 1;
}

function isUint(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

export function detectChain(input = {}) {
  const unknown = () => ({
    status: "PROTOTYPE",
    verdict: "NOT_VERIFIED",
    not_verified: ["Missing, invalid, or untrusted chain context"],
    reasons: [],
  });
  if (!input || typeof input !== "object") return unknown();
  const { contextVerified, adapter, replay, upgrade } = input;
  if (
    contextVerified !== true ||
    !adapter ||
    typeof adapter !== "object" ||
    !isPositiveChainId(adapter.chainId) ||
    !isPositiveChainId(adapter.expectedChainId) ||
    typeof adapter.verified !== "boolean" ||
    !replay ||
    typeof replay !== "object" ||
    !nonEmptyString(replay.digest) ||
    !isPositiveChainId(replay.chainId) ||
    !Array.isArray(replay.observations) ||
    !replay.observations.every(
      (o) => o && typeof o === "object" && nonEmptyString(o.digest) && isPositiveChainId(o.chainId)
    ) ||
    !upgrade ||
    typeof upgrade !== "object" ||
    !isUint(upgrade.timelockDelaySec) ||
    !isUint(upgrade.elapsedSec) ||
    typeof upgrade.proposerAuthorized !== "boolean"
  ) {
    return unknown();
  }
  const reasons = [];
  if (adapter.chainId !== adapter.expectedChainId) reasons.push("CHAIN_ID_MISMATCH");
  if (adapter.verified !== true) reasons.push("ADAPTER_UNVERIFIED");
  if (replay.chainId !== adapter.chainId) reasons.push("REPLAY_CHAIN_MISMATCH");
  if (replay.observations.some((o) => o.digest === replay.digest && o.chainId === replay.chainId)) {
    reasons.push("REPLAY_DETECTED");
  }
  if (replay.observations.some((o) => o.digest === replay.digest && o.chainId !== replay.chainId)) {
    reasons.push("CROSS_CHAIN_REPLAY");
  }
  if (upgrade.proposerAuthorized !== true) reasons.push("UPGRADE_NOT_AUTHORIZED");
  if (upgrade.elapsedSec < upgrade.timelockDelaySec) reasons.push("TIMELOCK_NOT_ELAPSED");
  return {
    status: "PROTOTYPE",
    verdict: reasons.length ? "REJECTED" : "VERIFIED",
    not_verified: [],
    reasons,
  };
}
