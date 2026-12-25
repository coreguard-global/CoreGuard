/**
 * settlement-split.mjs — CG-SPLIT/1
 *
 * Split-aware execution echo for VAR/1.
 * A total can match while the split underneath drifts. This module checks the
 * split, the settlement mode, and the forwarded second hop.
 *
 * Offline, deterministic, fail-closed. No network, no wall clock injection
 * beyond the caller-supplied `now`.
 */

export const SETTLEMENT_SPLIT_SPEC = "CG-SPLIT/1";

export const SPLIT_VERDICTS = Object.freeze({
  VERIFIED: "VERIFIED",
  INCOMPLETE: "INCOMPLETE",
  FAILED: "FAILED",
  INVALID: "INVALID",
});

export const SPLIT_CODES = Object.freeze({
  MALFORMED_SPLIT: "MALFORMED_SPLIT",
  TOTAL_DRIFT: "TOTAL_DRIFT",
  CURRENCY_DRIFT: "CURRENCY_DRIFT",
  SELLER_NET_DRIFT: "SELLER_NET_DRIFT",
  PLATFORM_FEE_DRIFT: "PLATFORM_FEE_DRIFT",
  MODE_DRIFT: "MODE_DRIFT",
  ALLOCATION_SUM_MISMATCH: "ALLOCATION_SUM_MISMATCH",
  ALLOCATION_DRIFT: "ALLOCATION_DRIFT",
  ALLOCATION_NOT_SETTLED: "ALLOCATION_NOT_SETTLED",
  OBLIGATION_OUTSTANDING: "OBLIGATION_OUTSTANDING",
  SECOND_HOP_LINK_MISSING: "SECOND_HOP_LINK_MISSING",
  SECOND_HOP_LINK_MISMATCH: "SECOND_HOP_LINK_MISMATCH",
  SECOND_HOP_AMOUNT_DRIFT: "SECOND_HOP_AMOUNT_DRIFT",
  SECOND_HOP_TIME_ORDER: "SECOND_HOP_TIME_ORDER",
  SECOND_HOP_VERIFIED: "SECOND_HOP_VERIFIED",
});

const MODES = new Set(["ATOMIC", "FORWARDED"]);
const ROLES = new Set(["SELLER", "PLATFORM"]);

function isNonNegInt(n) {
  return Number.isInteger(n) && n >= 0;
}

function isIsoInstant(s) {
  return typeof s === "string" && !Number.isNaN(Date.parse(s));
}

function fail(verdict, code, extra = {}) {
  return { spec: SETTLEMENT_SPLIT_SPEC, verdict, ok: verdict === SPLIT_VERDICTS.VERIFIED, codes: [code], ...extra };
}

/**
 * Verify a split-aware echoed execution.
 *
 * @param {object} input
 * @param {object} input.approved  sellerId, platformId, totalCents, currency,
 *                                 sellerNetCents, platformFeeCents, settlementMode
 * @param {object} input.execution firstHopReceiptId, executedAt, totalCents,
 *                                 currency, sellerNetCents, platformFeeCents,
 *                                 settlementMode, allocations, forwarded?
 * @param {object} [input.secondHop] receiptId, follows, amountCents, settledAt
 * @param {{now?: string, clockSource?: string}} [options]
 */
function verifySettlementSplitCore(input, options = {}) {
  const now = options.now ?? new Date().toISOString();
  if (!input || typeof input !== "object" || !input.approved || !input.execution) {
    return fail(SPLIT_VERDICTS.INVALID, SPLIT_CODES.MALFORMED_SPLIT);
  }
  const { approved, execution, secondHop = null } = input;

  const malformed = [];
  if (typeof approved.sellerId !== "string" || approved.sellerId.length === 0) malformed.push("approved.sellerId");
  if (typeof approved.platformId !== "string" || approved.platformId.length === 0) malformed.push("approved.platformId");
  if (!Number.isInteger(approved.totalCents) || approved.totalCents <= 0) malformed.push("approved.totalCents");
  if (!isNonNegInt(approved.sellerNetCents)) malformed.push("approved.sellerNetCents");
  if (!isNonNegInt(approved.platformFeeCents)) malformed.push("approved.platformFeeCents");
  if (typeof approved.currency !== "string" || approved.currency.length === 0) malformed.push("approved.currency");
  if (!MODES.has(approved.settlementMode)) malformed.push("approved.settlementMode");
  if (approved.sellerNetCents + approved.platformFeeCents !== approved.totalCents) malformed.push("approved.splitSum");
  if (!isNonNegInt(execution.totalCents) || execution.totalCents <= 0) malformed.push("execution.totalCents");
  if (!isNonNegInt(execution.sellerNetCents)) malformed.push("execution.sellerNetCents");
  if (!isNonNegInt(execution.platformFeeCents)) malformed.push("execution.platformFeeCents");
  if (typeof execution.currency !== "string" || execution.currency.length === 0) malformed.push("execution.currency");
  if (!MODES.has(execution.settlementMode)) malformed.push("execution.settlementMode");
  if (typeof execution.firstHopReceiptId !== "string" || execution.firstHopReceiptId.length === 0) malformed.push("execution.firstHopReceiptId");
  if (!isIsoInstant(execution.executedAt)) malformed.push("execution.executedAt");
  if (!Array.isArray(execution.allocations) || execution.allocations.length === 0) malformed.push("execution.allocations");
  if (malformed.length > 0) {
    return fail(SPLIT_VERDICTS.INVALID, SPLIT_CODES.MALFORMED_SPLIT, { malformed });
  }

  const codes = [];
  if (approved.totalCents !== execution.totalCents) codes.push(SPLIT_CODES.TOTAL_DRIFT);
  if (approved.currency !== execution.currency) codes.push(SPLIT_CODES.CURRENCY_DRIFT);
  if (approved.sellerNetCents !== execution.sellerNetCents) codes.push(SPLIT_CODES.SELLER_NET_DRIFT);
  if (approved.platformFeeCents !== execution.platformFeeCents) codes.push(SPLIT_CODES.PLATFORM_FEE_DRIFT);
  if (approved.settlementMode !== execution.settlementMode) codes.push(SPLIT_CODES.MODE_DRIFT);

  let allocationSum = 0;
  const roleTotals = new Map();
  for (const allocation of execution.allocations) {
    if (!allocation || typeof allocation !== "object" || !ROLES.has(allocation.role) || !isNonNegInt(allocation.amountCents) || typeof allocation.partyId !== "string") {
      return fail(SPLIT_VERDICTS.INVALID, SPLIT_CODES.MALFORMED_SPLIT, { malformed: ["execution.allocations[]"] });
    }
    if (allocation.outcome !== "SETTLED" && allocation.outcome !== "FORWARDED") {
      return fail(SPLIT_VERDICTS.INVALID, SPLIT_CODES.MALFORMED_SPLIT, { malformed: ["execution.allocations[].outcome"] });
    }
    allocationSum += allocation.amountCents;
    roleTotals.set(allocation.role, (roleTotals.get(allocation.role) ?? 0) + allocation.amountCents);
  }
  if (allocationSum !== execution.totalCents) codes.push(SPLIT_CODES.ALLOCATION_SUM_MISMATCH);
  if ((roleTotals.get("SELLER") ?? -1) !== execution.sellerNetCents) codes.push(SPLIT_CODES.ALLOCATION_DRIFT);
  if ((roleTotals.get("PLATFORM") ?? -1) !== execution.platformFeeCents) codes.push(SPLIT_CODES.ALLOCATION_DRIFT);

  const sellerAllocations = execution.allocations.filter((a) => a.role === "SELLER");
  const platformAllocations = execution.allocations.filter((a) => a.role === "PLATFORM");
  if (execution.settlementMode === "ATOMIC") {
    if (execution.allocations.some((a) => a.outcome !== "SETTLED")) {
      codes.push(SPLIT_CODES.ALLOCATION_NOT_SETTLED);
    }
    if (execution.forwarded) {
      codes.push(SPLIT_CODES.MODE_DRIFT);
    }
  } else {
    if (sellerAllocations.length !== 1 || sellerAllocations[0].outcome !== "SETTLED") {
      codes.push(SPLIT_CODES.ALLOCATION_NOT_SETTLED);
    }
    if (platformAllocations.length !== 1 || platformAllocations[0].outcome !== "FORWARDED") {
      codes.push(SPLIT_CODES.ALLOCATION_NOT_SETTLED);
    }
  }

  if (codes.length > 0) {
    return {
      spec: SETTLEMENT_SPLIT_SPEC,
      verdict: SPLIT_VERDICTS.FAILED,
      ok: false,
      codes: [...new Set(codes)],
      allocationSumCents: allocationSum,
    };
  }

  if (execution.settlementMode === "ATOMIC") {
    return {
      spec: SETTLEMENT_SPLIT_SPEC,
      verdict: SPLIT_VERDICTS.VERIFIED,
      ok: true,
      codes: [],
      allocationSumCents: allocationSum,
      settlementMode: "ATOMIC",
    };
  }

  const forwarded = execution.forwarded;
  if (!forwarded || typeof forwarded !== "object") {
    return fail(SPLIT_VERDICTS.INVALID, SPLIT_CODES.MALFORMED_SPLIT, { malformed: ["execution.forwarded"] });
  }
  if (!isNonNegInt(forwarded.amountCents) || forwarded.amountCents !== execution.platformFeeCents) {
    return {
      spec: SETTLEMENT_SPLIT_SPEC,
      verdict: SPLIT_VERDICTS.FAILED,
      ok: false,
      codes: [SPLIT_CODES.PLATFORM_FEE_DRIFT],
      allocationSumCents: allocationSum,
    };
  }
  if (!isIsoInstant(forwarded.dueAt)) {
    return fail(SPLIT_VERDICTS.INVALID, SPLIT_CODES.MALFORMED_SPLIT, { malformed: ["execution.forwarded.dueAt"] });
  }

  const ageMs = Math.max(0, Date.parse(now) - Date.parse(execution.executedAt));
  const age = {
    obligationAgeMs: ageMs,
    obligationAgeSeconds: Math.floor(ageMs / 1000),
    dueAt: forwarded.dueAt,
    overdue: Date.parse(now) > Date.parse(forwarded.dueAt),
  };

  if (!secondHop) {
    return {
      spec: SETTLEMENT_SPLIT_SPEC,
      verdict: SPLIT_VERDICTS.INCOMPLETE,
      ok: false,
      codes: [SPLIT_CODES.OBLIGATION_OUTSTANDING],
      allocationSumCents: allocationSum,
      settlementMode: "FORWARDED",
      ...age,
    };
  }

  if (
    typeof secondHop.receiptId !== "string" ||
    secondHop.receiptId.length === 0 ||
    typeof secondHop.follows !== "string" ||
    secondHop.follows.length === 0 ||
    !isNonNegInt(secondHop.amountCents) ||
    !isIsoInstant(secondHop.settledAt)
  ) {
    return fail(SPLIT_VERDICTS.INVALID, SPLIT_CODES.MALFORMED_SPLIT, { malformed: ["secondHop"] });
  }

  const settledAtMs = Date.parse(secondHop.settledAt);
  if (settledAtMs > Date.parse(now)) {
    return {
      spec: SETTLEMENT_SPLIT_SPEC,
      verdict: SPLIT_VERDICTS.INCOMPLETE,
      ok: false,
      codes: [SPLIT_CODES.OBLIGATION_OUTSTANDING],
      allocationSumCents: allocationSum,
      settlementMode: "FORWARDED",
      ...age,
      secondHopSettledAt: secondHop.settledAt,
      secondHopPendingAtNow: true,
    };
  }
  if (settledAtMs < Date.parse(execution.executedAt)) {
    return {
      spec: SETTLEMENT_SPLIT_SPEC,
      verdict: SPLIT_VERDICTS.FAILED,
      ok: false,
      codes: [SPLIT_CODES.SECOND_HOP_TIME_ORDER],
      allocationSumCents: allocationSum,
      settlementMode: "FORWARDED",
      ...age,
    };
  }

  const linkCodes = [];
  if (!forwarded.secondHopReceiptId || forwarded.secondHopReceiptId !== secondHop.receiptId) {
    linkCodes.push(SPLIT_CODES.SECOND_HOP_LINK_MISSING);
  }
  if (secondHop.follows !== execution.firstHopReceiptId) {
    linkCodes.push(SPLIT_CODES.SECOND_HOP_LINK_MISMATCH);
  }
  if (secondHop.amountCents !== forwarded.amountCents) {
    linkCodes.push(SPLIT_CODES.SECOND_HOP_AMOUNT_DRIFT);
  }
  if (linkCodes.length > 0) {
    return {
      spec: SETTLEMENT_SPLIT_SPEC,
      verdict: SPLIT_VERDICTS.FAILED,
      ok: false,
      codes: [...new Set(linkCodes)],
      allocationSumCents: allocationSum,
      settlementMode: "FORWARDED",
      ...age,
    };
  }
  return {
    spec: SETTLEMENT_SPLIT_SPEC,
    verdict: SPLIT_VERDICTS.VERIFIED,
    ok: true,
    codes: [SPLIT_CODES.SECOND_HOP_VERIFIED],
    allocationSumCents: allocationSum,
    settlementMode: "FORWARDED",
    ...age,
  };
}

function resolveEvaluationClock(options = {}) {
  const supplied = options.now !== undefined && options.now !== null;
  const evaluationInstant = supplied ? options.now : new Date().toISOString();
  const clockSource =
    typeof options.clockSource === "string" && options.clockSource.length > 0
      ? options.clockSource
      : supplied
        ? "caller-supplied"
        : "verifier-local";
  return { evaluationInstant, clockSource };
}

/** Verify a split-aware execution echo at a named evaluation instant. */
export function verifySettlementSplit(input, options = {}) {
  const opts = options && typeof options === "object" && !Array.isArray(options) ? options : {};
  const clock = resolveEvaluationClock(opts);
  const result = verifySettlementSplitCore(input, { ...opts, now: clock.evaluationInstant });
  return { ...result, evaluationInstant: clock.evaluationInstant, clockSource: clock.clockSource };
}
