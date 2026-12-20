/**
 * x402-settlement-outcome-v0.1 — the single source for the client-facing
 * settlement outcome rules named in `x402-settlement-outcome-v0.1.json`.
 *
 * The packet is the frozen statement; this module is the executable form of
 * the same rules, so the packet's vocabulary, reconcile rules, retention floor
 * and terminal-resolution rows are compared against code instead of being
 * maintained beside it. `node scripts/x402-outcome-sync.mjs` is that comparison
 * and exits 1 on any disagreement.
 *
 * What this is NOT: a facilitator, a chain client, a payment processor, or a
 * settlement finality mechanism. It names outcomes and the evidence that
 * resolves them. `VERIFIED != SAFE` and `PASS != SAFE`.
 */

export const OUTCOME_PACKET_ID = "x402-settlement-outcome-v0.1";

/** The three client-facing outcomes. Pending is not a failure. */
export const CLIENT_OUTCOMES = ["settled", "refused", "settlement_pending"];

/** Same state, different spelling; not a fourth outcome. */
export const PENDING_ALIASES = ["outcome_unknown"];

/** Names that read terminal to an agent branching on strings; never used for pending. */
export const FORBIDDEN_TERMINAL_NAMES = ["invalid_transaction_state"];

export const RECONCILE_RULES = [
  "same intent + same terms returns the original result; never a fresh settlement attempt",
  "same intent + different terms is a named refusal (intent_mismatch), never a replay",
  "a lookup that fails is settlement_pending, never no_record or not found",
  "pending is an ownership claim: only the original reconcile key resolves it; any other key is refused while pending",
];

export const RETENTION_FLOOR_RULE = "max(disputeWindowSeconds, refundWindowSeconds)";

/** The pending vector: timeout or a failed lookup keeps the claim settlement_pending. */
export const PENDING_VECTOR_ID = "settlement-pending-timeout-lookup-failure";
export const PENDING_VECTOR = {
  id: PENDING_VECTOR_ID,
  description: "A timeout or a failed lookup leaves the claim settlement_pending; it never becomes settled, refused or no_record.",
  cases: [
    { evidence: { kind: "timeout" }, expected: { outcome: "settlement_pending" } },
    { evidence: { kind: "lookup_failed" }, expected: { outcome: "settlement_pending" } },
  ],
};

/**
 * The retention floor is the larger of the dispute window and the seller
 * refund window. Cache convenience is never a floor. Fail closed on anything
 * that is not a positive integer.
 */
export function retentionFloorSeconds({ disputeWindowSeconds, refundWindowSeconds } = {}) {
  for (const [name, value] of [
    ["disputeWindowSeconds", disputeWindowSeconds],
    ["refundWindowSeconds", refundWindowSeconds],
  ]) {
    if (!Number.isInteger(value) || value <= 0) {
      throw new TypeError(`retentionFloorSeconds: ${name} must be a positive integer`);
    }
  }
  return Math.max(disputeWindowSeconds, refundWindowSeconds);
}

export const TERMINAL_RESOLUTION = [
  {
    from: "settlement_pending",
    to: "settled",
    evidence: "inclusion confirmed and a receipt for the original operation matches the reconcile key",
    notEvidence: ["duplicate arrival", "timeout"],
  },
  {
    from: "settlement_pending",
    to: "refused",
    evidence: "authoritative negative from the rail or PSP for the original operation",
    notEvidence: ["timeout", "lookup failure"],
  },
  {
    from: "settlement_pending",
    to: "settlement_pending",
    evidence: "timeout, lookup failure, facilitator unreachable, or inclusion unconfirmed before the deadline",
    notEvidence: [],
  },
  {
    from: "settlement_pending",
    to: "no_record",
    evidence: "retention expired (a fact about the store's memory)",
    notEvidence: ["the original operation never executed"],
  },
  {
    from: "settlement_pending",
    to: "expired",
    evidence: "reservation lapsed without a terminal outcome",
    notEvidence: [],
  },
];

/**
 * Resolve a lookup keyed to the original intent and terms.
 *
 * - same intent + same terms returns the original result;
 * - same intent + different terms is a named refusal, never a replay;
 * - a failed lookup is settlement_pending, never no_record or "not found";
 * - pending is an ownership claim: only the original key resolves it.
 */
export function classifyLookup({ intentDigest, termsDigest, stored, lookupFailed = false } = {}) {
  if (lookupFailed) return { outcome: "settlement_pending", reason: "lookup_failed" };
  if (stored === null || stored === undefined) return { outcome: "no_record" };
  if (stored.intentDigest !== intentDigest) return { outcome: "refused", reason: "intent_mismatch" };
  if (stored.termsDigest !== termsDigest) return { outcome: "refused", reason: "terms_mismatch" };
  if (stored.state === "pending") return { outcome: "settlement_pending", reason: "pending" };
  if (stored.state === "settled") {
    return { outcome: "settled", replay: true, transactionRef: stored.transactionRef ?? null };
  }
  if (stored.state === "refused") {
    return { outcome: "refused", replay: true, reason: stored.reason ?? null };
  }
  return { outcome: "settlement_pending", reason: "unrecognized_state" };
}

/**
 * Resolve a pending claim from evidence. Anything that is not an authoritative
 * observation of the original operation leaves the claim pending; a timeout or
 * a failed lookup never invents a terminal state.
 */
export function resolvePending({ evidence } = {}) {
  const kind = evidence?.kind;
  const matchesOriginal = evidence?.matchesOriginal === true;
  if (kind === "inclusion_confirmed" && matchesOriginal) return { outcome: "settled" };
  if (kind === "authoritative_negative" && matchesOriginal) return { outcome: "refused" };
  if (kind === "retention_expired") return { outcome: "no_record", forbiddenInference: "never_executed" };
  if (kind === "reservation_lapsed") return { outcome: "expired" };
  return { outcome: "settlement_pending" };
}
