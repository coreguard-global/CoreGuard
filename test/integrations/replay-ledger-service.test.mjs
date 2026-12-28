import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { once } from "node:events";
import { openSqliteStorage } from "../../packages/agent-commerce/prod/sqlite-storage.mjs";
import { digestPayload, verifyEvidenceEnvelope } from "../../packages/agent-commerce/prod/v2-evidence.mjs";

function tmpDir(){ return fs.mkdtempSync(path.join(os.tmpdir(),"cg-rlsvc-")); }
function freePort(){ return new Promise((resolve,reject)=>{ const s=net.createServer(); s.listen(0,"127.0.0.1",()=>{ const p=s.address().port; s.close(err=>err?reject(err):resolve(p)); }); }); }
function payload() { return { tenant_id:"t1", operation_id:"op1", attempt_id:"at1", outbox_id:"obx1", provider_id:"prov1", provider_event_id:"evt-1", outcome:"EXTERNAL_SUCCESS_CONFIRMED", observed_at:"2026-01-01T00:00:10Z" }; }
function ctx(publicKeyPem){ return { tenantId:"t1", operation:{tenantId:"t1",opId:"op1"}, attempt:{tenantId:"t1",opId:"op1",attemptId:"at1"}, outbox:{tenantId:"t1",opId:"op1",attemptId:"at1",outboxId:"obx1"}, nowIso:"2026-01-01T00:01:00Z", maxAgeMs:300000, seenProviderEventIds:[], trustAnchors:{k1:{providerId:"prov1",tenantId:"t1",publicKeyPem,status:"active",algorithm:"ed25519"}} }; }
const baseReq = { tenantId:"t1", outbox:{ outboxId:"obx1", opId:"op1", attemptId:"at1", expectedStatus:"DISPATCH_PENDING", toStatus:"EXTERNAL_SUCCESS_CONFIRMED" }, attempt:{ attemptId:"at1", opId:"op1", expectedStatus:"PENDING", toStatus:"COMMITTED" }, operation:{ opId:"op1", expectedStatus:"PENDING", toStatus:"COMMITTED" } };

function seed(dbPath){
  const db=openSqliteStorage(dbPath);
  db.ensureTenant({id:"t1",name:"T1"});
  db.createCgOperation({ tenantId:"t1", opId:"op1", status:"PENDING", payloadDigest:"sha256:op1", createdAt:"2026-01-01T00:00:00Z", updatedAt:"2026-01-01T00:00:00Z" });
  db.createCgOperationAttempt({ tenantId:"t1", opId:"op1", attemptId:"at1", status:"PENDING", payloadDigest:"sha256:op1", createdAt:"2026-01-01T00:00:00Z", updatedAt:"2026-01-01T00:00:00Z" });
  db.createCgOutbox({ tenantId:"t1", opId:"op1", attemptId:"at1", outboxId:"obx1", idempotencyKey:"idem-1", status:"DISPATCH_PENDING", createdAt:"2026-01-01T00:00:00Z", updatedAt:"2026-01-01T00:00:00Z" });
  db.close();
}

async function waitHealth(url, ms=5000){
  const start=Date.now();
  while(Date.now()-start<ms){
    try { const r=await fetch(url); if(r.ok) return await r.json(); } catch {}
    await new Promise(r=>setTimeout(r,100));
  }
  throw new Error("health timeout");
}

test("networked replay-ledger service (single-node): N processes over HTTP => 1 accepted, rest already_applied", async () => {
  const dir = tmpDir();
  const dbPath = path.join(dir,"db.sqlite");
  seed(dbPath);
  const port = await freePort();
  const svc = spawn(process.execPath, ["scripts/replay-ledger-service.mjs","--port",String(port),"--db",dbPath,"--host","127.0.0.1"], { cwd: process.cwd(), stdio:["ignore","pipe","pipe"] });
  let svcOut=""; svc.stdout.on("data",d=>svcOut+=d); svc.stderr.on("data",d=>svcOut+=d);
  try {
    await waitHealth(`http://127.0.0.1:${port}/health`);

    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const publicKeyPem = publicKey.export({type:"spki",format:"pem"});
    const p = payload();
    const payload_digest = digestPayload(p);
    const env = { contract:"CG-EVIDENCE/1", canonicalization_version:"JCS-CG/1", evidence_id:"ev1", tenant_id:p.tenant_id, operation_id:p.operation_id, attempt_id:p.attempt_id, outbox_id:p.outbox_id, provider_id:p.provider_id, provider_event_id:p.provider_event_id, outcome:p.outcome, observed_at:p.observed_at, payload_digest, signature_algorithm:"ed25519", key_id:"k1", payload:p };
    env.signature = cryptoSign(null, Buffer.from(env.payload_digest,"utf8"), privateKey).toString("base64");
    const ver = verifyEvidenceEnvelope(env, ctx(publicKeyPem));
    assert.equal(ver.status, "VERIFIED");

    const body = JSON.stringify({ ...baseReq, envelope: env, verificationContext: ctx(publicKeyPem), nowIso:"2026-01-01T00:01:00Z" });
    const worker = [
      'const body = process.argv[2];',
      'const url = process.argv[3];',
      'const r = await fetch(url, { method:"POST", headers:{"content-type":"application/json"}, body });',
      'const j = await r.json();',
      'console.log(JSON.stringify(j));'
    ].join("\n");
    const workerPath = path.join(dir,"worker.mjs");
    fs.writeFileSync(workerPath, worker);

    const N=6;
    const runs = await Promise.all(Array.from({length:N}, () => new Promise((resolve)=>{
      const c = spawn(process.execPath, [workerPath, body, `http://127.0.0.1:${port}/v1/accept`], { cwd: process.cwd(), stdio:["ignore","pipe","pipe"] });
      let out="", err=""; c.stdout.on("data",d=>out+=d); c.stderr.on("data",d=>err+=d);
      c.on("close",(code)=>resolve({code,out:out.trim(),err:err.trim()}));
    })));
    for(const r of runs){ assert.equal(r.code, 0, r.err+"|"+r.out); }
    const results = runs.map(r=>JSON.parse(r.out));
    const codes = results.map(r=>r.code).sort();
    assert.equal(codes.filter(c=>c==="ACCEPTED_AND_CONFIRMED").length, 1);
    assert.equal(codes.filter(c=>c==="ALREADY_APPLIED").length, N-1);

    const db = openSqliteStorage(dbPath);
    const n = db.db.prepare("SELECT COUNT(*) AS n FROM cg_evidence_replay WHERE tenant_id='t1' AND provider_id='prov1' AND provider_event_id='evt-1'").get().n;
    db.close();
    assert.equal(n, 1);
  } finally {
    svc.kill("SIGTERM");
    await new Promise(r=>svc.on("close",()=>r()));
  }
});
