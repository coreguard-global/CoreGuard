import { DatabaseSync } from "node:sqlite";

/**
 * SQLite storage for the CG-ZK/1 HTTP surface.
 *
 * Stores API keys as tagged SHA-256 hashes (never plaintext), sealed envelopes
 * with a retention expiry, verification results, per-key rate windows and
 * per-IP authentication-failure counters. The default path is `:memory:` so a
 * test or self-check never creates a file by accident.
 */

const DDL = [
  `CREATE TABLE IF NOT EXISTS zk_api_keys(
    key_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    label TEXT,
    scopes_json TEXT NOT NULL,
    rate_limit_per_window INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT,
    revoked_at TEXT,
    revocation_reason TEXT,
    last_used_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS zk_api_envelopes(
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    key_id TEXT NOT NULL,
    envelope_digest TEXT NOT NULL,
    proof_family TEXT NOT NULL,
    privacy_mode TEXT NOT NULL,
    subject_id TEXT,
    envelope_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    retention_days INTEGER NOT NULL,
    tombstone INTEGER NOT NULL DEFAULT 0,
    deleted_at TEXT,
    deletion_reason TEXT,
    metadata_json TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_zk_api_envelopes_tenant_digest ON zk_api_envelopes(tenant_id, envelope_digest)`,
  `CREATE INDEX IF NOT EXISTS idx_zk_api_envelopes_subject ON zk_api_envelopes(tenant_id, subject_id)`,
  `CREATE TABLE IF NOT EXISTS zk_api_verifications(
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    key_id TEXT NOT NULL,
    envelope_digest TEXT,
    binding_verdict TEXT NOT NULL,
    verdict TEXT NOT NULL,
    code TEXT,
    l4_verdict TEXT NOT NULL,
    zk_claim TEXT NOT NULL,
    proof_backend TEXT NOT NULL,
    checks_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    retention_days INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS zk_api_rate_windows(
    key_id TEXT NOT NULL,
    window_start INTEGER NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY(key_id, window_start)
  )`,
  `CREATE TABLE IF NOT EXISTS zk_api_auth_failures(
    ip TEXT NOT NULL,
    window_start INTEGER NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY(ip, window_start)
  )`,
  `CREATE TABLE IF NOT EXISTS zk_api_audit_events(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id TEXT NOT NULL,
    at TEXT NOT NULL,
    actor_key_id TEXT,
    action TEXT NOT NULL,
    target_key_id TEXT,
    outcome TEXT NOT NULL,
    code TEXT,
    request_id TEXT,
    detail_json TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_zk_api_audit_tenant_at ON zk_api_audit_events(tenant_id, id)`,
];

export function openZkApiStore(path = ":memory:") {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode=WAL;");
  db.exec("PRAGMA busy_timeout=5000;");
  for (const ddl of DDL) db.exec(ddl);

  return {
    kind: "sqlite",
    path,
    db,
    close() {
      db.close();
    },
    insertKey(k) {
      db.prepare(
        `INSERT INTO zk_api_keys(key_id,tenant_id,key_hash,label,scopes_json,rate_limit_per_window,created_at,expires_at,revoked_at,revocation_reason,last_used_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        k.keyId,
        k.tenantId,
        k.keyHash,
        k.label ?? null,
        JSON.stringify(k.scopes),
        k.rateLimit,
        k.createdAt,
        k.expiresAt ?? null,
        null,
        null,
        null,
      );
      return this.getKeyById(k.keyId);
    },
    getKeyById(keyId) {
      const r = db.prepare("SELECT * FROM zk_api_keys WHERE key_id=?").get(String(keyId));
      return r ? mapKey(r) : null;
    },
    getKeyByHash(keyHash) {
      const r = db.prepare("SELECT * FROM zk_api_keys WHERE key_hash=?").get(String(keyHash));
      return r ? mapKey(r) : null;
    },
    touchKey(keyId, atIso) {
      db.prepare("UPDATE zk_api_keys SET last_used_at=? WHERE key_id=?").run(atIso, String(keyId));
    },
    revokeKey(keyId, atIso, reason) {
      db.prepare("UPDATE zk_api_keys SET revoked_at=?, revocation_reason=? WHERE key_id=? AND revoked_at IS NULL")
        .run(atIso, reason ?? null, String(keyId));
      return this.getKeyById(keyId);
    },
    updateKeyExpiry(keyId, expiresAt) {
      db.prepare("UPDATE zk_api_keys SET expires_at=? WHERE key_id=? AND revoked_at IS NULL").run(expiresAt, String(keyId));
      return this.getKeyById(keyId);
    },
    listKeys(tenantId) {
      return db.prepare("SELECT * FROM zk_api_keys WHERE tenant_id=? ORDER BY created_at, key_id").all(tenantId).map(mapKey);
    },
    countActiveKeys(tenantId, atIso) {
      const r = db.prepare(
        "SELECT COUNT(*) AS n FROM zk_api_keys WHERE tenant_id=? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)",
      ).get(tenantId, atIso);
      return Number(r?.n ?? 0);
    },
    countAllActiveKeys(atIso) {
      const r = db.prepare(
        "SELECT COUNT(*) AS n FROM zk_api_keys WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)",
      ).get(atIso);
      return Number(r?.n ?? 0);
    },
    insertEnvelope(e) {
      db.prepare(
        `INSERT INTO zk_api_envelopes(id,tenant_id,key_id,envelope_digest,proof_family,privacy_mode,subject_id,envelope_json,created_at,expires_at,retention_days,tombstone,deleted_at,deletion_reason,metadata_json)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        e.id,
        e.tenantId,
        e.keyId,
        e.envelopeDigest,
        e.proofFamily,
        e.privacyMode,
        e.subjectId ?? null,
        e.envelopeJson,
        e.createdAt,
        e.expiresAt,
        e.retentionDays,
        0,
        null,
        null,
        JSON.stringify(e.metadata ?? {}),
      );
      return this.getEnvelope(e.tenantId, e.id);
    },
    getEnvelope(tenantId, id) {
      const r = db.prepare("SELECT * FROM zk_api_envelopes WHERE tenant_id=? AND id=?").get(tenantId, String(id));
      return r ? mapEnvelope(r) : null;
    },
    deleteSubjectEnvelopes(tenantId, subjectId, atIso, reason) {
      const rows = db.prepare(
        "SELECT id FROM zk_api_envelopes WHERE tenant_id=? AND subject_id=? AND tombstone=0",
      ).all(tenantId, String(subjectId));
      const upd = db.prepare(
        "UPDATE zk_api_envelopes SET tombstone=1, deleted_at=?, deletion_reason=?, envelope_json='{}' WHERE tenant_id=? AND id=?",
      );
      for (const r of rows) upd.run(atIso, reason ?? "subject_request", tenantId, r.id);
      return rows.length;
    },
    insertVerification(v) {
      db.prepare(
        `INSERT INTO zk_api_verifications(id,tenant_id,key_id,envelope_digest,binding_verdict,verdict,code,l4_verdict,zk_claim,proof_backend,checks_json,created_at,expires_at,retention_days)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        v.id,
        v.tenantId,
        v.keyId,
        v.envelopeDigest ?? null,
        v.bindingVerdict,
        v.verdict,
        v.code ?? null,
        v.l4Verdict,
        v.zkClaim,
        v.proofBackend,
        JSON.stringify(v.checks ?? {}),
        v.createdAt,
        v.expiresAt,
        v.retentionDays,
      );
      return this.getVerification(v.tenantId, v.id);
    },
    getVerification(tenantId, id) {
      const r = db.prepare("SELECT * FROM zk_api_verifications WHERE tenant_id=? AND id=?").get(tenantId, String(id));
      return r ? mapVerification(r) : null;
    },
    consumeRateLimit(keyId, windowStart, limit) {
      const row = db.prepare("SELECT count FROM zk_api_rate_windows WHERE key_id=? AND window_start=?").get(String(keyId), windowStart);
      const count = Number(row?.count ?? 0);
      if (count >= limit) return { allowed: false, count, remaining: 0 };
      const next = count + 1;
      db.prepare(
        "INSERT INTO zk_api_rate_windows(key_id,window_start,count) VALUES(?,?,?) ON CONFLICT(key_id,window_start) DO UPDATE SET count=excluded.count",
      ).run(String(keyId), windowStart, next);
      if (next === 1) {
        db.prepare("DELETE FROM zk_api_rate_windows WHERE key_id=? AND window_start < ?").run(String(keyId), windowStart - 3600000);
      }
      return { allowed: true, count: next, remaining: Math.max(0, limit - next) };
    },
    getAuthFailureCount(ip, windowStart) {
      const row = db.prepare("SELECT count FROM zk_api_auth_failures WHERE ip=? AND window_start=?").get(String(ip), windowStart);
      return Number(row?.count ?? 0);
    },
    recordAuthFailure(ip, windowStart) {
      const next = this.getAuthFailureCount(ip, windowStart) + 1;
      db.prepare(
        "INSERT INTO zk_api_auth_failures(ip,window_start,count) VALUES(?,?,?) ON CONFLICT(ip,window_start) DO UPDATE SET count=excluded.count",
      ).run(String(ip), windowStart, next);
      return next;
    },
    insertAuditEvent(e) {
      const info = db.prepare(
        `INSERT INTO zk_api_audit_events(tenant_id,at,actor_key_id,action,target_key_id,outcome,code,request_id,detail_json)
         VALUES(?,?,?,?,?,?,?,?,?)`,
      ).run(
        e.tenantId,
        e.at,
        e.actorKeyId ?? null,
        e.action,
        e.targetKeyId ?? null,
        e.outcome,
        e.code ?? null,
        e.requestId ?? null,
        JSON.stringify(e.detail ?? {}),
      );
      return this.getAuditEvent(Number(info.lastInsertRowid));
    },
    getAuditEvent(id) {
      const r = db.prepare("SELECT * FROM zk_api_audit_events WHERE id=?").get(Number(id));
      return r ? mapAuditEvent(r) : null;
    },
    listAuditEvents(tenantId, limit = 100) {
      return db.prepare("SELECT * FROM zk_api_audit_events WHERE tenant_id=? ORDER BY id DESC LIMIT ?").all(tenantId, Number(limit)).map(mapAuditEvent);
    },
  };
}

function mapKey(r) {
  return {
    keyId: r.key_id,
    tenantId: r.tenant_id,
    keyHash: r.key_hash,
    label: r.label,
    scopes: JSON.parse(r.scopes_json || "[]"),
    rateLimit: r.rate_limit_per_window,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    revokedAt: r.revoked_at,
    revocationReason: r.revocation_reason,
    lastUsedAt: r.last_used_at,
  };
}

function mapEnvelope(r) {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    keyId: r.key_id,
    envelopeDigest: r.envelope_digest,
    proofFamily: r.proof_family,
    privacyMode: r.privacy_mode,
    subjectId: r.subject_id,
    envelopeJson: r.envelope_json,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    retentionDays: r.retention_days,
    tombstone: !!r.tombstone,
    deletedAt: r.deleted_at,
    deletionReason: r.deletion_reason,
    metadata: JSON.parse(r.metadata_json || "{}"),
  };
}

function mapAuditEvent(r) {
  return {
    id: Number(r.id),
    tenantId: r.tenant_id,
    at: r.at,
    actorKeyId: r.actor_key_id,
    action: r.action,
    targetKeyId: r.target_key_id,
    outcome: r.outcome,
    code: r.code,
    requestId: r.request_id,
    detail: JSON.parse(r.detail_json || "{}"),
  };
}

function mapVerification(r) {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    keyId: r.key_id,
    envelopeDigest: r.envelope_digest,
    bindingVerdict: r.binding_verdict,
    verdict: r.verdict,
    code: r.code,
    l4Verdict: r.l4_verdict,
    zkClaim: r.zk_claim,
    proofBackend: r.proof_backend,
    checks: JSON.parse(r.checks_json || "{}"),
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    retentionDays: r.retention_days,
  };
}
