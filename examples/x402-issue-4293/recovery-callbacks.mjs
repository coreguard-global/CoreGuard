/**
 * x402 recovery failure responses - reference callbacks for the additive
 * x402HTTPResourceServer route hooks proposed in x402-foundation/x402#4308
 * and the recovery extension semantics in x402-foundation/x402#3848
 * (spec 0.11, section 5.1(6)-(7), control 11).
 *
 * Purpose: give an application a tested way to answer an in-flight or stuck
 * payment with the right status instead of a fresh 402:
 *
 *   in flight (outcome can still resolve)
 *     409 operation_in_flight
 *     Retry-After: <short seconds>
 *     retry: same_payment
 *     reason: payment_in_progress
 *
 *   stuck (outcome can be proven on neither side)
 *     503 payment_unresolved
 *     NO Retry-After (the block is not time-based)
 *     retry: same_payment
 *     reason: payment_unresolved
 *
 * It calls NO network, holds NO funds, signs NOTHING, and stores NOTHING.
 * It is a pure mapping from a classified failure to an HTTP response; the
 * application owns the durable recovery record and the classification that
 * tells this module which state the operation is in.
 *
 * BOUNDARY: response shape only. A 409 or 503 here is not proof that the
 * payment is safe, that settlement is final, or that recovery is complete.
 * The 409/503 split gives a client permission to wait; the caller must still
 * reconcile against the payment rail before it can stop waiting.
 */

export const RECOVERY_RESPONSE_VERSION = "CG-X402-RECOVERY-RESPONSE/1";

export const RECOVERY_RESPONSE_BOUNDARY =
  "reference HTTP mapping only - no network, no signing, no settlement, no durable recovery record; the caller owns classification and reconciliation";

export const IN_FLIGHT_STATUS = 409;
export const UNRESOLVED_STATUS = 503;

/** Reasons that mean "settlement may still resolve" -> 409 operation_in_flight. */
export const IN_FLIGHT_REASONS = Object.freeze([
  "payment_in_progress",
  "operation_in_flight",
  "settlement_pending",
]);

/** Reasons that mean "the outcome is stuck / unresolvable" -> 503 payment_unresolved. */
export const UNRESOLVED_REASONS = Object.freeze([
  "payment_unresolved",
  "settlement_unresolved",
  "settlement_outcome_unknown",
  "stuck",
]);

function isShortPositiveInteger(value) {
  return Number.isInteger(value) && value >= 1 && value <= 60;
}

function cleanOptional(value) {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Build a 409 operation_in_flight response (recovery extension section 5.1(6)).
 * `retryAfterSeconds` is mandatory and short: 409 is permission to retry the
 * SAME payment, not permission to sign a new one.
 */
export function operationInFlightResponse({ retryAfterSeconds = 1, reason = "payment_in_progress", detail } = {}) {
  if (!isShortPositiveInteger(retryAfterSeconds)) {
    throw new RangeError("operationInFlightResponse: retryAfterSeconds must be an integer from 1 to 60");
  }
  const body = {
    error: "operation_in_flight",
    reason: cleanOptional(reason) ?? "payment_in_progress",
    retry: "same_payment",
  };
  const extra = cleanOptional(detail);
  if (extra) body.detail = extra;
  return {
    status: IN_FLIGHT_STATUS,
    headers: {
      "Content-Type": "application/json",
      "Retry-After": String(retryAfterSeconds),
      "Cache-Control": "no-store",
    },
    body,
  };
}

/**
 * Build a 503 payment_unresolved response (recovery extension section 5.1(7)).
 * There is deliberately NO Retry-After: the block is not time-based, and the
 * response must name the reason so a client can tell it apart from a generic
 * server-health 503.
 */
export function paymentUnresolvedResponse({ reason = "payment_unresolved", detail, transaction } = {}) {
  const body = {
    error: "payment_unresolved",
    reason: cleanOptional(reason) ?? "payment_unresolved",
    retry: "same_payment",
  };
  const tx = cleanOptional(transaction);
  if (tx) body.transaction = tx;
  const extra = cleanOptional(detail);
  if (extra) body.detail = extra;
  return {
    status: UNRESOLVED_STATUS,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
    body,
  };
}

function listHas(list, value) {
  return typeof value === "string" && (list.includes(value) || list.includes(value.toLowerCase()));
}

function classify(reason, classifyFailure, kind) {
  if (typeof classifyFailure === "function") {
    const decided = classifyFailure({ reason, kind });
    if (decided === "in_flight" || decided === "unresolved" || decided === "default") return decided;
    throw new TypeError("recovery callbacks: classifier must return 'in_flight', 'unresolved' or 'default'");
  }
  if (listHas(IN_FLIGHT_REASONS, reason)) return "in_flight";
  if (listHas(UNRESOLVED_REASONS, reason)) return "unresolved";
  return "default";
}

/**
 * Create route-level callbacks compatible with the x402HTTPResourceServer
 * failure-response surface proposed in x402-foundation/x402#4308:
 *
 *   routes['POST /paid'].verificationFailedResponse = callbacks.verificationFailedResponse;
 *   routes['POST /paid'].settlementFailedResponse = callbacks.settlementFailedResponse;
 *
 * Unrecognized failures return undefined on purpose: the SDK keeps its legacy
 * 402 behavior for invalid signatures and other verification failures that
 * are not in-flight / unresolved recovery states. Never turn an ordinary
 * invalid payment into a 409 or 503.
 *
 * The application supplies the classification when its recovery record has
 * facts these reasons do not carry:
 *   classifyVerificationFailure({ reason, kind }) -> 'in_flight' | 'unresolved' | 'default'
 *   classifySettlementFailure({ reason, kind })   -> 'in_flight' | 'unresolved' | 'default'
 */
export function createRecoveryRouteCallbacks({
  retryAfterSeconds = 1,
  detail,
  transaction,
  classifyVerificationFailure,
  classifySettlementFailure,
} = {}) {
  if (!isShortPositiveInteger(retryAfterSeconds)) {
    throw new RangeError("createRecoveryRouteCallbacks: retryAfterSeconds must be an integer from 1 to 60");
  }

  function map(decision, rawReason, tx) {
    if (decision === "in_flight") {
      return operationInFlightResponse({
        retryAfterSeconds,
        reason: cleanOptional(rawReason) ?? "payment_in_progress",
        detail,
      });
    }
    if (decision === "unresolved") {
      return paymentUnresolvedResponse({
        reason: cleanOptional(rawReason) ?? "payment_unresolved",
        detail,
        transaction: tx,
      });
    }
    return undefined;
  }

  return Object.freeze({
    version: RECOVERY_RESPONSE_VERSION,
    boundary: RECOVERY_RESPONSE_BOUNDARY,

    /** Route option: called after a verification failure, including an onAfterVerify abort. */
    verificationFailedResponse(_request, failure) {
      const reason = failure && typeof failure.invalidReason === "string" ? failure.invalidReason : null;
      return map(classify(reason, classifyVerificationFailure, "verification"), reason);
    },

    /** Route option: called after a settlement failure, with the HTTP request context. */
    settlementFailedResponse(_request, failure) {
      const reason = failure && typeof failure.errorReason === "string" ? failure.errorReason : null;
      const tx = (failure && cleanOptional(failure.transaction)) ?? transaction;
      return map(classify(reason, classifySettlementFailure, "settlement"), reason, tx);
    },
  });
}

export const recoveryCallbacksSelfCheck = () => {
  const cases = [];
  const callbacks = createRecoveryRouteCallbacks({ retryAfterSeconds: 2 });

  const inFlight = callbacks.verificationFailedResponse({}, { invalidReason: "payment_in_progress" });
  cases.push([
    "in-flight verification failure is 409 with a short Retry-After and same-payment retry",
    inFlight.status === 409 &&
      inFlight.headers["Retry-After"] === "2" &&
      inFlight.body.error === "operation_in_flight" &&
      inFlight.body.retry === "same_payment" &&
      inFlight.body.reason === "payment_in_progress",
  ]);

  const settledPending = callbacks.settlementFailedResponse({}, { errorReason: "settlement_pending" });
  cases.push([
    "pending settlement failure is 409 operation_in_flight",
    settledPending && settledPending.status === 409 && settledPending.body.error === "operation_in_flight",
  ]);

  const unresolved = callbacks.settlementFailedResponse(
    {},
    { errorReason: "payment_unresolved", transaction: "0xtx" }
  );
  cases.push([
    "unresolved settlement failure is 503 with no Retry-After and a named reason",
    unresolved.status === 503 &&
      !Object.keys(unresolved.headers).some((h) => h.toLowerCase() === "retry-after") &&
      unresolved.body.error === "payment_unresolved" &&
      unresolved.body.reason === "payment_unresolved" &&
      unresolved.body.retry === "same_payment" &&
      unresolved.body.transaction === "0xtx",
  ]);

  const ordinaryInvalid = callbacks.verificationFailedResponse({}, { invalidReason: "invalid_signature" });
  cases.push([
    "ordinary invalid-payment failures keep the SDK default (undefined)",
    ordinaryInvalid === undefined,
  ]);

  const unknown = callbacks.settlementFailedResponse({}, { errorReason: "unexpected_settle_error" });
  cases.push([
    "unclassified settlement errors do not invent a recovery state",
    unknown === undefined,
  ]);

  let refused = false;
  try {
    createRecoveryRouteCallbacks({ retryAfterSeconds: 0 });
  } catch {
    refused = true;
  }
  cases.push(["a non-positive Retry-After is refused at construction", refused]);

  const failed = cases.filter(([, ok]) => !ok).map(([name]) => name);
  return { ok: failed.length === 0, total: cases.length, failed };
};
