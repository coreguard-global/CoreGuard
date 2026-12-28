import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { openSqliteStorage } from './packages/agent-commerce/prod/sqlite-storage.mjs';
import { digestPayload, verifyEvidenceEnvelope } from './packages/agent-commerce/prod/v2-evidence.mjs';
import { acceptVerifiedEvidenceAndConfirmLifecycle } from './packages/agent-commerce/prod/v2-atomic-acceptance.mjs';

function tmpDb() { const dir = fs.mkdtempSync(path.join(os.tmpdir(),'g070e-')); return path.join(dir,'db.sqlite'); }
function makeKeys() { const { publicKey, privateKey } = generateKeyPairSync('ed25519'); return { publicKeyPem: publicKey.export({type:'spki',format:'pem'}), privateKey }; }
function payload(overrides={}) { return { tenant_id:'t1', operation_id:'op1', attempt_id:'at1', outbox_id:'obx1', provider_id:'prov1', provider_event_id:'evt-1', outcome:'EXTERNAL_SUCCESS_CONFIRMED', observed_at:'2026-01-01T00:00:10Z', ...overrides }; }
function makeEnv(privateKey, pOver={}, eOver={}) { const p = payload(pOver); const payload_digest = digestPayload(p); const env = { contract:'CG-EVIDENCE/1', canonicalization_version:'JCS-CG/1', evidence_id:'ev1', tenant_id:p.tenant_id, operation_id:p.operation_id, attempt_id:p.attempt_id, outbox_id:p.outbox_id, provider_id:p.provider_id, provider_event_id:p.provider_event_id, outcome:p.outcome, observed_at:p.observed_at, payload_digest, signature_algorithm:'ed25519', key_id:'k1', payload:p, ...eOver }; env.signature = cryptoSign(null, Buffer.from(env.payload_digest,'utf8'), privateKey).toString('base64'); return env; }
function ctx(keys, overrides={}) { return { tenantId:'t1', operation:{tenantId:'t1',opId:'op1'}, attempt:{tenantId:'t1',opId:'op1',attemptId:'at1'}, outbox:{tenantId:'t1',opId:'op1',attemptId:'at1',outboxId:'obx1'}, nowIso:'2026-01-01T00:01:00Z', maxAgeMs:300000, seenProviderEventIds:new Set(), trustAnchors:{k1:{providerId:'prov1',tenantId:'t1',publicKeyPem:keys.publicKeyPem,status:'active',algorithm:'ed25519'}}, ...overrides }; }
function seed(dbPath) { const db = openSqliteStorage(dbPath); db.ensureTenant({ id:'t1', name:'T1' }); db.ensureTenant({ id:'t2', name:'T2' }); db.createCgOperation({ tenantId:'t1', opId:'op1', status:'PENDING', payloadDigest:'sha256:op1', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' }); db.createCgOperationAttempt({ tenantId:'t1', opId:'op1', attemptId:'at1', status:'PENDING', payloadDigest:'sha256:op1', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' }); db.createCgOutbox({ tenantId:'t1', opId:'op1', attemptId:'at1', outboxId:'obx1', idempotencyKey:'idem-1', status:'DISPATCH_PENDING', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' }); db.close(); }
const baseReq = { tenantId:'t1', outbox:{ outboxId:'obx1', opId:'op1', attemptId:'at1', expectedStatus:'DISPATCH_PENDING', toStatus:'EXTERNAL_SUCCESS_CONFIRMED' }, attempt:{ attemptId:'at1', opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, operation:{ opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' } };

test('rollback (weaker simulation: exception hook) => no partial state', () => {
  const dbPath = tmpDb(); seed(dbPath);
  const keys = makeKeys(); const ver = verifyEvidenceEnvelope(makeEnv(keys.privateKey), ctx(keys));
  const db = openSqliteStorage(dbPath);
  // hook throws before commit after both writes - weaker than process crash, but checks tx rollback
  const res = (() => { try { return acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: ver, nowIso:'2026-01-01T00:01:00Z' }, { beforeCommit: () => { throw new Error('boom'); } }); } catch (e) { return { threw: e.message }; } })();
  // function catches and returns STORAGE_FAILURE
  assert.equal(res.code, 'STORAGE_FAILURE');
  assert.equal(db.getCgOutbox('t1','obx1').status, 'DISPATCH_PENDING');
  assert.equal(db.getCgOperation('t1','op1').status, 'PENDING');
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM cg_evidence_replay").get().n, 0);
  db.close();
});

test('busy/locked DB => deterministic BUSY_RETRYABLE, no acceptance reported', () => {
  const dbPath = tmpDb(); seed(dbPath);
  const keys = makeKeys(); const ver = verifyEvidenceEnvelope(makeEnv(keys.privateKey), ctx(keys));
  // ensure replay table exists before lock (so busy is from tx contention, not DDL)
  const setup = openSqliteStorage(dbPath);
  setup.db.exec(`CREATE TABLE IF NOT EXISTS cg_evidence_replay (tenant_id TEXT NOT NULL, provider_id TEXT NOT NULL, provider_event_id TEXT NOT NULL, evidence_id TEXT, operation_id TEXT, attempt_id TEXT, outbox_id TEXT, payload_digest TEXT, outcome TEXT, lifecycle_target_kind TEXT, lifecycle_target_id TEXT, lifecycle_target_status TEXT, accepted_at TEXT NOT NULL, PRIMARY KEY (tenant_id, provider_id, provider_event_id))`);
  setup.close();
  // hold a write lock from another connection
  const holder = new DatabaseSync(dbPath);
  holder.exec('PRAGMA busy_timeout=0;');
  holder.exec('BEGIN IMMEDIATE');
  holder.exec("INSERT INTO cg_operation(tenant_id, op_id, status, payload_digest, created_at, updated_at) VALUES('t2','lockop','PENDING','sha256:x','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')");
  const db = openSqliteStorage(dbPath);
  db.db.exec('PRAGMA busy_timeout=0;');
  const r = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: ver, nowIso:'2026-01-01T00:01:00Z' });
  assert.equal(r.code, 'BUSY_RETRYABLE');
  try { holder.exec('ROLLBACK'); } catch {}
  holder.close();
  // no acceptance / no replay (inspect after lock released)
  db.db.exec('PRAGMA busy_timeout=5000;');
  const n = db.db.prepare("SELECT COUNT(*) AS n FROM cg_evidence_replay").get().n;
  assert.equal(n, 0);
  assert.equal(db.getCgOutbox('t1','obx1').status, 'DISPATCH_PENDING');
  db.close();
});

test('same event id different tenant/provider do not collide (separate acceptance)', () => {
  const dbPath = tmpDb(); seed(dbPath);
  // seed t2
  const db = openSqliteStorage(dbPath);
  db.createCgOperation({ tenantId:'t2', opId:'op1', status:'PENDING', payloadDigest:'sha256:op1', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' });
  db.createCgOperationAttempt({ tenantId:'t2', opId:'op1', attemptId:'at1', status:'PENDING', payloadDigest:'sha256:op1', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' });
  db.createCgOutbox({ tenantId:'t2', opId:'op1', attemptId:'at1', outboxId:'obx1', idempotencyKey:'idem-2', status:'DISPATCH_PENDING', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' });
  db.close();
  const keys = makeKeys();
  // same provider_event_id but different tenant
  const env1 = makeEnv(keys.privateKey, { tenant_id:'t1', provider_event_id:'evt-same' });
  const env2 = makeEnv(keys.privateKey, { tenant_id:'t2', provider_event_id:'evt-same' });
  // sign with tenant-specific trust
  const ctx1 = { tenantId:'t1', operation:{tenantId:'t1',opId:'op1'}, attempt:{tenantId:'t1',opId:'op1',attemptId:'at1'}, outbox:{tenantId:'t1',opId:'op1',attemptId:'at1',outboxId:'obx1'}, nowIso:'2026-01-01T00:01:00Z', maxAgeMs:300000, seenProviderEventIds:new Set(), trustAnchors:{k1:{providerId:'prov1',tenantId:'t1',publicKeyPem:keys.publicKeyPem,status:'active',algorithm:'ed25519'}} };
  const ctx2 = { tenantId:'t2', operation:{tenantId:'t2',opId:'op1'}, attempt:{tenantId:'t2',opId:'op1',attemptId:'at1'}, outbox:{tenantId:'t2',opId:'op1',attemptId:'at1',outboxId:'obx1'}, nowIso:'2026-01-01T00:01:00Z', maxAgeMs:300000, seenProviderEventIds:new Set(), trustAnchors:{k1:{providerId:'prov1',tenantId:'t2',publicKeyPem:keys.publicKeyPem,status:'active',algorithm:'ed25519'}} };
  const ver1 = verifyEvidenceEnvelope(env1, ctx1); const ver2 = verifyEvidenceEnvelope(env2, ctx2);
  assert.equal(ver1.status,'VERIFIED'); assert.equal(ver2.status,'VERIFIED');
  const db2 = openSqliteStorage(dbPath);
  const r1 = acceptVerifiedEvidenceAndConfirmLifecycle(db2, { tenantId:'t1', outbox:{ outboxId:'obx1', opId:'op1', attemptId:'at1', expectedStatus:'DISPATCH_PENDING', toStatus:'EXTERNAL_SUCCESS_CONFIRMED' }, attempt:{ attemptId:'at1', opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, operation:{ opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, verifiedEvidence: ver1, nowIso:'2026-01-01T00:01:00Z' });
  const r2 = acceptVerifiedEvidenceAndConfirmLifecycle(db2, { tenantId:'t2', outbox:{ outboxId:'obx1', opId:'op1', attemptId:'at1', expectedStatus:'DISPATCH_PENDING', toStatus:'EXTERNAL_SUCCESS_CONFIRMED' }, attempt:{ attemptId:'at1', opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, operation:{ opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, verifiedEvidence: ver2, nowIso:'2026-01-01T00:01:00Z' });
  assert.equal(r1.code,'ACCEPTED_AND_CONFIRMED');
  assert.equal(r2.code,'ACCEPTED_AND_CONFIRMED');
  db2.close();
});
