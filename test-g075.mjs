import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { openSqliteStorage } from './packages/agent-commerce/prod/sqlite-storage.mjs';
import { digestPayload, verifyEvidenceEnvelope } from './packages/agent-commerce/prod/v2-evidence.mjs';
import { acceptVerifiedEvidenceAndConfirmLifecycle } from './packages/agent-commerce/prod/v2-atomic-acceptance.mjs';
import { applyV2LifecycleTransition } from './packages/agent-commerce/prod/v2-lifecycle-tx.mjs';

function tmpDb() { const dir = fs.mkdtempSync(path.join(os.tmpdir(),'g075-')); return path.join(dir,'db.sqlite'); }
function makeKeys() { const { publicKey, privateKey } = generateKeyPairSync('ed25519'); return { publicKeyPem: publicKey.export({type:'spki',format:'pem'}), privateKey }; }
function payload(overrides={}) { return { tenant_id:'t1', operation_id:'op1', attempt_id:'at1', outbox_id:'obx1', provider_id:'prov1', provider_event_id:'evt-1', outcome:'EXTERNAL_SUCCESS_CONFIRMED', observed_at:'2026-01-01T00:00:10Z', ...overrides }; }
function makeEnv(privateKey, pOver={}) { const p = payload(pOver); const payload_digest = digestPayload(p); const env = { contract:'CG-EVIDENCE/1', canonicalization_version:'JCS-CG/1', evidence_id:'ev-'+p.provider_event_id, tenant_id:p.tenant_id, operation_id:p.operation_id, attempt_id:p.attempt_id, outbox_id:p.outbox_id, provider_id:p.provider_id, provider_event_id:p.provider_event_id, outcome:p.outcome, observed_at:p.observed_at, payload_digest, signature_algorithm:'ed25519', key_id:'k1', payload:p }; env.signature = cryptoSign(null, Buffer.from(env.payload_digest,'utf8'), privateKey).toString('base64'); return env; }
function ctx(keys, tenantId='t1', opId='op1', atId='at1', obxId='obx1') { return { tenantId, operation:{tenantId,opId}, attempt:{tenantId,opId,attemptId:atId}, outbox:{tenantId,opId,attemptId:atId,outboxId:obxId}, nowIso:'2026-01-01T00:01:00Z', maxAgeMs:300000, seenProviderEventIds:new Set(), trustAnchors:{k1:{providerId:'prov1',tenantId,publicKeyPem:keys.publicKeyPem,status:'active',algorithm:'ed25519'}} }; }
function seed(dbPath) { const db = openSqliteStorage(dbPath); db.ensureTenant({id:'t1',name:'T1'}); db.ensureTenant({id:'t2',name:'T2'}); db.createCgOperation({ tenantId:'t1', opId:'op1', status:'PENDING', payloadDigest:'sha256:op1', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' }); db.createCgOperationAttempt({ tenantId:'t1', opId:'op1', attemptId:'at1', status:'PENDING', payloadDigest:'sha256:op1', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' }); db.createCgOutbox({ tenantId:'t1', opId:'op1', attemptId:'at1', outboxId:'obx1', idempotencyKey:'idem-1', status:'DISPATCH_PENDING', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' }); db.close(); }
const baseReq = { tenantId:'t1', outbox:{ outboxId:'obx1', opId:'op1', attemptId:'at1', expectedStatus:'DISPATCH_PENDING', toStatus:'EXTERNAL_SUCCESS_CONFIRMED' }, attempt:{ attemptId:'at1', opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, operation:{ opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' } };

test('F-001 accepted evidence emits durable audit row atomically', () => {
  const dbPath = tmpDb(); seed(dbPath); const keys = makeKeys();
  const ver = verifyEvidenceEnvelope(makeEnv(keys.privateKey,{provider_event_id:'evt-a1'}), ctx(keys));
  const db = openSqliteStorage(dbPath);
  const r = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: ver, nowIso:'2026-01-01T00:01:00Z' });
  assert.equal(r.code,'ACCEPTED_AND_CONFIRMED'); assert.equal(r.audit.persisted,true);
  const logs = db.db.prepare("SELECT * FROM cg_evidence_verification_log WHERE tenant_id='t1'").all();
  assert.equal(logs.length,1);
  assert.equal(logs[0].event_type,'ACCEPTED');
  assert.equal(logs[0].result_code,'ACCEPTED_AND_CONFIRMED');
  assert.equal(logs[0].verification_status,'VERIFIED');
  db.close();
});

test('F-001 duplicate/conflict emit durable audit rows without lifecycle mutation', () => {
  const dbPath = tmpDb(); seed(dbPath); const keys = makeKeys();
  const v1 = verifyEvidenceEnvelope(makeEnv(keys.privateKey,{provider_event_id:'evt-d1'}), ctx(keys));
  const db = openSqliteStorage(dbPath);
  const r1 = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: v1, nowIso:'2026-01-01T00:01:00Z' });
  assert.equal(r1.code,'ACCEPTED_AND_CONFIRMED');
  const r2 = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: v1, nowIso:'2026-01-01T00:01:01Z' });
  assert.equal(r2.code,'ALREADY_APPLIED'); assert.equal(r2.audit.persisted,true);
  // conflict: same identity different payload digest
  const env2 = makeEnv(keys.privateKey,{provider_event_id:'evt-d1', observed_at:'2026-01-01T00:00:11Z'});
  // same provider_event_id but different observed_at => different payload digest
  const vConflict = verifyEvidenceEnvelope(env2, ctx(keys));
  // need to allow it as verified but different digest; verifier will pass since it's a different envelope
  const r3 = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: vConflict, nowIso:'2026-01-01T00:01:02Z' });
  assert.equal(r3.code,'DUPLICATE_CONFLICT'); assert.equal(r3.audit.persisted,true);
  const logs = db.db.prepare("SELECT event_type,result_code FROM cg_evidence_verification_log WHERE tenant_id='t1' ORDER BY rowid").all();
  assert.deepEqual(logs.map(l=>l.event_type), ['ACCEPTED','DUPLICATE','DUPLICATE_CONFLICT']);
  // lifecycle unchanged
  assert.equal(db.getCgOutbox('t1','obx1').status,'EXTERNAL_SUCCESS_CONFIRMED');
  db.close();
});

test('F-001 invalid/identity mismatch emit durable audit rows with no lifecycle side effects', () => {
  const dbPath = tmpDb(); seed(dbPath); const keys = makeKeys();
  const db = openSqliteStorage(dbPath);
  const bad = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: { nope:true } });
  assert.equal(bad.code,'INVALID_EVIDENCE'); assert.equal(bad.audit.persisted,true);
  const ver = verifyEvidenceEnvelope(makeEnv(keys.privateKey,{provider_event_id:'evt-idm'}), ctx(keys));
  const mismatch = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, tenantId:'t1', operation:{...baseReq.operation, opId:'opX'}, outbox:{...baseReq.outbox, opId:'opX'}, attempt:{...baseReq.attempt, opId:'opX'}, verifiedEvidence: ver });
  assert.equal(mismatch.code,'IDENTITY_MISMATCH'); assert.equal(mismatch.audit.persisted,true);
  const logs = db.db.prepare("SELECT event_type,result_code FROM cg_evidence_verification_log WHERE tenant_id='t1' ORDER BY rowid").all();
  assert.ok(logs.some(l=>l.event_type==='REJECTED_INVALID_EVIDENCE'));
  assert.ok(logs.some(l=>l.event_type==='REJECTED_IDENTITY_MISMATCH'));
  assert.equal(db.getCgOutbox('t1','obx1').status,'DISPATCH_PENDING');
  db.close();
});

test('F-001 explicit-abort conflict is audited and does not confirm lifecycle', () => {
  const dbPath = tmpDb(); seed(dbPath); const keys = makeKeys();
  const db = openSqliteStorage(dbPath);
  applyV2LifecycleTransition(db, { tenantId:'t1', operation:{ opId:'op1', expectedStatus:'PENDING', toStatus:'ABORTED_FINAL' }, attempt:{ attemptId:'at1', opId:'op1', expectedStatus:'PENDING', toStatus:'ABORTED' } });
  const ver = verifyEvidenceEnvelope(makeEnv(keys.privateKey,{provider_event_id:'evt-abx'}), ctx(keys));
  const r = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: ver, nowIso:'2026-01-01T00:01:00Z' });
  assert.equal(r.code,'INVALID_TRANSITION'); assert.equal(r.audit.persisted,true);
  const logs = db.db.prepare("SELECT event_type,result_code FROM cg_evidence_verification_log WHERE tenant_id='t1' ORDER BY rowid DESC LIMIT 1").all();
  assert.equal(logs[0].event_type,'REJECTED_EXPLICIT_ABORT_CONFLICT');
  assert.equal(db.getCgOperation('t1','op1').status,'ABORTED_FINAL');
  db.close();
});

test('F-002 v3 reopen fails closed when required table/index missing', () => {
  const dbPath = tmpDb(); const db = openSqliteStorage(dbPath); db.close();
  const raw = new DatabaseSync(dbPath);
  raw.exec("DROP TABLE cg_evidence_verification_log");
  raw.close();
  assert.throws(() => openSqliteStorage(dbPath), /schema integrity error|required table missing/);
});

test('F-003 DB CHECK rejects invalid outcome on replay insert', () => {
  const dbPath = tmpDb(); seed(dbPath); const db = openSqliteStorage(dbPath);
  assert.throws(() => {
    db.db.prepare(`INSERT INTO cg_evidence_replay(tenant_id,provider_id,provider_event_id,evidence_id,operation_id,attempt_id,outbox_id,payload_digest,outcome,lifecycle_target_kind,lifecycle_target_id,lifecycle_target_status,verification_status,verification_key_id,verification_algorithm,observed_at,accepted_at,metadata)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('t1','prov1','evt-x','evx','op1','at1','obx1','sha256:'+'0'.repeat(64),'NOT_A_REAL_OUTCOME','outbox','obx1','EXTERNAL_SUCCESS_CONFIRMED','VERIFIED','k1','ed25519','2026-01-01T00:00:10Z','2026-01-01T00:01:00Z','{}');
  }, /CHECK constraint failed|constraint/);
  db.close();
});

test('F-004 malformed required fields return INVALID_EVIDENCE (not STORAGE_FAILURE)', () => {
  const dbPath = tmpDb(); seed(dbPath); const keys = makeKeys();
  const ver = verifyEvidenceEnvelope(makeEnv(keys.privateKey,{provider_event_id:'evt-shape'}), ctx(keys));
  const bad = { ...ver, payloadDigest: null };
  const db = openSqliteStorage(dbPath);
  const r = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: bad, nowIso:'2026-01-01T00:01:00Z' });
  assert.equal(r.code,'INVALID_EVIDENCE');
  assert.notEqual(r.code,'STORAGE_FAILURE');
  db.close();
});
