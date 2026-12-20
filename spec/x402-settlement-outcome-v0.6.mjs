/**
 * x402-settlement-outcome-v0.6 — the single source for the client-facing
 * settlement outcome rules named in `x402-settlement-outcome-v0.6.json`.
 *
 * v0.6 keeps every v0.5 outcome name, evidence kind, reconcile rule, retention
 * floor, lag metadata field and vector, and tightens bound provenance to
 * COMPARABILITY: presence is necessary, comparability is the actual test.
 *
 *   - `indexer_lag` is boolean by default. Distance is optional metadata:
 *     `lagKnown`, `consensusPosition`, `indexedPosition`, `lagSeconds`,
 *     `lagBoundSeconds`, `lagBoundProvenance`, plus the optional rail labels
 *     `consensusRail` and `indexedRail`.
 *   - `lagBoundProvenance` still names who asserted the bound:
 *     `claimed_by_indexer` (the lagging index or mirror asserted it; unverified)
 *     or `observed_by_client` (the client derived it from positions).
 *     Absent or unrecognized provenance still defaults to `claimed_by_indexer`,
 *     never to `observed_by_client`.
 *   - `observed_by_client` is earned only when `consensusPosition` and
 *     `indexedPosition` are BOTH present, well-formed (a canonical
 *     non-negative decimal integer optionally suffixed with ` <unit>`), in the
 *     same unit/scale, and `consensusRail` and `indexedRail` are BOTH present
 *     and equal. A bound labelled observed that cannot be compared is
 *     DOWNGRADED to `claimed_by_indexer`, never rejected and never an error,
 *     and the downgrade is printed as `lagBoundProvenanceDowngrade`: one of
 *     `positions_missing`, `position_malformed`, `position_unit_mismatch`,
 *     `rail_missing` or `rail_mismatch` (in that precedence order).
 *   - Unknown distance is never treated as zero. `lagKnown: true` without at
 *     least one measurement is still unknown.
 *   - Only an earned observed bound earns `recheck_after_lag_bound`. A claimed
 *     or downgraded bound never sets that hint: it falls back to the next
 *     consensus observation unless an observed measurement is present.
 *   - Lag metadata can change `nextCheckHint`; it never changes the outcome.
 *     Every `indexer_lag` case stays `settlement_pending`.
 *
 * What this is NOT: a facilitator, a chain client, a payment processor, or a
 * settlement finality mechanism. It names outcomes and the evidence that
 * resolves them. `VERIFIED != SAFE` and `PASS != SAFE`.
 */

export const OUTCOME_PACKET_ID = "x402-settlement-outcome-v0.6";

/** The three client-facing outcomes. Pending is not a failure. */
export const CLIENT_OUTCOMES = ["settled", "refused", "settlement_pending"];

/** Fields the pending outcome carries. `lag` is optional metadata. */
export const PENDING_CARRIES = ["reconcileKey", "nextCheckHint", "lag"];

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

/** Who asserted a lag bound. A claim by the lagging source is not a measurement. */
export const LAG_BOUND_PROVENANCE = ["claimed_by_indexer", "observed_by_client"];

/** Why an observed label can be downgraded; printed, never an error. */
export const LAG_BOUND_PROVENANCE_DOWNGRADES = [
  "positions_missing",
  "position_malformed",
  "position_unit_mismatch",
  "rail_missing",
  "rail_mismatch",
];

/** The earned-provenance rule for a lag bound. */
export const LAG_PROVENANCE_RULE = {
  observed_by_client:
    "earned only when consensusPosition and indexedPosition are both present, well-formed (canonical non-negative decimal integer with an optional lowercase unit token), in the same unit/scale, and consensusRail and indexedRail are both present and equal",
  unearned:
    "a bound labelled observed_by_client that is not comparable (missing or malformed positions, a unit/scale mismatch, a missing rail label, or differing rail labels) is downgraded to claimed_by_indexer with lagBoundProvenanceDowngrade naming the reason; never rejected and never an error",
  printedAs:
    "lagBoundProvenanceDowngrade: positions_missing | position_malformed | position_unit_mismatch | rail_missing | rail_mismatch",
  precedence:
    "positions_missing -> position_malformed -> position_unit_mismatch -> rail_missing -> rail_mismatch",
  default: "missing or unrecognized provenance resolves to claimed_by_indexer",
};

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
    meaning: "the lookup answered but the index or mirror is behind consensus; absence from it is a lookup result, not an authoritative negative and not no_record. Distance is optional metadata; when absent, lagKnown is false and the client must not treat it as zero. A lag bound carries who asserted it: claimed_by_indexer or observed_by_client, and observed_by_client is earned only when consensusPosition and indexedPosition are both present, well-formed, in the same unit/scale, and consensusRail and indexedRail are both present and equal; an unearned observed label is downgraded to claimed_by_indexer with lagBoundProvenanceDowngrade naming the reason.",
    optionalFields: [
      "lagKnown",
      "consensusPosition",
      "indexedPosition",
      "consensusRail",
      "indexedRail",
      "lagSeconds",
      "lagBoundSeconds",
      "lagBoundProvenance",
    ],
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

export const LAG_METADATA = {
  rule: "indexer_lag is boolean by default; distance is optional metadata and never changes the outcome; a lag bound carries who asserted it, and observed_by_client is earned only by well-formed, comparable positions with both rail labels present and equal",
  fields: [
    {
      name: "lagKnown",
      type: "boolean",
      meaning: "true only when at least one distance measurement is present; absent or false means unknown distance, never zero",
    },
    {
      name: "consensusPosition",
      type: "string",
      meaning: "rail-native consensus position as a canonical non-negative decimal integer string (for example \"123456\" or \"123456 blocks\"); an optional lowercase unit/scale token follows one space; any other form is malformed and cannot earn observed_by_client",
    },
    {
      name: "indexedPosition",
      type: "string",
      meaning: "rail-native position the index or mirror has reached, in the same canonical form as consensusPosition; comparable only when both positions are well-formed and carry the same unit/scale token",
    },
    {
      name: "consensusRail",
      type: "string",
      meaning: "rail label for consensusPosition; required for observed_by_client alongside indexedRail, and the two labels must be equal for the positions to count as comparable",
    },
    {
      name: "indexedRail",
      type: "string",
      meaning: "rail label for indexedPosition; both labels present and equal is required for observed_by_client; one-sided or both-absent labels are unestablished and cannot earn observed_by_client",
    },
    {
      name: "lagSeconds",
      type: "number",
      meaning: "observed lag in seconds, non-negative; a measurement made by the client comparing positions, not a bound",
    },
    {
      name: "lagBoundSeconds",
      type: "number",
      meaning: "upper bound on lag in seconds, non-negative; a bound, not a promise that the next lookup is current",
    },
    {
      name: "lagBoundProvenance",
      type: "string",
      meaning: "who asserted lagBoundSeconds: claimed_by_indexer (the lagging index or mirror asserted it; unverified) or observed_by_client (earned only when both positions are present, well-formed, in the same unit/scale, and both rail labels are present and equal); absent or unrecognized provenance defaults to claimed_by_indexer, never observed_by_client",
    },
    {
      name: "lagBoundProvenanceDowngrade",
      type: "string",
      meaning: "set by the resolver only when a bound labelled observed_by_client was not earned: positions_missing (one or both positions absent), position_malformed (a position is not a canonical non-negative decimal integer with an optional lowercase unit token), position_unit_mismatch (the unit/scale tokens differ, including one-sided), rail_missing (one or both rail labels absent), or rail_mismatch (both rail labels present and different), in that precedence order; the bound is carried with claimed_by_indexer and the downgrade is printed here, never rejected as an error",
    },
  ],
  provenanceRule: LAG_PROVENANCE_RULE,
  nextCheckHint: {
    observedLagBound: "recheck_after_lag_bound",
    lagSeconds: "recheck_after_observed_lag",
    unknown: "recheck_after_next_consensus_observation",
  },
  never: [
    "treat unknown distance as zero",
    "turn lag metadata into refused or no_record",
    "promise that a recheck after the hint is current",
    "treat a bound claimed by the lagging indexer as observed or verified",
    "let a claimed bound earn recheck_after_lag_bound",
    "accept observed_by_client without both positions as observed",
    "earn observed_by_client on position presence alone without comparability",
    "accept a malformed position or a different unit/scale as comparable",
    "assume an unlabelled rail matches a labelled one",
    "earn observed_by_client when rail labels are both absent or only one side is labelled",
    "reject or error a bound whose observed label cannot be earned; downgrade it to claimed_by_indexer and name the downgrade",
  ],
};

export const RETENTION_FLOOR_RULE = "max(disputeWindowSeconds, refundWindowSeconds)";

/** The v0.1 pending vector, kept unchanged in v0.4. */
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
    {
      evidence: { kind: "indexer_lag" },
      expected: {
        outcome: "settlement_pending",
        lag: { known: false },
        nextCheckHint: "recheck_after_next_consensus_observation",
      },
    },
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

/** Vector 4: lag distance is optional metadata; unknown distance is never zero. */
export const LAG_DISTANCE_VECTOR_ID = "indexer-lag-distance-metadata";
export const LAG_DISTANCE_VECTOR = {
  id: LAG_DISTANCE_VECTOR_ID,
  description: "indexer_lag stays settlement_pending whether distance is known or unknown; optional lag metadata informs nextCheckHint and unknown distance is never treated as zero.",
  cases: [
    {
      evidence: { kind: "indexer_lag", lagKnown: false },
      expected: {
        outcome: "settlement_pending",
        lag: { known: false },
        nextCheckHint: "recheck_after_next_consensus_observation",
      },
    },
    {
      evidence: {
        kind: "indexer_lag",
        lagKnown: true,
        consensusPosition: "123456",
        indexedPosition: "123454",
        consensusRail: "hedera-mainnet",
        indexedRail: "hedera-mainnet",
        lagSeconds: 2,
        lagBoundSeconds: 5,
        lagBoundProvenance: "observed_by_client",
      },
      expected: {
        outcome: "settlement_pending",
        lag: {
          known: true,
          consensusPosition: "123456",
          indexedPosition: "123454",
          consensusRail: "hedera-mainnet",
          indexedRail: "hedera-mainnet",
          lagSeconds: 2,
          lagBoundSeconds: 5,
          lagBoundProvenance: "observed_by_client",
        },
        nextCheckHint: "recheck_after_lag_bound",
      },
    },
    {
      evidence: { kind: "indexer_lag", lagKnown: true, lagSeconds: 2 },
      expected: {
        outcome: "settlement_pending",
        lag: { known: true, lagSeconds: 2 },
        nextCheckHint: "recheck_after_observed_lag",
      },
    },
    {
      evidence: { kind: "indexer_lag", lagKnown: true },
      expected: {
        outcome: "settlement_pending",
        lag: { known: false },
        nextCheckHint: "recheck_after_next_consensus_observation",
      },
    },
  ],
};

/** Vector 5: a lag bound's provenance is earned by positions; a claimed or unearned bound never earns the bound hint. */
export const LAG_BOUND_PROVENANCE_VECTOR_ID = "indexer-lag-bound-provenance";
export const LAG_BOUND_PROVENANCE_VECTOR = {
  id: LAG_BOUND_PROVENANCE_VECTOR_ID,
  description: "A lag bound carries who asserted it, and provenance is earned by comparability. A claimed bound stays settlement_pending with provenance claimed_by_indexer and never earns recheck_after_lag_bound. An observed_by_client label earns that hint only when consensusPosition and indexedPosition are both present, well-formed (a canonical non-negative decimal integer with an optional lowercase unit token), in the same unit/scale, and consensusRail and indexedRail are both present and equal. A bound labelled observed that cannot be compared is downgraded to claimed_by_indexer, names lagBoundProvenanceDowngrade with positions_missing, position_malformed, position_unit_mismatch, rail_missing or rail_mismatch, and is never rejected or errored. Both-absent rail labels are unestablished and stay claimed. Missing or unrecognized provenance defaults to claimed_by_indexer.",
  cases: [
    {
      evidence: {
        kind: "indexer_lag",
        lagKnown: true,
        lagBoundSeconds: 5,
        lagBoundProvenance: "claimed_by_indexer",
      },
      expected: {
        outcome: "settlement_pending",
        lag: {
          known: true,
          lagBoundSeconds: 5,
          lagBoundProvenance: "claimed_by_indexer",
        },
        nextCheckHint: "recheck_after_next_consensus_observation",
      },
    },
    {
      evidence: {
        kind: "indexer_lag",
        lagKnown: true,
        consensusPosition: "123456",
        indexedPosition: "123454",
        consensusRail: "hedera-mainnet",
        indexedRail: "hedera-mainnet",
        lagBoundSeconds: 5,
        lagBoundProvenance: "observed_by_client",
      },
      expected: {
        outcome: "settlement_pending",
        lag: {
          known: true,
          consensusPosition: "123456",
          indexedPosition: "123454",
          consensusRail: "hedera-mainnet",
          indexedRail: "hedera-mainnet",
          lagBoundSeconds: 5,
          lagBoundProvenance: "observed_by_client",
        },
        nextCheckHint: "recheck_after_lag_bound",
      },
    },
    {
      evidence: { kind: "indexer_lag", lagKnown: true, lagBoundSeconds: 5 },
      expected: {
        outcome: "settlement_pending",
        lag: {
          known: true,
          lagBoundSeconds: 5,
          lagBoundProvenance: "claimed_by_indexer",
        },
        nextCheckHint: "recheck_after_next_consensus_observation",
      },
    },
    {
      evidence: {
        kind: "indexer_lag",
        lagKnown: true,
        lagBoundSeconds: 5,
        lagBoundProvenance: "trust_me",
      },
      expected: {
        outcome: "settlement_pending",
        lag: {
          known: true,
          lagBoundSeconds: 5,
          lagBoundProvenance: "claimed_by_indexer",
        },
        nextCheckHint: "recheck_after_next_consensus_observation",
      },
    },
    {
      evidence: {
        kind: "indexer_lag",
        lagKnown: true,
        lagSeconds: 2,
        lagBoundSeconds: 5,
        lagBoundProvenance: "claimed_by_indexer",
      },
      expected: {
        outcome: "settlement_pending",
        lag: {
          known: true,
          lagSeconds: 2,
          lagBoundSeconds: 5,
          lagBoundProvenance: "claimed_by_indexer",
        },
        nextCheckHint: "recheck_after_observed_lag",
      },
    },
    {
      evidence: {
        kind: "indexer_lag",
        lagKnown: true,
        lagBoundSeconds: 5,
        lagBoundProvenance: "observed_by_client",
      },
      expected: {
        outcome: "settlement_pending",
        lag: {
          known: true,
          lagBoundSeconds: 5,
          lagBoundProvenance: "claimed_by_indexer",
          lagBoundProvenanceDowngrade: "positions_missing",
        },
        nextCheckHint: "recheck_after_next_consensus_observation",
      },
    },
    {
      evidence: {
        kind: "indexer_lag",
        lagKnown: true,
        consensusPosition: "0x1e240",
        indexedPosition: "123454",
        consensusRail: "hedera-mainnet",
        indexedRail: "hedera-mainnet",
        lagBoundSeconds: 5,
        lagBoundProvenance: "observed_by_client",
      },
      expected: {
        outcome: "settlement_pending",
        lag: {
          known: true,
          consensusPosition: "0x1e240",
          indexedPosition: "123454",
          consensusRail: "hedera-mainnet",
          indexedRail: "hedera-mainnet",
          lagBoundSeconds: 5,
          lagBoundProvenance: "claimed_by_indexer",
          lagBoundProvenanceDowngrade: "position_malformed",
        },
        nextCheckHint: "recheck_after_next_consensus_observation",
      },
    },
    {
      evidence: {
        kind: "indexer_lag",
        lagKnown: true,
        consensusPosition: "123456 seconds",
        indexedPosition: "123456000 milliseconds",
        consensusRail: "hedera-mainnet",
        indexedRail: "hedera-mainnet",
        lagBoundSeconds: 5,
        lagBoundProvenance: "observed_by_client",
      },
      expected: {
        outcome: "settlement_pending",
        lag: {
          known: true,
          consensusPosition: "123456 seconds",
          indexedPosition: "123456000 milliseconds",
          consensusRail: "hedera-mainnet",
          indexedRail: "hedera-mainnet",
          lagBoundSeconds: 5,
          lagBoundProvenance: "claimed_by_indexer",
          lagBoundProvenanceDowngrade: "position_unit_mismatch",
        },
        nextCheckHint: "recheck_after_next_consensus_observation",
      },
    },
    {
      evidence: {
        kind: "indexer_lag",
        lagKnown: true,
        consensusPosition: "123456",
        indexedPosition: "123454",
        consensusRail: "hedera-mainnet",
        lagBoundSeconds: 5,
        lagBoundProvenance: "observed_by_client",
      },
      expected: {
        outcome: "settlement_pending",
        lag: {
          known: true,
          consensusPosition: "123456",
          indexedPosition: "123454",
          consensusRail: "hedera-mainnet",
          lagBoundSeconds: 5,
          lagBoundProvenance: "claimed_by_indexer",
          lagBoundProvenanceDowngrade: "rail_missing",
        },
        nextCheckHint: "recheck_after_next_consensus_observation",
      },
    },
    {
      evidence: {
        kind: "indexer_lag",
        lagKnown: true,
        consensusPosition: "123456",
        indexedPosition: "123454",
        lagBoundSeconds: 5,
        lagBoundProvenance: "observed_by_client",
      },
      expected: {
        outcome: "settlement_pending",
        lag: {
          known: true,
          consensusPosition: "123456",
          indexedPosition: "123454",
          lagBoundSeconds: 5,
          lagBoundProvenance: "claimed_by_indexer",
          lagBoundProvenanceDowngrade: "rail_missing",
        },
        nextCheckHint: "recheck_after_next_consensus_observation",
      },
    },
  ],
};

export const VECTORS = [
  PENDING_VECTOR,
  MIRROR_LAG_VECTOR,
  SELLER_RESTART_VECTOR,
  LAG_DISTANCE_VECTOR,
  LAG_BOUND_PROVENANCE_VECTOR,
];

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
    to: "settlement_pending",
    evidence: "indexer or mirror lag with known or unknown distance; lag metadata may inform nextCheckHint but never changes the outcome",
    notEvidence: ["zero lag when distance is unknown", "authoritative negative", "the original operation never executed"],
  },
  {
    from: "settlement_pending",
    to: "settlement_pending",
    evidence: "indexer or mirror lag with a lag bound: a bound observed by the client from well-formed, comparable positions with both rail labels present and equal may inform recheck_after_lag_bound; a bound claimed by the lagging indexer is carried with provenance claimed_by_indexer and never earns the bound hint or changes the outcome",
    notEvidence: ["zero lag when distance is unknown", "a claimed bound treated as observed", "authoritative negative", "the original operation never executed"],
  },
  {
    from: "settlement_pending",
    to: "settlement_pending",
    evidence: "indexer or mirror lag with a bound whose observed_by_client label is not earned (missing or malformed positions, a unit/scale mismatch, a missing rail label on one or both sides, or differing rail labels): the bound is downgraded to claimed_by_indexer with lagBoundProvenanceDowngrade naming the reason, never rejected and never an error, and the outcome stays settlement_pending",
    notEvidence: ["an error or rejection of the bound", "recheck_after_lag_bound from an unearned observed label", "zero lag when distance is unknown", "authoritative negative", "the original operation never executed"],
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

function nonNegativeNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function nonEmptyString(value) {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

// The (?! [\s\S]) tail (written below without the space) is deliberate:
// JavaScript's $ also matches just before a trailing newline, so "123456\n"
// passed /^...$/ while a Python port rejected it. Anchoring the end this way
// keeps both runtimes on the canonical form: a trailing newline is malformed.
const POSITION_PATTERN = /^(0|[1-9][0-9]*)( [a-z][a-z0-9-]*)?(?![\s\S])/;

/**
 * Parse a position token. A canonical position is a non-negative decimal
 * integer with no leading zeros (except "0" itself), optionally followed by
 * one space and a lowercase unit/scale token. Anything else is malformed.
 */
function positionForm(value) {
  if (value === undefined) return { state: "missing" };
  if (typeof value !== "string" || value.length === 0) return { state: "malformed" };
  const match = POSITION_PATTERN.exec(value);
  if (!match) return { state: "malformed" };
  return { state: "ok", unit: match[2] ? match[2].slice(1) : "" };
}

/**
 * Why an observed_by_client label cannot be earned, or null when the pair is
 * comparable. Precedence: positions_missing -> position_malformed ->
 * position_unit_mismatch -> rail_missing -> rail_mismatch. Presence alone is
 * never enough: malformed values, unit/scale mismatches and unestablished
 * rail labels all fail closed to the claimed default.
 */
function positionDowngradeReason(consensusPosition, indexedPosition, consensusRail, indexedRail) {
  if (consensusPosition === undefined || indexedPosition === undefined) return "positions_missing";
  const a = positionForm(consensusPosition);
  const b = positionForm(indexedPosition);
  if (a.state === "missing" || b.state === "missing") return "positions_missing";
  if (a.state !== "ok" || b.state !== "ok") return "position_malformed";
  if (a.unit !== b.unit) return "position_unit_mismatch";
  if (consensusRail === undefined || indexedRail === undefined) return "rail_missing";
  if (consensusRail !== indexedRail) return "rail_mismatch";
  return null;
}

/**
 * Normalize optional lag metadata. Unknown distance is never zero:
 * `lagKnown: true` without at least one measurement still yields `{ known: false }`.
 *
 * Provenance is earned by comparability: `observed_by_client` is honored only
 * when `consensusPosition` and `indexedPosition` are both present, well-formed,
 * in the same unit/scale, and both `consensusRail` and `indexedRail` are
 * present and equal. A bound labelled observed that cannot be earned is
 * DOWNGRADED to `claimed_by_indexer` with `lagBoundProvenanceDowngrade` naming
 * the reason — never rejected and never an error. Missing or unrecognized
 * provenance stays `claimed_by_indexer` with no downgrade field.
 */
export function normalizeLagMetadata(evidence = {}) {
  const lagSeconds = nonNegativeNumber(evidence.lagSeconds);
  const lagBoundSeconds = nonNegativeNumber(evidence.lagBoundSeconds);
  const consensusPosition = nonEmptyString(evidence.consensusPosition);
  const indexedPosition = nonEmptyString(evidence.indexedPosition);
  const consensusRail = nonEmptyString(evidence.consensusRail);
  const indexedRail = nonEmptyString(evidence.indexedRail);
  const hasPositions = consensusPosition !== undefined && indexedPosition !== undefined;
  const downgradeReason = positionDowngradeReason(
    hasPositions ? consensusPosition : undefined,
    hasPositions ? indexedPosition : undefined,
    consensusRail,
    indexedRail,
  );
  const positionsComparable = downgradeReason === null;
  const hasMeasurement = lagSeconds !== undefined || lagBoundSeconds !== undefined || hasPositions;
  const known = evidence.lagKnown === true && hasMeasurement;
  if (!known) return { known: false };
  const lag = { known: true };
  if (hasPositions) {
    lag.consensusPosition = consensusPosition;
    lag.indexedPosition = indexedPosition;
    if (consensusRail !== undefined) lag.consensusRail = consensusRail;
    if (indexedRail !== undefined) lag.indexedRail = indexedRail;
  }
  if (lagSeconds !== undefined) lag.lagSeconds = lagSeconds;
  if (lagBoundSeconds !== undefined) {
    const requestedObserved = evidence.lagBoundProvenance === "observed_by_client";
    lag.lagBoundSeconds = lagBoundSeconds;
    if (requestedObserved && positionsComparable) {
      lag.lagBoundProvenance = "observed_by_client";
    } else {
      lag.lagBoundProvenance = "claimed_by_indexer";
      if (requestedObserved) {
        lag.lagBoundProvenanceDowngrade = downgradeReason ?? "positions_missing";
      }
    }
  }
  return lag;
}

export function nextCheckHintForLag(lag) {
  if (!lag?.known) return LAG_METADATA.nextCheckHint.unknown;
  if (lag.lagBoundSeconds !== undefined && lag.lagBoundProvenance === "observed_by_client") {
    return LAG_METADATA.nextCheckHint.observedLagBound;
  }
  if (lag.lagSeconds !== undefined) return LAG_METADATA.nextCheckHint.lagSeconds;
  return LAG_METADATA.nextCheckHint.unknown;
}

function indexerLagResult(evidence = {}) {
  const lag = normalizeLagMetadata(evidence);
  return {
    outcome: "settlement_pending",
    lag,
    nextCheckHint: nextCheckHintForLag(lag),
  };
}

/**
 * Resolve a lookup keyed to the original intent and terms.
 *
 * - same intent + same terms returns the original result;
 * - same intent + different terms is a named refusal, never a replay;
 * - a failed lookup is settlement_pending, never no_record or "not found";
 * - a lookup that answered from a lagging index is settlement_pending, never
 *   no_record and never refused; optional lag metadata only informs the hint;
 * - pending is an ownership claim: only the original key resolves it.
 */
export function classifyLookup({ intentDigest, termsDigest, stored, lookupFailed = false, indexerLag = false } = {}) {
  if (lookupFailed) return { outcome: "settlement_pending", reason: "lookup_failed" };
  if (indexerLag) {
    const evidence = typeof indexerLag === "object" && indexerLag !== null ? indexerLag : {};
    return { ...indexerLagResult(evidence), reason: "indexer_lag" };
  }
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
 * terminal state. Lag metadata only informs `nextCheckHint`.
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
  if (kind === "indexer_lag") return indexerLagResult(evidence);
  if (kind === "retention_expired") return { outcome: "no_record", forbiddenInference: "never_executed" };
  if (kind === "reservation_lapsed") return { outcome: "expired" };
  return { outcome: "settlement_pending" };
}
