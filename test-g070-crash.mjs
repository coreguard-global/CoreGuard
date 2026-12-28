import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { openSqliteStorage } from './packages/agent-commerce/prod/sqlite-storage.mjs';
import { digestPayload, verifyEvidenceEnvelope } from './packages/agent-commerce/prod/v2-evidence.mjs';
import { acceptVerifiedEvidenceAndConfirmLifecycle } from './packages/agent-commerce/prod/v2-atomic-acceptance.mjs';

function tmpDb() { const dir = fs.mkdtempSync(path.join(os.tmpdir(),'g070c-')); return path.join(dir,'db.sqlite'); }
function makeKeys() { const { publicKey, privateKey } = generateKeyPairSync('ed25519'); return { publicKeyPem: publicKey.export({type:'spki',format:'pem'}), privateKey }; }
function payload(overrides={}) { return { tenant_id:'t1', operation_id:'op1', attempt_id:'at1', outbox_id:'obx1', provider_id:'prov1', provider_event_id:'evt-1', outcome:'EXTERNAL_SUCCESS_CONFIRMED', observed_at:'2026-01-01T00:00:10Z', ...overrides }; }
function makeEnv(privateKey, pOver={}, eOver={}) {
  const p = payload(pOver);
  const payload_digest = digestPayload(p);
  const env = { contract:'CG-EVIDENCE/1', canonicalization_version:'JCS-CG/1', evidence_id:'ev1', tenant_id:p.tenant_id, operation_id:p.operation_id, attempt_id:p.attempt_id, outbox_id:p.outbox_id, provider_id:p.provider_id, provider_event_id:p.provider_event_id, outcome:p.outcome, observed_at:p.observed_at, payload_digest, signature_algorithm:'ed25519', key_id:'k1', payload:p, ...eOver };
  env.signature = cryptoSign(null, Buffer.from(env.payload_digest,'utf8'), privateKey).toString('base64');
  return env;
}
function ctx(keys) { return { tenantId:'t1', operation:{tenantId:'t1',opId:'op1'}, attempt:{tenantId:'t1',opId:'op1',attemptId:'at1'}, outbox:{tenantId:'t1',opId:'op1',attemptId:'at1',outboxId:'obx1'}, nowIso:'2026-01-01T00:01:00Z', maxAgeMs:300000, seenProviderEventIds:new Set(), trustAnchors:{k1:{providerId:'prov1',tenantId:'t1',publicKeyPem:keys.publicKeyPem,status:'active',algorithm:'ed25519'}} }; }
function seed(dbPath) {
  const db = openSqliteStorage(dbPath);
  db.ensureTenant({ id:'t1', name:'T1' });
  db.createCgOperation({ tenantId:'t1', opId:'op1', status:'PENDING', payloadDigest:'sha256:op1', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' });
  db.createCgOperationAttempt({ tenantId:'t1', opId:'op1', attemptId:'at1', status:'PENDING', payloadDigest:'sha256:op1', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' });
  db.createCgOutbox({ tenantId:'t1', opId:'op1', attemptId:'at1', outboxId:'obx1', idempotencyKey:'idem-1', status:'DISPATCH_PENDING', createdAt:'2026-01-01T00:00:00Z', updatedAt:'2026-01-01T00:00:00Z' });
  db.close();
}

function runCrashScenario(hookName) {
  const dbPath = tmpDb(); seed(dbPath);
  const keys = makeKeys(); const env = makeEnv(keys.privateKey);
  const envPath = path.join(path.dirname(dbPath),'env.json');
  const keyPath = path.join(path.dirname(dbPath),'key.json');
  fs.writeFileSync(envPath, JSON.stringify(env));
  fs.writeFileSync(keyPath, JSON.stringify({ publicKeyPem: keys.publicKeyPem }));

  const modStorage = 'file:///' + path.resolve('packages/agent-commerce/prod/sqlite-storage.mjs').replace(/\\/g,'/');
  const modEvidence = 'file:///' + path.resolve('packages/agent-commerce/prod/v2-evidence.mjs').replace(/\\/g,'/');
  const modAtomic = 'file:///' + path.resolve('packages/agent-commerce/prod/v2-atomic-acceptance.mjs').replace(/\\/g,'/');
  const script = `
    import fs from 'node:fs';
    const { openSqliteStorage } = await import(process.argv[5]);
    const { verifyEvidenceEnvelope } = await import(process.argv[6]);
    const { acceptVerifiedEvidenceAndConfirmLifecycle } = await import(process.argv[7]);
    const env = JSON.parse(fs.readFileSync(process.argv[1],'utf8'));
    const keys = JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
    const hookName = process.argv[3];
    const dbPath = process.argv[4];
    const ctx = { tenantId:'t1', operation:{tenantId:'t1',opId:'op1'}, attempt:{tenantId:'t1',opId:'op1',attemptId:'at1'}, outbox:{tenantId:'t1',opId:'op1',attemptId:'at1',outboxId:'obx1'}, nowIso:'2026-01-01T00:01:00Z', maxAgeMs:300000, seenProviderEventIds:new Set(), trustAnchors:{k1:{providerId:'prov1',tenantId:'t1',publicKeyPem:keys.publicKeyPem,status:'active',algorithm:'ed25519'}} };
    const ver = verifyEvidenceEnvelope(env, ctx);
    const db = openSqliteStorage(dbPath);
    const hooks = {};
    hooks[hookName] = () => { process.exit(99); };
    try {
      acceptVerifiedEvidenceAndConfirmLifecycle(db, { tenantId:'t1', outbox:{ outboxId:'obx1', opId:'op1', attemptId:'at1', expectedStatus:'DISPATCH_PENDING', toStatus:'EXTERNAL_SUCCESS_CONFIRMED' }, attempt:{ attemptId:'at1', opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, operation:{ opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, verifiedEvidence: ver, nowIso:'2026-01-01T00:01:00Z' }, hooks);
    } catch (e) { /* ignore */ }
    process.exit(0);
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script, envPath, keyPath, hookName, dbPath, modStorage, modEvidence, modAtomic], { encoding:'utf8', timeout: 10000 });
  return { dbPath, exitCode: r.status, stdout: r.stdout, stderr: r.stderr, keys, env };
}

function inspect(dbPath) {
  const db = openSqliteStorage(dbPath);
  const outbox = db.getCgOutbox('t1','obx1');
  const op = db.getCgOperation('t1','op1');
  const attempt = db.getCgOperationAttempt('t1','at1');
  let replay = null;
  try { replay = db.db.prepare("SELECT * FROM cg_evidence_replay WHERE tenant_id='t1' AND provider_id='prov1' AND provider_event_id='evt-1'").get() || null; } catch { replay = null; }
  db.close();
  return { outbox, op, attempt, replay };
}

for (const hookName of ['beforeBegin','afterReplayInsertBeforeLifecycle','afterLifecycleUpdateBeforeCommit','beforeCommit']) {
  test(`crash fault-injection at ${hookName} => no partial committed state (atomic invariant holds)`, () => {
    const { dbPath, exitCode } = runCrashScenario(hookName);
    // process.exit(99) means hook fired (or exited 0 if hook not fired)
    const st = inspect(dbPath);
    const replayExists = !!st.replay;
    const outboxConfirmed = st.outbox.status === 'EXTERNAL_SUCCESS_CONFIRMED';
    const opCommitted = st.op.status === 'COMMITTED';
    const attemptCommitted = st.attempt.status === 'COMMITTED';
    // invariant: either all committed or none committed
    const anyLifecycle = outboxConfirmed || opCommitted || attemptCommitted;
    const allLifecycle = outboxConfirmed && opCommitted && attemptCommitted;
    assert.equal(replayExists && !allLifecycle, false, `partial: replay=${replayExists} outbox=${st.outbox.status} op=${st.op.status} attempt=${st.attempt.status}`);
    assert.equal(!replayExists && anyLifecycle, false, `partial: replay=${replayExists} outbox=${st.outbox.status} op=${st.op.status} attempt=${st.attempt.status}`);
    // for before-commit hooks we expect no commit
    assert.equal(replayExists, false, 'replay should not be durable before commit');
    assert.equal(outboxConfirmed, false);
    assert.equal(opCommitted, false);
    assert.equal(attemptCommitted, false);
  });
}

test('crash after commit but before return => both durable; retry returns ALREADY_APPLIED', () => {
  const { dbPath, keys, env } = runCrashScenario('afterCommitBeforeReturn');
  const st = inspect(dbPath);
  assert.equal(!!st.replay, true);
  assert.equal(st.outbox.status, 'EXTERNAL_SUCCESS_CONFIRMED');
  assert.equal(st.op.status, 'COMMITTED');
  assert.equal(st.attempt.status, 'COMMITTED');
  // retry
  const db = openSqliteStorage(dbPath);
  const ver = verifyEvidenceEnvelope(env, ctx(keys));
  const r = acceptVerifiedEvidenceAndConfirmLifecycle(db, { tenantId:'t1', outbox:{ outboxId:'obx1', opId:'op1', attemptId:'at1', expectedStatus:'DISPATCH_PENDING', toStatus:'EXTERNAL_SUCCESS_CONFIRMED' }, attempt:{ attemptId:'at1', opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, operation:{ opId:'op1', expectedStatus:'PENDING', toStatus:'COMMITTED' }, verifiedEvidence: ver, nowIso:'2026-01-01T00:02:00Z' });
  assert.equal(r.code, 'ALREADY_APPLIED');
  const n = db.db.prepare("SELECT COUNT(*) AS n FROM cg_evidence_replay").get().n;
  assert.equal(n, 1);
  db.close();
});
