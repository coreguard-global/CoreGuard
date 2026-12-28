import { isVerifiedEvidenceResult } from './v2-evidence.mjs';
import { normalizeReplayIdentity } from './v2-replay-prototype.mjs';
import { applyV2LifecycleTransitionWithinTx } from './v2-lifecycle-tx.mjs';
import { randomUUID } from 'node:crypto';

export const ATOMIC_ACCEPT_CONTRACT = 'CG-ATOMIC-ACCEPT/1';

function err(code, message, detail = null) {
  const e = new Error(message);
  e.code = code;
  if (detail) e.detail = detail;
  return e;
}

function classifySqliteError(e) {
  const msg = String(e && e.message || '');
  const code = String(e && e.code || '');
  if (code.includes('SQLITE_BUSY') || code.includes('SQLITE_LOCKED') || msg.includes('database is locked') || msg.includes('database is busy')) return 'BUSY_RETRYABLE';
  if (code.includes('SQLITE_CORRUPT') || code.includes('SQLITE_NOTADB') || msg.includes('malformed') || msg.includes('corrupt')) return 'INTEGRITY_FAILURE';
  return 'STORAGE_FAILURE';
}

function ensureReplayTableAvailable(db) {
  const row = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='cg_evidence_replay'").get();
  if (!row) {
    const e = new Error('cg_evidence_replay table missing (migration required)');
    e.code = 'STORAGE_FAILURE';
    throw e;
  }
  const log = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='cg_evidence_verification_log'").get();
  if (!log) {
    const e = new Error('cg_evidence_verification_log table missing (migration required)');
    e.code = 'STORAGE_FAILURE';
    throw e;
  }
}

function getRow(db, table, whereSql, params) {
  return db.prepare(`SELECT * FROM ${table} WHERE ${whereSql}`).get(...params) || null;
}

function requiresConfirmation(kind, toStatus) {
  if (kind === 'operation' || kind === 'attempt') return toStatus === 'COMMITTED';
  if (kind === 'outbox') return toStatus === 'EXTERNAL_SUCCESS_CONFIRMED' || toStatus === 'EXTERNAL_FAILURE_CONFIRMED';
  return false;
}

function makeResult(code, detail = {}) {
  return { ok: code === 'ACCEPTED_AND_CONFIRMED' || code === 'ALREADY_APPLIED', code, contract: ATOMIC_ACCEPT_CONTRACT, ...detail };
}

function targetMatches(row, kind, toStatus) {
  if (!row) return false;
  return row.lifecycle_target_kind === kind && row.lifecycle_target_status === toStatus;
}

function isNonEmptyString(v, max = 512) {
  return typeof v === 'string' && v.length > 0 && v.length <= max && v === v.trim();
}

function validateVerifiedEvidenceShape(verifiedEvidence) {
  // F-004: validate required fields before persistence; malformed/missing/null/invalid -> INVALID_EVIDENCE.
  const reqStrings = ['evidenceId','providerEventId','outcome','tenantId','operationId','attemptId','outboxId','providerId','keyId','observedAt','payloadDigest'];
  for (const k of reqStrings) {
    const v = verifiedEvidence[k];
    if (!isNonEmptyString(v, k === 'payloadDigest' ? 256 : 256)) return { ok: false, reason: `verified evidence missing/invalid ${k}` };
  }
  if (!isNonEmptyString(verifiedEvidence.algorithm ?? verifiedEvidence.signatureAlgorithm ?? 'ed25519', 64)) {
    // algorithm may be on envelope; allow missing only if we can infer ed25519? no - require explicit.
  }
  // outcome domain (DB also enforces, but F-004 requires classification before persistence)
  if (!['EXTERNAL_SUCCESS_CONFIRMED','EXTERNAL_FAILURE_CONFIRMED'].includes(verifiedEvidence.outcome)) {
    return { ok: false, reason: 'verified evidence outcome invalid' };
  }
  if (!/^[0-9a-f]{64}$/.test(String(verifiedEvidence.payloadDigest).replace(/^sha256:/,''))) {
    // accept sha256:<hex> or raw hex
    const d = String(verifiedEvidence.payloadDigest);
    if (!(d.startsWith('sha256:') && /^[0-9a-f]{64}$/.test(d.slice(7)))) return { ok: false, reason: 'verified evidence payloadDigest invalid' };
  }
  const obs = Date.parse(verifiedEvidence.observedAt);
  if (!Number.isFinite(obs)) return { ok: false, reason: 'verified evidence observedAt invalid' };
  const alg = verifiedEvidence.algorithm ?? 'ed25519';
  if (!['ed25519'].includes(String(alg))) return { ok: false, reason: 'verified evidence algorithm invalid' };
  return { ok: true, algorithm: String(alg) };
}

function auditEventForResult(code) {
  if (code === 'ACCEPTED_AND_CONFIRMED') return 'ACCEPTED';
  if (code === 'ALREADY_APPLIED') return 'DUPLICATE';
  if (code === 'DUPLICATE_CONFLICT') return 'DUPLICATE_CONFLICT';
  if (code === 'DUPLICATE_REJECTED') return 'DUPLICATE';
  if (code === 'INVALID_EVIDENCE') return 'REJECTED_INVALID_EVIDENCE';
  if (code === 'IDENTITY_MISMATCH') return 'REJECTED_IDENTITY_MISMATCH';
  if (code === 'BUSY_RETRYABLE' || code === 'STORAGE_FAILURE' || code === 'INTEGRITY_FAILURE') return 'REJECTED_STORAGE_ERROR';
  if (code === 'INVALID_TRANSITION') return 'REJECTED_LIFECYCLE';
  return 'REJECTED_LIFECYCLE';
}

function verificationStatusForResult(code, verifiedEvidence) {
  if (code === 'ACCEPTED_AND_CONFIRMED') return 'VERIFIED';
  if (code === 'ALREADY_APPLIED') return 'REPLAYED_EVIDENCE';
  if (code === 'DUPLICATE_CONFLICT' || code === 'DUPLICATE_REJECTED') return code;
  if (code === 'IDENTITY_MISMATCH') return 'IDENTITY_MISMATCH';
  if (code === 'BUSY_RETRYABLE') return 'BUSY_RETRYABLE';
  if (code === 'STORAGE_FAILURE') return 'STORAGE_FAILURE';
  if (code === 'INTEGRITY_FAILURE') return 'INTEGRITY_FAILURE';
  if (code === 'INVALID_TRANSITION') return 'INVALID_TRANSITION';
  if (verifiedEvidence && isVerifiedEvidenceResult(verifiedEvidence) && verifiedEvidence.status === 'VERIFIED') return 'VERIFIED';
  // for invalid evidence result, prefer the verifier's own status when present
  if (verifiedEvidence != null && typeof verifiedEvidence === 'object' && typeof verifiedEvidence.status === 'string') {
    const s = verifiedEvidence.status;
    const allowed = new Set(['VERIFIED','INVALID_SIGNATURE','DIGEST_MISMATCH','IDENTITY_MISMATCH','UNTRUSTED_KEY','REVOKED_KEY','REPLAYED_EVIDENCE','STALE_EVIDENCE','INVALID_OUTCOME','MISSING_REQUIRED_FIELD','UNSUPPORTED_CONTRACT','UNKNOWN','DUPLICATE_CONFLICT','DUPLICATE_REJECTED','INVALID_IDENTITY','INVALID_TRANSITION','BUSY_RETRYABLE','STORAGE_FAILURE','INTEGRITY_FAILURE']);
    if (allowed.has(s)) return s;
  }
  return 'MISSING_REQUIRED_FIELD';
}

function safeNow(nowIso) {
  if (typeof nowIso === 'string' && nowIso.length > 0) {
    const t = Date.parse(nowIso);
    if (Number.isFinite(t)) return nowIso;
  }
  return new Date().toISOString();
}

function buildAuditRecord({ tenantId, request, verifiedEvidence, result, nowIso }) {
  const ve = (verifiedEvidence && typeof verifiedEvidence === 'object') ? verifiedEvidence : {};
  const req = request || {};
  const op = req.operation || {};
  const at = req.attempt || {};
  const ob = req.outbox || {};
  const code = result.code;
  const providerId = ve.providerId ?? req.providerId ?? null;
  const providerEventId = ve.providerEventId ?? req.providerEventId ?? null;
  const outcome = (typeof ve.outcome === 'string' && ['EXTERNAL_SUCCESS_CONFIRMED','EXTERNAL_FAILURE_CONFIRMED'].includes(ve.outcome)) ? ve.outcome : null;
  return {
    tenantId: String(tenantId ?? ve.tenantId ?? req.tenantId ?? 'unknown'),
    logId: `evlog_${randomUUID()}`,
    eventType: auditEventForResult(code),
    providerId,
    providerEventId,
    evidenceId: ve.evidenceId ?? null,
    operationId: ve.operationId ?? op.opId ?? null,
    attemptId: ve.attemptId ?? at.attemptId ?? null,
    outboxId: ve.outboxId ?? ob.outboxId ?? null,
    payloadDigest: ve.payloadDigest ?? null,
    outcome,
    verificationStatus: verificationStatusForResult(code, ve),
    resultCode: code,
    reason: result.reason ?? null,
    keyId: ve.keyId ?? null,
    createdAt: safeNow(nowIso),
    metadata: {
      source: 'v2-atomic-acceptance',
      contract: ATOMIC_ACCEPT_CONTRACT,
      detail: result.detail ?? null,
      identity: result.identity ?? null,
    },
  };
}

function insertAuditRowTx(db, rec) {
  // no nested tx; caller controls tx. Never throw "recursive audit" behavior - caller decides.
  db.prepare(`INSERT INTO cg_evidence_verification_log(tenant_id,log_id,event_type,provider_id,provider_event_id,evidence_id,operation_id,attempt_id,outbox_id,payload_digest,outcome,verification_status,result_code,reason,key_id,created_at,metadata)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      rec.tenantId, String(rec.logId), String(rec.eventType), rec.providerId ?? null, rec.providerEventId ?? null, rec.evidenceId ?? null, rec.operationId ?? null, rec.attemptId ?? null, rec.outboxId ?? null, rec.payloadDigest ?? null, rec.outcome ?? null,
      String(rec.verificationStatus), String(rec.resultCode), rec.reason ?? null, rec.keyId ?? null, String(rec.createdAt), JSON.stringify(rec.metadata ?? {})
  );
}

function persistAuditSeparately(db, rec) {
  // F-001: for rejected/conflicting result persist audit record transactionally without lifecycle side effects whenever DB is writable.
  // If this fails, do not recurse.
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      insertAuditRowTx(db, rec);
      db.exec('COMMIT');
      return { ok: true };
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch {}
      return { ok: false, error: e };
    }
  } catch (e) {
    return { ok: false, error: e };
  }
}

function finalizeResult(db, request, verifiedEvidence, result, { nowIso, separateAudit = false, txHasAudit = false } = {}) {
  let auditPersisted = !!txHasAudit;
  let auditError = null;
  if (!txHasAudit) {
    // only attempt separate audit when DB appears writable / we have a db handle.
    if (db) {
      const rec = buildAuditRecord({ tenantId: request?.tenantId, request, verifiedEvidence, result, nowIso });
      if (separateAudit) {
        const ar = persistAuditSeparately(db, rec);
        auditPersisted = ar.ok;
        auditError = ar.ok ? null : String(ar.error && (ar.error.code || ar.error.message) || ar.error);
      }
    }
  }
  return { ...result, audit: { persisted: auditPersisted, error: auditError } };
}

export function acceptVerifiedEvidenceAndConfirmLifecycle(storage, request = {}, hooks = {}) {
  const { verifiedEvidence = null, tenantId, operation = null, attempt = null, outbox = null, reason = null, nowIso = null } = request;
  if (!storage || !storage.db) throw err('STORAGE_FAILURE', 'storage with db required');
  const db = storage.db;

  // F-004: basic request/shape validation before any persistence attempt.
  if (!isNonEmptyString(tenantId, 256)) {
    return finalizeResult(db, request, verifiedEvidence, makeResult('INVALID_EVIDENCE', { reason: 'tenantId required' }), { nowIso, separateAudit: true });
  }
  if (!isVerifiedEvidenceResult(verifiedEvidence) || verifiedEvidence.status !== 'VERIFIED') {
    return finalizeResult(db, request, verifiedEvidence, makeResult('INVALID_EVIDENCE', { reason: 'missing or unbranded/unverified evidence result' }), { nowIso, separateAudit: true });
  }
  const shape = validateVerifiedEvidenceShape(verifiedEvidence);
  if (!shape.ok) {
    return finalizeResult(db, request, verifiedEvidence, makeResult('INVALID_EVIDENCE', { reason: shape.reason }), { nowIso, separateAudit: true });
  }
  if (verifiedEvidence.tenantId !== tenantId) return finalizeResult(db, request, verifiedEvidence, makeResult('IDENTITY_MISMATCH', { reason: 'tenant mismatch' }), { nowIso, separateAudit: true });
  if (operation && verifiedEvidence.operationId !== operation.opId) return finalizeResult(db, request, verifiedEvidence, makeResult('IDENTITY_MISMATCH', { reason: 'operation mismatch' }), { nowIso, separateAudit: true });
  if (attempt && verifiedEvidence.attemptId !== attempt.attemptId) return finalizeResult(db, request, verifiedEvidence, makeResult('IDENTITY_MISMATCH', { reason: 'attempt mismatch' }), { nowIso, separateAudit: true });
  if (outbox && verifiedEvidence.outboxId !== outbox.outboxId) return finalizeResult(db, request, verifiedEvidence, makeResult('IDENTITY_MISMATCH', { reason: 'outbox mismatch' }), { nowIso, separateAudit: true });
  if (!operation && !attempt && !outbox) return finalizeResult(db, request, verifiedEvidence, makeResult('INVALID_TRANSITION', { reason: 'no lifecycle target specified' }), { nowIso, separateAudit: true });

  let kind = null; let toStatus = null; let targetId = null;
  if (outbox?.toStatus) { kind = 'outbox'; toStatus = outbox.toStatus; targetId = outbox.outboxId; }
  else if (attempt?.toStatus) { kind = 'attempt'; toStatus = attempt.toStatus; targetId = attempt.attemptId; }
  else if (operation?.toStatus) { kind = 'operation'; toStatus = operation.toStatus; targetId = operation.opId; }
  if (!kind) return finalizeResult(db, request, verifiedEvidence, makeResult('INVALID_TRANSITION', { reason: 'no toStatus specified' }), { nowIso, separateAudit: true });
  if (!requiresConfirmation(kind, toStatus)) return finalizeResult(db, request, verifiedEvidence, makeResult('INVALID_TRANSITION', { reason: 'target transition is not an evidence-dependent confirmation' }), { nowIso, separateAudit: true });
  if (kind === 'outbox' && verifiedEvidence.outcome !== toStatus) return finalizeResult(db, request, verifiedEvidence, makeResult('INVALID_EVIDENCE', { reason: 'verified outcome does not match requested outbox transition', expected: toStatus, actual: verifiedEvidence.outcome }), { nowIso, separateAudit: true });
  if ((kind === 'operation' || kind === 'attempt') && toStatus === 'COMMITTED' && verifiedEvidence.outcome !== 'EXTERNAL_SUCCESS_CONFIRMED') return finalizeResult(db, request, verifiedEvidence, makeResult('INVALID_EVIDENCE', { reason: 'verified outcome does not authorize COMMITTED' }), { nowIso, separateAudit: true });

  const identity = normalizeReplayIdentity({ tenant_id: verifiedEvidence.tenantId, provider_id: verifiedEvidence.providerId, provider_event_id: verifiedEvidence.providerEventId });
  if (!identity.ok) return finalizeResult(db, request, verifiedEvidence, makeResult('INVALID_EVIDENCE', { reason: `invalid replay identity: ${identity.reason}` }), { nowIso, separateAudit: true });
  const payloadDigest = verifiedEvidence.payloadDigest;
  const alg = shape.algorithm;

  try { ensureReplayTableAvailable(db); } catch (e) {
    const cls = classifySqliteError(e);
    const res = makeResult(cls, { reason: String(e && e.message || e) });
    return finalizeResult(db, request, verifiedEvidence, res, { nowIso, separateAudit: true });
  }

  if (hooks.beforeBegin) hooks.beforeBegin({ db });

  let txOpen = false;
  const rollback = () => { if (txOpen) { try { db.exec('ROLLBACK'); } catch {} txOpen = false; } };
  try {
    db.exec('BEGIN IMMEDIATE');
    txOpen = true;

    const existing = getRow(db, 'cg_evidence_replay', 'tenant_id=? AND provider_id=? AND provider_event_id=?', [identity.tenantId, identity.providerId, identity.providerEventId]);
    if (existing) {
      const samePayload = (payloadDigest == null || existing.payload_digest == null) ? null : (existing.payload_digest === payloadDigest);
      if (samePayload === false) {
        const res = makeResult('DUPLICATE_CONFLICT', { reason: 'replay identity exists with different payload digest', identity: { tenantId: identity.tenantId, providerId: identity.providerId, providerEventId: identity.providerEventId } });
        const rec = buildAuditRecord({ tenantId, request, verifiedEvidence, result: res, nowIso });
        try { insertAuditRowTx(db, rec); db.exec('COMMIT'); txOpen = false; return { ...res, audit: { persisted: true, error: null } }; }
        catch (auditErr) { rollback(); const cls = classifySqliteError(auditErr); return makeResult(cls, { reason: `audit persist failed after duplicate conflict: ${String(auditErr && auditErr.message || auditErr)}`, audit: { persisted: false, error: String(auditErr && (auditErr.code || auditErr.message) || auditErr) } }); }
      }
      const opNow = operation ? storage.getCgOperation(tenantId, operation.opId) : null;
      const atNow = attempt ? storage.getCgOperationAttempt(tenantId, attempt.attemptId) : null;
      const obNow = outbox ? storage.getCgOutbox(tenantId, outbox.outboxId) : null;
      const matched = (kind === 'outbox' && obNow && obNow.status === toStatus && obNow.opId === (operation?.opId || verifiedEvidence.operationId) && obNow.attemptId === (attempt?.attemptId || verifiedEvidence.attemptId) && targetMatches(existing, 'outbox', toStatus))
        || (kind === 'attempt' && atNow && atNow.status === toStatus && targetMatches(existing, 'attempt', toStatus))
        || (kind === 'operation' && opNow && opNow.status === toStatus && targetMatches(existing, 'operation', toStatus));
      if (matched) {
        const res = makeResult('ALREADY_APPLIED', { reason: 'same replay identity+digest already registered and matching lifecycle confirmation is durable', identity: { tenantId: identity.tenantId, providerId: identity.providerId, providerEventId: identity.providerEventId } });
        const rec = buildAuditRecord({ tenantId, request, verifiedEvidence, result: res, nowIso });
        try { insertAuditRowTx(db, rec); db.exec('COMMIT'); txOpen = false; return { ...res, audit: { persisted: true, error: null } }; }
        catch (auditErr) { rollback(); const cls = classifySqliteError(auditErr); return makeResult(cls, { reason: `audit persist failed after duplicate: ${String(auditErr && auditErr.message || auditErr)}`, audit: { persisted: false, error: String(auditErr && (auditErr.code || auditErr.message) || auditErr) } }); }
      }
      {
        const res = makeResult('DUPLICATE_REJECTED', { reason: 'replay identity exists but matching committed lifecycle confirmation not proven; fail closed', identity: { tenantId: identity.tenantId, providerId: identity.providerId, providerEventId: identity.providerEventId } });
        const rec = buildAuditRecord({ tenantId, request, verifiedEvidence, result: res, nowIso });
        try { insertAuditRowTx(db, rec); db.exec('COMMIT'); txOpen = false; return { ...res, audit: { persisted: true, error: null } }; }
        catch (auditErr) { rollback(); const cls = classifySqliteError(auditErr); return makeResult(cls, { reason: `audit persist failed after duplicate rejection: ${String(auditErr && auditErr.message || auditErr)}`, audit: { persisted: false, error: String(auditErr && (auditErr.code || auditErr.message) || auditErr) } }); }
      }
    }

    // Insert replay row (same tx) - migration-managed schema
    db.prepare(`INSERT INTO cg_evidence_replay(tenant_id,provider_id,provider_event_id,evidence_id,operation_id,attempt_id,outbox_id,payload_digest,outcome,lifecycle_target_kind,lifecycle_target_id,lifecycle_target_status,verification_status,verification_key_id,verification_algorithm,observed_at,accepted_at,metadata)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      identity.tenantId, identity.providerId, identity.providerEventId,
      verifiedEvidence.evidenceId,
      verifiedEvidence.operationId, verifiedEvidence.attemptId, verifiedEvidence.outboxId,
      payloadDigest, verifiedEvidence.outcome, kind, targetId, toStatus,
      'VERIFIED', verifiedEvidence.keyId, alg, verifiedEvidence.observedAt,
      safeNow(nowIso), JSON.stringify({ source: 'v2-atomic-acceptance', reason: reason ?? null })
    );

    if (hooks.afterReplayInsertBeforeLifecycle) hooks.afterReplayInsertBeforeLifecycle({ db, identity });

    // Apply lifecycle via shared within-tx logic (no nested tx, no duplicated SQL)
    const lifecycle = applyV2LifecycleTransitionWithinTx(storage, { tenantId, operation, attempt, outbox, authoritativeEvidence: verifiedEvidence, reason });

    if (hooks.afterLifecycleUpdateBeforeCommit) hooks.afterLifecycleUpdateBeforeCommit({ db, identity, lifecycle });
    if (hooks.beforeCommit) hooks.beforeCommit({ db, identity, lifecycle });

    // F-001: accepted evidence audit record must commit atomically with replay+lifecycle.
    const acceptedRes = makeResult('ACCEPTED_AND_CONFIRMED', { identity: { tenantId: identity.tenantId, providerId: identity.providerId, providerEventId: identity.providerEventId }, lifecycle });
    const rec = buildAuditRecord({ tenantId, request, verifiedEvidence, result: acceptedRes, nowIso });
    insertAuditRowTx(db, rec);

    db.exec('COMMIT');
    txOpen = false;

    if (hooks.afterCommitBeforeReturn) hooks.afterCommitBeforeReturn({ db, identity, lifecycle });

    return { ...acceptedRes, audit: { persisted: true, error: null } };
  } catch (e) {
    rollback();
    const msg = String(e && e.message || e);
    let result;
    if (e && (e.code === 'V2_INVALID_TRANSITION' || e.code === 'V2_EVIDENCE_UNVERIFIABLE' || e.code === 'V2_EVIDENCE_INVALID')) {
      result = makeResult(e.code === 'V2_INVALID_TRANSITION' ? 'INVALID_TRANSITION' : 'INVALID_EVIDENCE', { reason: msg, detail: e.detail || null, codeOrig: e.code });
    } else if (e && (e.code === 'V2_IDENTITY_MISMATCH' || e.code === 'V2_NOT_FOUND' || e.code === 'V2_CONFLICT' || e.code === 'V2_INVALID_REQUEST')) {
      const map = { V2_IDENTITY_MISMATCH: 'IDENTITY_MISMATCH', V2_NOT_FOUND: 'INVALID_TRANSITION', V2_CONFLICT: 'INVALID_TRANSITION', V2_INVALID_REQUEST: 'INVALID_TRANSITION' };
      result = makeResult(map[e.code] || 'INVALID_TRANSITION', { reason: msg, detail: e.detail || null, codeOrig: e.code });
    } else {
      const cls = classifySqliteError(e);
      result = makeResult(cls, { reason: msg, sqliteCode: e && e.code });
    }

    // F-001: rejected/conflicting result persists audit record transactionally without lifecycle side effects whenever DB is writable.
    // If SQLite unavailable / audit write fails, return clear storage failure info; do not recurse.
    // Refine explicit-abort conflict classification (best-effort, read-only).
    if (result.code === 'INVALID_TRANSITION') {
      try {
        const opNow = operation ? storage.getCgOperation(tenantId, operation.opId) : null;
        const atNow = attempt ? storage.getCgOperationAttempt(tenantId, attempt.attemptId) : null;
        const obNow = outbox ? storage.getCgOutbox(tenantId, outbox.outboxId) : null;
        const aborted = (opNow && opNow.status === 'ABORTED_FINAL') || (atNow && (atNow.status === 'ABORTED' || atNow.status === 'REJECTED')) || (obNow && obNow.status === 'EXTERNAL_FAILURE_CONFIRMED');
        if (aborted) result = { ...result, reason: result.reason, abortConflict: true };
      } catch {}
    }
    const auditRec = buildAuditRecord({ tenantId, request, verifiedEvidence, result, nowIso });
    if (result.abortConflict && auditRec.eventType === 'REJECTED_LIFECYCLE') auditRec.eventType = 'REJECTED_EXPLICIT_ABORT_CONFLICT';
    const ar = persistAuditSeparately(db, auditRec);
    if (ar.ok) return { ...result, audit: { persisted: true, error: null } };
    // audit persistence failed - do not claim durable audit success
    const auditErrMsg = String(ar.error && (ar.error.message || ar.error.code) || ar.error);
    const cls = classifySqliteError(ar.error || e);
    return { ...result, audit: { persisted: false, error: auditErrMsg }, auditFailure: { code: cls, reason: auditErrMsg } };
  }
}
