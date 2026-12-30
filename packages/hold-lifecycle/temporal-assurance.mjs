/**
 * temporal-assurance.mjs — CG Temporal Evidence (CG-TEMPORAL/1) reference.
 *
 * Treats time as part of the authorization evidence instead of an ambient
 * argument. The governing rule is: UNKNOWN TIME -> NO RELEASE.
 *
 * A release record separates:
 *   1. signer-claimed time (issuedAt),
 *   2. locally observed receipt time,
 *   3. the exact authorization evaluation time used for the decision,
 *   4. an optional independent time witness (never equated to local time),
 *   5. persistence evidence (state version + decision record digest).
 *
 * Honest boundary: this is an offline/in-process reference. It validates the
 * shape, source separation and consistency of an external time witness; it
 * does not itself contact a timestamp authority or prove that a witness is
 * truthful. Trust roots (Ed25519 public keys) are supplied by the verifier
 * from outside the record.
 */

import { createHash, createPublicKey, verify as edVerify } from "node:crypto";

export const TEMPORAL_EVIDENCE_VERSION = "CG-TEMPORAL/1";
export const HOLD_RELEASE_RECORD_TYPE = "HOLD_RELEASE_DECISION";
export const TEMPORAL_EVIDENCE_DOMAIN = "CGEP/1:HOLD_RELEASE_DECISION";
export const APPROVAL_CLOCK_SKEW_MS = 60 * 1000;
export const DEFAULT_WITNESS_TOLERANCE_MS = 5 * 60 * 1000;

const STRICT_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const SHA256_RE = /^(?:sha256:)?[0-9a-f]{64}$/i;

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}

export function temporalSha256Hex(input) {
  return createHash("sha256").update(input).digest("hex");
}

export function temporalDigestObject(value) {
  return "sha256:" + temporalSha256Hex(canonicalJson(value));
}

export function isObj(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * Parse one instant value. Rejects null, undefined, NaN, Invalid Date, empty
 * strings, non-finite numbers and unparseable/non-ISO strings.
 */
export function parseInstantValue(value) {
  let ms;
  if (typeof value === "string") {
    if (!STRICT_ISO_RE.test(value)) return { ok: false, code: "CLOCK_INVALID" };
    ms = Date.parse(value);
  } else if (value instanceof Date) {
    ms = value.getTime();
  } else if (typeof value === "number") {
    ms = value;
  } else {
    return { ok: false, code: "CLOCK_INVALID" };
  }
  if (!Number.isFinite(ms)) return { ok: false, code: "CLOCK_INVALID" };
  const iso = new Date(ms).toISOString();
  if (iso === "Invalid Date" || Number.isNaN(Date.parse(iso))) return { ok: false, code: "CLOCK_INVALID" };
  return { ok: true, ms, iso };
}

/**
 * Capture one trusted clock reading, with source and accuracy metadata.
 * A clock function is called exactly once. Exceptions and invalid values fail
 * closed. Rollback and forward-jump guards compare against the previous
 * reading recorded by the lifecycle.
 */
export function captureTemporalReading({
  clock = null,
  explicitInstant = null,
  source = "INJECTED_CLOCK",
  accuracyMs = 0,
  previousMs = null,
  rejectRollback = true,
  maxForwardJumpMs = null,
} = {}) {
  let raw;
  if (explicitInstant !== null && explicitInstant !== undefined) {
    raw = explicitInstant;
  } else {
    if (typeof clock !== "function") return { ok: false, code: "CLOCK_UNAVAILABLE" };
    try {
      raw = clock();
    } catch {
      return { ok: false, code: "CLOCK_UNAVAILABLE" };
    }
  }
  const parsed = parseInstantValue(raw);
  if (!parsed.ok) return { ok: false, code: parsed.code };
  if (!Number.isInteger(accuracyMs) || accuracyMs < 0) return { ok: false, code: "CLOCK_POLICY_INVALID" };
  if (previousMs !== null && Number.isFinite(previousMs)) {
    if (rejectRollback && parsed.ms < previousMs) return { ok: false, code: "CLOCK_ROLLBACK", ms: parsed.ms, previousMs };
    if (Number.isFinite(maxForwardJumpMs) && maxForwardJumpMs >= 0 && parsed.ms - previousMs > maxForwardJumpMs) {
      return { ok: false, code: "CLOCK_FORWARD_JUMP", ms: parsed.ms, previousMs };
    }
  }
  return {
    ok: true,
    ms: parsed.ms,
    iso: parsed.iso,
    source: typeof source === "string" && source.length > 0 ? source : "INJECTED_CLOCK",
    accuracyMs,
  };
}

/**
 * Validate the independent time witness. A witness must carry its own source,
 * a valid observedAt, and a SHA-256-shaped proof digest. It is never replaced
 * by the local clock. A witness whose observedAt conflicts with the evaluation
 * clock beyond the configured tolerance fails closed.
 */
export function validateTimeWitness(witness, {
  evaluationMs,
  localSource = "INJECTED_CLOCK",
  toleranceMs = DEFAULT_WITNESS_TOLERANCE_MS,
  required = false,
} = {}) {
  if (witness === null || witness === undefined) {
    if (required) return { ok: false, code: "TIME_WITNESS_REQUIRED" };
    return { ok: true, code: "OK", witness: null };
  }
  if (!isObj(witness)) return { ok: false, code: "TIME_WITNESS_INVALID" };
  const { source, observedAt, proofDigest } = witness;
  if (typeof source !== "string" || source.length === 0) return { ok: false, code: "TIME_WITNESS_INVALID" };
  if (source.toLowerCase() === String(localSource).toLowerCase()) return { ok: false, code: "TIME_WITNESS_INVALID" };
  if (typeof proofDigest !== "string" || !SHA256_RE.test(proofDigest)) return { ok: false, code: "TIME_WITNESS_INVALID" };
  const parsed = parseInstantValue(observedAt);
  if (!parsed.ok) return { ok: false, code: "TIME_WITNESS_INVALID" };
  if (!Number.isFinite(toleranceMs) || toleranceMs < 0 || !Number.isFinite(evaluationMs)) {
    return { ok: false, code: "TIME_WITNESS_INVALID" };
  }
  if (Math.abs(parsed.ms - evaluationMs) > toleranceMs) {
    return { ok: false, code: "TIME_WITNESS_CONFLICT" };
  }
  return {
    ok: true,
    code: "OK",
    witness: {
      source,
      observedAt: parsed.iso,
      proofDigest,
      relationship: "INDEPENDENT_OF_LOCAL_CLOCK",
    },
  };
}

/**
 * Normalize and validate receipt time. When the caller does not supply a
 * receipt observation, the single evaluation reading is reused and labelled
 * as such. A supplied receipt after the evaluation instant is contradictory
 * and fails closed.
 */
export function captureReceiptReading({ receivedAt = null, evaluation }) {
  if (receivedAt === null || receivedAt === undefined) {
    return {
      ok: true,
      ms: evaluation.ms,
      iso: evaluation.iso,
      source: `${evaluation.source}:ENTRY`,
      accuracyMs: evaluation.accuracyMs,
      explicit: false,
    };
  }
  const parsed = parseInstantValue(receivedAt);
  if (!parsed.ok) return { ok: false, code: "RECEIPT_TIME_INVALID" };
  if (parsed.ms > evaluation.ms) return { ok: false, code: "CLOCK_CONTRADICTION" };
  return {
    ok: true,
    ms: parsed.ms,
    iso: parsed.iso,
    source: "CALLER_OBSERVED_RECEIPT",
    accuracyMs: 0,
    explicit: true,
  };
}

function holdApprovalDigestForRecord({ action, holdId, actorId, keyId, reason, issuedAt, expiresAt }) {
  const payload = {
    domain: "CGEP/1:HOLD_APPROVAL",
    version: "CG-HOLD/1",
    action,
    holdId,
    actorId,
    keyId,
    role: null,
    newKeyId: null,
    disposition: null,
    eventId: null,
    reason,
    issuedAt,
    expiresAt,
  };
  return temporalSha256Hex(JSON.stringify(payload));
}

export function finalizeDecisionRecord(recordWithoutDigest) {
  const recordDigest = temporalDigestObject(recordWithoutDigest);
  return { ...recordWithoutDigest, recordDigest };
}

export function verifyRecordDigest(record) {
  if (!isObj(record) || typeof record.recordDigest !== "string") return { ok: false, code: "DECISION_RECORD_INVALID" };
  const { recordDigest, ...body } = record;
  const expected = temporalDigestObject(body);
  if (expected !== recordDigest) return { ok: false, code: "DECISION_RECORD_TAMPERED" };
  return { ok: true, code: "OK" };
}

/**
 * External verification of a persisted release decision record. The verifier
 * supplies trusted public keys from outside the record. It checks the record
 * digest, the signer signature, the approval binding and every temporal
 * invariant (including explicit grace policy) without reading a local clock.
 */
export function verifyTemporalDecisionRecord({ record, trustedPublicKeys } = {}) {
  if (!isObj(record)) return { ok: false, code: "DECISION_RECORD_INVALID" };
  if (record.version !== TEMPORAL_EVIDENCE_VERSION || record.recordType !== HOLD_RELEASE_RECORD_TYPE) {
    return { ok: false, code: "DECISION_RECORD_INVALID" };
  }
  const digestCheck = verifyRecordDigest(record);
  if (!digestCheck.ok) return digestCheck;
  if (record.decision !== "ALLOW" || record.stateAfter !== "RELEASED" || record.action !== "RELEASE") {
    return { ok: false, code: "DECISION_RECORD_INVALID" };
  }
  if (!Number.isInteger(record.previousStateVersion) || !Number.isInteger(record.stateVersion) ||
      record.previousStateVersion < 0 || record.stateVersion !== record.previousStateVersion + 1) {
    return { ok: false, code: "DECISION_RECORD_INVALID" };
  }
  const signer = record.signer;
  const time = record.time;
  const policy = record.policy;
  if (!isObj(signer) || !isObj(time) || !isObj(policy)) return { ok: false, code: "DECISION_RECORD_INVALID" };
  if (typeof record.holdId !== "string" || !record.holdId || typeof record.reason !== "string") {
    return { ok: false, code: "DECISION_RECORD_INVALID" };
  }
  if (typeof signer.actorId !== "string" || typeof signer.keyId !== "string" || typeof signer.signature !== "string") {
    return { ok: false, code: "DECISION_RECORD_INVALID" };
  }
  const issued = parseInstantValue(signer.issuedAt);
  const approvalExpires = parseInstantValue(signer.expiresAt);
  const evalTime = parseInstantValue(time.authorizationEvaluationTime?.value);
  const receipt = parseInstantValue(time.locallyObservedReceiptAt?.value);
  const holdExpires = parseInstantValue(policy.holdExpiresAt);
  if (!issued.ok || !approvalExpires.ok || !evalTime.ok || !receipt.ok || !holdExpires.ok) {
    return { ok: false, code: "DECISION_RECORD_INVALID" };
  }
  if (approvalExpires.ms <= issued.ms) return { ok: false, code: "DECISION_RECORD_INVALID" };
  if (time.signerClaimedIssuedAt !== signer.issuedAt) return { ok: false, code: "DECISION_RECORD_INVALID" };
  if (receipt.ms > evalTime.ms) return { ok: false, code: "CLOCK_CONTRADICTION" };
  const skew = Number.isFinite(policy.clockSkewMs) && policy.clockSkewMs >= 0 ? policy.clockSkewMs : APPROVAL_CLOCK_SKEW_MS;
  if (issued.ms > evalTime.ms + skew) return { ok: false, code: "INVALID_APPROVAL" };
  if (approvalExpires.ms <= evalTime.ms) return { ok: false, code: "APPROVAL_EXPIRED" };

  const graceMs = Number.isInteger(policy.releaseGracePeriodMs) && policy.releaseGracePeriodMs >= 0 ? policy.releaseGracePeriodMs : 0;
  let graceApplied = false;
  const expiresMs = holdExpires.ms;
  if (evalTime.ms >= expiresMs) {
    if (graceMs === 0 || evalTime.ms >= expiresMs + graceMs) return { ok: false, code: "HOLD_EXPIRED" };
    if (issued.ms >= expiresMs) return { ok: false, code: "APPROVAL_ISSUED_AFTER_HOLD_EXPIRY" };
    graceApplied = true;
  }
  if (receipt.ms >= expiresMs) {
    if (graceMs === 0 || receipt.ms >= expiresMs + graceMs) return { ok: false, code: "APPROVAL_RECEIVED_AFTER_EXPIRY" };
    if (issued.ms >= expiresMs) return { ok: false, code: "APPROVAL_ISSUED_AFTER_HOLD_EXPIRY" };
    graceApplied = true;
  }

  const witnessCheck = validateTimeWitness(time.independentTimeWitness, {
    evaluationMs: evalTime.ms,
    localSource: time.authorizationEvaluationTime?.source,
    toleranceMs: policy.witnessToleranceMs,
    required: policy.requireTimeWitness === true,
  });
  if (!witnessCheck.ok) return { ok: false, code: witnessCheck.code };

  const approvalDigest = holdApprovalDigestForRecord({
    action: "RELEASE",
    holdId: record.holdId,
    actorId: signer.actorId,
    keyId: signer.keyId,
    reason: record.reason,
    issuedAt: signer.issuedAt,
    expiresAt: signer.expiresAt,
  });
  if (record.approvalDigest !== approvalDigest) return { ok: false, code: "APPROVAL_DIGEST_MISMATCH" };

  let publicKeySource = null;
  if (trustedPublicKeys && typeof trustedPublicKeys === "object") {
    publicKeySource = trustedPublicKeys[signer.keyId] ?? trustedPublicKeys[`${signer.actorId}:${signer.keyId}`] ?? null;
  }
  let keyInput = publicKeySource;
  if (publicKeySource && typeof publicKeySource === "object" && typeof publicKeySource.publicKeyPem === "string") {
    keyInput = publicKeySource.publicKeyPem;
  }
  if (!keyInput) return { ok: false, code: "UNTRUSTED_SIGNER_KEY" };
  let pub;
  try {
    pub = createPublicKey(keyInput);
  } catch {
    return { ok: false, code: "UNTRUSTED_SIGNER_KEY" };
  }
  if (pub.asymmetricKeyType !== "ed25519") return { ok: false, code: "UNTRUSTED_SIGNER_KEY" };
  if (!/^[0-9a-fA-F]{128}$/.test(signer.signature)) return { ok: false, code: "INVALID_APPROVAL_SIGNATURE" };
  let valid = false;
  try {
    valid = edVerify(null, Buffer.from(approvalDigest, "utf8"), pub, Buffer.from(signer.signature, "hex"));
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, code: "INVALID_APPROVAL_SIGNATURE" };
  return { ok: true, code: "OK", graceApplied, recordDigest: record.recordDigest };
}
