import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function sha256(buf) { return createHash("sha256").update(buf).digest("hex"); }
function isStr(v) { return typeof v === "string" && v.length > 0; }
function isInt(n) { return Number.isInteger(n) && Number.isFinite(n); }
function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}
function digestObject(obj) { return "sha256:" + sha256(Buffer.from(canonicalJson(obj), "utf8")); }

/* ===================== 2) Trusted Evidence Provenance (reference) ===================== */
export const PROVENANCE_VERSION = "CG-PAY-PROVENANCE/1";

/**
 * Verifies provenance envelope shape and (optionally) cryptographic authenticity using a caller-supplied verifier.
 * verifier: ({ evidence, now, trustRegistry, requireSignature }) => { ok, reason, ... }
 */
export function verifyEvidenceProvenance(envelope, { now, trustRegistry = null, requireSignature = false, verifySignatureFn = null } = {}) {
  if (!envelope || typeof envelope !== "object") return { ok: false, reason: "PROVENANCE_MISSING" };
  if (!isStr(envelope.source)) return { ok: false, reason: "PROVENANCE_SOURCE_MISSING" };
  if (!isStr(envelope.evidenceId)) return { ok: false, reason: "PROVENANCE_EVIDENCE_ID_MISSING" };
  if (!isInt(envelope.observedAt)) return { ok: false, reason: "PROVENANCE_OBSERVED_AT_INVALID" };
  if (envelope.attester !== undefined && !isStr(envelope.attester)) return { ok: false, reason: "PROVENANCE_ATTESTER_INVALID" };
  if (envelope.purpose !== undefined && !isStr(envelope.purpose)) return { ok: false, reason: "PROVENANCE_PURPOSE_INVALID" };

  // temporal sanity (basic; full check in temporal policy)
  if (isInt(now) && envelope.observedAt > now + 300) return { ok: false, reason: "PROVENANCE_OBSERVED_IN_FUTURE" };

  // authenticity / trust anchor (delegated to existing crypto verifier)
  let authenticity = { ok: true, reason: "NOT_REQUIRED" };
  if (requireSignature || envelope.signature || envelope.sig || trustRegistry) {
    if (typeof verifySignatureFn !== "function") return { ok: false, reason: "PROVENANCE_VERIFIER_MISSING" };
    authenticity = verifySignatureFn(envelope, { now, trustRegistry, requireSignature });
    if (!authenticity || authenticity.ok !== true) {
      return { ok: false, reason: "PROVENANCE_AUTHENTICITY_INVALID", authenticity };
    }
  }

  return {
    ok: true,
    reason: "OK",
    provenance: {
      version: PROVENANCE_VERSION,
      evidenceId: envelope.evidenceId,
      source: envelope.source,
      attester: envelope.attester || null,
      purpose: envelope.purpose || "evidence",
      observedAt: envelope.observedAt,
      keyId: envelope.keyId || envelope?.signature?.keyId || null,
      digest: digestObject({ evidenceId: envelope.evidenceId, source: envelope.source, observedAt: envelope.observedAt, outcome: envelope.outcome || null, intentId: envelope.intentId || null }),
      authenticity: authenticity.reason || "OK",
    },
  };
}

/* ===================== 3) Temporal Consistency (reference) ===================== */
export const TEMPORAL_POLICY_VERSION = "CG-PAY-TEMPORAL/1";

export function evaluateTemporalConsistency({
  now,
  evaluationTime,
  evidenceObservedAt = null,
  coverageValidUntil = null,
  authorizationValidUntil = null,
  maxClockSkewSeconds = 300,
  maxEvidenceAgeSeconds = null,
} = {}) {
  const errors = [];
  if (!isInt(evaluationTime)) errors.push("EVALUATION_TIME_INVALID");
  if (!isInt(now)) errors.push("NOW_INVALID");
  if (isInt(now) && isInt(evaluationTime) && Math.abs(evaluationTime - now) > maxClockSkewSeconds) {
    errors.push("CLOCK_SKEW_EXCEEDED");
  }
  if (evidenceObservedAt !== null && !isInt(evidenceObservedAt)) errors.push("OBSERVED_AT_INVALID");
  if (isInt(evaluationTime) && isInt(evidenceObservedAt) && evidenceObservedAt > evaluationTime + maxClockSkewSeconds) {
    errors.push("EVIDENCE_FROM_FUTURE");
  }
  if (isInt(evaluationTime) && isInt(evidenceObservedAt) && isInt(maxEvidenceAgeSeconds) && (evaluationTime - evidenceObservedAt) > maxEvidenceAgeSeconds) {
    errors.push("EVIDENCE_STALE");
  }
  if (coverageValidUntil !== null && !isInt(coverageValidUntil)) errors.push("COVERAGE_VALID_UNTIL_INVALID");
  if (isInt(evaluationTime) && isInt(coverageValidUntil) && evaluationTime >= coverageValidUntil) {
    errors.push("COVERAGE_EXPIRED");
  }
  if (authorizationValidUntil !== null && !isInt(authorizationValidUntil)) errors.push("AUTH_VALID_UNTIL_INVALID");
  if (isInt(evaluationTime) && isInt(authorizationValidUntil) && evaluationTime >= authorizationValidUntil) {
    errors.push("AUTHORIZATION_EXPIRED");
  }
  return {
    ok: errors.length === 0,
    reason: errors.length ? errors[0] : "OK",
    errors,
    policy: { version: TEMPORAL_POLICY_VERSION, maxClockSkewSeconds, maxEvidenceAgeSeconds: maxEvidenceAgeSeconds ?? null },
  };
}

/* ===================== 5) Payment Lifecycle State Machine (reference) ===================== */
export const LIFECYCLE_VERSION = "CG-PAY-LIFECYCLE/1";
export const PAYMENT_STATES = Object.freeze([
  "CREATED", "AUTHORIZED", "PENDING", "LANDED", "SETTLED", "FAILED", "REVERSED", "PARTIAL", "DISPUTED", "UNKNOWN"
]);
const TERMINAL = new Set(["SETTLED", "FAILED", "REVERSED"]);
const ALLOWED = new Map([
  ["CREATED", new Set(["AUTHORIZED", "PENDING", "FAILED", "UNKNOWN"])],
  ["AUTHORIZED", new Set(["PENDING", "LANDED", "FAILED", "UNKNOWN"])],
  ["PENDING", new Set(["LANDED", "SETTLED", "FAILED", "PARTIAL", "UNKNOWN", "DISPUTED", "REVERSED"])],
  ["LANDED", new Set(["SETTLED", "REVERSED", "DISPUTED", "PARTIAL", "UNKNOWN"])],
  ["SETTLED", new Set(["REVERSED", "DISPUTED"])],
  ["FAILED", new Set([])],
  ["REVERSED", new Set([])],
  ["PARTIAL", new Set(["SETTLED", "REVERSED", "DISPUTED", "FAILED", "UNKNOWN"])],
  ["DISPUTED", new Set(["SETTLED", "REVERSED", "UNKNOWN"])],
  ["UNKNOWN", new Set(["PENDING", "LANDED", "SETTLED", "FAILED", "REVERSED", "PARTIAL", "DISPUTED", "UNKNOWN"])],
]);

export function transitionPaymentState({ from, to, evidenceId = null, now = null } = {}) {
  if (!PAYMENT_STATES.includes(from)) return { ok: false, reason: "STATE_FROM_INVALID", from, to };
  if (!PAYMENT_STATES.includes(to)) return { ok: false, reason: "STATE_TO_INVALID", from, to };
  if (from === to) return { ok: true, reason: "NOOP", from, to, terminal: TERMINAL.has(to) };
  const allowed = ALLOWED.get(from);
  if (!allowed || !allowed.has(to)) return { ok: false, reason: "TRANSITION_NOT_ALLOWED", from, to, terminal: TERMINAL.has(from) };
  return { ok: true, reason: "OK", from, to, terminal: TERMINAL.has(to), evidenceId: evidenceId || null, at: isInt(now) ? now : null };
}

export function classifyOutcomeState({ outcome, disputed = false, reversed = false, partial = false } = {}) {
  if (reversed) return "REVERSED";
  if (disputed) return "DISPUTED";
  if (partial) return "PARTIAL";
  if (outcome === "LANDED") return "LANDED";
  if (outcome === "NOT_LANDED") return "FAILED";
  if (outcome === "CONFLICT") return "UNKNOWN"; // fail closed
  return "UNKNOWN";
}

/* ===================== 7) Operational Observability (reference) ===================== */
export const OBS_VERSION = "CG-PAY-OBS/1";

export function createDecisionLog({ filePath = null } = {}) {
  const counters = { total: 0, ALLOW: 0, HOLD: 0, DENY: 0, UNKNOWN: 0, CONFLICT: 0, STORE_ERROR: 0 };
  function record(entry) {
    const e = { ts: new Date().toISOString(), version: OBS_VERSION, ...entry };
    counters.total += 1;
    const d = e.decision || e.outcome || "UNKNOWN";
    if (counters[d] === undefined) counters[d] = 0;
    counters[d] += 1;
    if (e.reason === "IDEMPOTENCY_CONFLICT" || e.kind === "CONFLICT") counters.CONFLICT += 1;
    if (e.reason === "REPLAY_STORE_CORRUPT" || e.reason === "REPLAY_STORE_UNREADABLE" || e.reason === "REPLAY_LOCK_TIMEOUT") counters.STORE_ERROR += 1;
    if (filePath) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.appendFileSync(filePath, JSON.stringify(e) + "\n", "utf8");
    }
    return e;
  }
  function snapshot() { return { ...counters }; }
  return Object.freeze({ record, snapshot });
}

export const REASON_CATALOG = Object.freeze({
  ALLOW: ["ALLOW_RETRY_WITH_FRESH_AUTHORIZATION", "ALLOW_FIRST_SEEN"],
  DENY: ["DENY_SETTLED_CONFIRMED", "DENY_INTENT_DRIFT", "DENY_AMOUNT_DRIFT", "DENY_AUTHORIZATION_INVALID"],
  HOLD: [
    "HOLD_UNKNOWN_OUTCOME", "HOLD_NO_MONEY_SIDE_EVIDENCE", "HOLD_COVERAGE_EXPIRED", "HOLD_STALE_EVIDENCE",
    "HOLD_CONFLICT", "HOLD_IDEMPOTENCY_CONFLICT", "HOLD_STORE_ERROR", "HOLD_MANIFEST_PIN_MISMATCH",
    "HOLD_PROVENANCE_INVALID", "HOLD_TEMPORAL_INVALID", "HOLD_BINDING_MISMATCH"
  ],
});
