import { randomUUID } from "node:crypto";

export const DEFAULT_RETENTION_DAYS = 30;
export const MAX_RETENTION_DAYS = 365;

export function normalizeRetentionDays(days) {
  const n = Number(days ?? DEFAULT_RETENTION_DAYS);
  if (!Number.isInteger(n) || n < 1 || n > MAX_RETENTION_DAYS) {
    throw new Error(`retentionDays must be integer 1..${MAX_RETENTION_DAYS}`);
  }
  return n;
}

export function createRetentionStore({ storage, tenantId = "default", sentinels = [] } = {}) {
  if (!storage) throw new Error("storage is required");
  return {
    putRecord({ kind, subjectId, actor = "system", retentionDays, payload = {}, requestId = null, source = "api" }) {
      const now = new Date().toISOString();
      const days = normalizeRetentionDays(retentionDays);
      const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
      const record = {
        id: randomUUID(),
        kind: String(kind),
        subjectId: subjectId ? String(subjectId) : null,
        actor: String(actor),
        createdAt: now,
        updatedAt: now,
        expiresAt,
        retentionDays: days,
        deletedAt: null,
        deletionReason: null,
        tombstone: false,
        payload,
        metadata: { requestId, source },
      };
      storage.upsertZkServiceRecord?.(tenantId, record);
      storage.appendAudit?.(tenantId, mkAudit(storage, tenantId, "zk.service.record.put", { id: record.id, kind: record.kind, subjectId: record.subjectId, expiresAt, retentionDays: days }, actor, requestId, source));
      return sanitizeRecord(record);
    },
    getRecord(id) {
      const r = storage.getZkServiceRecord?.(tenantId, String(id));
      if (!r) return null;
      if (r.deletedAt || r.tombstone) return { id: r.id, kind: r.kind, subjectId: r.subjectId, deletedAt: r.deletedAt, tombstone: true };
      if (r.expiresAt && Date.parse(r.expiresAt) <= Date.now()) return { id: r.id, kind: r.kind, subjectId: r.subjectId, expiredAt: r.expiresAt, tombstone: false, expired: true };
      return sanitizeRecord(r);
    },
    deleteSubject({ subjectId, actor = "subject", reason = "subject_request", requestId = null, source = "api" }) {
      const now = new Date().toISOString();
      const count = storage.deleteZkServiceRecordsBySubject?.(tenantId, String(subjectId), { deletedAt: now, deletionReason: String(reason), actor: String(actor) }) ?? 0;
      storage.appendAudit?.(tenantId, mkAudit(storage, tenantId, "zk.service.subject.delete", { subjectId: String(subjectId), count, reason: String(reason) }, actor, requestId, source));
      return { ok: true, subjectId: String(subjectId), deletedCount: count, deletedAt: now };
    },
    purgeExpired({ actor = "system", requestId = null, source = "maintenance" } = {}) {
      const now = new Date().toISOString();
      const count = storage.purgeExpiredZkServiceRecords?.(tenantId, now) ?? 0;
      if (count > 0) storage.appendAudit?.(tenantId, mkAudit(storage, tenantId, "zk.service.records.purge_expired", { count, at: now }, actor, requestId, source));
      return { ok: true, purgedCount: count, at: now };
    },
  };
}

function sanitizeRecord(r) {
  return {
    id: r.id,
    kind: r.kind,
    subjectId: r.subjectId ?? null,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    retentionDays: r.retentionDays,
    deletedAt: r.deletedAt ?? null,
    tombstone: !!r.tombstone,
    payload: r.payload ?? {},
  };
}

function mkAudit(storage, tenantId, type, detail, actor, requestId, source) {
  const head = storage.auditHead?.(tenantId);
  const seq = (head?.seq ?? 0) + 1;
  const prevHash = head?.hash ?? "GENESIS";
  const at = new Date().toISOString();
  const base = { seq, type, at, detail, prevHash, actor, requestId, source };
  const hash = "sha256:" + simpleHash(JSON.stringify(base));
  return { ...base, hash };
}

function simpleHash(s) {
  // FNV-1a 64-bit-like hex for audit chaining in service store; not a cryptographic claim.
  let h = 0xcbf29ce484222325n;
  const p = 0x100000001b3n;
  for (let i = 0; i < s.length; i++) { h ^= BigInt(s.charCodeAt(i)); h = (h * p) & 0xffffffffffffffffn; }
  return h.toString(16).padStart(16, "0");
}
