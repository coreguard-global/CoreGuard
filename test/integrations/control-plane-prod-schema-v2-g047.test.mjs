import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openSqliteStorage } from "../../packages/agent-commerce/prod/sqlite-storage.mjs";
import { SCHEMA_VERSION_V1, SCHEMA_VERSION_V2, SQLITE_DDL } from "../../packages/agent-commerce/prod/schema.mjs";

function tmpDb(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg047-"));
  return { dir, dbPath: path.join(dir, name) };
}

function makeV1Db(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys=ON;");
  db.exec("BEGIN IMMEDIATE");
  for (const ddl of SQLITE_DDL) db.exec(ddl);
  db.prepare("INSERT INTO meta(key,value) VALUES(?,?)").run("schema_version", SCHEMA_VERSION_V1);
  db.prepare("INSERT INTO tenants(id,name,status,created_at,updated_at,metadata) VALUES(?,?,?,?,?,?)")
    .run("t1", "Tenant 1", "active", "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z", "{}" );
  db.exec("COMMIT");
  db.close();
}

function seedOps(db) {
  db.ensureTenant({ id: "t1", name: "T1" });
  db.ensureTenant({ id: "t2", name: "T2" });
  const insOp = db.db.prepare("INSERT INTO cg_operation(tenant_id,op_id,status,payload_digest,current_attempt_id,authorization_ref,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)");
  const insAt = db.db.prepare("INSERT INTO cg_operation_attempt(tenant_id,attempt_id,op_id,status,payload_digest,created_at,updated_at) VALUES(?,?,?,?,?,?,?)");
  insOp.run("t1","op1","PENDING","d1",null,null,"2026-01-01T00:00:00Z","2026-01-01T00:00:00Z");
  insOp.run("t1","op2","PENDING","d2",null,null,"2026-01-01T00:00:00Z","2026-01-01T00:00:00Z");
  insOp.run("t2","op1","PENDING","d3",null,null,"2026-01-01T00:00:00Z","2026-01-01T00:00:00Z");
  insAt.run("t1","a1","op1","PENDING","d1","2026-01-01T00:00:00Z","2026-01-01T00:00:00Z");
  insAt.run("t1","a2","op2","PENDING","d2","2026-01-01T00:00:00Z","2026-01-01T00:00:00Z");
  insAt.run("t2","a1t2","op1","PENDING","d3","2026-01-01T00:00:00Z","2026-01-01T00:00:00Z");
}

test("G047 F1: outbox rejects cross-op attempt (same tenant) and leaves no partial row", () => {
  const db = openSqliteStorage(":memory:");
  seedOps(db);
  const insOutbox = db.db.prepare("INSERT INTO cg_outbox(tenant_id,outbox_id,op_id,attempt_id,idempotency_key,status,executor_ref,last_error,provider_profile,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
  // valid pair succeeds
  insOutbox.run("t1","obx1","op1","a1","idem1","NOT_DISPATCHED",null,null,"A","2026-01-01T00:00:00Z","2026-01-01T00:00:00Z");
  // cross-op attempt rejected
  assert.throws(() => {
    insOutbox.run("t1","obx_bad","op1","a2","idem2","NOT_DISPATCHED",null,null,"A","2026-01-01T00:00:00Z","2026-01-01T00:00:00Z");
  });
  assert.equal(db.db.prepare("SELECT COUNT(*) n FROM cg_outbox WHERE outbox_id='obx_bad'").get().n, 0);
  assert.equal(db.db.prepare("SELECT COUNT(*) n FROM cg_outbox").get().n, 1);
  db.close();
});

test("G047: outbox rejects cross-tenant attempt reference", () => {
  const db = openSqliteStorage(":memory:");
  seedOps(db);
  const insOutbox = db.db.prepare("INSERT INTO cg_outbox(tenant_id,outbox_id,op_id,attempt_id,idempotency_key,status,executor_ref,last_error,provider_profile,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
  assert.throws(() => {
    insOutbox.run("t1","obx_x","op1","a1t2","idemx","NOT_DISPATCHED",null,null,"A","2026-01-01T00:00:00Z","2026-01-01T00:00:00Z");
  });
  assert.equal(db.db.prepare("SELECT COUNT(*) n FROM cg_outbox").get().n, 0);
  db.close();
});

test("G047: evidence/recovery reject inconsistent op/attempt for outbox", () => {
  const db = openSqliteStorage(":memory:");
  seedOps(db);
  db.db.prepare("INSERT INTO cg_outbox(tenant_id,outbox_id,op_id,attempt_id,idempotency_key,status,executor_ref,last_error,provider_profile,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run("t1","obx1","op1","a1","idem1","NOT_DISPATCHED",null,null,"A","2026-01-01T00:00:00Z","2026-01-01T00:00:00Z");
  const insEv = db.db.prepare("INSERT INTO cg_outcome_evidence(tenant_id,evidence_id,op_id,outbox_id,attempt_id,idempotency_key,source,provider_profile,lookup_result_json,observed_status,confidence,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)");
  const insRec = db.db.prepare("INSERT INTO cg_recovery_audit(tenant_id,recovery_id,op_id,attempt_id,outbox_id,idempotency_key,previous_state,lookup_result_json,receiver_mode,resulting_state,recovery_decision,reason,actor_type,actor_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");

  // valid evidence/recovery
  insEv.run("t1","ev1","op1","obx1","a1","idem1","LOOKUP","A","{}","UNKNOWN","UNKNOWN","2026-01-01T00:00:00Z");
  insRec.run("t1","r1","op1","a1","obx1","idem1","DISPATCH_PENDING","{}","A","DISPATCHED_UNKNOWN","PRESERVE_UNKNOWN","x","SYSTEM",null,"2026-01-01T00:00:00Z");

  // wrong op for same outbox
  assert.throws(() => insEv.run("t1","ev_bad","op2","obx1","a1","idem1","LOOKUP","A","{}","UNKNOWN","UNKNOWN","2026-01-01T00:00:00Z"));
  // wrong attempt for same outbox
  assert.throws(() => insEv.run("t1","ev_bad2","op1","obx1","a2","idem1","LOOKUP","A","{}","UNKNOWN","UNKNOWN","2026-01-01T00:00:00Z"));
  // cross-tenant
  assert.throws(() => insEv.run("t2","ev_bad3","op1","obx1","a1","idem1","LOOKUP","A","{}","UNKNOWN","UNKNOWN","2026-01-01T00:00:00Z"));

  assert.throws(() => insRec.run("t1","r_bad","op2","a1","obx1","idem1","DISPATCH_PENDING","{}","A","DISPATCHED_UNKNOWN","PRESERVE_UNKNOWN","x","SYSTEM",null,"2026-01-01T00:00:00Z"));
  assert.throws(() => insRec.run("t1","r_bad2","op1","a2","obx1","idem1","DISPATCH_PENDING","{}","A","DISPATCHED_UNKNOWN","PRESERVE_UNKNOWN","x","SYSTEM",null,"2026-01-01T00:00:00Z"));

  assert.equal(db.db.prepare("SELECT COUNT(*) n FROM cg_outcome_evidence").get().n, 1);
  assert.equal(db.db.prepare("SELECT COUNT(*) n FROM cg_recovery_audit").get().n, 1);
  db.close();
});

test("G047: old pre-publication v2 DB missing F1 constraints is rejected (no silent accept)", () => {
  const { dbPath } = tmpDb("oldv2.db");
  // create a DB that looks like v2 but uses old schema (no composite FK) by simulating old DDL
  const raw = new DatabaseSync(dbPath);
  raw.exec("PRAGMA foreign_keys=ON;");
  raw.exec("BEGIN IMMEDIATE");
  // v1 tables
  for (const ddl of SQLITE_DDL) raw.exec(ddl);
  // old-style v2 tables (without F1 composite FKs)
  raw.exec(`CREATE TABLE IF NOT EXISTS cg_operation (
    tenant_id TEXT NOT NULL, op_id TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('PENDING','COMMITTED','ABORTED_FINAL')),
    payload_digest TEXT NOT NULL, current_attempt_id TEXT, authorization_ref TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, op_id), FOREIGN KEY (tenant_id) REFERENCES tenants(id))`);
  raw.exec(`CREATE TABLE IF NOT EXISTS cg_operation_attempt (
    tenant_id TEXT NOT NULL, attempt_id TEXT NOT NULL, op_id TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('PENDING','COMMITTED','ABORTED','REJECTED')),
    payload_digest TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, attempt_id), UNIQUE (tenant_id, op_id, attempt_id),
    FOREIGN KEY (tenant_id, op_id) REFERENCES cg_operation(tenant_id, op_id))`);
  raw.exec(`CREATE TABLE IF NOT EXISTS cg_outbox (
    tenant_id TEXT NOT NULL, outbox_id TEXT NOT NULL, op_id TEXT NOT NULL, attempt_id TEXT NOT NULL, idempotency_key TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('NOT_DISPATCHED','DISPATCH_PENDING','DISPATCHED_UNKNOWN','EXTERNAL_SUCCESS_CONFIRMED','EXTERNAL_FAILURE_CONFIRMED')),
    executor_ref TEXT, last_error TEXT, provider_profile TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, outbox_id), UNIQUE (tenant_id, op_id),
    FOREIGN KEY (tenant_id, op_id) REFERENCES cg_operation(tenant_id, op_id),
    FOREIGN KEY (tenant_id, attempt_id) REFERENCES cg_operation_attempt(tenant_id, attempt_id))`);
  raw.exec(`CREATE TABLE IF NOT EXISTS cg_outcome_evidence (
    tenant_id TEXT NOT NULL, evidence_id TEXT NOT NULL, op_id TEXT NOT NULL, outbox_id TEXT NOT NULL, attempt_id TEXT NOT NULL, idempotency_key TEXT NOT NULL,
    source TEXT NOT NULL, provider_profile TEXT, lookup_result_json TEXT, observed_status TEXT NOT NULL, confidence TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, evidence_id), FOREIGN KEY (tenant_id, outbox_id) REFERENCES cg_outbox(tenant_id, outbox_id))`);
  raw.exec(`CREATE TABLE IF NOT EXISTS cg_recovery_audit (
    tenant_id TEXT NOT NULL, recovery_id TEXT NOT NULL, op_id TEXT NOT NULL, attempt_id TEXT NOT NULL, outbox_id TEXT NOT NULL, idempotency_key TEXT NOT NULL,
    previous_state TEXT NOT NULL, lookup_result_json TEXT, receiver_mode TEXT, resulting_state TEXT NOT NULL, recovery_decision TEXT NOT NULL, reason TEXT NOT NULL,
    actor_type TEXT NOT NULL, actor_id TEXT, created_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, recovery_id), FOREIGN KEY (tenant_id, outbox_id) REFERENCES cg_outbox(tenant_id, outbox_id))`);
  raw.exec(`CREATE TABLE IF NOT EXISTS cg_provider_capability (
    tenant_id TEXT NOT NULL, provider_id TEXT NOT NULL, declared_mode TEXT NOT NULL CHECK (declared_mode IN ('A','B','C')),
    supports_idempotency_declared INTEGER NOT NULL DEFAULT 0, supports_lookup_declared INTEGER NOT NULL DEFAULT 0,
    verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED', config_ref TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, provider_id), FOREIGN KEY (tenant_id) REFERENCES tenants(id))`);
  raw.prepare("INSERT INTO meta(key,value) VALUES(?,?)").run("schema_version", SCHEMA_VERSION_V2);
  raw.prepare("INSERT INTO tenants(id,name,status,created_at,updated_at,metadata) VALUES(?,?,?,?,?,?)").run("t1","Tenant","active","2026-01-01T00:00:00Z","2026-01-01T00:00:00Z","{}" );
  raw.exec("COMMIT");
  raw.close();

  assert.throws(() => openSqliteStorage(dbPath), /missing F1 cross-identity integrity constraints/);
  // DB not modified destructively: still v2, data still there
  const check = new DatabaseSync(dbPath);
  assert.equal(check.prepare("SELECT value FROM meta WHERE key='schema_version'").get().value, SCHEMA_VERSION_V2);
  assert.equal(check.prepare("SELECT COUNT(*) n FROM tenants").get().n, 1);
  check.close();
});

test("G047: v1->v2 migration produces corrected F1 constraints", () => {
  const { dbPath } = tmpDb("v1migrate.db");
  makeV1Db(dbPath);
  const db = openSqliteStorage(dbPath);
  // verify composite FK exists
  const fks = db.db.prepare("PRAGMA foreign_key_list('cg_outbox')").all();
  const groups = new Map();
  for (const r of fks) { const k=`${r.id}|${r.table}`; if(!groups.has(k)) groups.set(k,[]); groups.get(k).push(r); }
  const hasComposite = [...groups.values()].some((rows) => rows[0].table==='cg_operation_attempt' && rows.some(r=>r.from==='tenant_id') && rows.some(r=>r.from==='op_id') && rows.some(r=>r.from==='attempt_id'));
  assert.ok(hasComposite, 'expected composite FK on cg_outbox to cg_operation_attempt');
  db.close();
});

test("G047: fresh v2 reopen preserves corrected schema (guard passes)", () => {
  const { dbPath } = tmpDb("fresh.db");
  const db = openSqliteStorage(dbPath);
  db.close();
  const db2 = openSqliteStorage(dbPath);
  assert.equal(db2.db.prepare("SELECT value FROM meta WHERE key='schema_version'").get().value, SCHEMA_VERSION_V2);
  db2.close();
});
