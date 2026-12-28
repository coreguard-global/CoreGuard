import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { pathToFileURL } from "node:url";
import { openSqliteStorage } from "../../packages/agent-commerce/prod/sqlite-storage.mjs";
import { digestPayload, verifyEvidenceEnvelope } from "../../packages/agent-commerce/prod/v2-evidence.mjs";

function tmpDb() { const dir = fs.mkdtempSync(path.join(os.tmpdir(),"g100-replay-")); return path.join(dir,"db.sqlite"); }
function payload() { return { tenant_id:"t1", operation_id:"op1", attempt_id:"at1", outbox_id:"obx1", provider_id:"prov1", provider_event_id:"evt-1", outcome:"EXTERNAL_SUCCESS_CONFIRMED", observed_at:"2026-01-01T00:00:10Z" }; }
function ctx(publicKeyPem){ return { tenantId:"t1", operation:{tenantId:"t1",opId:"op1"}, attempt:{tenantId:"t1",opId:"op1",attemptId:"at1"}, outbox:{tenantId:"t1",opId:"op1",attemptId:"at1",outboxId:"obx1"}, nowIso:"2026-01-01T00:01:00Z", maxAgeMs:300000, seenProviderEventIds:[], trustAnchors:{k1:{providerId:"prov1",tenantId:"t1",publicKeyPem,status:"active",algorithm:"ed25519"}} }; }
function seed(dbPath){
  const db=openSqliteStorage(dbPath);
  db.ensureTenant({id:"t1",name:"T1"});
  db.createCgOperation({ tenantId:"t1", opId:"op1", status:"PENDING", payloadDigest:"sha256:op1", createdAt:"2026-01-01T00:00:00Z", updatedAt:"2026-01-01T00:00:00Z" });
  db.createCgOperationAttempt({ tenantId:"t1", opId:"op1", attemptId:"at1", status:"PENDING", payloadDigest:"sha256:op1", createdAt:"2026-01-01T00:00:00Z", updatedAt:"2026-01-01T00:00:00Z" });
  db.createCgOutbox({ tenantId:"t1", opId:"op1", attemptId:"at1", outboxId:"obx1", idempotencyKey:"idem-1", status:"DISPATCH_PENDING", createdAt:"2026-01-01T00:00:00Z", updatedAt:"2026-01-01T00:00:00Z" });
  db.close();
}
const baseReq = { tenantId:"t1", outbox:{ outboxId:"obx1", opId:"op1", attemptId:"at1", expectedStatus:"DISPATCH_PENDING", toStatus:"EXTERNAL_SUCCESS_CONFIRMED" }, attempt:{ attemptId:"at1", opId:"op1", expectedStatus:"PENDING", toStatus:"COMMITTED" }, operation:{ opId:"op1", expectedStatus:"PENDING", toStatus:"COMMITTED" } };

test("distributed replay stress (N processes, shared SQLite): exactly one confirm, rest ALREADY_APPLIED/conflict-safe", async () => {
  const N = 6;
  const dbPath = tmpDb(); seed(dbPath);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({type:"spki",format:"pem"});
  const p = payload();
  const payload_digest = digestPayload(p);
  const env = { contract:"CG-EVIDENCE/1", canonicalization_version:"JCS-CG/1", evidence_id:"ev1", tenant_id:p.tenant_id, operation_id:p.operation_id, attempt_id:p.attempt_id, outbox_id:p.outbox_id, provider_id:p.provider_id, provider_event_id:p.provider_event_id, outcome:p.outcome, observed_at:p.observed_at, payload_digest, signature_algorithm:"ed25519", key_id:"k1", payload:p };
  env.signature = cryptoSign(null, Buffer.from(env.payload_digest,"utf8"), privateKey).toString("base64");
  const ver = verifyEvidenceEnvelope(env, ctx(publicKeyPem));
  assert.equal(ver.status, "VERIFIED");

  const storageUrl = pathToFileURL(path.resolve("packages/agent-commerce/prod/sqlite-storage.mjs")).href;
  const acceptUrl = pathToFileURL(path.resolve("packages/agent-commerce/prod/v2-atomic-acceptance.mjs")).href;
  const evidenceUrl = pathToFileURL(path.resolve("packages/agent-commerce/prod/v2-evidence.mjs")).href;
  const worker = [
    'import fs from "node:fs";',
    `import { openSqliteStorage } from ${JSON.stringify(storageUrl)};`,
    `import { acceptVerifiedEvidenceAndConfirmLifecycle } from ${JSON.stringify(acceptUrl)};`,
    `import { verifyEvidenceEnvelope } from ${JSON.stringify(evidenceUrl)};`,
    'const dbPath = process.argv[2];',
    'const input = JSON.parse(fs.readFileSync(process.argv[3], "utf8"));',
    'const { env, ctx, baseReq } = input;',
    'const ver = verifyEvidenceEnvelope(env, ctx);',
    'const db = openSqliteStorage(dbPath);',
    'try {',
    '  const r = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: ver, nowIso: "2026-01-01T00:01:00Z" });',
    '  console.log(JSON.stringify({ok:true, code:r.code, verStatus:ver.status}));',
    '} catch (e) {',
    '  console.log(JSON.stringify({ok:false, code:e.code||null, message:e.message, verStatus:ver.status}));',
    '} finally { db.close(); }',
  ].join("\n");
  const dir = path.dirname(dbPath);
  const script = path.join(dir, "worker.mjs");
  const inputPath = path.join(dir, "input.json");
  fs.writeFileSync(script, worker);
  fs.writeFileSync(inputPath, JSON.stringify({ env, ctx: ctx(publicKeyPem), baseReq }));

  const runs = [];
  for (let i=0;i<N;i++) runs.push(spawnSync(process.execPath, [script, dbPath, inputPath], {encoding:"utf8"}));
  const results = runs.map((r, i) => {
    if (r.status !== 0) throw new Error(`worker ${i} failed status=${r.status} err=${r.stderr} out=${r.stdout}`);
    return JSON.parse(r.stdout.trim());
  });
  const codes = results.map(r => r.code).sort();
  assert.equal(codes.filter(c => c === "ACCEPTED_AND_CONFIRMED").length, 1);
  assert.equal(codes.filter(c => c === "ALREADY_APPLIED").length, N-1);
  const db = openSqliteStorage(dbPath);
  const n = db.db.prepare("SELECT COUNT(*) AS n FROM cg_evidence_replay WHERE tenant_id='t1' AND provider_id='prov1' AND provider_event_id='evt-1'").get().n;
  db.close();
  assert.equal(n, 1);
});
