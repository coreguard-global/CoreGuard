import { DatabaseSync } from 'node:sqlite';

export const REPLAY_CONTRACT = 'CG-REPLAY/1';

function normId(v, field) {
  if (typeof v !== 'string') return { ok: false, reason: `${field} must be string` };
  if (v.length === 0) return { ok: false, reason: `${field} empty` };
  if (v.length > 256) return { ok: false, reason: `${field} too long` };
  if (v !== v.trim()) return { ok: false, reason: `${field} has leading/trailing whitespace` };
  if (/[\u0000-\u001f\u007f]/.test(v)) return { ok: false, reason: `${field} contains control chars` };
  return { ok: true, value: v };
}

export function normalizeReplayIdentity(input = {}) {
  const t = normId(input.tenant_id ?? input.tenantId, 'tenant_id');
  if (!t.ok) return { ok: false, code: 'INVALID_IDENTITY', reason: t.reason };
  const p = normId(input.provider_id ?? input.providerId, 'provider_id');
  if (!p.ok) return { ok: false, code: 'INVALID_IDENTITY', reason: p.reason };
  const e = normId(input.provider_event_id ?? input.providerEventId, 'provider_event_id');
  if (!e.ok) return { ok: false, code: 'INVALID_IDENTITY', reason: e.reason };
  return { ok: true, contract: REPLAY_CONTRACT, tenantId: t.value, providerId: p.value, providerEventId: e.value, key: `${t.value}\n${p.value}\n${e.value}` };
}

function classifySqliteError(e) {
  const msg = String(e && e.message || '');
  const code = String(e && e.code || '');
  if (code.includes('SQLITE_BUSY') || code.includes('SQLITE_LOCKED') || msg.includes('database is locked') || msg.includes('database is busy')) {
    return { code: 'BUSY_RETRYABLE' };
  }
  if (code.includes('SQLITE_CORRUPT') || code.includes('SQLITE_NOTADB') || msg.includes('malformed') || msg.includes('corrupt')) {
    return { code: 'INTEGRITY_FAILURE' };
  }
  return { code: 'STORAGE_FAILURE' };
}

export function openReplayRegistry(path = ':memory:') {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout=5000;');
  db.exec('PRAGMA journal_mode=WAL;');
  db.exec('PRAGMA foreign_keys=ON;');
  db.exec(`CREATE TABLE IF NOT EXISTS cg_replay_registry (
    tenant_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    provider_event_id TEXT NOT NULL,
    evidence_id TEXT,
    operation_id TEXT,
    attempt_id TEXT,
    outbox_id TEXT,
    payload_digest TEXT,
    first_seen_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, provider_id, provider_event_id)
  )`);
  const tx = (fn) => { db.exec('BEGIN IMMEDIATE'); try { const out = fn(); db.exec('COMMIT'); return out; } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; } };

  return {
    kind: 'sqlite-replay-registry',
    path,
    db,
    tx,
    close() { db.close(); },
    registerEvent(input = {}) {
      const id = normalizeReplayIdentity(input);
      if (!id.ok) return { ok: false, code: id.code, reason: id.reason };
      const payloadDigest = input.payload_digest ?? input.payloadDigest ?? null;
      try {
        return tx(() => {
          const existing = db.prepare('SELECT * FROM cg_replay_registry WHERE tenant_id=? AND provider_id=? AND provider_event_id=?').get(id.tenantId, id.providerId, id.providerEventId);
          if (existing) {
            const samePayload = (payloadDigest == null || existing.payload_digest == null) ? null : (existing.payload_digest === payloadDigest);
            return { ok: false, code: samePayload === false ? 'DUPLICATE_CONFLICT' : 'DUPLICATE', identity: { tenantId: id.tenantId, providerId: id.providerId, providerEventId: id.providerEventId }, existing: { ...existing }, samePayload };
          }
          db.prepare(`INSERT INTO cg_replay_registry(tenant_id,provider_id,provider_event_id,evidence_id,operation_id,attempt_id,outbox_id,payload_digest,first_seen_at)
            VALUES(?,?,?,?,?,?,?,?,?)`).run(id.tenantId, id.providerId, id.providerEventId, input.evidence_id ?? input.evidenceId ?? null, input.operation_id ?? input.operationId ?? null, input.attempt_id ?? input.attemptId ?? null, input.outbox_id ?? input.outboxId ?? null, payloadDigest, input.first_seen_at ?? input.firstSeenAt ?? new Date().toISOString());
          return { ok: true, code: 'REGISTERED', identity: { tenantId: id.tenantId, providerId: id.providerId, providerEventId: id.providerEventId } };
        });
      } catch (e) {
        const msg = String(e && e.message || '');
        const code = String(e && e.code || '');
        // Unique constraint race
        if (msg.includes('UNIQUE') || code.includes('SQLITE_CONSTRAINT')) {
          try {
            const existing = db.prepare('SELECT * FROM cg_replay_registry WHERE tenant_id=? AND provider_id=? AND provider_event_id=?').get(id.tenantId, id.providerId, id.providerEventId);
            const samePayload = (payloadDigest == null || !existing || existing.payload_digest == null) ? null : (existing.payload_digest === payloadDigest);
            return { ok: false, code: samePayload === false ? 'DUPLICATE_CONFLICT' : 'DUPLICATE', identity: { tenantId: id.tenantId, providerId: id.providerId, providerEventId: id.providerEventId }, existing: existing ? { ...existing } : null, samePayload, race: true };
          } catch (e2) {
            return { ok: false, code: classifySqliteError(e2).code, reason: String(e2 && e2.message || e2), identity: { tenantId: id.tenantId, providerId: id.providerId, providerEventId: id.providerEventId } };
          }
        }
        return { ok: false, code: classifySqliteError(e).code, reason: msg, identity: { tenantId: id.tenantId, providerId: id.providerId, providerEventId: id.providerEventId } };
      }
    },
    getEvent(tenantId, providerId, providerEventId) {
      const id = normalizeReplayIdentity({ tenant_id: tenantId, provider_id: providerId, provider_event_id: providerEventId });
      if (!id.ok) return null;
      return db.prepare('SELECT * FROM cg_replay_registry WHERE tenant_id=? AND provider_id=? AND provider_event_id=?').get(id.tenantId, id.providerId, id.providerEventId) || null;
    }
  };
}
