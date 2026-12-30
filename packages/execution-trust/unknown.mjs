/**
 * UNKNOWN Resolution Engine.
 *
 * UNKNOWN is an operational state, not an implicit success:
 *   - no evidence, insufficient evidence, or timeout => STILL_UNKNOWN
 *   - explicit agreement by a quorum of distinct sources => CONFIRMED_*
 *   - disagreement between sources => CONTRADICTED
 * A timeout or missing field can never become SUCCESS.
 */

import { ExecutionTrustError, digestObject, signRecord } from "./crypto.mjs";
import { isUnknownRecord, recordDigest } from "./records.mjs";

export const RESOLUTION_DECISIONS = Object.freeze([
  "STILL_UNKNOWN",
  "CONFIRMED_SUCCESS",
  "CONFIRMED_FAILURE",
  "CONTRADICTED",
]);

function normalizeCandidate(candidate) {
  if (!candidate || typeof candidate !== "object") {
    return { ok: false, code: "CANDIDATE_INVALID" };
  }
  const { source, outcome, receiptId } = candidate;
  if (typeof source !== "string" || source.length === 0) {
    return { ok: false, code: "CANDIDATE_SOURCE_MISSING" };
  }
  if (outcome !== "SUCCESS" && outcome !== "FAILURE") {
    // UNKNOWN/absent evidence never counts toward success or failure.
    return { ok: false, code: "CANDIDATE_NOT_DECISIVE", ignored: true };
  }
  if (typeof receiptId !== "string" || receiptId.length === 0) {
    return { ok: false, code: "CANDIDATE_RECEIPT_MISSING" };
  }
  return { ok: true, source, outcome, receiptId };
}

/**
 * Resolve an UNKNOWN record from explicit candidate observations.
 * Pure and deterministic; never mutates the input.
 *
 * CS-001: source labels alone are not independent attestations. A caller
 * that has provisioned observer identities supplies `trustedSources`; any
 * candidate outside that registry is ignored and cannot count toward quorum.
 * When `trustedSources` is omitted, the result stays usable but reports
 * `sourceIndependence: "UNVERIFIED_SOURCE_LABELS"` so the caller can refuse or
 * HOLD when independence is required.
 */
export function resolveUnknown({ unknownRecord, candidates = [], quorum = 2, trustedSources = null } = {}) {
  if (!isUnknownRecord(unknownRecord)) {
    throw new ExecutionTrustError("UNKNOWN_RECORD_REQUIRED", "resolveUnknown needs an UNKNOWN record");
  }
  if (!Number.isInteger(quorum) || quorum < 1) {
    throw new ExecutionTrustError("QUORUM_INVALID", "quorum must be a positive integer");
  }
  if (!Array.isArray(candidates)) {
    throw new ExecutionTrustError("CANDIDATES_INVALID", "candidates must be an array");
  }
  let trusted = null;
  if (trustedSources !== null && trustedSources !== undefined) {
    const list = trustedSources instanceof Set ? [...trustedSources] : trustedSources;
    if (!Array.isArray(list) || list.some((source) => typeof source !== "string" || source.length === 0)) {
      throw new ExecutionTrustError("TRUSTED_SOURCES_INVALID", "trustedSources must be an array of non-empty source names");
    }
    trusted = new Set(list);
  }

  const errors = [];
  const bySource = new Map();
  const receiptIds = new Set();
  let decisiveEvidence = 0;
  for (const raw of candidates) {
    const candidate = normalizeCandidate(raw);
    if (!candidate.ok) {
      if (!candidate.ignored) errors.push({ code: candidate.code });
      continue;
    }
    if (trusted && !trusted.has(candidate.source)) {
      errors.push({ code: "CANDIDATE_SOURCE_UNTRUSTED", source: candidate.source });
      continue;
    }
    decisiveEvidence += 1;
    receiptIds.add(candidate.receiptId);
    const prior = bySource.get(candidate.source);
    if (prior && prior.outcome !== candidate.outcome) {
      bySource.set(candidate.source, { outcome: "CONFLICT", receiptIds: [...prior.receiptIds, candidate.receiptId] });
    } else if (prior) {
      prior.receiptIds.push(candidate.receiptId);
    } else {
      bySource.set(candidate.source, { outcome: candidate.outcome, receiptIds: [candidate.receiptId] });
    }
  }

  const sources = bySource.size;
  const successSources = [];
  const failureSources = [];
  const conflictingSources = [];
  for (const [source, entry] of bySource.entries()) {
    if (entry.outcome === "CONFLICT") conflictingSources.push(source);
    else if (entry.outcome === "SUCCESS") successSources.push(source);
    else if (entry.outcome === "FAILURE") failureSources.push(source);
  }

  let state = "STILL_UNKNOWN";
  let reason = "INSUFFICIENT_EVIDENCE";
  if (conflictingSources.length > 0 || (successSources.length > 0 && failureSources.length > 0)) {
    state = "CONTRADICTED";
    reason = "CONFLICTING_EVIDENCE";
  } else if (successSources.length > 0) {
    if (successSources.length >= quorum) {
      state = "CONFIRMED_SUCCESS";
      reason = "QUORUM_AGREED_SUCCESS";
    }
  } else if (failureSources.length > 0) {
    if (failureSources.length >= quorum) {
      state = "CONFIRMED_FAILURE";
      reason = "QUORUM_AGREED_FAILURE";
    }
  }

  // CS-001: labels without a caller-provisioned registry are unverified. A
  // confirmed state may be reported for audit, but the decision stays HOLD
  // until the caller supplies the trusted observer registry.
  const sourceIndependence = trusted ? "CALLER_PROVISIONED_REGISTRY" : "UNVERIFIED_SOURCE_LABELS";
  const decision = sourceIndependence !== "CALLER_PROVISIONED_REGISTRY"
    ? "HOLD"
    : state === "CONFIRMED_SUCCESS" ? "ALLOW" : "HOLD";
  const decisionReason = sourceIndependence !== "CALLER_PROVISIONED_REGISTRY"
    ? "UNVERIFIED_SOURCE_LABELS"
    : state === "CONFIRMED_SUCCESS" ? reason : (state === "STILL_UNKNOWN" ? reason : `${state}_NO_RELEASE`);
  return {
    state,
    reason,
    decision,
    decisionReason,
    quorum,
    evidenceCount: decisiveEvidence,
    distinctSources: sources,
    successSources: successSources.length,
    failureSources: failureSources.length,
    conflictingSources: conflictingSources.length,
    errors,
    distinctReceipts: receiptIds.size,
    sourceIndependence,
    unknownDigest: recordDigest(unknownRecord),
    intentId: unknownRecord.intentId,
    requestId: unknownRecord.requestId,
    resolvedAtQuorum: state === "CONFIRMED_SUCCESS" || state === "CONFIRMED_FAILURE",
    neverDefaultedToSuccess: true,
  };
}

/**
 * Build a signed RESOLUTION record for a terminal decision. STILL_UNKNOWN
 * cannot be written as a terminal resolution; callers must collect more
 * evidence first.
 */
export function createResolution(signer, { unknownRecord, resolution, issuedAt } = {}) {
  if (!isUnknownRecord(unknownRecord)) {
    throw new ExecutionTrustError("UNKNOWN_RECORD_REQUIRED", "a signed UNKNOWN record is required");
  }
  if (!resolution || !RESOLUTION_DECISIONS.includes(resolution.state)) {
    throw new ExecutionTrustError("RESOLUTION_INVALID", "resolution.state is not a known decision");
  }
  if (resolution.state === "STILL_UNKNOWN") {
    throw new ExecutionTrustError("RESOLUTION_NOT_TERMINAL", "STILL_UNKNOWN cannot be recorded as a resolution");
  }
  if (resolution.unknownDigest !== recordDigest(unknownRecord)) {
    throw new ExecutionTrustError("RESOLUTION_DIGEST_MISMATCH", "resolution does not bind this unknown record");
  }
  if (!Number.isInteger(issuedAt) || issuedAt < 0) {
    throw new ExecutionTrustError("ISSUED_AT_INVALID", "issuedAt must be a non-negative integer");
  }
  const body = {
    schema: "coreguard.execution-trust.record/1",
    kind: "RESOLUTION",
    intentId: unknownRecord.intentId,
    requestId: unknownRecord.requestId,
    unknownDigest: resolution.unknownDigest,
    state: resolution.state,
    reason: resolution.reason,
    quorum: resolution.quorum,
    evidenceCount: resolution.evidenceCount,
    distinctSources: resolution.distinctSources,
    issuedAt,
  };
  const resolutionId = `res_${digestObject(body).slice("sha256:".length, "sha256:".length + 16)}`;
  return signRecord(signer, {
    ...body,
    resolutionId,
    idempotencyKey: `resolution:${unknownRecord.intentId}:${resolution.unknownDigest}:${resolution.state}`,
  });
}
