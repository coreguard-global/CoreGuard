import { isVerifiedEvidenceResult } from './v2-evidence.mjs';
/**
 * Schema v2 lifecycle contract (contract-definition layer).
 * Evidence basis: prod/schema.mjs CHECK constraints + G-041 prototype semantics captured in G-062/G-063 audit notes.
 * NOT a runtime integration. No dispatch/recovery/worker behavior.
 *
 * LIMITATIONS (explicit):
 * - No authoritative in-repo transition model existed before this module; this codifies a conservative contract.
 * - Schema cannot represent "unknown external outcome" as terminal operation state; UNKNOWN stays non-terminal at outbox.
 * - Schema cannot distinguish authorization denial vs execution failure vs expiry (all collapse to ABORTED_FINAL/ABORTED/REJECTED depending entity).
 * - No provider-evidence verification is performed here; callers must supply evidence classification.
 */

export const OPERATION_STATUSES = Object.freeze(['PENDING', 'COMMITTED', 'ABORTED_FINAL']);
export const ATTEMPT_STATUSES = Object.freeze(['PENDING', 'COMMITTED', 'ABORTED', 'REJECTED']);
export const OUTBOX_STATUSES = Object.freeze(['NOT_DISPATCHED', 'DISPATCH_PENDING', 'DISPATCHED_UNKNOWN', 'EXTERNAL_SUCCESS_CONFIRMED', 'EXTERNAL_FAILURE_CONFIRMED']);

export const OPERATION_TERMINAL = new Set(['COMMITTED', 'ABORTED_FINAL']);
export const ATTEMPT_TERMINAL = new Set(['COMMITTED', 'ABORTED', 'REJECTED']);
export const OUTBOX_TERMINAL = new Set(['EXTERNAL_SUCCESS_CONFIRMED', 'EXTERNAL_FAILURE_CONFIRMED']);

export const OPERATION_TRANSITIONS = Object.freeze({
  PENDING: Object.freeze(['COMMITTED', 'ABORTED_FINAL']),
  COMMITTED: Object.freeze([]),
  ABORTED_FINAL: Object.freeze([]),
});

export const ATTEMPT_TRANSITIONS = Object.freeze({
  PENDING: Object.freeze(['COMMITTED', 'ABORTED', 'REJECTED']),
  COMMITTED: Object.freeze([]),
  ABORTED: Object.freeze([]),
  REJECTED: Object.freeze([]),
});

export const OUTBOX_TRANSITIONS = Object.freeze({
  NOT_DISPATCHED: Object.freeze(['DISPATCH_PENDING']),
  DISPATCH_PENDING: Object.freeze(['DISPATCHED_UNKNOWN', 'EXTERNAL_SUCCESS_CONFIRMED', 'EXTERNAL_FAILURE_CONFIRMED']),
  DISPATCHED_UNKNOWN: Object.freeze(['EXTERNAL_SUCCESS_CONFIRMED', 'EXTERNAL_FAILURE_CONFIRMED']),
  EXTERNAL_SUCCESS_CONFIRMED: Object.freeze([]),
  EXTERNAL_FAILURE_CONFIRMED: Object.freeze([]),
});


function err(code, message, detail = {}) {
  const e = new Error(message);
  e.code = code;
  e.detail = detail;
  return e;
}

function assertKnown(status, allowed, kind) {
  if (!allowed.includes(status)) throw err('V2_UNKNOWN_STATUS', `unknown ${kind} status: ${String(status)}`, { kind, status, allowed });
}

export function canTransitionOperation(from, to) {
  assertKnown(from, OPERATION_STATUSES, 'operation');
  assertKnown(to, OPERATION_STATUSES, 'operation');
  return OPERATION_TRANSITIONS[from].includes(to);
}
export function canTransitionAttempt(from, to) {
  assertKnown(from, ATTEMPT_STATUSES, 'attempt');
  assertKnown(to, ATTEMPT_STATUSES, 'attempt');
  return ATTEMPT_TRANSITIONS[from].includes(to);
}
export function canTransitionOutbox(from, to) {
  assertKnown(from, OUTBOX_STATUSES, 'outbox');
  assertKnown(to, OUTBOX_STATUSES, 'outbox');
  return OUTBOX_TRANSITIONS[from].includes(to);
}

// Evidence safety: no independently verifiable evidence contract exists in this repo stage.
// Booleans/arbitrary objects MUST NOT authorize external confirmation transitions.
export function assertAuthoritativeEvidence(evidence, { kind, from, to } = {}) {
  // Fail-closed: only verifier-produced branded VERIFIED result accepted.
  if (!isVerifiedEvidenceResult(evidence)) {
    throw err('V2_EVIDENCE_UNVERIFIABLE', `evidence-dependent transition ${kind} ${from} -> ${to} requires authoritative evidence; cannot proceed without authoritative evidence contract (no independently verifiable evidence contract)`, { kind, from, to });
  }
  return true;
}

function requiresAuthoritativeEvidence(kind, to) {
  if (kind === 'operation') return to === 'COMMITTED';
  if (kind === 'attempt') return to === 'COMMITTED';
  if (kind === 'outbox') return to === 'EXTERNAL_SUCCESS_CONFIRMED' || to === 'EXTERNAL_FAILURE_CONFIRMED';
  return false;
}

export function assertOperationTransition(from, to, { authoritativeEvidence = null, reason = null } = {}) {
  if (!canTransitionOperation(from, to)) throw err('V2_INVALID_TRANSITION', `invalid operation transition ${from} -> ${to}`, { kind: 'operation', from, to, reason });
  if (requiresAuthoritativeEvidence('operation', to)) assertAuthoritativeEvidence(authoritativeEvidence, { kind: 'operation', from, to });
  return { ok: true, kind: 'operation', from, to };
}

export function assertAttemptTransition(from, to, { authoritativeEvidence = null, reason = null } = {}) {
  if (!canTransitionAttempt(from, to)) throw err('V2_INVALID_TRANSITION', `invalid attempt transition ${from} -> ${to}`, { kind: 'attempt', from, to, reason });
  if (requiresAuthoritativeEvidence('attempt', to)) assertAuthoritativeEvidence(authoritativeEvidence, { kind: 'attempt', from, to });
  return { ok: true, kind: 'attempt', from, to };
}

export function assertOutboxTransition(from, to, { authoritativeEvidence = null, reason = null } = {}) {
  if (!canTransitionOutbox(from, to)) throw err('V2_INVALID_TRANSITION', `invalid outbox transition ${from} -> ${to}`, { kind: 'outbox', from, to, reason });
  if (requiresAuthoritativeEvidence('outbox', to)) assertAuthoritativeEvidence(authoritativeEvidence, { kind: 'outbox', from, to });
  // Ambiguity safety: timeout/unknown may move DISPATCH_PENDING -> DISPATCHED_UNKNOWN but never to success/failure without evidence.
  if (to === 'DISPATCHED_UNKNOWN' && authoritativeEvidence && typeof authoritativeEvidence === 'object' && authoritativeEvidence.forceConfirmed === true) {
    throw err('V2_EVIDENCE_INVALID', 'cannot manufacture unknown->success/failure shortcut', { kind: 'outbox', from, to });
  }
  return { ok: true, kind: 'outbox', from, to };
}

// Cross-entity guards (pure). These do not read DB; callers pass records.
export function assertOutboxMatchesAttempt(outbox, attempt) {
  if (!outbox || !attempt) throw err('V2_MISSING_ENTITY', 'outbox and attempt required');
  const ok = outbox.tenantId === attempt.tenantId && outbox.opId === attempt.opId && outbox.attemptId === attempt.attemptId;
  if (!ok) throw err('V2_IDENTITY_MISMATCH', 'outbox identity mismatch with attempt', { outbox: pick(outbox), attempt: pick(attempt) });
  return true;
}
export function assertAttemptMatchesOperation(attempt, operation) {
  if (!attempt || !operation) throw err('V2_MISSING_ENTITY', 'attempt and operation required');
  const ok = attempt.tenantId === operation.tenantId && attempt.opId === operation.opId;
  if (!ok) throw err('V2_IDENTITY_MISMATCH', 'attempt identity mismatch with operation', { attempt: pick(attempt), operation: pickOp(operation) });
  return true;
}
export function assertEvidenceMatchesOutbox(evidence, outbox) {
  if (!evidence || !outbox) throw err('V2_MISSING_ENTITY', 'evidence and outbox required');
  const ok = evidence.tenantId === outbox.tenantId && evidence.opId === outbox.opId && evidence.outboxId === outbox.outboxId && evidence.attemptId === outbox.attemptId;
  if (!ok) throw err('V2_IDENTITY_MISMATCH', 'evidence identity mismatch with outbox', { evidence: pick(evidence), outbox: pick(outbox) });
  return true;
}
export function assertRecoveryMatchesOutbox(recovery, outbox) {
  if (!recovery || !outbox) throw err('V2_MISSING_ENTITY', 'recovery and outbox required');
  const ok = recovery.tenantId === outbox.tenantId && recovery.opId === outbox.opId && recovery.outboxId === outbox.outboxId && recovery.attemptId === outbox.attemptId;
  if (!ok) throw err('V2_IDENTITY_MISMATCH', 'recovery identity mismatch with outbox', { recovery: pick(recovery), outbox: pick(outbox) });
  return true;
}
export function assertNoSuccessWithoutAuthoritativeEvidence({ opTargetStatus, authoritativeEvidence }) {
  if (opTargetStatus === 'COMMITTED') {
    // fail-closed: no independently verifiable evidence contract exists in this stage
    assertAuthoritativeEvidence(authoritativeEvidence, { kind: 'operation', from: 'PENDING', to: opTargetStatus });
  }
  return true;
}
export function assertTimeoutDoesNotMeanFailure({ providerTimedOut, observedFailureEvidence }) {
  if (providerTimedOut && !observedFailureEvidence) {
    return { classification: 'UNKNOWN', safe: true };
  }
  if (providerTimedOut && observedFailureEvidence) {
    return { classification: 'FAILURE_EVIDENCED', safe: true };
  }
  return { classification: 'NOT_TIMEOUT', safe: true };
}

function pick(r) { return { tenantId: r.tenantId, opId: r.opId, attemptId: r.attemptId, outboxId: r.outboxId }; }
function pickOp(r) { return { tenantId: r.tenantId, opId: r.opId }; }
