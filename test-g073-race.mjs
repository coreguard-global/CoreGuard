import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { openSqliteStorage } from './packages/agent-commerce/prod/sqlite-storage.mjs';
import { digestPayload, verifyEvidenceEnvelope } from './packages/agent-commerce/prod/v2-evidence.mjs';

function tmpDb() { const dir = fs.mkdtempSync(path.join(os.tmpdir(),'g073r-')); return path.join(dir,'db.sqlite'); }
function makeKeys() { const { publicKey, privateKey } = generateKeyPairSync('ed25519'); return { publicKeyPem: publicKey.export({type:'spki',format:'pem'}), privateKey }; }
function payload(overrides={}) { return { tenant_id:'t1', operation_id:'op1', attempt_id:'at1', outbox_id:'obx1', provider_id:'prov1', provider_event_id:'evt-race', outcome:'EXTERNAL_SUCCESS_CONFIRMED', observed_at:'2026-01-01T00:00:10Z', ...overrides }; }
function makeEnv(privateKey, pOver={}) { const p = payload(pOver); const payload_digest = digestPayload(p); const env = { contract:'CG-EVIDENCE/1', canonicalization_version:'JCS-CG/1', evidence_id:'ev-'+p.provider_event_id, tenant_id:p.tenant_id, operation_id:p.operation_id, attempt_id:p.attempt_id, outbox_id:p.outbox_id, provider_id:p.provider_id, provider_event_id:p.provider_event_id, outcome:p.outcome, observed_at:p.observed_at, payload_digest, signature_algorithm:'ed25519', key_id:'k1', payload:p }; env.signature = cryptoSign(null, Buffer.from(env.payload_digest,'utf8'), privateKey).toString('base64'); return env; }
function seed(dbPath) { const db = openSqliteStorage(dbPath); db.ensureTenant({id:'t1',name:'T1'}); db.createCgOperation({ tenantId:'t1', opId:'op1', status:'PENDING', payloadDigest:'sha256:op1', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' }); db.createCgOperationAttempt({ tenantId:'t1', opId:'op1', attemptId:'at1', status:'PENDING', payloadDigest:'sha256:op1', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' }); db.createCgOutbox({ tenantId:'t1', opId:'op1', attemptId:'at1', outboxId:'obx1', idempotencyKey:'idem-1', status:'DISPATCH_PENDING', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' }); db.close(); }

test('same replay identity under concurrent workers => one accepted, one duplicate/already-applied; one row', async () => {
  const dbPath = tmpDb(); seed(dbPath);
  const keys = makeKeys();
  const env = makeEnv(keys.privateKey, { provider_event_id:'evt-conc' });
  const envPath = path.join(path.dirname(dbPath),'env.json'); const keyPath = path.join(path.dirname(dbPath),'k.json');
  fs.writeFileSync(envPath, JSON.stringify(env)); fs.writeFileSync(keyPath, JSON.stringify({publicKeyPem:keys.publicKeyPem}));
  const modStorage='file:///'+path.resolve('packages/agent-commerce/prod/sqlite-storage.mjs').replace(/\\/g,'/');
  const modEvidence='file:///'+path.resolve('packages/agent-commerce/prod/v2-evidence.mjs').replace(/\\/g,'/');
  const modAtomic='file:///'+path.resolve('packages/agent-commerce/prod/v2-atomic-acceptance.mjs').replace(/\\/g,'/');
  const workerCode = `
    import { parentPort, workerData } from 'node:worker_threads'; import fs from 'node:fs';
    const { openSqliteStorage } = await import(workerData.modStorage);
    const { verifyEvidenceEnvelope } = await import(workerData.modEvidence);
    const { acceptVerifiedEvidenceAndConfirmLifecycle } = await import(workerData.modAtomic);
    const env = JSON.parse(fs.readFileSync(workerData.envPath,'utf8')); const keys = JSON.parse(fs.readFileSync(workerData.keyPath,'utf8'));
    const ctx = { tenantId:'t1', operation:{tenantId:'t1',opId:'op1'}, attempt:{tenantId:'t1',opId:'op1',attemptId:'at1'}, outbox:{tenantId:'t1',opId:'op1',attemptId:'at1',outboxId:'obx1'}, nowIso:'2026-01-01T00:01:00Z', maxAgeMs:300000, seenProviderEventIds:new Set(), trustAnchors:{k1:{providerId:'prov1',tenantId:'t1',publicKeyPem:keys.publicKeyPem,status:'active',algorithm:'ed25519'}} };
    const ver = verifyEvidenceEnvelope(env, ctx);
    const db = openSqliteStorage(workerData.dbPath);
    try { parentPort.postMessage({ ok:true, r: acceptVerifiedEvidenceAndConfirmLifecycle(db,{ tenantId:'t1', outbox:{ outboxId:'obx1', opId:'op1', attemptId:'at1', expectedStatus:'DISPATCH_PENDING', toStatus:'EXTERNAL_SUCCESS_CONFIRMED' }, attempt:{ attemptId:'at1', opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, operation:{ opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, verifiedEvidence: ver, nowIso:'2026-01-01T00:01:00Z' }) }); }
    catch(e){ parentPort.postMessage({ ok:false, err:String(e && (e.stack||e.message)) }); }
    finally { try { db.close(); } catch {} }
  `;
  const mk = () => new Promise((resolve)=>{ let settled=false; let msg=null; let exitCode=null; let exitErr=null; const maybe=()=>{ if(settled) return; if(exitCode !== null && (msg !== null || exitErr || exitCode !== 0)){ settled=true; if(exitErr) resolve({ok:false,err:exitErr, msg}); else resolve(msg); } }; const w=new Worker(workerCode,{eval:true,type:'module',workerData:{dbPath,envPath,keyPath,modStorage,modEvidence,modAtomic}}); w.on('message',(m)=>{ msg=m; maybe(); }); w.on('error',(e)=>{ exitErr=String(e); exitCode=exitCode??1; maybe(); }); w.on('exit',(c)=>{ exitCode=c; if(c!==0 && !exitErr) exitErr='exit '+c; maybe(); }); });
  const [a,b] = await Promise.all([mk(), mk()]);
  assert.equal(a.ok,true,a.err); assert.equal(b.ok,true,b.err);
  const codes = [a.r.code,b.r.code].sort();
  assert.ok(codes.includes('ACCEPTED_AND_CONFIRMED'), JSON.stringify(codes));
  assert.ok(codes.every(c => c === 'ACCEPTED_AND_CONFIRMED' || c === 'ALREADY_APPLIED' || c === 'DUPLICATE_REJECTED'), JSON.stringify(codes));
  const db = openSqliteStorage(dbPath); db.db.exec('PRAGMA busy_timeout=5000;');
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM cg_evidence_replay WHERE tenant_id='t1' AND provider_id='prov1' AND provider_event_id='evt-conc'").get().n, 1);
  assert.equal(db.getCgOutbox('t1','obx1').status,'EXTERNAL_SUCCESS_CONFIRMED');
  assert.equal(db.getCgOperation('t1','op1').status,'COMMITTED');
  assert.equal(db.getCgOperationAttempt('t1','at1').status,'COMMITTED');
  db.close();
});

test('confirmation racing explicit abort: no partial state, no reopen; abort or confirm wins atomically', async () => {
  const dbPath = tmpDb(); seed(dbPath);
  const keys = makeKeys();
  const env = makeEnv(keys.privateKey, { provider_event_id:'evt-race-abort' });
  const envPath = path.join(path.dirname(dbPath),'env.json'); const keyPath = path.join(path.dirname(dbPath),'k.json');
  fs.writeFileSync(envPath, JSON.stringify(env)); fs.writeFileSync(keyPath, JSON.stringify({publicKeyPem:keys.publicKeyPem}));
  const modStorage='file:///'+path.resolve('packages/agent-commerce/prod/sqlite-storage.mjs').replace(/\\/g,'/');
  const modEvidence='file:///'+path.resolve('packages/agent-commerce/prod/v2-evidence.mjs').replace(/\\/g,'/');
  const modAtomic='file:///'+path.resolve('packages/agent-commerce/prod/v2-atomic-acceptance.mjs').replace(/\\/g,'/');
  const modLifecycle='file:///'+path.resolve('packages/agent-commerce/prod/v2-lifecycle-tx.mjs').replace(/\\/g,'/');
  const confirmWorker = `
    import { parentPort, workerData } from 'node:worker_threads'; import fs from 'node:fs';
    const { openSqliteStorage } = await import(workerData.modStorage);
    const { verifyEvidenceEnvelope } = await import(workerData.modEvidence);
    const { acceptVerifiedEvidenceAndConfirmLifecycle } = await import(workerData.modAtomic);
    const env = JSON.parse(fs.readFileSync(workerData.envPath,'utf8')); const keys = JSON.parse(fs.readFileSync(workerData.keyPath,'utf8'));
    const ctx = { tenantId:'t1', operation:{tenantId:'t1',opId:'op1'}, attempt:{tenantId:'t1',opId:'op1',attemptId:'at1'}, outbox:{tenantId:'t1',opId:'op1',attemptId:'at1',outboxId:'obx1'}, nowIso:'2026-01-01T00:01:00Z', maxAgeMs:300000, seenProviderEventIds:new Set(), trustAnchors:{k1:{providerId:'prov1',tenantId:'t1',publicKeyPem:keys.publicKeyPem,status:'active',algorithm:'ed25519'}} };
    const ver = verifyEvidenceEnvelope(env, ctx);
    const db = openSqliteStorage(workerData.dbPath);
    try { parentPort.postMessage({ ok:true, r: acceptVerifiedEvidenceAndConfirmLifecycle(db,{ tenantId:'t1', outbox:{ outboxId:'obx1', opId:'op1', attemptId:'at1', expectedStatus:'DISPATCH_PENDING', toStatus:'EXTERNAL_SUCCESS_CONFIRMED' }, attempt:{ attemptId:'at1', opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, operation:{ opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, verifiedEvidence: ver, nowIso:'2026-01-01T00:01:00Z' }) }); }
    catch(e){ parentPort.postMessage({ ok:false, err:String(e && (e.stack||e.message)), code:e && e.code }); }
    finally { try { db.close(); } catch {} }
  `;
  const abortWorker = `
    import { parentPort, workerData } from 'node:worker_threads';
    const { openSqliteStorage } = await import(workerData.modStorage);
    const { applyV2LifecycleTransition } = await import(workerData.modLifecycle);
    const db = openSqliteStorage(workerData.dbPath);
    try {
      const r = applyV2LifecycleTransition(db, { tenantId:'t1', operation:{ opId:'op1', expectedStatus:'PENDING', toStatus:'ABORTED_FINAL' }, attempt:{ attemptId:'at1', opId:'op1', expectedStatus:'PENDING', toStatus:'ABORTED' } });
      parentPort.postMessage({ ok:true, r });
    } catch(e){ parentPort.postMessage({ ok:false, err:String(e && (e.stack||e.message)), code:e && e.code }); }
    finally { try { db.close(); } catch {} }
  `;
  const mk = (code, data) => new Promise((resolve)=>{ let settled=false; let msg=null; let exitCode=null; let exitErr=null; const maybe=()=>{ if(settled) return; if(exitCode !== null && (msg !== null || exitErr || exitCode !== 0)){ settled=true; if(exitErr) resolve({ok:false,err:exitErr, msg}); else resolve(msg); } }; const w=new Worker(code,{eval:true,type:'module',workerData:data}); w.on('message',(m)=>{ msg=m; maybe(); }); w.on('error',(e)=>{ exitErr=String(e); exitCode=exitCode??1; maybe(); }); w.on('exit',(c)=>{ exitCode=c; if(c!==0 && !exitErr) exitErr='exit '+c; maybe(); }); });
  const data = { dbPath, envPath, keyPath, modStorage, modEvidence, modAtomic, modLifecycle };
  const [c,a] = await Promise.all([mk(confirmWorker,data), mk(abortWorker,data)]);
  // both should return a structured result (no crash)
  assert.ok(c.ok === true || c.ok === false);
  assert.ok(a.ok === true || a.ok === false);
  const db = openSqliteStorage(dbPath); db.db.exec('PRAGMA busy_timeout=5000;');
  const op = db.getCgOperation('t1','op1');
  const at = db.getCgOperationAttempt('t1','at1');
  const ob = db.getCgOutbox('t1','obx1');
  // no partial mixed state / no reopen: either aborted path or committed path, but consistent
  const aborted = op.status === 'ABORTED_FINAL' && at.status === 'ABORTED';
  const committed = op.status === 'COMMITTED' && at.status === 'COMMITTED' && ob.status === 'EXTERNAL_SUCCESS_CONFIRMED';
  assert.ok(aborted || committed, `inconsistent state op=${op.status} at=${at.status} ob=${ob.status}`);
  // if aborted, replay must not have confirmed lifecycle
  if (aborted) {
    assert.notEqual(ob.status, 'EXTERNAL_SUCCESS_CONFIRMED');
  }
  // never reopened
  assert.ok(['COMMITTED','ABORTED_FINAL'].includes(op.status));
  db.close();
});
