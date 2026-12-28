/**
 * CoreGuard proof-carrying execution records (CG-ET/1).
 *
 * Every record is signed with Ed25519 over canonical JSON. A trajectory is:
 *   AUTHORIZATION -> EXECUTION_REQUEST -> EXECUTION_OBSERVATION
 * and an UNKNOWN observation can only be settled by an explicit RESOLUTION.
 */

import {
  ExecutionTrustError,
  canonicalJson,
  digestObject,
  payloadDigest,
  sha256Hex,
  signRecord,
} from "./crypto.mjs";

export const RECORD_SCHEMA = "coreguard.execution-trust.record/1";
export const RECORD_KINDS = Object.freeze([
  "AUTHORIZATION",
  "EXECUTION_REQUEST",
  "EXECUTION_OBSERVATION",
  "UNKNOWN_STATE",
  "RESOLUTION",
]);
export const OBSERVATION_OUTCOMES = Object.freeze(["SUCCESS", "FAILURE", "UNKNOWN", "CONTRADICTED"]);
export const RESOLUTION_STATES = Object.freeze([
  "STILL_UNKNOWN",
  "CONFIRMED_SUCCESS",
  "CONFIRMED_FAILURE",
  "CONTRADICTED",
]);

export function requireNonEmptyString(value, field) {
  if (typeof value !== "string" || value.length === 0) {
    throw new ExecutionTrustError("FIELD_REQUIRED", `${field} must be a non-empty string`);
  }
  return value;
}

export function requireInteger(value, field, { min = 0 } = {}) {
  if (!Number.isInteger(value) || !Number.isFinite(value) || value < min) {
    throw new ExecutionTrustError("FIELD_INVALID", `${field} must be an integer >= ${min}`);
  }
  return value;
}

export function normalizeOutcome(outcome) {
  if (outcome === undefined || outcome === null || outcome === "") return "UNKNOWN";
  if (!OBSERVATION_OUTCOMES.includes(outcome)) {
    throw new ExecutionTrustError("INVALID_OUTCOME", `outcome must be one of ${OBSERVATION_OUTCOMES.join(", ")}`);
  }
  return outcome;
}

function shortId(prefix, body) {
  return `${prefix}_${sha256Hex(canonicalJson(body)).slice(0, 16)}`;
}

export function recordDigest(record) {
  return payloadDigest(record);
}

export function createAuthorization(signer, fields = {}) {
  const intentId = requireNonEmptyString(fields.intentId, "intentId");
  const amount = requireInteger(fields.amount, "amount", { min: 1 });
  const asset = requireNonEmptyString(fields.asset, "asset");
  const payee = requireNonEmptyString(fields.payee, "payee");
  const nonce = requireNonEmptyString(fields.nonce, "nonce");
  const expiresAt = requireInteger(fields.expiresAt, "expiresAt", { min: 0 });
  const issuedAt = requireInteger(fields.issuedAt ?? expiresAt, "issuedAt", { min: 0 });
  if (expiresAt < issuedAt) {
    throw new ExecutionTrustError("INVALID_WINDOW", "expiresAt must be >= issuedAt");
  }
  const body = {
    schema: RECORD_SCHEMA,
    kind: "AUTHORIZATION",
    intentId,
    amount,
    asset,
    payee,
    nonce,
    expiresAt,
    issuedAt,
    policyVersion: fields.policyVersion ?? "execution-trust-policy-v1",
  };
  const authorizationId = fields.authorizationId ?? shortId("auth", body);
  const record = {
    ...body,
    authorizationId,
    idempotencyKey: fields.idempotencyKey ?? `authorization:${intentId}:${nonce}`,
  };
  return signRecord(signer, record);
}

export function createExecutionRequest(signer, fields = {}) {
  const { authorization } = fields;
  if (!authorization || authorization.kind !== "AUTHORIZATION") {
    throw new ExecutionTrustError("AUTHORIZATION_REQUIRED", "a signed AUTHORIZATION record is required");
  }
  const issuedAt = requireInteger(fields.issuedAt ?? authorization.issuedAt, "issuedAt", { min: 0 });
  if (issuedAt > authorization.expiresAt) {
    throw new ExecutionTrustError(
      "AUTHORIZATION_EXPIRED",
      `authorization expired at ${authorization.expiresAt}; request issuedAt ${issuedAt}`
    );
  }
  if (issuedAt < authorization.issuedAt) {
    throw new ExecutionTrustError("REQUEST_PRECEDES_AUTHORIZATION", "request issuedAt precedes authorization");
  }
  const target = requireNonEmptyString(fields.target, "target");
  const calldataHash = requireNonEmptyString(fields.calldataHash, "calldataHash");
  const body = {
    schema: RECORD_SCHEMA,
    kind: "EXECUTION_REQUEST",
    intentId: authorization.intentId,
    authorizationId: authorization.authorizationId,
    authorizationDigest: recordDigest(authorization),
    amount: authorization.amount,
    asset: authorization.asset,
    payee: authorization.payee,
    target,
    calldataHash,
    issuedAt,
  };
  const requestId = fields.requestId ?? shortId("req", body);
  const record = {
    ...body,
    requestId,
    idempotencyKey: fields.idempotencyKey ?? `execution-request:${authorization.intentId}:${requestId}`,
  };
  return signRecord(signer, record);
}

export function createObservation(signer, fields = {}) {
  const { request } = fields;
  if (!request || request.kind !== "EXECUTION_REQUEST") {
    throw new ExecutionTrustError("REQUEST_REQUIRED", "a signed EXECUTION_REQUEST record is required");
  }
  const outcome = normalizeOutcome(fields.outcome);
  const source = requireNonEmptyString(fields.source, "source");
  const issuedAt = requireInteger(fields.issuedAt ?? fields.observedAt ?? request.issuedAt, "issuedAt", { min: 0 });
  const observedAt = requireInteger(fields.observedAt ?? issuedAt, "observedAt", { min: 0 });
  let receiptId = fields.receiptId ?? null;
  if (outcome === "SUCCESS" || outcome === "FAILURE") {
    receiptId = requireNonEmptyString(receiptId, "receiptId");
  } else if (receiptId !== null && typeof receiptId !== "string") {
    throw new ExecutionTrustError("FIELD_INVALID", "receiptId must be a string or null");
  }

  const body = {
    schema: RECORD_SCHEMA,
    kind: "EXECUTION_OBSERVATION",
    intentId: request.intentId,
    requestId: request.requestId,
    requestDigest: recordDigest(request),
    authorizationId: request.authorizationId,
    outcome,
    source,
    receiptId,
    observedAt,
    issuedAt,
    detail: fields.detail ?? null,
  };
  const observationId = fields.observationId ?? shortId("obs", body);
  const record = {
    ...body,
    observationId,
    idempotencyKey:
      fields.idempotencyKey ?? `observation:${request.intentId}:${source}:${receiptId ?? "unknown"}:${observedAt}`,
  };
  return signRecord(signer, record);
}

/** A first-class UNKNOWN state record (never an implicit success). */
export function createUnknownState(signer, fields = {}) {
  const { request } = fields;
  if (!request || request.kind !== "EXECUTION_REQUEST") {
    throw new ExecutionTrustError("REQUEST_REQUIRED", "a signed EXECUTION_REQUEST record is required");
  }
  const source = requireNonEmptyString(fields.source, "source");
  const issuedAt = requireInteger(fields.issuedAt ?? request.issuedAt, "issuedAt", { min: 0 });
  const observedAt = requireInteger(fields.observedAt ?? issuedAt, "observedAt", { min: 0 });
  const body = {
    schema: RECORD_SCHEMA,
    kind: "UNKNOWN_STATE",
    intentId: request.intentId,
    requestId: request.requestId,
    requestDigest: recordDigest(request),
    authorizationId: request.authorizationId,
    outcome: "UNKNOWN",
    source,
    observedAt,
    issuedAt,
    reason: fields.reason ?? "OUTCOME_NOT_OBSERVED",
  };
  const unknownId = fields.unknownId ?? shortId("unk", body);
  const record = {
    ...body,
    unknownId,
    idempotencyKey: fields.idempotencyKey ?? `unknown-state:${request.intentId}:${source}:${observedAt}`,
  };
  return signRecord(signer, record);
}

export function isUnknownRecord(record) {
  return Boolean(
    record &&
      (record.kind === "UNKNOWN_STATE" ||
        (record.kind === "EXECUTION_OBSERVATION" && record.outcome === "UNKNOWN"))
  );
}

export function validateRequestBinding(authorization, request) {
  const errors = [];
  if (!authorization || authorization.kind !== "AUTHORIZATION") {
    errors.push({ code: "AUTHORIZATION_INVALID", message: "not an AUTHORIZATION record" });
  }
  if (!request || request.kind !== "EXECUTION_REQUEST") {
    errors.push({ code: "REQUEST_INVALID", message: "not an EXECUTION_REQUEST record" });
  }
  if (errors.length > 0) return { ok: false, errors };

  if (request.authorizationDigest !== recordDigest(authorization)) {
    errors.push({ code: "AUTHORIZATION_DIGEST_MISMATCH", message: "request does not bind authorization digest" });
  }
  for (const [field, expected] of [
    ["intentId", authorization.intentId],
    ["amount", authorization.amount],
    ["asset", authorization.asset],
    ["payee", authorization.payee],
  ]) {
    if (request[field] !== expected) {
      errors.push({ code: "REQUEST_BINDING_MISMATCH", message: `request.${field} does not match authorization` });
    }
  }
  if (request.issuedAt > authorization.expiresAt) {
    errors.push({ code: "AUTHORIZATION_EXPIRED", message: "request was issued after authorization expiry" });
  }
  if (request.issuedAt < authorization.issuedAt) {
    errors.push({ code: "REQUEST_PRECEDES_AUTHORIZATION", message: "request predates authorization" });
  }
  return { ok: errors.length === 0, errors };
}

export function validateAuthorizationBinding(authorization, request, observation) {
  const requestResult = validateRequestBinding(authorization, request);
  const errors = [...requestResult.errors];
  if (!observation || (observation.kind !== "EXECUTION_OBSERVATION" && observation.kind !== "UNKNOWN_STATE")) {
    errors.push({ code: "OBSERVATION_INVALID", message: "not an observation/unknown record" });
    return { ok: false, errors };
  }
  if (!authorization || authorization.kind !== "AUTHORIZATION" || !request || request.kind !== "EXECUTION_REQUEST") {
    return { ok: false, errors };
  }

  if (observation.requestDigest !== recordDigest(request)) {
    errors.push({ code: "REQUEST_DIGEST_MISMATCH", message: "observation does not bind request digest" });
  }
  if (observation.intentId !== authorization.intentId) {
    errors.push({ code: "OBSERVATION_INTENT_MISMATCH", message: "observation.intentId mismatch" });
  }
  if (observation.requestId !== request.requestId) {
    errors.push({ code: "OBSERVATION_REQUEST_MISMATCH", message: "observation.requestId mismatch" });
  }
  if (observation.issuedAt < request.issuedAt) {
    errors.push({ code: "OBSERVATION_PRECEDES_REQUEST", message: "observation predates request" });
  }
  return { ok: errors.length === 0, errors };
}
