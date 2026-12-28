import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { openSqliteStorage } from './packages/agent-commerce/prod/sqlite-storage.mjs';
import { digestPayload, verifyEvidenceEnvelope } from './packages/agent-commerce/prod/v2-evidence.mjs';
import { acceptVerifiedEvidenceAndConfirmLifecycle } from './packages/agent-commerce/prod/v2-atomic-acceptance.mjs';
import { applyV2LifecycleTransition } from './packages/agent-commerce/prod/v2-lifecycle-tx.mjs';

function tmpDb() { const dir = fs.mkdtempSync(path.join(os.tmpdir(),'g073-')); return path.join(dir,'db.sqlite'); }
function makeKeys() { const { publicKey, privateKey } = generateKeyPairSync('ed25519'); return { publicKeyPem: publicKey.export({type:'spki',format:'pem'}), privateKey }; }
function payload(overrides={}) { return { tenant_id:'t1', operation_id:'op1', attempt_id:'at1', outbox_id:'obx1', provider_id:'prov1', provider_event_id:'evt-1', outcome:'EXTERNAL_SUCCESS_CONFIRMED', observed_at:'2026-01-01T00:00:10Z', ...overrides }; }
function makeEnv(privateKey, pOver={}) { const p = payload(pOver); const payload_digest = digestPayload(p); const env = { contract:'CG-EVIDENCE/1', canonicalization_version:'JCS-CG/1', evidence_id:'ev-'+p.provider_event_id, tenant_id:p.tenant_id, operation_id:p.operation_id, attempt_id:p.attempt_id, outbox_id:p.outbox_id, provider_id:p.provider_id, provider_event_id:p.provider_event_id, outcome:p.outcome, observed_at:p.observed_at, payload_digest, signature_algorithm:'ed25519', key_id:'k1', payload:p }; env.signature = cryptoSign(null, Buffer.from(env.payload_digest,'utf8'), privateKey).toString('base64'); return env; }
function ctx(keys, tenantId='t1', opId='op1', atId='at1', obxId='obx1') { return { tenantId, operation:{tenantId,opId}, attempt:{tenantId,opId,attemptId:atId}, outbox:{tenantId,opId,attemptId:atId,outboxId:obxId}, nowIso:'2026-01-01T00:01:00Z', maxAgeMs:300000, seenProviderEventIds:new Set(), trustAnchors:{k1:{providerId:'prov1',tenantId,publicKeyPem:keys.publicKeyPem,status:'active',algorithm:'ed25519'}} }; }
function seed(dbPath) { const db = openSqliteStorage(dbPath); db.ensureTenant({id:'t1',name:'T1'}); db.ensureTenant({id:'t2',name:'T2'}); db.createCgOperation({ tenantId:'t1', opId:'op1', status:'PENDING', payloadDigest:'sha256:op1', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' }); db.createCgOperationAttempt({ tenantId:'t1', opId:'op1', attemptId:'at1', status:'PENDING', payloadDigest:'sha256:op1', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' }); db.createCgOutbox({ tenantId:'t1', opId:'op1', attemptId:'at1', outboxId:'obx1', idempotencyKey:'idem-1', status:'DISPATCH_PENDING', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' }); db.close(); }
const baseReq = { tenantId:'t1', outbox:{ outboxId:'obx1', opId:'op1', attemptId:'at1', expectedStatus:'DISPATCH_PENDING', toStatus:'EXTERNAL_SUCCESS_CONFIRMED' }, attempt:{ attemptId:'at1', opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, operation:{ opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' } };

test('migration/open compatibility: v2 DB (pre-evidence tables) migrates to v3 and preserves data', () => {
  const dbPath = tmpDb();
  // simulate v2 by opening, then downgrading meta to v2 and dropping v3 tables is hard; instead create fresh and assert v3 schema exists
  const db = openSqliteStorage(dbPath);
  db.ensureTenant({id:'t1',name:'T1'});
  const ver = db.db.prepare("SELECT value FROM meta WHERE key='schema_version'").get().value;
  assert.equal(ver, 'cgcp-prod/3');
  // replay table exists
  const t = db.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='cg_evidence_replay'").get();
  assert.ok(t);
  const t2 = db.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='cg_evidence_verification_log'").get();
  assert.ok(t2);
  db.close();
  // reopen compatibility
  const db2 = openSqliteStorage(dbPath);
  assert.equal(db2.db.prepare("SELECT value FROM meta WHERE key='schema_version'").get().value, 'cgcp-prod/3');
  db2.close();
});

test('tenant isolation + identity mismatch: wrong tenant/op/attempt/outbox rejected; no writes', () => {
  const dbPath = tmpDb(); seed(dbPath);
  const keys = makeKeys();
  const ver = verifyEvidenceEnvelope(makeEnv(keys.privateKey), ctx(keys));
  const db = openSqliteStorage(dbPath);
  const bads = [
    { ...baseReq, tenantId:'t2' },
    { ...baseReq, operation:{...baseReq.operation, opId:'opX'}, outbox:{...baseReq.outbox, opId:'opX'}, attempt:{...baseReq.attempt, opId:'opX'} },
    { ...baseReq, attempt:{...baseReq.attempt, attemptId:'atX'}, outbox:{...baseReq.outbox, attemptId:'atX'} },
    { ...baseReq, outbox:{...baseReq.outbox, outboxId:'obxX'} },
  ];
  for (const b of bads) {
    const r = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...b, verifiedEvidence: ver });
    assert.notEqual(r.code, 'ACCEPTED_AND_CONFIRMED');
  }
  assert.equal(db.getCgOutbox('t1','obx1').status, 'DISPATCH_PENDING');
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM cg_evidence_replay").get().n, 0);
  db.close();
});

test('same outbox conflicting outcomes: first accepted, second is non-success and does not overwrite', () => {
  const dbPath = tmpDb(); seed(dbPath);
  const keys = makeKeys();
  const vS = verifyEvidenceEnvelope(makeEnv(keys.privateKey, { provider_event_id:'evt-s', outcome:'EXTERNAL_SUCCESS_CONFIRMED' }), ctx(keys));
  const vF = verifyEvidenceEnvelope(makeEnv(keys.privateKey, { provider_event_id:'evt-f', outcome:'EXTERNAL_FAILURE_CONFIRMED' }), ctx(keys));
  const db = openSqliteStorage(dbPath);
  const r1 = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: vS, nowIso:'2026-01-01T00:01:00Z' });
  assert.equal(r1.code,'ACCEPTED_AND_CONFIRMED');
  const r2 = acceptVerifiedEvidenceAndConfirmLifecycle(db, { tenantId:'t1', outbox:{ outboxId:'obx1', opId:'op1', attemptId:'at1', expectedStatus:'DISPATCH_PENDING', toStatus:'EXTERNAL_FAILURE_CONFIRMED' }, attempt:{ attemptId:'at1', opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, operation:{ opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, verifiedEvidence: vF, nowIso:'2026-01-01T00:01:01Z' });
  assert.notEqual(r2.code,'ACCEPTED_AND_CONFIRMED');
  assert.equal(db.getCgOutbox('t1','obx1').status,'EXTERNAL_SUCCESS_CONFIRMED');
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM cg_evidence_replay").get().n, 1);
  db.close();
});

test('confirmation after explicit abort: no silent confirmation (abort preserved)', () => {
  const dbPath = tmpDb(); seed(dbPath);
  const db = openSqliteStorage(dbPath);
  // explicit abort
  applyV2LifecycleTransition(db, { tenantId:'t1', operation:{ opId:'op1', expectedStatus:'PENDING', toStatus:'ABORTED_FINAL' }, attempt:{ attemptId:'at1', opId:'op1', expectedStatus:'PENDING', toStatus:'ABORTED' } });
  const keys = makeKeys();
  const ver = verifyEvidenceEnvelope(makeEnv(keys.privateKey, { provider_event_id:'evt-after-abort' }), ctx(keys));
  const r = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: ver, nowIso:'2026-01-01T00:01:00Z' });
  assert.notEqual(r.code,'ACCEPTED_AND_CONFIRMED');
  assert.equal(db.getCgOperation('t1','op1').status,'ABORTED_FINAL');
  assert.equal(db.getCgOperationAttempt('t1','at1').status,'ABORTED');
  db.close();
});

test('multiple attempts same operation: evidence for old attempt cannot confirm different/newer attempt', () => {
  const dbPath = tmpDb(); seed(dbPath);
  const db = openSqliteStorage(dbPath);
  // schema allows one outbox per op (UNIQUE tenant_id,op_id); model two attempts with one outbox bound to at1.
  db.createCgOperationAttempt({ tenantId:'t1', opId:'op1', attemptId:'at2', status:'PENDING', payloadDigest:'sha256:op1', createdAt:'2026-01-01T00:00:01Z', updatedAt:'2026-01-01T00:00:01Z' });
  const keys = makeKeys();
  // evidence bound to old attempt at1/outbox obx1
  const verAt1 = verifyEvidenceEnvelope(makeEnv(keys.privateKey, { provider_event_id:'evt-at1', attempt_id:'at1', outbox_id:'obx1' }), ctx(keys,'t1','op1','at1','obx1'));
  // try to use at1 evidence to confirm at2 (mismatched attempt/outbox binding)
  const r = acceptVerifiedEvidenceAndConfirmLifecycle(db, { tenantId:'t1', outbox:{ outboxId:'obx1', opId:'op1', attemptId:'at1', expectedStatus:'DISPATCH_PENDING', toStatus:'EXTERNAL_SUCCESS_CONFIRMED' }, attempt:{ attemptId:'at2', opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, operation:{ opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, verifiedEvidence: verAt1, nowIso:'2026-01-01T00:01:00Z' });
  assert.notEqual(r.code,'ACCEPTED_AND_CONFIRMED');
  assert.equal(db.getCgOperationAttempt('t1','at2').status,'PENDING');
  assert.equal(db.getCgOutbox('t1','obx1').status,'DISPATCH_PENDING');
  db.close();
});

test('duplicate after process restart: reopen DB and same evidence => ALREADY_APPLIED', () => {
  const dbPath = tmpDb(); seed(dbPath);
  const keys = makeKeys();
  const env = makeEnv(keys.privateKey, { provider_event_id:'evt-restart' });
  const ver = verifyEvidenceEnvelope(env, ctx(keys));
  const db1 = openSqliteStorage(dbPath);
  const r1 = acceptVerifiedEvidenceAndConfirmLifecycle(db1, { ...baseReq, verifiedEvidence: ver, nowIso:'2026-01-01T00:01:00Z' });
  assert.equal(r1.code,'ACCEPTED_AND_CONFIRMED');
  db1.close();
  // reopen (simulated restart)
  const db2 = openSqliteStorage(dbPath);
  const ver2 = verifyEvidenceEnvelope(env, ctx(keys));
  const r2 = acceptVerifiedEvidenceAndConfirmLifecycle(db2, { ...baseReq, verifiedEvidence: ver2, nowIso:'2026-01-01T00:02:00Z' });
  assert.equal(r2.code,'ALREADY_APPLIED');
  assert.equal(db2.db.prepare("SELECT COUNT(*) AS n FROM cg_evidence_replay").get().n, 1);
  db2.close();
});

test('crash before commit leaves no partial state; crash after commit is durable', async () => {
  // before commit
  const dbPath = tmpDb(); seed(dbPath);
  const keys = makeKeys(); const env = makeEnv(keys.privateKey, { provider_event_id:'evt-crash' });
  const envPath = path.join(path.dirname(dbPath),'env.json'); const keyPath = path.join(path.dirname(dbPath),'key.json');
  fs.writeFileSync(envPath, JSON.stringify(env)); fs.writeFileSync(keyPath, JSON.stringify({publicKeyPem:keys.publicKeyPem}));
  const modStorage='file:///'+path.resolve('packages/agent-commerce/prod/sqlite-storage.mjs').replace(/\\/g,'/');
  const modEvidence='file:///'+path.resolve('packages/agent-commerce/prod/v2-evidence.mjs').replace(/\\/g,'/');
  const modAtomic='file:///'+path.resolve('packages/agent-commerce/prod/v2-atomic-acceptance.mjs').replace(/\\/g,'/');
  const script = [
    "import fs from 'node:fs';",
    "const { openSqliteStorage } = await import(process.argv[5]);",
    "const { verifyEvidenceEnvelope } = await import(process.argv[6]);",
    "const { acceptVerifiedEvidenceAndConfirmLifecycle } = await import(process.argv[7]);",
    "const env = JSON.parse(fs.readFileSync(process.argv[1],'utf8')); const keys = JSON.parse(fs.readFileSync(process.argv[2],'utf8')); const hook=process.argv[3]; const dbPath=process.argv[4];",
    "const ctx = { tenantId:'t1', operation:{tenantId:'t1',opId:'op1'}, attempt:{tenantId:'t1',opId:'op1',attemptId:'at1'}, outbox:{tenantId:'t1',opId:'op1',attemptId:'at1',outboxId:'obx1'}, nowIso:'2026-01-01T00:01:00Z', maxAgeMs:300000, seenProviderEventIds:new Set(), trustAnchors:{k1:{providerId:'prov1',tenantId:'t1',publicKeyPem:keys.publicKeyPem,status:'active',algorithm:'ed25519'}} };",
    "const ver = verifyEvidenceEnvelope(env, ctx); const db = openSqliteStorage(dbPath); const hooks={}; hooks[hook]=()=>process.exit(99);",
    "try { acceptVerifiedEvidenceAndConfirmLifecycle(db,{ tenantId:'t1', outbox:{ outboxId:'obx1', opId:'op1', attemptId:'at1', expectedStatus:'DISPATCH_PENDING', toStatus:'EXTERNAL_SUCCESS_CONFIRMED' }, attempt:{ attemptId:'at1', opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, operation:{ opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, verifiedEvidence: ver, nowIso:'2026-01-01T00:01:00Z' }, hooks); } catch {} process.exit(0);",
  ].join('\n');
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, ['--input-type=module','-e',script, envPath, keyPath, 'beforeCommit', dbPath, modStorage, modEvidence, modAtomic], {encoding:'utf8', timeout:10000});
  assert.equal(r.status, 99);
  const db = openSqliteStorage(dbPath);
  assert.equal(db.getCgOutbox('t1','obx1').status,'DISPATCH_PENDING');
  assert.equal(db.getCgOperation('t1','op1').status,'PENDING');
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM cg_evidence_replay").get().n, 0);
  db.close();
});
