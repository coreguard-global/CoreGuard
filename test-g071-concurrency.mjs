import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { openSqliteStorage } from './packages/agent-commerce/prod/sqlite-storage.mjs';
import { digestPayload, verifyEvidenceEnvelope } from './packages/agent-commerce/prod/v2-evidence.mjs';
import { acceptVerifiedEvidenceAndConfirmLifecycle } from './packages/agent-commerce/prod/v2-atomic-acceptance.mjs';

function tmpDb() { const dir = fs.mkdtempSync(path.join(os.tmpdir(),'g071-')); return path.join(dir,'db.sqlite'); }
function makeKeys() { const { publicKey, privateKey } = generateKeyPairSync('ed25519'); return { publicKeyPem: publicKey.export({type:'spki',format:'pem'}), privateKey }; }
function makeEnv(privateKey, p) { const payload_digest = digestPayload(p); const env = { contract:'CG-EVIDENCE/1', canonicalization_version:'JCS-CG/1', evidence_id:'ev-'+p.provider_event_id, tenant_id:p.tenant_id, operation_id:p.operation_id, attempt_id:p.attempt_id, outbox_id:p.outbox_id, provider_id:p.provider_id, provider_event_id:p.provider_event_id, outcome:p.outcome, observed_at:p.observed_at, payload_digest, signature_algorithm:'ed25519', key_id:'k1', payload:p }; env.signature = cryptoSign(null, Buffer.from(env.payload_digest,'utf8'), privateKey).toString('base64'); return env; }
function ctx(keys, tenantId='t1') { return { tenantId, operation:{tenantId,opId:'op1'}, attempt:{tenantId,opId:'op1',attemptId:'at1'}, outbox:{tenantId,opId:'op1',attemptId:'at1',outboxId:'obx1'}, nowIso:'2026-01-01T00:01:00Z', maxAgeMs:300000, seenProviderEventIds:new Set(), trustAnchors:{k1:{providerId:'prov1',tenantId,publicKeyPem:keys.publicKeyPem,status:'active',algorithm:'ed25519'}} }; }
function seed(dbPath) { const db = openSqliteStorage(dbPath); db.ensureTenant({ id:'t1', name:'T1' }); db.createCgOperation({ tenantId:'t1', opId:'op1', status:'PENDING', payloadDigest:'sha256:op1', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' }); db.createCgOperationAttempt({ tenantId:'t1', opId:'op1', attemptId:'at1', status:'PENDING', payloadDigest:'sha256:op1', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' }); db.createCgOutbox({ tenantId:'t1', opId:'op1', attemptId:'at1', outboxId:'obx1', idempotencyKey:'idem-1', status:'DISPATCH_PENDING', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' }); db.close(); }
const baseReq = { tenantId:'t1', outbox:{ outboxId:'obx1', opId:'op1', attemptId:'at1', expectedStatus:'DISPATCH_PENDING', toStatus:'EXTERNAL_SUCCESS_CONFIRMED' }, attempt:{ attemptId:'at1', opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, operation:{ opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' } };

test('two distinct verified events (different provider_event_id) confirming same op concurrently => at most one commits', async () => {
  const dbPath = tmpDb(); seed(dbPath);
  const keys = makeKeys();
  const p1 = { tenant_id:'t1', operation_id:'op1', attempt_id:'at1', outbox_id:'obx1', provider_id:'prov1', provider_event_id:'evt-A', outcome:'EXTERNAL_SUCCESS_CONFIRMED', observed_at:'2026-01-01T00:00:10Z' };
  const p2 = { ...p1, provider_event_id:'evt-B' };
  const env1 = makeEnv(keys.privateKey, p1); const env2 = makeEnv(keys.privateKey, p2);
  const envPath1 = path.join(path.dirname(dbPath),'e1.json'); const envPath2 = path.join(path.dirname(dbPath),'e2.json');
  const keyPath = path.join(path.dirname(dbPath),'k.json');
  fs.writeFileSync(envPath1, JSON.stringify(env1)); fs.writeFileSync(envPath2, JSON.stringify(env2)); fs.writeFileSync(keyPath, JSON.stringify({publicKeyPem:keys.publicKeyPem}));
  const modStorage='file:///'+path.resolve('packages/agent-commerce/prod/sqlite-storage.mjs').replace(/\\/g,'/');
  const modEvidence='file:///'+path.resolve('packages/agent-commerce/prod/v2-evidence.mjs').replace(/\\/g,'/');
  const modAtomic='file:///'+path.resolve('packages/agent-commerce/prod/v2-atomic-acceptance.mjs').replace(/\\/g,'/');
  const workerCode = `
    import { parentPort, workerData } from 'node:worker_threads'; import fs from 'node:fs';
    const { openSqliteStorage } = await import(workerData.modStorage);
    const { verifyEvidenceEnvelope } = await import(workerData.modEvidence);
    const { acceptVerifiedEvidenceAndConfirmLifecycle } = await import(workerData.modAtomic);
    const env = JSON.parse(fs.readFileSync(workerData.envPath,'utf8'));
    const keys = JSON.parse(fs.readFileSync(workerData.keyPath,'utf8'));
    const ctx = { tenantId:'t1', operation:{tenantId:'t1',opId:'op1'}, attempt:{tenantId:'t1',opId:'op1',attemptId:'at1'}, outbox:{tenantId:'t1',opId:'op1',attemptId:'at1',outboxId:'obx1'}, nowIso:'2026-01-01T00:01:00Z', maxAgeMs:300000, seenProviderEventIds:new Set(), trustAnchors:{k1:{providerId:'prov1',tenantId:'t1',publicKeyPem:keys.publicKeyPem,status:'active',algorithm:'ed25519'}} };
    const ver = verifyEvidenceEnvelope(env, ctx);
    const db = openSqliteStorage(workerData.dbPath);
    try { parentPort.postMessage({ ok:true, ver:ver.status, r: acceptVerifiedEvidenceAndConfirmLifecycle(db, { tenantId:'t1', outbox:{ outboxId:'obx1', opId:'op1', attemptId:'at1', expectedStatus:'DISPATCH_PENDING', toStatus:'EXTERNAL_SUCCESS_CONFIRMED' }, attempt:{ attemptId:'at1', opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, operation:{ opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, verifiedEvidence: ver, nowIso:'2026-01-01T00:01:00Z' }) }); }
    catch(e){ parentPort.postMessage({ ok:false, err:String(e && (e.stack||e.message)) }); }
    finally { try { db.close(); } catch {} }
  `;
  const mk = (envPath) => new Promise((resolve)=>{ let settled=false; let msg=null; let exitCode=null; let exitErr=null; const maybe=()=>{ if(settled) return; if(exitCode !== null && (msg !== null || exitErr || exitCode !== 0)){ settled=true; if(exitErr) resolve({ok:false,err:exitErr,msg}); else resolve(msg); } }; const w=new Worker(workerCode,{eval:true,type:'module',workerData:{dbPath,envPath,keyPath,modStorage,modEvidence,modAtomic}}); w.on('message',(m)=>{ msg=m; maybe(); }); w.on('error',(e)=>{ exitErr=String(e); exitCode=exitCode??1; maybe(); }); w.on('exit',(c)=>{ exitCode=c; if(c!==0 && !exitErr) exitErr='exit '+c; maybe(); }); });
  const [a,b] = await Promise.all([mk(envPath1), mk(envPath2)]);
  assert.equal(a.ok,true,a.err); assert.equal(b.ok,true,b.err);
  const codes = [a.r.code,b.r.code].sort();
  // exactly one should succeed; other must be deterministic non-success (conflict/invalid_transition/busy)
  assert.equal(codes.filter(c=>c==='ACCEPTED_AND_CONFIRMED').length, 1, JSON.stringify(codes));
  assert.ok(['INVALID_TRANSITION','BUSY_RETRYABLE','DUPLICATE_REJECTED','STORAGE_FAILURE'].includes(codes[0]) || codes[0]==='ACCEPTED_AND_CONFIRMED', JSON.stringify(codes));
  await new Promise(r=>setTimeout(r,100));
  const db = openSqliteStorage(dbPath);
  db.db.exec('PRAGMA busy_timeout=5000;');
  const replayCount = db.db.prepare("SELECT COUNT(*) AS n FROM cg_evidence_replay").get().n;
  // at most 1 replay row may have been committed as the accepted confirmation
  assert.equal(replayCount, 1, 'only winning evidence may be registered+committed');
  assert.equal(db.getCgOutbox('t1','obx1').status, 'EXTERNAL_SUCCESS_CONFIRMED');
  assert.equal(db.getCgOperation('t1','op1').status, 'COMMITTED');
  db.close();
});

test('same operation, conflicting outcome evidence (success vs failure) => only first terminal outcome commits', async () => {
  const dbPath = tmpDb(); seed(dbPath);
  const keys = makeKeys();
  const pSuccess = { tenant_id:'t1', operation_id:'op1', attempt_id:'at1', outbox_id:'obx1', provider_id:'prov1', provider_event_id:'evt-S', outcome:'EXTERNAL_SUCCESS_CONFIRMED', observed_at:'2026-01-01T00:00:10Z' };
  const pFail = { tenant_id:'t1', operation_id:'op1', attempt_id:'at1', outbox_id:'obx1', provider_id:'prov1', provider_event_id:'evt-F', outcome:'EXTERNAL_FAILURE_CONFIRMED', observed_at:'2026-01-01T00:00:11Z' };
  const vS = verifyEvidenceEnvelope(makeEnv(keys.privateKey, pSuccess), ctx(keys));
  const vF = verifyEvidenceEnvelope(makeEnv(keys.privateKey, pFail), ctx(keys));
  assert.equal(vS.status,'VERIFIED'); assert.equal(vF.status,'VERIFIED');
  await new Promise(r=>setTimeout(r,100));
  const db = openSqliteStorage(dbPath);
  const r1 = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: vS, nowIso:'2026-01-01T00:01:00Z' });
  assert.equal(r1.code,'ACCEPTED_AND_CONFIRMED');
  // second conflicting outcome must not overwrite
  const r2 = acceptVerifiedEvidenceAndConfirmLifecycle(db, { tenantId:'t1', outbox:{ outboxId:'obx1', opId:'op1', attemptId:'at1', expectedStatus:'DISPATCH_PENDING', toStatus:'EXTERNAL_FAILURE_CONFIRMED' }, attempt:{ attemptId:'at1', opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, operation:{ opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, verifiedEvidence: vF, nowIso:'2026-01-01T00:01:01Z' });
  assert.notEqual(r2.code, 'ACCEPTED_AND_CONFIRMED');
  assert.ok(['INVALID_TRANSITION','DUPLICATE_REJECTED','IDENTITY_MISMATCH','INVALID_EVIDENCE','STORAGE_FAILURE'].includes(r2.code), r2.code);
  assert.equal(db.getCgOutbox('t1','obx1').status, 'EXTERNAL_SUCCESS_CONFIRMED');
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM cg_evidence_replay").get().n, 1);
  db.close();
});

test('confirmation after explicit abort is rejected (no incompatible terminal overwrite)', () => {
  const dbPath = tmpDb(); seed(dbPath);
  const db = openSqliteStorage(dbPath);
  // explicit abort operation/attempt
  db.updateCgOperation('t1','op1',{ status:'ABORTED_FINAL' });
  db.updateCgOperationAttemptStatus('t1','at1','ABORTED');
  const keys = makeKeys();
  const p = { tenant_id:'t1', operation_id:'op1', attempt_id:'at1', outbox_id:'obx1', provider_id:'prov1', provider_event_id:'evt-abort', outcome:'EXTERNAL_SUCCESS_CONFIRMED', observed_at:'2026-01-01T00:00:10Z' };
  const ver = verifyEvidenceEnvelope(makeEnv(keys.privateKey, p), ctx(keys));
  const r = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: ver, nowIso:'2026-01-01T00:01:00Z' });
  assert.notEqual(r.code,'ACCEPTED_AND_CONFIRMED');
  assert.equal(db.getCgOperation('t1','op1').status,'ABORTED_FINAL');
  db.close();
});
