import {
  assertOperationTransition,
  assertAttemptTransition,
  assertOutboxTransition,
  assertAttemptMatchesOperation,
  assertOutboxMatchesAttempt,
  assertNoSuccessWithoutAuthoritativeEvidence,
} from './v2-lifecycle.mjs';
import { isVerifiedEvidenceResult } from './v2-evidence.mjs';

function err(code, message, detail = {}) {
  const e = new Error(message);
  e.code = code;
  e.detail = detail;
  return e;
}

function expectCurrent(entity, kind, id, expectedStatus) {
  if (!entity) throw err('V2_NOT_FOUND', `${kind} not found`, { kind, id });
  if (expectedStatus != null && entity.status !== expectedStatus) {
    throw err('V2_CONFLICT', `${kind} status conflict`, { kind, id, expectedStatus, actualStatus: entity.status });
  }
  return entity;
}

function requiresConfirmation(kind, toStatus) {
  if (kind === 'operation' || kind === 'attempt') return toStatus === 'COMMITTED';
  if (kind === 'outbox') return toStatus === 'EXTERNAL_SUCCESS_CONFIRMED' || toStatus === 'EXTERNAL_FAILURE_CONFIRMED';
  return false;
}
function assertVerifiedEvidenceForTransition(evidenceResult, { tenantId, operation, attempt, outbox, kind, toStatus }) {
  if (!isVerifiedEvidenceResult(evidenceResult) || evidenceResult.status !== 'VERIFIED') {
    throw err('V2_EVIDENCE_UNVERIFIABLE', `evidence-dependent transition ${kind} requires authoritative evidence; cannot proceed without authoritative evidence contract (no independently verifiable evidence contract)`, { kind, toStatus });
  }
  if (evidenceResult.tenantId !== tenantId) throw err('V2_IDENTITY_MISMATCH', 'verified evidence tenant mismatch', { kind });
  if (operation && evidenceResult.operationId !== operation.opId) throw err('V2_IDENTITY_MISMATCH', 'verified evidence operation mismatch', { kind });
  if (attempt && evidenceResult.attemptId !== attempt.attemptId) throw err('V2_IDENTITY_MISMATCH', 'verified evidence attempt mismatch', { kind });
  if (outbox && evidenceResult.outboxId !== outbox.outboxId) throw err('V2_IDENTITY_MISMATCH', 'verified evidence outbox mismatch', { kind });
  // outcome binding
  if (kind === 'outbox' && evidenceResult.outcome !== toStatus) throw err('V2_EVIDENCE_INVALID', 'verified evidence outcome does not match requested outbox transition', { expected: toStatus, actual: evidenceResult.outcome });
  if ((kind === 'operation' || kind === 'attempt') && toStatus === 'COMMITTED' && evidenceResult.outcome !== 'EXTERNAL_SUCCESS_CONFIRMED') {
    throw err('V2_EVIDENCE_INVALID', 'verified evidence outcome does not authorize COMMITTED', { kind, outcome: evidenceResult.outcome });
  }
  return true;
}

/**
 * Apply lifecycle transition using the caller's existing transaction/connection context.
 * Caller owns tx begin/commit/rollback. No nested tx.
 */
export function applyV2LifecycleTransitionWithinTx(storage, request = {}) {
  const { tenantId, operation = null, attempt = null, outbox = null, authoritativeEvidence = null, reason = null } = request;
  if (!tenantId) throw err('V2_INVALID_REQUEST', 'tenantId required');
  if (!operation && !attempt && !outbox) throw err('V2_INVALID_REQUEST', 'at least one transition required');

  const opRec = operation ? expectCurrent(storage.getCgOperation(tenantId, operation.opId), 'operation', operation.opId, operation.expectedStatus ?? null) : null;
  const atRec = attempt ? expectCurrent(storage.getCgOperationAttempt(tenantId, attempt.attemptId), 'attempt', attempt.attemptId, attempt.expectedStatus ?? null) : null;
  const obRec = outbox ? expectCurrent(storage.getCgOutbox(tenantId, outbox.outboxId), 'outbox', outbox.outboxId, outbox.expectedStatus ?? null) : null;

  // identity consistency checks
  if (operation && attempt) {
    if (attempt.opId !== operation.opId) throw err('V2_IDENTITY_MISMATCH', 'attempt.opId does not match operation.opId', { operationOpId: operation.opId, attemptOpId: attempt.opId });
    if (atRec) assertAttemptMatchesOperation(atRec, opRec);
  }
  if (attempt && outbox) {
    if (outbox.attemptId !== attempt.attemptId) throw err('V2_IDENTITY_MISMATCH', 'outbox.attemptId does not match attempt.attemptId', { outboxAttemptId: outbox.attemptId, attemptAttemptId: attempt.attemptId });
    if (outbox.opId !== attempt.opId) throw err('V2_IDENTITY_MISMATCH', 'outbox.opId does not match attempt.opId', { outboxOpId: outbox.opId, attemptOpId: attempt.opId });
    if (obRec && atRec) assertOutboxMatchesAttempt(obRec, atRec);
  }
  if (operation && outbox && !attempt) {
    if (outbox.opId !== operation.opId) throw err('V2_IDENTITY_MISMATCH', 'outbox.opId does not match operation.opId', { outboxOpId: outbox.opId, operationOpId: operation.opId });
    if (obRec && opRec && obRec.opId !== opRec.opId) throw err('V2_IDENTITY_MISMATCH', 'outbox record does not match operation', { outboxOpId: obRec.opId, opId: opRec.opId });
  }
  // if only one entity is provided, still ensure record belongs to same tenant (get* already scoped)

  // validate transitions before any writes
  if (obRec && outbox?.toStatus) {
    if (requiresConfirmation('outbox', outbox.toStatus)) assertVerifiedEvidenceForTransition(authoritativeEvidence, { tenantId, operation, attempt, outbox, kind: 'outbox', toStatus: outbox.toStatus });
    assertOutboxTransition(obRec.status, outbox.toStatus, { authoritativeEvidence: requiresConfirmation('outbox', outbox.toStatus) ? authoritativeEvidence : null, reason });
  }
  if (atRec && attempt?.toStatus) {
    if (requiresConfirmation('attempt', attempt.toStatus)) assertVerifiedEvidenceForTransition(authoritativeEvidence, { tenantId, operation, attempt, outbox, kind: 'attempt', toStatus: attempt.toStatus });
    assertAttemptTransition(atRec.status, attempt.toStatus, { authoritativeEvidence: requiresConfirmation('attempt', attempt.toStatus) ? authoritativeEvidence : null, reason });
  }
  if (opRec && operation?.toStatus) {
    if (requiresConfirmation('operation', operation.toStatus)) {
      assertVerifiedEvidenceForTransition(authoritativeEvidence, { tenantId, operation, attempt, outbox, kind: 'operation', toStatus: operation.toStatus });
      assertNoSuccessWithoutAuthoritativeEvidence({ opTargetStatus: operation.toStatus, authoritativeEvidence });
    } else {
      assertNoSuccessWithoutAuthoritativeEvidence({ opTargetStatus: operation.toStatus, authoritativeEvidence: null });
    }
    assertOperationTransition(opRec.status, operation.toStatus, { authoritativeEvidence: requiresConfirmation('operation', operation.toStatus) ? authoritativeEvidence : null, reason });
  }

  // apply updates atomically
  let updatedOutbox = obRec;
  let updatedAttempt = atRec;
  let updatedOperation = opRec;

  if (obRec && outbox?.toStatus) {
    updatedOutbox = storage.updateCgOutbox(tenantId, outbox.outboxId, { ...(outbox.patch || {}), status: outbox.toStatus });
  }
  if (atRec && attempt?.toStatus) {
    updatedAttempt = storage.updateCgOperationAttemptStatus(tenantId, attempt.attemptId, attempt.toStatus);
    if (attempt.patch && Object.keys(attempt.patch).length > 0) {
      // no generic attempt field update method exists; status-only is supported by adapter.
      throw err('V2_INVALID_REQUEST', 'attempt patch not supported by adapter (status-only)', { supported: ['status'] });
    }
  }
  if (opRec && operation?.toStatus) {
    updatedOperation = storage.updateCgOperation(tenantId, operation.opId, { ...(operation.patch || {}), status: operation.toStatus });
  }

  return { ok: true, operation: updatedOperation, attempt: updatedAttempt, outbox: updatedOutbox };
}

export function applyV2LifecycleTransition(storage, request = {}) {
  return storage.tx(() => applyV2LifecycleTransitionWithinTx(storage, request));
}
