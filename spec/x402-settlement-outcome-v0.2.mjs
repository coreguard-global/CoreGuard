/**
 * x402-settlement-outcome-v0.2 — the single source for the client-facing
 * settlement outcome rules named in `x402-settlement-outcome-v0.2.json`.
 *
 * The packet is the frozen statement; this module is the executable form of
 * the same rules, so the packet's vocabulary, evidence kinds, reconcile rules,
 * retention floor, terminal-resolution rows and vectors are compared against
 * code instead of being maintained beside it.
 * `node scripts/x402-outcome-v0.2-sync.mjs` is that comparison and exits 1 on
 * any disagreement.
 *
 * What v0.2 adds over v0.1 (whose bytes stay untouched):
 *
 *   - `indexer_lag` is its own evidence kind, not folded into `lookup_failed`:
 *     the lookup answered, but the index or mirror is behind consensus. Absence
 *     from a lagging index is a fact about the index, not an authoritative
 *     negative, and it never resolves to `refused` or `no_record`.
 *   - `authoritative_negative` flips a claim to `refused` only when it is
 *     authoritative for the original operation: `matchesOriginal` and
 *     `authoritativeForOperation` must both be true. Anything weaker stays
 *     `settlement_pending`.
 *   - `seller_restarted` is covered as well as a facilitator restart: a chain
 *     receipt matched to the original reconcile key replays the original
 *     receipt and never re-runs the job; an unresolved lookup after restart
 *     stays `settlement_pending`, never refused as unknown.
 *
 * What this is NOT: a facilitator, a chain client, a payment processor, or a
 * settlement finality mechanism. It names outcomes and the evidence that
 * resolves them. `VERIFIED != SAFE` and `PASS != SAFE`.
 */

export const OUTCOME_PACKET_ID = "x402-settlement-outcome-v0.2";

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

/** Every evidence kind the packet and the resolver recognise. Indexer lag is its own kind. */
export const EVIDENCE_KINDS = [
  {
    name: "timeout",
    resolvesTo: "settlement_pending",
    meaning: "the lookup did not answer before the deadline; the claim stays pending",
  },
  {
    name: "lookup_failed",
    resolvesTo: "settlement_pending",
    meaning: "the lookup did not complete (transport error or error response); pending, never no_record or not found",
  },
  {
    name: "indexer_lag",
    resolvesTo: "settlement_pending",
    meaning: "the lookup answered but the index or mirror is behind consensus; absence from it is a lookup result, not an authoritative negative and not no_record",
  },
  {
    name: "inclusion_unconfirmed",
    resolvesTo: "settlement_pending",
    meaning: "inclusion is not confirmed before the deadline; the claim stays pending",
  },
  {
    name: "inclusion_confirmed",
    resolvesTo: "settled",
    meaning: "inclusion confirmed and a receipt matches the original reconcile key; flips to settled",
  },
  {
    name: "authoritative_negative",
    resolvesTo: "refused",
    meaning: "an authoritative negative for the original operation from the rail or PSP (matchesOriginal and authoritativeForOperation both true); flips to refused",
  },
  {
    name: "seller_restarted",
    resolvesTo: "settled",
    meaning: "after a seller restart, a chain-state receipt matched to the original reconcile key replays the original receipt and never re-runs the job; an unresolved lookup stays pending",
  },
  {
    name: "retention_expired",
    resolvesTo: "no_record",
    meaning: "retention expired; a fact about the store's memory, never the original operation never executed",
  },
  {
    name: "reservation_lapsed",
    resolvesTo: "expired",
    meaning: "the reservation lapsed without a terminal outcome",
  },
];

export const RETENTION_FLOOR_RULE = "max(disputeWindowSeconds, refundWindowSeconds)";

/** The v0.1 pending vector, kept unchanged in v0.2. */
export const PENDING_VECTOR_ID = "settlement-pending-timeout-lookup-failure";
export const PENDING_VECTOR = {
  id: PENDING_VECTOR_ID,
  description: "A timeout or a failed lookup leaves the claim settlement_pending; it never becomes settled, refused or no_record.",
  cases: [
    { evidence: { kind: "timeout" }, expected: { outcome: "settlement_pending" } },
    { evidence: { kind: "lookup_failed" }, expected: { outcome: "settlement_pending" } },
  ],
};

/** Vector 2: a lagging mirror is not an authoritative negative; only an authoritative one flips to refused. */
export const MIRROR_LAG_VECTOR_ID = "authoritative-negative-mirror-lag";
export const MIRROR_LAG_VECTOR = {
  id: MIRROR_LAG_VECTOR_ID,
  description: "Indexer or mirror lag leaves the claim settlement_pending; a negative that is not authoritative for the original operation stays pending, and only an authoritative negative flips it to refused.",
  cases: [
    { evidence: { kind: "indexer_lag" }, expected: { outcome: "settlement_pending" } },
    { evidence: { kind: "authoritative_negative", matchesOriginal: true, authoritativeForOperation: false }, expected: { outcome: "settlement_pending" } },
    { evidence: { kind: "authoritative_negative", matchesOriginal: true, authoritativeForOperation: true }, expected: { outcome: "refused" } },
  ],
};

/** Vector 3: pending survives a seller restart; a matching chain receipt replays the original receipt. */
export const SELLER_RESTART_VECTOR_ID = "pending-across-seller-restart";
export const SELLER_RESTART_VECTOR = {
  id: SELLER_RESTART_VECTOR_ID,
  description: "After a seller restart, a chain-state receipt matched to the original reconcile key resolves to settled by replaying the original receipt without re-running the job; an unresolved lookup stays settlement_pending and is never refused as unknown.",
  cases: [
    { evidence: { kind: "seller_restarted", matchesOriginal: true, chainStateReceiptMatches: true }, expected: { outcome: "settled", replay: "original_receipt", rerun: false } },
    { evidence: { kind: "seller_restarted", matchesOriginal: true, chainStateReceiptMatches: false, indexerBehind: true }, expected: { outcome: "settlement_pending" } },
    { evidence: { kind: "seller_restarted", matchesOriginal: true, chainStateReceiptMatches: false, lookupFailed: true }, expected: { outcome: "settlement_pending" } },
  ],
};

export const VECTORS = [PENDING_VECTOR, MIRROR_LAG_VECTOR, SELLER_RESTART_VECTOR];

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
    evidence: "authoritative negative from the rail or PSP for the original operation (not merely absent from an index that has not caught up)",
    notEvidence: ["timeout", "lookup failure", "absence from a lagging index or mirror"],
  },
  {
    from: "settlement_pending",
    to: "settlement_pending",
    evidence: "timeout, lookup failure, indexer or mirror lag, facilitator unreachable, or inclusion unconfirmed before the deadline",
    notEvidence: [],
  },
  {
    from: "settlement_pending",
    to: "settlement_pending",
    evidence: "indexer or mirror lag: the lookup answered but the index is behind consensus, so absence from it is not an authoritative negative and not no_record",
    notEvidence: ["authoritative negative", "the original operation never executed"],
  },
  {
    from: "settlement_pending",
    to: "settled",
    evidence: "after a seller restart, a chain-state receipt matched to the original reconcile key replays the original receipt; the job is never re-run",
    notEvidence: ["a fresh settlement attempt", "re-running the job"],
  },
  {
    from: "settlement_pending",
    to: "settlement_pending",
    evidence: "after a seller restart with no local record and the chain lookup not yet resolved (index lag or lookup failure), the claim stays pending and is never refused as unknown",
    notEvidence: ["unknown means refused", "re-running the job"],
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
 * - a lookup that answered from a lagging index is settlement_pending, never
 *   no_record and never refused;
 * - pending is an ownership claim: only the original key resolves it.
 */
export function classifyLookup({ intentDigest, termsDigest, stored, lookupFailed = false, indexerLag = false } = {}) {
  if (lookupFailed) return { outcome: "settlement_pending", reason: "lookup_failed" };
  if (indexerLag) return { outcome: "settlement_pending", reason: "indexer_lag" };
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
 * observation of the original operation leaves the claim pending; a timeout, a
 * failed lookup, indexer lag, or an unresolved seller restart never invents a
 * terminal state.
 */
export function resolvePending({ evidence } = {}) {
  const kind = evidence?.kind;
  const matchesOriginal = evidence?.matchesOriginal === true;
  if (kind === "inclusion_confirmed" && matchesOriginal) return { outcome: "settled" };
  if (kind === "authoritative_negative") {
    if (matchesOriginal && evidence?.authoritativeForOperation === true) return { outcome: "refused" };
    return { outcome: "settlement_pending" };
  }
  if (kind === "seller_restarted") {
    if (matchesOriginal && evidence?.chainStateReceiptMatches === true) {
      return { outcome: "settled", replay: "original_receipt", rerun: false };
    }
    return { outcome: "settlement_pending" };
  }
  if (kind === "retention_expired") return { outcome: "no_record", forbiddenInference: "never_executed" };
  if (kind === "reservation_lapsed") return { outcome: "expired" };
  return { outcome: "settlement_pending" };
}
