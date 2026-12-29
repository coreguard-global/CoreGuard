#!/usr/bin/env node
/**
 * failover-restart-demo.mjs
 * Free local failover simulation (single-node restart against same durable SQLite store).
 * NOT multi-region, NOT consensus, NOT HA cluster.
 */
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import net from "node:net";
import { spawn } from "node:child_process";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { openSqliteStorage } from "../packages/agent-commerce/prod/sqlite-storage.mjs";
import { digestPayload, verifyEvidenceEnvelope } from "../packages/agent-commerce/prod/v2-evidence.mjs";

function arg(name){ const i=process.argv.indexOf(name); return i>=0 ? process.argv[i+1] : undefined; }
const outDir = path.resolve(arg("--out") || "artifacts/failover-demo");
fs.mkdirSync(outDir,{recursive:true});
function freePort(){ return new Promise((resolve,reject)=>{ const s=net.createServer(); s.listen(0,"127.0.0.1",()=>{ const p=s.address().port; s.close(err=>err?reject(err):resolve(p)); }); }); }
async function waitHealth(url, ms=5000){ const start=Date.now(); while(Date.now()-start<ms){ try { const r=await fetch(url); if(r.ok) return await r.json(); } catch {} await new Promise(r=>setTimeout(r,100)); } throw new Error("health timeout"); }
function payload() { return { tenant_id:"t1", operation_id:"op1", attempt_id:"at1", outbox_id:"obx1", provider_id:"prov1", provider_event_id:"evt-1", outcome:"EXTERNAL_SUCCESS_CONFIRMED", observed_at:"2026-01-01T00:00:10Z" }; }
function ctx(publicKeyPem){ return { tenantId:"t1", operation:{tenantId:"t1",opId:"op1"}, attempt:{tenantId:"t1",opId:"op1",attemptId:"at1"}, outbox:{tenantId:"t1",opId:"op1",attemptId:"at1",outboxId:"obx1"}, nowIso:"2026-01-01T00:01:00Z", maxAgeMs:300000, seenProviderEventIds:[], trustAnchors:{k1:{providerId:"prov1",tenantId:"t1",publicKeyPem,status:"active",algorithm:"ed25519"}} }; }
const baseReq = { tenantId:"t1", outbox:{ outboxId:"obx1", opId:"op1", attemptId:"at1", expectedStatus:"DISPATCH_PENDING", toStatus:"EXTERNAL_SUCCESS_CONFIRMED" }, attempt:{ attemptId:"at1", opId:"op1", expectedStatus:"PENDING", toStatus:"COMMITTED" }, operation:{ opId:"op1", expectedStatus:"PENDING", toStatus:"COMMITTED" } };

const dir = fs.mkdtempSync(path.join(os.tmpdir(),"cg-failover-"));
const dbPath = path.join(dir,"db.sqlite");
const db=openSqliteStorage(dbPath); db.ensureTenant({id:"t1",name:"T1"});
db.createCgOperation({ tenantId:"t1", opId:"op1", status:"PENDING", payloadDigest:"sha256:op1", createdAt:"2026-01-01T00:00:00Z", updatedAt:"2026-01-01T00:00:00Z" });
db.createCgOperationAttempt({ tenantId:"t1", opId:"op1", attemptId:"at1", status:"PENDING", payloadDigest:"sha256:op1", createdAt:"2026-01-01T00:00:00Z", updatedAt:"2026-01-01T00:00:00Z" });
db.createCgOutbox({ tenantId:"t1", opId:"op1", attemptId:"at1", outboxId:"obx1", idempotencyKey:"idem-1", status:"DISPATCH_PENDING", createdAt:"2026-01-01T00:00:00Z", updatedAt:"2026-01-01T00:00:00Z" }); db.close();

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicKeyPem = publicKey.export({type:"spki",format:"pem"});
const p = payload(); const payload_digest = digestPayload(p);
const env = { contract:"CG-EVIDENCE/1", canonicalization_version:"JCS-CG/1", evidence_id:"ev1", tenant_id:p.tenant_id, operation_id:p.operation_id, attempt_id:p.attempt_id, outbox_id:p.outbox_id, provider_id:p.provider_id, provider_event_id:p.provider_event_id, outcome:p.outcome, observed_at:p.observed_at, payload_digest, signature_algorithm:"ed25519", key_id:"k1", payload:p };
env.signature = cryptoSign(null, Buffer.from(env.payload_digest,"utf8"), privateKey).toString("base64");
const body = JSON.stringify({ ...baseReq, envelope: env, verificationContext: ctx(publicKeyPem), nowIso:"2026-01-01T00:01:00Z" });

async function startService(port){
  const svc = spawn(process.execPath, ["scripts/replay-ledger-service.mjs","--port",String(port),"--db",dbPath,"--host","127.0.0.1"], { cwd: process.cwd(), stdio:["ignore","pipe","pipe"] });
  let out=""; svc.stdout.on("data",d=>out+=d); svc.stderr.on("data",d=>out+=d);
  await waitHealth(`http://127.0.0.1:${port}/health`);
  return { svc, outRef:()=>out };
}
async function stopService(s){ s.svc.kill("SIGTERM"); await new Promise(r=>s.svc.on("close",()=>r())); }

const port = await freePort();
const s1 = await startService(port);
const r1 = await (await fetch(`http://127.0.0.1:${port}/v1/accept`, {method:"POST", headers:{"content-type":"application/json"}, body})).json();
await stopService(s1);

const s2 = await startService(port); // restart same DB (failover/restart simulation)
const r2 = await (await fetch(`http://127.0.0.1:${port}/v1/accept`, {method:"POST", headers:{"content-type":"application/json"}, body})).json();
await stopService(s2);

const db2=openSqliteStorage(dbPath);
const n = db2.db.prepare("SELECT COUNT(*) AS n FROM cg_evidence_replay WHERE tenant_id='t1' AND provider_id='prov1' AND provider_event_id='evt-1'").get().n;
db2.close();

const record = {
  contract: "CG-FAILOVER-RESTART-DEMO/1",
  generated_at: new Date().toISOString(),
  mode: "SINGLE_NODE_RESTART_SAME_SQLITE_WAL",
  boundary: { multi_region_ha_consensus: "NOT_BUILT", this_demo: "LOCAL_RESTART_FAILOVER_SIMULATION_ONLY" },
  steps: {
    first_accept: { code: r1.code, ok: r1.ok },
    after_restart_duplicate: { code: r2.code, ok: r2.ok },
    replay_row_count: n
  },
  pass: r1.code === "ACCEPTED_AND_CONFIRMED" && r2.code === "ALREADY_APPLIED" && n === 1
};
fs.writeFileSync(path.join(outDir,"failover-demo.json"), JSON.stringify(record,null,2)+"\n");
console.log(JSON.stringify(record));
process.exit(record.pass ? 0 : 1);
