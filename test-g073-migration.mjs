import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openSqliteStorage } from './packages/agent-commerce/prod/sqlite-storage.mjs';
import { SQLITE_DDL, SQLITE_V2_DDL, SCHEMA_VERSION_V2 } from './packages/agent-commerce/prod/schema.mjs';

function tmpDb() { const dir = fs.mkdtempSync(path.join(os.tmpdir(),'g073m-')); return path.join(dir,'db.sqlite'); }

test('existing v2 DB migrates to v3 on reopen and preserves data', () => {
  const dbPath = tmpDb();
  const raw = new DatabaseSync(dbPath);
  raw.exec('PRAGMA foreign_keys=ON;');
  raw.exec('BEGIN IMMEDIATE');
  for (const ddl of [...SQLITE_DDL, ...SQLITE_V2_DDL]) raw.exec(ddl);
  raw.prepare("INSERT INTO meta(key,value) VALUES(?,?)").run('schema_version', SCHEMA_VERSION_V2);
  raw.prepare("INSERT INTO tenants(id,name,status,created_at,updated_at,metadata) VALUES(?,?,?,?,?,?)").run('t1','Tenant 1','active','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z','{}');
  raw.prepare("INSERT INTO cg_operation(tenant_id,op_id,status,payload_digest,current_attempt_id,authorization_ref,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)")
    .run('t1','op1','PENDING','d',null,null,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
  raw.exec('COMMIT');
  raw.close();

  const db = openSqliteStorage(dbPath);
  assert.equal(db.db.prepare("SELECT value FROM meta WHERE key='schema_version'").get().value, 'cgcp-prod/3');
  // v2 data preserved
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM tenants WHERE id='t1'").get().n, 1);
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM cg_operation WHERE op_id='op1'").get().n, 1);
  // v3 tables exist
  const names = db.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name);
  assert.ok(names.includes('cg_evidence_replay'));
  assert.ok(names.includes('cg_evidence_verification_log'));
  db.close();

  // reopen
  const db2 = openSqliteStorage(dbPath);
  assert.equal(db2.db.prepare("SELECT value FROM meta WHERE key='schema_version'").get().value, 'cgcp-prod/3');
  assert.equal(db2.db.prepare("SELECT COUNT(*) AS n FROM cg_operation WHERE op_id='op1'").get().n, 1);
  db2.close();
});
