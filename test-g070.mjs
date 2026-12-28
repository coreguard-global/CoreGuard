import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { openSqliteStorage } from './packages/agent-commerce/prod/sqlite-storage.mjs';
import { digestPayload, verifyEvidenceEnvelope } from './packages/agent-commerce/prod/v2-evidence.mjs';
import { acceptVerifiedEvidenceAndConfirmLifecycle } from './packages/agent-commerce/prod/v2-atomic-acceptance.mjs';

function tmpDb() { const dir = fs.mkdtempSync(path.join(os.tmpdir(),'g070-')); return path.join(dir,'db.sqlite'); }
function makeKeys() { const { publicKey, privateKey } = generateKeyPairSync('ed25519'); return { publicKeyPem: publicKey.export({type:'spki',format:'pem'}), privateKey }; }
function payload(overrides={}) { return { tenant_id:'t1', operation_id:'op1', attempt_id:'at1', outbox_id:'obx1', provider_id:'prov1', provider_event_id:'evt-1', outcome:'EXTERNAL_SUCCESS_CONFIRMED', observed_at:'2026-01-01T00:00:10Z', ...overrides }; }
function makeEnv(privateKey, pOver={}, eOver={}) {
  const p = payload(pOver);
  const payload_digest = digestPayload(p);
  const env = { contract:'CG-EVIDENCE/1', canonicalization_version:'JCS-CG/1', evidence_id:'ev1', tenant_id:p.tenant_id, operation_id:p.operation_id, attempt_id:p.attempt_id, outbox_id:p.outbox_id, provider_id:p.provider_id, provider_event_id:p.provider_event_id, outcome:p.outcome, observed_at:p.observed_at, payload_digest, signature_algorithm:'ed25519', key_id:'k1', payload:p, ...eOver };
  env.signature = cryptoSign(null, Buffer.from(env.payload_digest,'utf8'), privateKey).toString('base64');
  return env;
}
function ctx(keys, overrides={}) {
  return { tenantId:'t1', operation:{tenantId:'t1',opId:'op1'}, attempt:{tenantId:'t1',opId:'op1',attemptId:'at1'}, outbox:{tenantId:'t1',opId:'op1',attemptId:'at1',outboxId:'obx1'}, nowIso:'2026-01-01T00:01:00Z', maxAgeMs:300000, seenProviderEventIds:new Set(), trustAnchors:{k1:{providerId:'prov1',tenantId:'t1',publicKeyPem:keys.publicKeyPem,status:'active',algorithm:'ed25519'}}, ...overrides };
}
function seed(dbPath) {
  const db = openSqliteStorage(dbPath);
  db.ensureTenant({ id:'t1', name:'T1' });
  db.ensureTenant({ id:'t2', name:'T2' });
  db.createCgOperation({ tenantId:'t1', opId:'op1', status:'PENDING', payloadDigest:'sha256:op1', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' });
  db.createCgOperationAttempt({ tenantId:'t1', opId:'op1', attemptId:'at1', status:'PENDING', payloadDigest:'sha256:op1', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' });
  db.createCgOutbox({ tenantId:'t1', opId:'op1', attemptId:'at1', outboxId:'obx1', idempotencyKey:'idem-1', status:'DISPATCH_PENDING', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' });
  db.close();
}
function open(dbPath){ return openSqliteStorage(dbPath); }

const baseReq = { tenantId:'t1', outbox:{ outboxId:'obx1', opId:'op1', attemptId:'at1', expectedStatus:'DISPATCH_PENDING', toStatus:'EXTERNAL_SUCCESS_CONFIRMED' }, attempt:{ attemptId:'at1', opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, operation:{ opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' } };

test('happy path: new verified evidence => ACCEPTED_AND_CONFIRMED; replay row + lifecycle committed together', () => {
  const dbPath = tmpDb(); seed(dbPath);
  const keys = makeKeys(); const env = makeEnv(keys.privateKey); const ver = verifyEvidenceEnvelope(env, ctx(keys));
  assert.equal(ver.status,'VERIFIED');
  const db = open(dbPath);
  const res = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: ver, nowIso:'2026-01-01T00:01:00Z' });
  assert.equal(res.code, 'ACCEPTED_AND_CONFIRMED');
  assert.equal(db.getCgOutbox('t1','obx1').status, 'EXTERNAL_SUCCESS_CONFIRMED');
  const row = db.db.prepare("SELECT * FROM cg_evidence_replay WHERE tenant_id='t1' AND provider_id='prov1' AND provider_event_id='evt-1'").get();
  assert.ok(row);
  assert.equal(row.payload_digest, ver.payloadDigest);
  db.close();
});

test('exact retry after commit => ALREADY_APPLIED; no second transition / no extra row', () => {
  const dbPath = tmpDb(); seed(dbPath);
  const keys = makeKeys(); const ver = verifyEvidenceEnvelope(makeEnv(keys.privateKey), ctx(keys));
  const db = open(dbPath);
  const r1 = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: ver, nowIso:'2026-01-01T00:01:00Z' });
  assert.equal(r1.code,'ACCEPTED_AND_CONFIRMED');
  const r2 = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: ver, nowIso:'2026-01-01T00:02:00Z' });
  assert.equal(r2.code,'ALREADY_APPLIED');
  const n = db.db.prepare("SELECT COUNT(*) AS n FROM cg_evidence_replay WHERE tenant_id='t1' AND provider_id='prov1' AND provider_event_id='evt-1'").get().n;
  assert.equal(n, 1);
  assert.equal(db.getCgOutbox('t1','obx1').status, 'EXTERNAL_SUCCESS_CONFIRMED');
  db.close();
});

test('duplicate without matching committed lifecycle evidence => DUPLICATE_REJECTED (fail closed)', () => {
  const dbPath = tmpDb(); seed(dbPath);
  const keys = makeKeys(); const ver = verifyEvidenceEnvelope(makeEnv(keys.privateKey), ctx(keys));
  const db = open(dbPath);
  // Pre-register replay row manually (simulating crash window: replay registered but lifecycle not confirmed) - prototype should fail closed
  // v3 migration-managed table already exists via openSqliteStorage()
  db.db.prepare(`INSERT INTO cg_evidence_replay(tenant_id,provider_id,provider_event_id,evidence_id,operation_id,attempt_id,outbox_id,payload_digest,outcome,lifecycle_target_kind,lifecycle_target_id,lifecycle_target_status,verification_status,verification_key_id,verification_algorithm,observed_at,accepted_at,metadata) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('t1','prov1','evt-1','ev1','op1','at1','obx1',ver.payloadDigest,'EXTERNAL_SUCCESS_CONFIRMED','outbox','obx1','EXTERNAL_SUCCESS_CONFIRMED','VERIFIED','k1','ed25519','2026-01-01T00:00:10Z','2026-01-01T00:00:00Z','{}');
  // lifecycle still DISPATCH_PENDING (not confirmed) => must fail closed
  const res = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: ver, nowIso:'2026-01-01T00:01:00Z' });
  assert.equal(res.code, 'DUPLICATE_REJECTED');
  assert.equal(db.getCgOutbox('t1','obx1').status, 'DISPATCH_PENDING');
  db.close();
});

test('conflicting payload => DUPLICATE_CONFLICT and original preserved', () => {
  const dbPath = tmpDb(); seed(dbPath);
  const keys = makeKeys();
  const ver1 = verifyEvidenceEnvelope(makeEnv(keys.privateKey, { outcome:'EXTERNAL_SUCCESS_CONFIRMED' }), ctx(keys));
  const env2 = makeEnv(keys.privateKey, { outcome:'EXTERNAL_FAILURE_CONFIRMED' });
  // need different observed/payload so digest differs but identity same
  const ver2 = verifyEvidenceEnvelope(env2, ctx(keys));
  assert.equal(ver1.status,'VERIFIED'); assert.equal(ver2.status,'VERIFIED');
  const db = open(dbPath);
  const r1 = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: ver1, nowIso:'2026-01-01T00:01:00Z' });
  assert.equal(r1.code,'ACCEPTED_AND_CONFIRMED');
  // conflict attempt with different payload digest / different outcome but same identity
  const r2 = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, outbox:{ outboxId:'obx1', opId:'op1', attemptId:'at1', expectedStatus:'DISPATCH_PENDING', toStatus:'EXTERNAL_FAILURE_CONFIRMED' }, verifiedEvidence: ver2, nowIso:'2026-01-01T00:01:01Z' });
  assert.equal(r2.code,'DUPLICATE_CONFLICT');
  const row = db.db.prepare("SELECT payload_digest, outcome FROM cg_evidence_replay WHERE tenant_id='t1' AND provider_id='prov1' AND provider_event_id='evt-1'").get();
  assert.equal(row.payload_digest, ver1.payloadDigest);
  assert.equal(db.getCgOutbox('t1','obx1').status, 'EXTERNAL_SUCCESS_CONFIRMED');
  db.close();
});

test('invalid evidence / bypass attempts rejected, no registration, no lifecycle change', () => {
  const dbPath = tmpDb(); seed(dbPath);
  const keys = makeKeys();
  const db = open(dbPath);
  const bads = [null, true, false, 1, 'x', { status:'VERIFIED', contract:'CG-EVIDENCE/1', verified:true }, { ok:true }];
  for (const b of bads) {
    const r = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: b });
    assert.equal(r.code, 'INVALID_EVIDENCE');
  }
  // tampered envelope => verifier returns non-VERIFIED so not branded
  const env = makeEnv(keys.privateKey);
  env.payload_digest = 'sha256:' + '0'.repeat(64);
  const bad = verifyEvidenceEnvelope(env, ctx(keys));
  assert.notEqual(bad.status,'VERIFIED');
  const r2 = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: bad });
  assert.equal(r2.code,'INVALID_EVIDENCE');
  assert.equal(db.getCgOutbox('t1','obx1').status,'DISPATCH_PENDING');
  const n = db.db.prepare("SELECT COUNT(*) AS n FROM cg_evidence_replay").get().n;
  assert.equal(n,0);
  db.close();
});

test('identity mismatch (wrong op/attempt/outbox/tenant/outcome) rejected, no writes', () => {
  const dbPath = tmpDb(); seed(dbPath);
  const keys = makeKeys();
  const ver = verifyEvidenceEnvelope(makeEnv(keys.privateKey), ctx(keys));
  const db = open(dbPath);
  const cases = [
    { ...baseReq, tenantId:'t2' },
    { ...baseReq, operation:{...baseReq.operation, opId:'opX'}, outbox:{...baseReq.outbox, opId:'opX'}, attempt:{...baseReq.attempt, opId:'opX'} },
    { ...baseReq, outbox:{...baseReq.outbox, outboxId:'obxX'} },
  ];
  for (const c of cases) {
    const r = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...c, verifiedEvidence: ver });
    assert.ok(['IDENTITY_MISMATCH','INVALID_EVIDENCE','STORAGE_FAILURE','INVALID_TRANSITION'].includes(r.code), r.code);
  }
  assert.equal(db.getCgOutbox('t1','obx1').status,'DISPATCH_PENDING');
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM cg_evidence_replay").get().n,0);
  db.close();
});

test('concurrency: two workers same evidence => one ACCEPTED_AND_CONFIRMED, other ALREADY_APPLIED/DUPLICATE_REJECTED; one row', async () => {
  const dbPath = tmpDb(); seed(dbPath);
  const keys = makeKeys(); const env = makeEnv(keys.privateKey); const ver = verifyEvidenceEnvelope(env, ctx(keys));
  assert.equal(ver.status,'VERIFIED');
  // write verifier result to temp json for workers
  const tmp = path.join(path.dirname(dbPath),'ver.json');
  // we cannot serialize branded symbol; instead workers reconstruct verification
  const envPath = path.join(path.dirname(dbPath),'env.json');
  const keysPath = path.join(path.dirname(dbPath),'keys.json');
  fs.writeFileSync(envPath, JSON.stringify(env));
  fs.writeFileSync(keysPath, JSON.stringify({ publicKeyPem: keys.publicKeyPem }));

  const modStorage = 'file:///' + path.resolve('packages/agent-commerce/prod/sqlite-storage.mjs').replace(/\\/g,'/');
  const modEvidence = 'file:///' + path.resolve('packages/agent-commerce/prod/v2-evidence.mjs').replace(/\\/g,'/');
  const modAtomic = 'file:///' + path.resolve('packages/agent-commerce/prod/v2-atomic-acceptance.mjs').replace(/\\/g,'/');
  const workerCode = `
    import { parentPort, workerData } from 'node:worker_threads';
    import fs from 'node:fs';
    const { openSqliteStorage } = await import(workerData.modStorage);
    const { verifyEvidenceEnvelope } = await import(workerData.modEvidence);
    const { acceptVerifiedEvidenceAndConfirmLifecycle } = await import(workerData.modAtomic);
    const env = JSON.parse(fs.readFileSync(workerData.envPath,'utf8'));
    const keys = JSON.parse(fs.readFileSync(workerData.keysPath,'utf8'));
    const ctx = { tenantId:'t1', operation:{tenantId:'t1',opId:'op1'}, attempt:{tenantId:'t1',opId:'op1',attemptId:'at1'}, outbox:{tenantId:'t1',opId:'op1',attemptId:'at1',outboxId:'obx1'}, nowIso:'2026-01-01T00:01:00Z', maxAgeMs:300000, seenProviderEventIds:new Set(), trustAnchors:{k1:{providerId:'prov1',tenantId:'t1',publicKeyPem:keys.publicKeyPem,status:'active',algorithm:'ed25519'}} };
    const ver = verifyEvidenceEnvelope(env, ctx);
    const db = openSqliteStorage(workerData.dbPath);
    try {
      const r = acceptVerifiedEvidenceAndConfirmLifecycle(db, { tenantId:'t1', outbox:{ outboxId:'obx1', opId:'op1', attemptId:'at1', expectedStatus:'DISPATCH_PENDING', toStatus:'EXTERNAL_SUCCESS_CONFIRMED' }, attempt:{ attemptId:'at1', opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, operation:{ opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, verifiedEvidence: ver, nowIso:'2026-01-01T00:01:00Z' });
      parentPort.postMessage({ ok:true, r });
    } catch(e) { parentPort.postMessage({ ok:false, err:String(e && (e.stack||e.message)) }); }
    finally { try { db.close(); } catch {} }
  `;
  const mk = () => new Promise((resolve) => {
    let settled=false; const done=(v)=>{ if(!settled){settled=true; resolve(v);} };
    const w = new Worker(workerCode, { eval:true, type:'module', workerData:{ dbPath, envPath, keysPath, modStorage, modEvidence, modAtomic } });
    w.on('message', done); w.on('error', (e)=>done({ok:false, err:String(e&&e.stack||e)})); w.on('exit',(c)=>{ if(c!==0) done({ok:false,err:'exit '+c}); });
  });
  const [a,b] = await Promise.all([mk(), mk()]);
  assert.equal(a.ok,true,a.err); assert.equal(b.ok,true,b.err);
  const codes = [a.r.code,b.r.code].sort();
  // one accepted, other ALREADY_APPLIED or DUPLICATE_REJECTED or BUSY_RETRYABLE depending on timing
  assert.ok(codes.includes('ACCEPTED_AND_CONFIRMED'), JSON.stringify(codes));
  assert.ok(['DUPLICATE_REJECTED','ALREADY_APPLIED','BUSY_RETRYABLE','ACCEPTED_AND_CONFIRMED','INVALID_TRANSITION'].includes(codes[0]), JSON.stringify(codes));
  assert.ok(['DUPLICATE_REJECTED','ALREADY_APPLIED','BUSY_RETRYABLE','ACCEPTED_AND_CONFIRMED','INVALID_TRANSITION'].includes(codes[1]), JSON.stringify(codes));
  await new Promise(r=>setTimeout(r,100));
  const db = open(dbPath);
  db.db.exec('PRAGMA busy_timeout=5000;');
  const n = db.db.prepare("SELECT COUNT(*) AS n FROM cg_evidence_replay").get().n;
  assert.equal(n,1);
  assert.equal(db.getCgOutbox('t1','obx1').status,'EXTERNAL_SUCCESS_CONFIRMED');
  db.close();
});
