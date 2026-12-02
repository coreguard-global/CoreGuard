import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";

const DDL = [
  `CREATE TABLE IF NOT EXISTS zk_records(
    tenant_id TEXT NOT NULL,
    id TEXT NOT NULL,
    kind TEXT NOT NULL,
    subject_id TEXT,
    actor TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    retention_days INTEGER NOT NULL,
    deleted_at TEXT,
    deletion_reason TEXT,
    tombstone INTEGER NOT NULL DEFAULT 0,
    payload_json TEXT NOT NULL,
    metadata_json TEXT NOT NULL,
    PRIMARY KEY(tenant_id,id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_zk_records_subject ON zk_records(tenant_id,subject_id)`,
  `CREATE INDEX IF NOT EXISTS idx_zk_records_expires ON zk_records(tenant_id,expires_at)`,
  `CREATE TABLE IF NOT EXISTS zk_audit(
    tenant_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    type TEXT NOT NULL,
    at TEXT NOT NULL,
    actor TEXT,
    request_id TEXT,
    source TEXT,
    detail_json TEXT NOT NULL,
    prev_hash TEXT NOT NULL,
    hash TEXT NOT NULL,
    PRIMARY KEY(tenant_id,seq)
  )`,
  `CREATE TABLE IF NOT EXISTS zk_metrics(
    tenant_id TEXT NOT NULL,
    name TEXT NOT NULL,
    labels_key TEXT NOT NULL,
    labels_json TEXT NOT NULL,
    value INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(tenant_id,name,labels_key)
  )`,
];

export function openZkServiceStore(path = ":memory:") {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode=WAL;");
  for (const ddl of DDL) db.exec(ddl);
  const b = (v) => v === undefined ? null : v === null ? null : typeof v === "boolean" ? (v ? 1 : 0) : (typeof v === "object" && !(v instanceof Uint8Array)) ? JSON.stringify(v) : v;
  const j = (v, fallback) => v == null ? fallback : JSON.parse(v);
  return {
    kind: "sqlite", path, db,
    close() { db.close(); },
    upsertZkServiceRecord(tenantId, r) {
      db.prepare(`INSERT OR REPLACE INTO zk_records(tenant_id,id,kind,subject_id,actor,created_at,updated_at,expires_at,retention_days,deleted_at,deletion_reason,tombstone,payload_json,metadata_json)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          tenantId, r.id, r.kind, r.subjectId ?? null, r.actor ?? null, r.createdAt, r.updatedAt, r.expiresAt, r.retentionDays,
          r.deletedAt ?? null, r.deletionReason ?? null, r.tombstone ? 1 : 0, JSON.stringify(r.payload ?? {}), JSON.stringify(r.metadata ?? {})
        );
      return this.getZkServiceRecord(tenantId, r.id);
    },
    getZkServiceRecord(tenantId, id) {
      const r = db.prepare(`SELECT * FROM zk_records WHERE tenant_id=? AND id=?`).get(tenantId, String(id));
      return r ? mapRecord(r) : null;
    },
    deleteZkServiceRecordsBySubject(tenantId, subjectId, { deletedAt, deletionReason, actor }) {
      const now = deletedAt || new Date().toISOString();
      const rows = db.prepare(`SELECT id FROM zk_records WHERE tenant_id=? AND subject_id=? AND tombstone=0`).all(tenantId, String(subjectId));
      const upd = db.prepare(`UPDATE zk_records SET tombstone=1, deleted_at=?, deletion_reason=?, updated_at=?, payload_json='{}', metadata_json=json_set(COALESCE(metadata_json,'{}'),'$.deletedBy',?) WHERE tenant_id=? AND id=?`);
      for (const r of rows) upd.run(now, deletionReason ?? "subject_request", now, actor ?? "subject", tenantId, r.id);
      return rows.length;
    },
    purgeExpiredZkServiceRecords(tenantId, atIso) {
      const now = atIso || new Date().toISOString();
      const rows = db.prepare(`SELECT id FROM zk_records WHERE tenant_id=? AND tombstone=0 AND expires_at <= ?`).all(tenantId, now);
      const upd = db.prepare(`UPDATE zk_records SET tombstone=1, deleted_at=?, deletion_reason='retention_expired', updated_at=?, payload_json='{}' WHERE tenant_id=? AND id=?`);
      for (const r of rows) upd.run(now, now, tenantId, r.id);
      return rows.length;
    },
    appendAudit(tenantId, entry) {
      db.prepare(`INSERT INTO zk_audit(tenant_id,seq,type,at,actor,request_id,source,detail_json,prev_hash,hash) VALUES(?,?,?,?,?,?,?,?,?,?)`)
        .run(tenantId, entry.seq, entry.type, entry.at, entry.actor ?? null, entry.requestId ?? null, entry.source ?? null, JSON.stringify(entry.detail ?? {}), entry.prevHash, entry.hash);
      return entry;
    },
    auditHead(tenantId) {
      const r = db.prepare(`SELECT * FROM zk_audit WHERE tenant_id=? ORDER BY seq DESC LIMIT 1`).get(tenantId);
      return r ? { ...r, detail: j(r.detail_json, {}), prevHash: r.prev_hash, requestId: r.request_id } : null;
    },
    listAudit(tenantId, limit = 200) {
      return db.prepare(`SELECT * FROM zk_audit WHERE tenant_id=? ORDER BY seq DESC LIMIT ?`).all(tenantId, limit)
        .map(r => ({ ...r, detail: j(r.detail_json, {}), prevHash: r.prev_hash, requestId: r.request_id })).reverse();
    },
    incrMetric(tenantId, name, labels = {}, delta = 1) {
      const labelsKey = JSON.stringify(Object.keys(labels).sort().reduce((o,k)=>{o[k]=labels[k]; return o;},{}));
      const now = new Date().toISOString();
      const prev = db.prepare(`SELECT value FROM zk_metrics WHERE tenant_id=? AND name=? AND labels_key=?`).get(tenantId, name, labelsKey);
      const value = (prev?.value ?? 0) + delta;
      db.prepare(`INSERT INTO zk_metrics(tenant_id,name,labels_key,labels_json,value,updated_at) VALUES(?,?,?,?,?,?)
        ON CONFLICT(tenant_id,name,labels_key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`)
        .run(tenantId, name, labelsKey, JSON.stringify(labels), value, now);
      return value;
    },
    listMetrics(tenantId) {
      return db.prepare(`SELECT * FROM zk_metrics WHERE tenant_id=? ORDER BY name, labels_key`).all(tenantId)
        .map(r => ({ name: r.name, labels: j(r.labels_json, {}), value: r.value, updatedAt: r.updated_at }));
    },
  };
}

function mapRecord(r) {
  return {
    id: r.id, kind: r.kind, subjectId: r.subject_id, actor: r.actor, createdAt: r.created_at, updatedAt: r.updated_at,
    expiresAt: r.expires_at, retentionDays: r.retention_days, deletedAt: r.deleted_at, deletionReason: r.deletion_reason,
    tombstone: !!r.tombstone, payload: JSON.parse(r.payload_json || "{}"), metadata: JSON.parse(r.metadata_json || "{}"),
  };
}
