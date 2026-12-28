import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openSqliteStorage } from "../../packages/agent-commerce/prod/sqlite-storage.mjs";
import { SCHEMA_VERSION_V1, SCHEMA_VERSION_V2, SCHEMA_VERSION_V3, PROD_SCHEMA_VERSION, SQLITE_DDL } from "../../packages/agent-commerce/prod/schema.mjs";
import { migrateCgcp1ToSqlite } from "../../packages/agent-commerce/prod/migrate.mjs";

function tmpDb(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg045-"));
  return { dir, dbPath: path.join(dir, name) };
}

function makeV1Db(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys=ON;");
  db.exec("BEGIN IMMEDIATE");
  for (const ddl of SQLITE_DDL) db.exec(ddl);
  db.prepare("INSERT INTO meta(key,value) VALUES(?,?)").run("schema_version", SCHEMA_VERSION_V1);
  db.prepare("INSERT INTO tenants(id,name,status,created_at,updated_at,metadata) VALUES(?,?,?,?,?,?)")
    .run("t1", "Tenant 1", "active", "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z", "{\"k\":1}");
  db.prepare("INSERT INTO agents(tenant_id,id,status,policy_id,name,metadata,created_at,updated_at,revoked_at,revocation_reason,version) VALUES(?,?,?,?,?,?,?,?,?,?,1)")
    .run("t1","a1","active","p1","Agent","{}","2026-01-01T00:00:00Z","2026-01-01T00:00:00Z",null,null);
  db.prepare("INSERT INTO policies(tenant_id,id,status,created_at,updated_at,metadata) VALUES(?,?,?,?,?,?)")
    .run("t1","p1","active","2026-01-01T00:00:00Z","2026-01-01T00:00:00Z","{}");
  db.prepare("INSERT INTO policy_versions(tenant_id,policy_id,version,spec,created_at,created_by,active) VALUES(?,?,?,?,?,?,1)")
    .run("t1","p1",1,'{"limit":100}',"2026-01-01T00:00:00Z","tester");
  db.prepare("INSERT INTO executions(tenant_id,id,agent_id,policy_id,approval_id,merchant,address,amount_minor,currency,receipt_id,verdict,order_ref,created_at,hash,metadata) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run("t1","e1","a1","p1",null,"m","addr","10","USD","r1","ok","o1","2026-01-01T00:00:00Z","h1","{}");
  db.prepare("INSERT INTO audit_entries(tenant_id,seq,type,at,detail,prev_hash,hash,actor,request_id,source) VALUES(?,?,?,?,?,?,?,?,?,?)")
    .run("t1",1,"test","2026-01-01T00:00:00Z","{}","prev","hash","actor","req","src");
  db.prepare("INSERT INTO idempotency_keys(tenant_id,scope,key,request_hash,response,created_at) VALUES(?,?,?,?,?,?)")
    .run("t1","scope","k1","rh","{}","2026-01-01T00:00:00Z");
  db.exec("COMMIT");
  db.close();
}

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r=>r.name);
}

test("fresh DB initializes at v3 and reopens (includes v2 + evidence replay tables)", () => {
  const { dbPath } = tmpDb("fresh.db");
  const db = openSqliteStorage(dbPath);
  assert.equal(db.db.prepare("SELECT value FROM meta WHERE key='schema_version'").get().value, SCHEMA_VERSION_V3);
  const names = tableNames(db.db);
  for (const t of ["cg_operation","cg_operation_attempt","cg_outbox","cg_outcome_evidence","cg_recovery_audit","cg_provider_capability","cg_evidence_replay","cg_evidence_verification_log"]) {
    assert.ok(names.includes(t), `missing ${t}`);
  }
  db.close();
  const db2 = openSqliteStorage(dbPath);
  assert.equal(db2.db.prepare("SELECT value FROM meta WHERE key='schema_version'").get().value, SCHEMA_VERSION_V3);
  db2.close();
});

test("existing v1 DB migrates to v3 preserving v1 rows/counts", () => {
  const { dbPath } = tmpDb("v1.db");
  makeV1Db(dbPath);
  const before = new DatabaseSync(dbPath);
  const beforeCounts = {
    tenants: before.prepare("SELECT COUNT(*) n FROM tenants").get().n,
    agents: before.prepare("SELECT COUNT(*) n FROM agents").get().n,
    policies: before.prepare("SELECT COUNT(*) n FROM policies").get().n,
    policy_versions: before.prepare("SELECT COUNT(*) n FROM policy_versions").get().n,
    executions: before.prepare("SELECT COUNT(*) n FROM executions").get().n,
    audit_entries: before.prepare("SELECT COUNT(*) n FROM audit_entries").get().n,
    idempotency_keys: before.prepare("SELECT COUNT(*) n FROM idempotency_keys").get().n,
  };
  const beforeTenant = before.prepare("SELECT * FROM tenants WHERE id='t1'").get();
  before.close();

  const db = openSqliteStorage(dbPath);
  assert.equal(db.db.prepare("SELECT value FROM meta WHERE key='schema_version'").get().value, SCHEMA_VERSION_V3);
  const afterCounts = {
    tenants: db.db.prepare("SELECT COUNT(*) n FROM tenants").get().n,
    agents: db.db.prepare("SELECT COUNT(*) n FROM agents").get().n,
    policies: db.db.prepare("SELECT COUNT(*) n FROM policies").get().n,
    policy_versions: db.db.prepare("SELECT COUNT(*) n FROM policy_versions").get().n,
    executions: db.db.prepare("SELECT COUNT(*) n FROM executions").get().n,
    audit_entries: db.db.prepare("SELECT COUNT(*) n FROM audit_entries").get().n,
    idempotency_keys: db.db.prepare("SELECT COUNT(*) n FROM idempotency_keys").get().n,
  };
  assert.deepEqual(afterCounts, beforeCounts);
  const afterTenant = db.db.prepare("SELECT * FROM tenants WHERE id='t1'").get();
  assert.deepEqual(afterTenant, beforeTenant);
  // v3 tables present
  const names = tableNames(db.db);
  assert.ok(names.includes("cg_evidence_replay"));
  assert.ok(names.includes("cg_evidence_verification_log"));
  db.close();

  const db2 = openSqliteStorage(dbPath);
  assert.equal(db2.db.prepare("SELECT value FROM meta WHERE key='schema_version'").get().value, SCHEMA_VERSION_V3);
  assert.equal(db2.db.prepare("SELECT COUNT(*) n FROM executions").get().n, beforeCounts.executions);
  db2.close();
});

test("unknown future schema version fails clearly without destructive DDL", () => {
  const { dbPath } = tmpDb("future.db");
  const raw = new DatabaseSync(dbPath);
  raw.exec("PRAGMA foreign_keys=ON;");
  raw.exec("BEGIN IMMEDIATE");
  for (const ddl of SQLITE_DDL) raw.exec(ddl);
  raw.prepare("INSERT INTO meta(key,value) VALUES(?,?)").run("schema_version", "cgcp-prod/999");
  raw.prepare("INSERT INTO tenants(id,name,status,created_at,updated_at,metadata) VALUES(?,?,?,?,?,?)")
    .run("t1","Tenant","active","2026-01-01T00:00:00Z","2026-01-01T00:00:00Z","{}");
  raw.exec("COMMIT");
  raw.close();

  assert.throws(() => openSqliteStorage(dbPath), /unsupported schema version: cgcp-prod\/999/);

  const check = new DatabaseSync(dbPath);
  assert.equal(check.prepare("SELECT value FROM meta WHERE key='schema_version'").get().value, "cgcp-prod/999");
  assert.equal(check.prepare("SELECT COUNT(*) n FROM tenants").get().n, 1);
  const names = tableNames(check);
  assert.ok(!names.includes("cg_operation"));
  check.close();
});

test("malformed/partial DB without meta version fails safely", () => {
  const { dbPath } = tmpDb("partial.db");
  const raw = new DatabaseSync(dbPath);
  raw.exec("CREATE TABLE tenants(id TEXT PRIMARY KEY)");
  raw.close();
  assert.throws(() => openSqliteStorage(dbPath), /schema version missing/);
});

test("meta exists but schema_version key missing fails safely", () => {
  const { dbPath } = tmpDb("nometa.db");
  const raw = new DatabaseSync(dbPath);
  raw.exec("CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  raw.close();
  assert.throws(() => openSqliteStorage(dbPath), /schema_version key is absent/);
});

test("v2 constraints: tenant FK, uniqueness, and no partial tx", () => {
  const db = openSqliteStorage(":memory:");
  db.ensureTenant({ id: "t1", name: "T1" });
  // FK enforcement
  assert.throws(() => {
    db.db.prepare("INSERT INTO cg_operation(tenant_id,op_id,status,payload_digest,current_attempt_id,authorization_ref,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)")
      .run("nope","op1","PENDING","d",null,null,"2026-01-01T00:00:00Z","2026-01-01T00:00:00Z");
  });
  // valid insert
  db.db.prepare("INSERT INTO cg_operation(tenant_id,op_id,status,payload_digest,current_attempt_id,authorization_ref,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)")
    .run("t1","op1","PENDING","d","a1",null,"2026-01-01T00:00:00Z","2026-01-01T00:00:00Z");
  // unique op
  assert.throws(() => {
    db.db.prepare("INSERT INTO cg_operation(tenant_id,op_id,status,payload_digest,current_attempt_id,authorization_ref,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)")
      .run("t1","op1","PENDING","d2",null,null,"2026-01-01T00:00:00Z","2026-01-01T00:00:00Z");
  });
  // attempt FK to op
  assert.throws(() => {
    db.db.prepare("INSERT INTO cg_operation_attempt(tenant_id,attempt_id,op_id,status,payload_digest,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
      .run("t1","aX","missing","PENDING","d","2026-01-01T00:00:00Z","2026-01-01T00:00:00Z");
  });
  db.db.prepare("INSERT INTO cg_operation_attempt(tenant_id,attempt_id,op_id,status,payload_digest,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
    .run("t1","a1","op1","PENDING","d","2026-01-01T00:00:00Z","2026-01-01T00:00:00Z");
  // unique attempt/outbox
  db.db.prepare("INSERT INTO cg_outbox(tenant_id,outbox_id,op_id,attempt_id,idempotency_key,status,executor_ref,last_error,provider_profile,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run("t1","obx1","op1","a1","idem1","NOT_DISPATCHED",null,null,"A","2026-01-01T00:00:00Z","2026-01-01T00:00:00Z");
  assert.throws(() => {
    db.db.prepare("INSERT INTO cg_outbox(tenant_id,outbox_id,op_id,attempt_id,idempotency_key,status,executor_ref,last_error,provider_profile,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
      .run("t1","obx2","op1","a1","idem2","NOT_DISPATCHED",null,null,"A","2026-01-01T00:00:00Z","2026-01-01T00:00:00Z");
  });
  // rollback leaves no partial records
  assert.throws(() => {
    db.tx(() => {
      db.db.prepare("INSERT INTO cg_operation(tenant_id,op_id,status,payload_digest,current_attempt_id,authorization_ref,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)")
        .run("t1","op2","PENDING","d","a2",null,"2026-01-01T00:00:00Z","2026-01-01T00:00:00Z");
      db.db.prepare("INSERT INTO cg_operation_attempt(tenant_id,attempt_id,op_id,status,payload_digest,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
        .run("t1","a2","op2","PENDING","d","2026-01-01T00:00:00Z","2026-01-01T00:00:00Z");
      throw new Error("boom");
    });
  }, /boom/);
  assert.equal(db.db.prepare("SELECT COUNT(*) n FROM cg_operation WHERE op_id='op2'").get().n, 0);
  assert.equal(db.db.prepare("SELECT COUNT(*) n FROM cg_operation_attempt WHERE attempt_id='a2'").get().n, 0);
  db.close();
});

test("migration failure rolls back schema and version changes (injected)", () => {
  const { dbPath } = tmpDb("rollback.db");
  makeV1Db(dbPath);

  // Inject failure: conflicting view name causes CREATE TABLE IF NOT EXISTS ... to fail.
  const raw = new DatabaseSync(dbPath);
  raw.exec("CREATE VIEW cg_outbox AS SELECT 1 AS x");
  raw.close();

  assert.throws(() => openSqliteStorage(dbPath));

  const check = new DatabaseSync(dbPath);
  assert.equal(check.prepare("SELECT value FROM meta WHERE key='schema_version'").get().value, SCHEMA_VERSION_V1);
  const names = tableNames(check);
  // v2 tables created before failure must be rolled back; injected view remains
  assert.ok(!names.includes("cg_operation"));
  assert.ok(!names.includes("cg_recovery_audit"));
  const objTypes = check.prepare("SELECT name,type FROM sqlite_master WHERE name='cg_outbox'").all();
  assert.ok(objTypes.some(r => r.type === 'view'), 'injected view should remain');
  // v1 data preserved
  assert.equal(check.prepare("SELECT COUNT(*) n FROM executions").get().n, 1);
  check.close();
});

test("existing CGCP/1 -> sqlite migration still works (compatibility)", async () => {
  const { createControlPlane } = await import("../../packages/agent-commerce/control-plane.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg045-mig-"));
  const sourcePath = path.join(dir, "cgcp.json");
  const targetPath = path.join(dir, "out.db");
  const cp = createControlPlane({ storePath: sourcePath, create: true });
  cp.upsertAgent({ id:"a1", policyId:"p1" });
  cp.upsertPolicy({ id:"p1", versions:[{version:1,spec:{spendLimitMinor:"100",currency:"USD"}}] });
  cp.commitExecution({ id:"e1", agentId:"a1", policyId:"p1", amountMinor:"1", currency:"USD" });
  const { report, db } = migrateCgcp1ToSqlite({ sourcePath, targetPath, tenantId: "default" });
  assert.equal(report.ok, true);
  assert.equal(report.parity, true);
  // migration helper stamps schema version to v2 baseline; opening migrated DB upgrades to v3
  assert.ok([SCHEMA_VERSION_V2, SCHEMA_VERSION_V3].includes(db.db.prepare("SELECT value FROM meta WHERE key='schema_version'").get().value));
  db.close();
});
