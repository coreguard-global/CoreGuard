import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { SQLITE_DDL, SQLITE_V2_DDL, SQLITE_V3_EVIDENCE_DDL, SQLITE_DDL_ALL, PROD_SCHEMA_VERSION, SCHEMA_VERSION_V1, SCHEMA_VERSION_V2, SCHEMA_VERSION_V3, SUPPORTED_SCHEMA_VERSIONS } from "./schema.mjs";

export function openSqliteStorage(path = ":memory:") {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA busy_timeout=5000;");
  db.exec("PRAGMA journal_mode=WAL;");
  db.exec("PRAGMA foreign_keys=ON;");
  const runB = (stmt, ...args) => stmt.run(...args.map(b));
  const hasTable = (name) => !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const getMetaVersion = () => {
    if (!hasTable("meta")) return null;
    const row = db.prepare("SELECT value FROM meta WHERE key=?").get("schema_version");
    return row?.value ?? null;
  };
  const setMetaVersion = (v) => {
    db.prepare("INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run("schema_version", v);
  };
  const tx = (fn) => {
    db.exec("BEGIN IMMEDIATE");
    try { const out = fn(); db.exec("COMMIT"); return out; }
    catch (e) { try { db.exec("ROLLBACK"); } catch {} throw e; }
  };
  const applyDdls = (ddls) => { for (const ddl of ddls) db.exec(ddl); };

  const current = getMetaVersion();
  const hasAnyUserTable = !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' LIMIT 1").get();
  if (current === null) {
    if (hasTable("meta")) {
      throw new Error("schema version missing: meta table exists but schema_version key is absent");
    }
    if (hasAnyUserTable) {
      // partially initialized/unknown DB without meta version marker
      throw new Error("schema version missing: database has tables but no meta.schema_version");
    }
    // fresh DB
    tx(() => {
      applyDdls(SQLITE_DDL_ALL);
      setMetaVersion(PROD_SCHEMA_VERSION);
    });
  } else if (current === SCHEMA_VERSION_V1) {
    // explicit v1 -> v2 -> v3 migration
    tx(() => {
      applyDdls(SQLITE_V2_DDL);
      applyDdls(SQLITE_V3_EVIDENCE_DDL);
      setMetaVersion(SCHEMA_VERSION_V3);
    });
  } else if (current === SCHEMA_VERSION_V2) {
    // explicit v2 -> v3 migration (evidence replay + audit log)
    // Pre-publication F1 integrity guard: reject old local v2 DBs missing cross-identity composite FK.
    const outboxFks = db.prepare("PRAGMA foreign_key_list('cg_outbox')").all();
    const fkGroups = new Map();
    for (const r of outboxFks) { const k = `${r.id}|${r.table}`; if (!fkGroups.has(k)) fkGroups.set(k, []); fkGroups.get(k).push(r); }
    const hasComposite = [...fkGroups.values()].some((rows) => rows.length === 3 && rows[0].table === 'cg_operation_attempt' && rows.some((r)=>r.from==='tenant_id') && rows.some((r)=>r.from==='op_id') && rows.some((r)=>r.from==='attempt_id'));
    if (hasTable("cg_outbox") && !hasComposite) {
      throw new Error("unsupported pre-publication v2 schema: cg_outbox missing F1 cross-identity integrity constraints (rebuild local DB or migrate from v1)");
    }
    tx(() => {
      applyDdls(SQLITE_V2_DDL); // idempotent reconcile
      applyDdls(SQLITE_V3_EVIDENCE_DDL);
      setMetaVersion(SCHEMA_VERSION_V3);
    });
  } else if (current === SCHEMA_VERSION_V3) {
    // reopen: no unintended migration side effects; ensure schema exists (idempotent DDL)
    // no-op for version; DDL not re-applied to avoid side effects
    // Pre-publication F1 integrity guard: reject old local v2 DBs missing cross-identity composite FK.
    const outboxFks = db.prepare("PRAGMA foreign_key_list('cg_outbox')").all();
    const fkGroups = new Map();
    for (const r of outboxFks) {
      const k = `${r.id}|${r.table}`;
      if (!fkGroups.has(k)) fkGroups.set(k, []);
      fkGroups.get(k).push(r);
    }
    const hasComposite = [...fkGroups.values()].some((rows) => rows.length === 3 && rows[0].table === 'cg_operation_attempt' && rows.some((r)=>r.from==='tenant_id') && rows.some((r)=>r.from==='op_id') && rows.some((r)=>r.from==='attempt_id'));
    if (hasTable("cg_outbox") && !hasComposite) {
      throw new Error('schema v2 missing F1 cross-identity integrity constraints (pre-publication local v2); recreate DB or migrate from v1 source');
    }
    // F-002: v3 metadata alone is insufficient; required v3 evidence tables/indexes/critical constraints must exist.
    const requiredTables = ['cg_evidence_replay','cg_evidence_verification_log'];
    for (const t of requiredTables) {
      if (!hasTable(t)) throw new Error(`schema integrity error: v3 metadata present but required table missing: ${t}`);
    }
    const requiredIndexes = ['idx_cg_evidence_replay_outbox','idx_cg_evidence_replay_operation','idx_cg_evidence_log_event','idx_cg_evidence_log_status'];
    for (const idx of requiredIndexes) {
      const row = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name=?").get(idx);
      if (!row) throw new Error(`schema integrity error: v3 metadata present but required index missing: ${idx}`);
    }
    const replaySqlRow = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='cg_evidence_replay'").get();
    const logSqlRow = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='cg_evidence_verification_log'").get();
    const replaySql = String(replaySqlRow?.sql || '');
    const logSql = String(logSqlRow?.sql || '');
    const requiredReplaySnippets = [
      "PRIMARY KEY (tenant_id, provider_id, provider_event_id)",
      "FOREIGN KEY (tenant_id, outbox_id, operation_id, attempt_id) REFERENCES cg_outbox(tenant_id, outbox_id, op_id, attempt_id)",
      "verification_status TEXT NOT NULL CHECK (verification_status = 'VERIFIED')",
      "outcome TEXT NOT NULL CHECK (outcome IN ('EXTERNAL_SUCCESS_CONFIRMED','EXTERNAL_FAILURE_CONFIRMED'))",
      "lifecycle_target_kind TEXT NOT NULL CHECK (lifecycle_target_kind IN ('outbox','attempt','operation'))",
    ];
    for (const snip of requiredReplaySnippets) {
      if (!replaySql.includes(snip)) throw new Error(`schema integrity error: cg_evidence_replay missing required constraint: ${snip}`);
    }
    const requiredLogSnippets = [
      "PRIMARY KEY (tenant_id, log_id)",
      "event_type TEXT NOT NULL CHECK",
      "result_code TEXT NOT NULL",
      "FOREIGN KEY (tenant_id) REFERENCES tenants(id)",
    ];
    for (const snip of requiredLogSnippets) {
      if (!logSql.includes(snip)) throw new Error(`schema integrity error: cg_evidence_verification_log missing required constraint: ${snip}`);
    }
  } else if (typeof current === "string" && current.startsWith("cgcp-prod/") && !SUPPORTED_SCHEMA_VERSIONS.includes(current)) {
    const known = SUPPORTED_SCHEMA_VERSIONS.join(", ");
    throw new Error(`unsupported schema version: ${current} (supported: ${known})`);
  } else {
    throw new Error(`invalid schema version metadata: ${String(current)}`);
  }

  function j(v, fallback) { return v == null ? fallback : JSON.parse(v); }
  function nowIso() { return new Date().toISOString(); }
  function b(v) {
    if (v === undefined) return null;
    if (v === null) return null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'number' || typeof v === 'string' || typeof v === 'bigint') return v;
    if (v instanceof Buffer || v instanceof Uint8Array) return v;
    if (v instanceof Date) return v.toISOString();
    return JSON.stringify(v);
  }

  return {
    kind: "sqlite",
    path,
    db,
    tx,
    close() { db.close(); },
    ensureTenant(tenant = {}) {
      const id = String(tenant.id || "default");
      const now = nowIso();
      runB(db.prepare(`INSERT INTO tenants(id,name,status,created_at,updated_at,metadata) VALUES(?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=COALESCE(excluded.name,tenants.name), status=excluded.status, updated_at=excluded.updated_at, metadata=excluded.metadata`),
        id, tenant.name ?? null, tenant.status ?? "active", tenant.createdAt ?? now, now, JSON.stringify(tenant.metadata ?? {}));
      return db.prepare("SELECT * FROM tenants WHERE id=?").get(id);
    },
    getTenant(id) { const r = db.prepare("SELECT * FROM tenants WHERE id=?").get(String(id)); return r ? { ...r, metadata: j(r.metadata, {}) } : null; },
    upsertAgent(tenantId, agent) {
      const now = nowIso();
      const prev = db.prepare("SELECT * FROM agents WHERE tenant_id=? AND id=?").get(tenantId, agent.id);
      if (prev) {
        runB(db.prepare(`UPDATE agents SET status=?, policy_id=?, name=?, metadata=?, updated_at=?, revoked_at=?, revocation_reason=?, version=version+1 WHERE tenant_id=? AND id=?`),
          agent.status ?? prev.status, agent.policyId ?? prev.policy_id, agent.name ?? prev.name, JSON.stringify(agent.metadata ?? j(prev.metadata, {})), now, agent.revokedAt ?? prev.revoked_at, agent.revocationReason ?? prev.revocation_reason, tenantId, agent.id);
      } else {
        runB(db.prepare(`INSERT INTO agents(tenant_id,id,status,policy_id,name,metadata,created_at,updated_at,revoked_at,revocation_reason,version) VALUES(?,?,?,?,?,?,?,?,?,?,1)`),
          tenantId, agent.id, agent.status ?? "active", agent.policyId ?? null, agent.name ?? null, JSON.stringify(agent.metadata ?? {}), now, now, agent.revokedAt ?? null, agent.revocationReason ?? null);
      }
      return this.getAgent(tenantId, agent.id);
    },
    getAgent(tenantId, id) { const r = db.prepare("SELECT * FROM agents WHERE tenant_id=? AND id=?").get(tenantId, String(id)); return r ? mapAgent(r) : null; },
    listAgents(tenantId) { return db.prepare("SELECT * FROM agents WHERE tenant_id=? ORDER BY id").all(tenantId).map(mapAgent); },
    upsertPolicy(tenantId, policy) {
      const now = nowIso();
      const prev = db.prepare("SELECT * FROM policies WHERE tenant_id=? AND id=?").get(tenantId, policy.id);
      if (!prev) runB(db.prepare(`INSERT INTO policies(tenant_id,id,status,created_at,updated_at,metadata) VALUES(?,?,?,?,?,?)`), tenantId, policy.id, policy.status ?? "active", now, now, JSON.stringify(policy.metadata ?? {}));
      else runB(db.prepare(`UPDATE policies SET status=?, updated_at=?, metadata=? WHERE tenant_id=? AND id=?`), policy.status ?? prev.status, now, JSON.stringify(policy.metadata ?? j(prev.metadata, {})), tenantId, policy.id);
      return this.getPolicy(tenantId, policy.id);
    },
    upsertPolicyVersion(tenantId, policyId, version, spec, createdAt, createdBy) {
      runB(db.prepare(`INSERT OR REPLACE INTO policy_versions(tenant_id,policy_id,version,spec,created_at,created_by,active) VALUES(?,?,?,?,?,?,1)`), tenantId, policyId, version, JSON.stringify(spec ?? {}), createdAt, createdBy ?? null);
      runB(db.prepare(`UPDATE policy_versions SET active=CASE WHEN version=? THEN 1 ELSE 0 END WHERE tenant_id=? AND policy_id=?`), version, tenantId, policyId);
    },
    getPolicy(tenantId, id) {
      const p = db.prepare("SELECT * FROM policies WHERE tenant_id=? AND id=?").get(tenantId, String(id));
      if (!p) return null;
      const versions = db.prepare("SELECT * FROM policy_versions WHERE tenant_id=? AND policy_id=? ORDER BY version").all(tenantId, String(id)).map(mapPolicyVersion);
      return { ...p, metadata: j(p.metadata, {}), versions, activeVersion: versions.filter(v=>v.active).at(-1) ?? versions.at(-1) ?? null };
    },
    listPolicies(tenantId) { return db.prepare("SELECT * FROM policies WHERE tenant_id=? ORDER BY id").all(tenantId).map(p => this.getPolicy(tenantId, p.id)); },
    putApproval(tenantId, a) {
      runB(db.prepare(`INSERT OR REPLACE INTO approvals(tenant_id,id,agent_id,policy_id,status,merchant,address,amount_minor,currency,requested_by,decided_by,reason,created_at,updated_at,expires_at,hash,metadata)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`), tenantId, a.id, a.agentId ?? null, a.policyId ?? null, a.status, a.merchant ?? null, a.address ?? null, a.amountMinor ?? null, a.currency ?? null, a.requestedBy ?? null, a.decidedBy ?? null, a.reason ?? null, a.createdAt, a.updatedAt ?? a.createdAt, a.expiresAt ?? null, a.hash ?? null, JSON.stringify(a.metadata ?? {}));
      return this.getApproval(tenantId, a.id);
    },
    getApproval(tenantId, id) { const r = db.prepare("SELECT * FROM approvals WHERE tenant_id=? AND id=?").get(tenantId, String(id)); return r ? mapApproval(r) : null; },
    putExecution(tenantId, e) {
      runB(db.prepare(`INSERT INTO executions(tenant_id,id,agent_id,policy_id,approval_id,merchant,address,amount_minor,currency,receipt_id,verdict,order_ref,created_at,hash,metadata)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`), tenantId, e.id, e.agentId ?? null, e.policyId ?? null, e.approvalId ?? null, e.merchant ?? null, e.address ?? null, String(e.amountMinor), e.currency ?? null, e.receiptId ?? null, e.verdict ?? null, e.orderRef ?? null, e.createdAt, e.hash ?? null, JSON.stringify(e.metadata ?? {}));
      return this.getExecution(tenantId, e.id);
    },
    getExecution(tenantId, id) { const r = db.prepare("SELECT * FROM executions WHERE tenant_id=? AND id=?").get(tenantId, String(id)); return r ? mapExecution(r) : null; },
    listExecutions(tenantId, limit=200) { return db.prepare("SELECT * FROM executions WHERE tenant_id=? ORDER BY created_at, id DESC LIMIT ?").all(tenantId, limit).map(mapExecution).reverse(); },
    putVerification(tenantId, v) {
      const id = v.id || randomUUID();
      runB(db.prepare(`INSERT INTO verifications(tenant_id,id,execution_id,receipt_id,verdict,source,created_at,metadata) VALUES(?,?,?,?,?,?,?,?)`),
        tenantId, id, v.executionId ?? null, v.receiptId ?? null, v.verdict ?? null, v.source ?? null, v.createdAt ?? nowIso(), JSON.stringify(v.metadata ?? {}));
      return db.prepare("SELECT * FROM verifications WHERE tenant_id=? AND id=?").get(tenantId, id);
    },
    listVerifications(tenantId, limit=200) { return db.prepare("SELECT * FROM verifications WHERE tenant_id=? ORDER BY created_at DESC LIMIT ?").all(tenantId, limit).map(r=>({ ...r, metadata: j(r.metadata,{}) })); },
    putRevocation(tenantId, r) {
      runB(db.prepare(`INSERT OR REPLACE INTO revocations(tenant_id,target_type,target_id,reason,created_at,metadata) VALUES(?,?,?,?,?,?)`),
        tenantId, r.targetType, r.targetId, r.reason ?? null, r.createdAt ?? nowIso(), JSON.stringify(r.metadata ?? {}));
      return r;
    },
    appendAudit(tenantId, entry) {
      runB(db.prepare(`INSERT INTO audit_entries(tenant_id,seq,type,at,detail,prev_hash,hash,actor,request_id,source) VALUES(?,?,?,?,?,?,?,?,?,?)`),
        tenantId, entry.seq, entry.type, entry.at, JSON.stringify(entry.detail ?? {}), entry.prevHash, entry.hash, entry.actor ?? null, entry.requestId ?? null, entry.source ?? null);
      return entry;
    },
    listAudit(tenantId, limit=500) { return db.prepare("SELECT * FROM audit_entries WHERE tenant_id=? ORDER BY seq DESC LIMIT ?").all(tenantId, limit).map(mapAudit).reverse(); },
    auditHead(tenantId) { return db.prepare("SELECT * FROM audit_entries WHERE tenant_id=? ORDER BY seq DESC LIMIT 1").get(tenantId) ?? null; },
    count(tenantId, table) { return db.prepare(`SELECT COUNT(*) as n FROM ${table} WHERE tenant_id=?`).get(tenantId).n; },
    exportTenantState(tenantId) {
      const tenant = this.getTenant(tenantId);
      return {
        schema: PROD_SCHEMA_VERSION,
        tenant,
        agents: this.listAgents(tenantId),
        policies: this.listPolicies(tenantId),
        approvals: db.prepare("SELECT * FROM approvals WHERE tenant_id=? ORDER BY created_at,id").all(tenantId).map(mapApproval),
        executions: db.prepare("SELECT * FROM executions WHERE tenant_id=? ORDER BY created_at,id").all(tenantId).map(mapExecution),
        verifications: this.listVerifications(tenantId, 100000),
        revocations: db.prepare("SELECT * FROM revocations WHERE tenant_id=?").all(tenantId).map(r=>({ ...r, metadata:j(r.metadata,{}) })),
        audit: this.listAudit(tenantId, 1000000),
      };
    },

    // --- v2 storage adapter (additive; no runtime wiring) ---
    // Status values are validated by DB CHECK constraints; no transition model is invented.
    createCgOperation(rec) {
      const now = nowIso();
      runB(db.prepare(`INSERT INTO cg_operation(tenant_id,op_id,status,payload_digest,current_attempt_id,authorization_ref,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?)`),
        rec.tenantId, rec.opId, rec.status, rec.payloadDigest, rec.currentAttemptId ?? null, rec.authorizationRef ?? null, rec.createdAt ?? now, rec.updatedAt ?? rec.createdAt ?? now);
      return this.getCgOperation(rec.tenantId, rec.opId);
    },
    getCgOperation(tenantId, opId) {
      const r = db.prepare("SELECT * FROM cg_operation WHERE tenant_id=? AND op_id=?").get(tenantId, String(opId));
      return r ? mapCgOperation(r) : null;
    },
    listCgOperations(tenantId, { status = null, limit = 200 } = {}) {
      if (status == null) return db.prepare("SELECT * FROM cg_operation WHERE tenant_id=? ORDER BY created_at, op_id LIMIT ?").all(tenantId, limit).map(mapCgOperation);
      return db.prepare("SELECT * FROM cg_operation WHERE tenant_id=? AND status=? ORDER BY created_at, op_id LIMIT ?").all(tenantId, String(status), limit).map(mapCgOperation);
    },
    updateCgOperation(tenantId, opId, patch = {}) {
      const prev = db.prepare("SELECT * FROM cg_operation WHERE tenant_id=? AND op_id=?").get(tenantId, String(opId));
      if (!prev) return null;
      const next = {
        status: patch.status ?? prev.status,
        payloadDigest: patch.payloadDigest ?? prev.payload_digest,
        currentAttemptId: Object.prototype.hasOwnProperty.call(patch, 'currentAttemptId') ? (patch.currentAttemptId ?? null) : prev.current_attempt_id,
        authorizationRef: Object.prototype.hasOwnProperty.call(patch, 'authorizationRef') ? (patch.authorizationRef ?? null) : prev.authorization_ref,
        updatedAt: patch.updatedAt ?? nowIso(),
      };
      runB(db.prepare(`UPDATE cg_operation SET status=?, payload_digest=?, current_attempt_id=?, authorization_ref=?, updated_at=? WHERE tenant_id=? AND op_id=?`),
        next.status, next.payloadDigest, next.currentAttemptId, next.authorizationRef, next.updatedAt, tenantId, String(opId));
      return this.getCgOperation(tenantId, opId);
    },

    createCgOperationAttempt(rec) {
      const now = nowIso();
      runB(db.prepare(`INSERT INTO cg_operation_attempt(tenant_id,attempt_id,op_id,status,payload_digest,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?)`),
        rec.tenantId, rec.attemptId, rec.opId, rec.status, rec.payloadDigest, rec.createdAt ?? now, rec.updatedAt ?? rec.createdAt ?? now);
      return this.getCgOperationAttempt(rec.tenantId, rec.attemptId);
    },
    getCgOperationAttempt(tenantId, attemptId) {
      const r = db.prepare("SELECT * FROM cg_operation_attempt WHERE tenant_id=? AND attempt_id=?").get(tenantId, String(attemptId));
      return r ? mapCgOperationAttempt(r) : null;
    },
    listCgOperationAttempts(tenantId, { opId = null, limit = 200 } = {}) {
      if (opId == null) return db.prepare("SELECT * FROM cg_operation_attempt WHERE tenant_id=? ORDER BY created_at, attempt_id LIMIT ?").all(tenantId, limit).map(mapCgOperationAttempt);
      return db.prepare("SELECT * FROM cg_operation_attempt WHERE tenant_id=? AND op_id=? ORDER BY created_at, attempt_id LIMIT ?").all(tenantId, String(opId), limit).map(mapCgOperationAttempt);
    },
    updateCgOperationAttemptStatus(tenantId, attemptId, status, updatedAt = nowIso()) {
      const prev = db.prepare("SELECT tenant_id FROM cg_operation_attempt WHERE tenant_id=? AND attempt_id=?").get(tenantId, String(attemptId));
      if (!prev) return null;
      runB(db.prepare("UPDATE cg_operation_attempt SET status=?, updated_at=? WHERE tenant_id=? AND attempt_id=?"), status, updatedAt, tenantId, String(attemptId));
      return this.getCgOperationAttempt(tenantId, attemptId);
    },

    createCgOutbox(rec) {
      const now = nowIso();
      runB(db.prepare(`INSERT INTO cg_outbox(tenant_id,outbox_id,op_id,attempt_id,idempotency_key,status,executor_ref,last_error,provider_profile,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`),
        rec.tenantId, rec.outboxId, rec.opId, rec.attemptId, rec.idempotencyKey, rec.status, rec.executorRef ?? null, rec.lastError ?? null, rec.providerProfile ?? null, rec.createdAt ?? now, rec.updatedAt ?? rec.createdAt ?? now);
      return this.getCgOutbox(rec.tenantId, rec.outboxId);
    },
    getCgOutbox(tenantId, outboxId) {
      const r = db.prepare("SELECT * FROM cg_outbox WHERE tenant_id=? AND outbox_id=?").get(tenantId, String(outboxId));
      return r ? mapCgOutbox(r) : null;
    },
    listCgOutbox(tenantId, { opId = null, status = null, limit = 200 } = {}) {
      if (opId != null && status != null) return db.prepare("SELECT * FROM cg_outbox WHERE tenant_id=? AND op_id=? AND status=? ORDER BY created_at, outbox_id LIMIT ?").all(tenantId, String(opId), String(status), limit).map(mapCgOutbox);
      if (opId != null) return db.prepare("SELECT * FROM cg_outbox WHERE tenant_id=? AND op_id=? ORDER BY created_at, outbox_id LIMIT ?").all(tenantId, String(opId), limit).map(mapCgOutbox);
      if (status != null) return db.prepare("SELECT * FROM cg_outbox WHERE tenant_id=? AND status=? ORDER BY created_at, outbox_id LIMIT ?").all(tenantId, String(status), limit).map(mapCgOutbox);
      return db.prepare("SELECT * FROM cg_outbox WHERE tenant_id=? ORDER BY created_at, outbox_id LIMIT ?").all(tenantId, limit).map(mapCgOutbox);
    },
    updateCgOutbox(tenantId, outboxId, patch = {}) {
      const prev = db.prepare("SELECT * FROM cg_outbox WHERE tenant_id=? AND outbox_id=?").get(tenantId, String(outboxId));
      if (!prev) return null;
      const next = {
        status: patch.status ?? prev.status,
        executorRef: Object.prototype.hasOwnProperty.call(patch, 'executorRef') ? (patch.executorRef ?? null) : prev.executor_ref,
        lastError: Object.prototype.hasOwnProperty.call(patch, 'lastError') ? (patch.lastError ?? null) : prev.last_error,
        providerProfile: Object.prototype.hasOwnProperty.call(patch, 'providerProfile') ? (patch.providerProfile ?? null) : prev.provider_profile,
        updatedAt: patch.updatedAt ?? nowIso(),
      };
      runB(db.prepare("UPDATE cg_outbox SET status=?, executor_ref=?, last_error=?, provider_profile=?, updated_at=? WHERE tenant_id=? AND outbox_id=?"),
        next.status, next.executorRef, next.lastError, next.providerProfile, next.updatedAt, tenantId, String(outboxId));
      return this.getCgOutbox(tenantId, outboxId);
    },

    createCgOutcomeEvidence(rec) {
      const now = nowIso();
      runB(db.prepare(`INSERT INTO cg_outcome_evidence(tenant_id,evidence_id,op_id,outbox_id,attempt_id,idempotency_key,source,provider_profile,lookup_result_json,observed_status,confidence,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`),
        rec.tenantId, rec.evidenceId, rec.opId, rec.outboxId, rec.attemptId, rec.idempotencyKey, rec.source, rec.providerProfile ?? null,
        rec.lookupResultJson == null ? null : (typeof rec.lookupResultJson === 'string' ? rec.lookupResultJson : JSON.stringify(rec.lookupResultJson)),
        rec.observedStatus, rec.confidence, rec.createdAt ?? now);
      return this.getCgOutcomeEvidence(rec.tenantId, rec.evidenceId);
    },
    getCgOutcomeEvidence(tenantId, evidenceId) {
      const r = db.prepare("SELECT * FROM cg_outcome_evidence WHERE tenant_id=? AND evidence_id=?").get(tenantId, String(evidenceId));
      return r ? mapCgOutcomeEvidence(r) : null;
    },
    listCgOutcomeEvidence(tenantId, { opId = null, outboxId = null, limit = 200 } = {}) {
      if (opId != null && outboxId != null) return db.prepare("SELECT * FROM cg_outcome_evidence WHERE tenant_id=? AND op_id=? AND outbox_id=? ORDER BY created_at, evidence_id LIMIT ?").all(tenantId, String(opId), String(outboxId), limit).map(mapCgOutcomeEvidence);
      if (opId != null) return db.prepare("SELECT * FROM cg_outcome_evidence WHERE tenant_id=? AND op_id=? ORDER BY created_at, evidence_id LIMIT ?").all(tenantId, String(opId), limit).map(mapCgOutcomeEvidence);
      if (outboxId != null) return db.prepare("SELECT * FROM cg_outcome_evidence WHERE tenant_id=? AND outbox_id=? ORDER BY created_at, evidence_id LIMIT ?").all(tenantId, String(outboxId), limit).map(mapCgOutcomeEvidence);
      return db.prepare("SELECT * FROM cg_outcome_evidence WHERE tenant_id=? ORDER BY created_at, evidence_id LIMIT ?").all(tenantId, limit).map(mapCgOutcomeEvidence);
    },

    createCgRecoveryAudit(rec) {
      const now = nowIso();
      runB(db.prepare(`INSERT INTO cg_recovery_audit(tenant_id,recovery_id,op_id,attempt_id,outbox_id,idempotency_key,previous_state,lookup_result_json,receiver_mode,resulting_state,recovery_decision,reason,actor_type,actor_id,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
        rec.tenantId, rec.recoveryId, rec.opId, rec.attemptId, rec.outboxId, rec.idempotencyKey, rec.previousState,
        rec.lookupResultJson == null ? null : (typeof rec.lookupResultJson === 'string' ? rec.lookupResultJson : JSON.stringify(rec.lookupResultJson)),
        rec.receiverMode ?? null, rec.resultingState, rec.recoveryDecision, rec.reason, rec.actorType, rec.actorId ?? null, rec.createdAt ?? now);
      return this.getCgRecoveryAudit(rec.tenantId, rec.recoveryId);
    },
    getCgRecoveryAudit(tenantId, recoveryId) {
      const r = db.prepare("SELECT * FROM cg_recovery_audit WHERE tenant_id=? AND recovery_id=?").get(tenantId, String(recoveryId));
      return r ? mapCgRecoveryAudit(r) : null;
    },
    listCgRecoveryAudit(tenantId, { opId = null, outboxId = null, limit = 200 } = {}) {
      if (opId != null && outboxId != null) return db.prepare("SELECT * FROM cg_recovery_audit WHERE tenant_id=? AND op_id=? AND outbox_id=? ORDER BY created_at, recovery_id LIMIT ?").all(tenantId, String(opId), String(outboxId), limit).map(mapCgRecoveryAudit);
      if (opId != null) return db.prepare("SELECT * FROM cg_recovery_audit WHERE tenant_id=? AND op_id=? ORDER BY created_at, recovery_id LIMIT ?").all(tenantId, String(opId), limit).map(mapCgRecoveryAudit);
      if (outboxId != null) return db.prepare("SELECT * FROM cg_recovery_audit WHERE tenant_id=? AND outbox_id=? ORDER BY created_at, recovery_id LIMIT ?").all(tenantId, String(outboxId), limit).map(mapCgRecoveryAudit);
      return db.prepare("SELECT * FROM cg_recovery_audit WHERE tenant_id=? ORDER BY created_at, recovery_id LIMIT ?").all(tenantId, limit).map(mapCgRecoveryAudit);
    },

    upsertCgProviderCapability(rec) {
      const now = nowIso();
      const prev = db.prepare("SELECT * FROM cg_provider_capability WHERE tenant_id=? AND provider_id=?").get(rec.tenantId, rec.providerId);
      if (prev) {
        runB(db.prepare(`UPDATE cg_provider_capability SET declared_mode=?, supports_idempotency_declared=?, supports_lookup_declared=?, verification_status=?, config_ref=?, updated_at=? WHERE tenant_id=? AND provider_id=?`),
          rec.declaredMode ?? prev.declared_mode,
          rec.supportsIdempotencyDeclared == null ? prev.supports_idempotency_declared : (rec.supportsIdempotencyDeclared ? 1 : 0),
          rec.supportsLookupDeclared == null ? prev.supports_lookup_declared : (rec.supportsLookupDeclared ? 1 : 0),
          rec.verificationStatus ?? prev.verification_status,
          Object.prototype.hasOwnProperty.call(rec, 'configRef') ? (rec.configRef ?? null) : prev.config_ref,
          rec.updatedAt ?? now,
          rec.tenantId, rec.providerId);
      } else {
        runB(db.prepare(`INSERT INTO cg_provider_capability(tenant_id,provider_id,declared_mode,supports_idempotency_declared,supports_lookup_declared,verification_status,config_ref,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?)`),
          rec.tenantId, rec.providerId, rec.declaredMode, rec.supportsIdempotencyDeclared ? 1 : 0, rec.supportsLookupDeclared ? 1 : 0, rec.verificationStatus ?? 'UNVERIFIED', rec.configRef ?? null, rec.createdAt ?? now, rec.updatedAt ?? rec.createdAt ?? now);
      }
      return this.getCgProviderCapability(rec.tenantId, rec.providerId);
    },
    getCgProviderCapability(tenantId, providerId) {
      const r = db.prepare("SELECT * FROM cg_provider_capability WHERE tenant_id=? AND provider_id=?").get(tenantId, String(providerId));
      return r ? mapCgProviderCapability(r) : null;
    },
    listCgProviderCapabilities(tenantId, { limit = 200 } = {}) {
      return db.prepare("SELECT * FROM cg_provider_capability WHERE tenant_id=? ORDER BY provider_id LIMIT ?").all(tenantId, limit).map(mapCgProviderCapability);
    },

    // --- v3 evidence replay / audit (tx-aware; no own tx) ---
    getCgEvidenceReplay(tenantId, providerId, providerEventId) {
      const r = db.prepare("SELECT * FROM cg_evidence_replay WHERE tenant_id=? AND provider_id=? AND provider_event_id=?").get(tenantId, String(providerId), String(providerEventId));
      return r ? mapCgEvidenceReplay(r) : null;
    },
    insertCgEvidenceReplay(rec) {
      runB(db.prepare(`INSERT INTO cg_evidence_replay(tenant_id,provider_id,provider_event_id,evidence_id,operation_id,attempt_id,outbox_id,payload_digest,outcome,lifecycle_target_kind,lifecycle_target_id,lifecycle_target_status,verification_status,verification_key_id,verification_algorithm,observed_at,accepted_at,metadata)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
        rec.tenantId, String(rec.providerId), String(rec.providerEventId), String(rec.evidenceId), String(rec.operationId), String(rec.attemptId), String(rec.outboxId), String(rec.payloadDigest), String(rec.outcome),
        String(rec.lifecycleTargetKind), String(rec.lifecycleTargetId), String(rec.lifecycleTargetStatus), String(rec.verificationStatus || 'VERIFIED'), rec.verificationKeyId ?? null, rec.verificationAlgorithm ?? null, rec.observedAt ?? null, String(rec.acceptedAt), JSON.stringify(rec.metadata ?? {}));
      return this.getCgEvidenceReplay(rec.tenantId, rec.providerId, rec.providerEventId);
    },
    insertCgEvidenceVerificationLog(rec) {
      const createdAt = rec.createdAt ?? now();
      runB(db.prepare(`INSERT INTO cg_evidence_verification_log(tenant_id,log_id,event_type,provider_id,provider_event_id,evidence_id,operation_id,attempt_id,outbox_id,payload_digest,outcome,verification_status,result_code,reason,key_id,created_at,metadata)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
        rec.tenantId, String(rec.logId), String(rec.eventType), rec.providerId ?? null, rec.providerEventId ?? null, rec.evidenceId ?? null, rec.operationId ?? null, rec.attemptId ?? null, rec.outboxId ?? null, rec.payloadDigest ?? null, rec.outcome ?? null,
        String(rec.verificationStatus), String(rec.resultCode), rec.reason ?? null, rec.keyId ?? null, createdAt, JSON.stringify(rec.metadata ?? {}));
      return db.prepare("SELECT * FROM cg_evidence_verification_log WHERE tenant_id=? AND log_id=?").get(rec.tenantId, String(rec.logId));
    },
    listCgEvidenceVerificationLogByEvent(tenantId, providerId, providerEventId, { limit = 100 } = {}) {
      return db.prepare("SELECT * FROM cg_evidence_verification_log WHERE tenant_id=? AND provider_id=? AND provider_event_id=? ORDER BY created_at, log_id LIMIT ?").all(tenantId, String(providerId), String(providerEventId), limit);
    },
  };
}

function mapAgent(r) { return { ...r, policyId: r.policy_id, createdAt: r.created_at, updatedAt: r.updated_at, revokedAt: r.revoked_at, revocationReason: r.revocation_reason, metadata: JSON.parse(r.metadata||"{}") }; }
function mapPolicyVersion(r) { return { ...r, policyId: r.policy_id, createdAt: r.created_at, createdBy: r.created_by, active: !!r.active, spec: JSON.parse(r.spec||"{}") }; }
function mapApproval(r) { return { ...r, agentId:r.agent_id, policyId:r.policy_id, amountMinor:r.amount_minor, requestedBy:r.requested_by, decidedBy:r.decided_by, createdAt:r.created_at, updatedAt:r.updated_at, expiresAt:r.expires_at, metadata: JSON.parse(r.metadata||"{}") }; }
function mapExecution(r) { return { ...r, agentId:r.agent_id, policyId:r.policy_id, approvalId:r.approval_id, amountMinor:r.amount_minor, receiptId:r.receipt_id, orderRef:r.order_ref, createdAt:r.created_at, metadata: JSON.parse(r.metadata||"{}") }; }
function mapAudit(r) { return { ...r, prevHash:r.prev_hash, requestId:r.request_id, detail: JSON.parse(r.detail||"{}") }; }
function mapCgOperation(r) { return { ...r, tenantId:r.tenant_id, opId:r.op_id, payloadDigest:r.payload_digest, currentAttemptId:r.current_attempt_id, authorizationRef:r.authorization_ref, createdAt:r.created_at, updatedAt:r.updated_at }; }
function mapCgOperationAttempt(r) { return { ...r, tenantId:r.tenant_id, attemptId:r.attempt_id, opId:r.op_id, payloadDigest:r.payload_digest, createdAt:r.created_at, updatedAt:r.updated_at }; }
function mapCgOutbox(r) { return { ...r, tenantId:r.tenant_id, outboxId:r.outbox_id, opId:r.op_id, attemptId:r.attempt_id, idempotencyKey:r.idempotency_key, executorRef:r.executor_ref, lastError:r.last_error, providerProfile:r.provider_profile, createdAt:r.created_at, updatedAt:r.updated_at }; }
function mapCgOutcomeEvidence(r) { return { ...r, tenantId:r.tenant_id, evidenceId:r.evidence_id, opId:r.op_id, outboxId:r.outbox_id, attemptId:r.attempt_id, idempotencyKey:r.idempotency_key, providerProfile:r.provider_profile, lookupResultJson:r.lookup_result_json, observedStatus:r.observed_status, createdAt:r.created_at }; }
function mapCgRecoveryAudit(r) { return { ...r, tenantId:r.tenant_id, recoveryId:r.recovery_id, opId:r.op_id, attemptId:r.attempt_id, outboxId:r.outbox_id, idempotencyKey:r.idempotency_key, previousState:r.previous_state, lookupResultJson:r.lookup_result_json, receiverMode:r.receiver_mode, resultingState:r.resulting_state, recoveryDecision:r.recovery_decision, actorType:r.actor_type, actorId:r.actor_id, createdAt:r.created_at }; }
function mapCgProviderCapability(r) { return { ...r, tenantId:r.tenant_id, providerId:r.provider_id, declaredMode:r.declared_mode, supportsIdempotencyDeclared:!!r.supports_idempotency_declared, supportsLookupDeclared:!!r.supports_lookup_declared, verificationStatus:r.verification_status, configRef:r.config_ref, createdAt:r.created_at, updatedAt:r.updated_at }; }

function mapCgEvidenceReplay(r) {
  return { tenantId: r.tenant_id, providerId: r.provider_id, providerEventId: r.provider_event_id, evidenceId: r.evidence_id, operationId: r.operation_id, attemptId: r.attempt_id, outboxId: r.outbox_id, payloadDigest: r.payload_digest, outcome: r.outcome, lifecycleTargetKind: r.lifecycle_target_kind, lifecycleTargetId: r.lifecycle_target_id, lifecycleTargetStatus: r.lifecycle_target_status, verificationStatus: r.verification_status, verificationKeyId: r.verification_key_id, verificationAlgorithm: r.verification_algorithm, observedAt: r.observed_at, acceptedAt: r.accepted_at, metadata: JSON.parse(r.metadata || '{}') };
}
