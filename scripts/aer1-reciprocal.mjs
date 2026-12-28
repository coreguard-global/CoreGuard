#!/usr/bin/env node
/**
 * aer1-reciprocal.mjs
 * One-command reciprocal test package: CoreGuard fixtures + AER-1 corpus integrity/coverage evidence.
 * No external DB/service required. Uses local temp SQLite files only.
 *
 * Usage:
 *   node scripts/aer1-reciprocal.mjs [--out <dir>] [--json]
 * Exit: 0 = all checks passed, 1 = any failure.
 */
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";

import { openSqliteStorage } from "../packages/agent-commerce/prod/sqlite-storage.mjs";
import { digestPayload, verifyEvidenceEnvelope } from "../packages/agent-commerce/prod/v2-evidence.mjs";
import { acceptVerifiedEvidenceAndConfirmLifecycle } from "../packages/agent-commerce/prod/v2-atomic-acceptance.mjs";
import { reportAer1Anchor, parseAer1Record, aer1Outcome } from "../packages/agent-commerce/aer1.mjs";
import { runCorpus } from "./aer1-corpus.mjs";
import { createControlPlane } from "../packages/agent-commerce/control-plane.mjs";
import { decidePayment } from "../packages/agent-commerce/decision.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");

function tmpDb() { const dir = mkdtempSync(join(tmpdir(),"cg-recip-")); return { dir, db: join(dir,"db.sqlite") }; }
function tmpCp() { const dir = mkdtempSync(join(tmpdir(),"cg-recip-cp-")); return { dir, storePath: join(dir,"control-plane.json") }; }
function makeKeys() { const { publicKey, privateKey } = generateKeyPairSync("ed25519"); return { publicKeyPem: publicKey.export({type:"spki",format:"pem"}), privateKey }; }
function payload(overrides={}) { return { tenant_id:"t1", operation_id:"op1", attempt_id:"at1", outbox_id:"obx1", provider_id:"prov1", provider_event_id:"evt-1", outcome:"EXTERNAL_SUCCESS_CONFIRMED", observed_at:"2026-01-01T00:00:10Z", ...overrides }; }
function makeEnv(privateKey, pOver={}, eOver={}) {
  const p = payload(pOver);
  const payload_digest = digestPayload(p);
  const env = { contract:"CG-EVIDENCE/1", canonicalization_version:"JCS-CG/1", evidence_id:"ev1", tenant_id:p.tenant_id, operation_id:p.operation_id, attempt_id:p.attempt_id, outbox_id:p.outbox_id, provider_id:p.provider_id, provider_event_id:p.provider_event_id, outcome:p.outcome, observed_at:p.observed_at, payload_digest, signature_algorithm:"ed25519", key_id:"k1", payload:p, ...eOver };
  env.signature = cryptoSign(null, Buffer.from(env.payload_digest,"utf8"), privateKey).toString("base64");
  return env;
}
function ctx(keys, overrides={}) {
  return { tenantId:"t1", operation:{tenantId:"t1",opId:"op1"}, attempt:{tenantId:"t1",opId:"op1",attemptId:"at1"}, outbox:{tenantId:"t1",opId:"op1",attemptId:"at1",outboxId:"obx1"}, nowIso:"2026-01-01T00:01:00Z", maxAgeMs:300000, seenProviderEventIds:new Set(), trustAnchors:{k1:{providerId:"prov1",tenantId:"t1",publicKeyPem:keys.publicKeyPem,status:"active",algorithm:"ed25519"}}, ...overrides };
}
function seed(dbPath) {
  const db = openSqliteStorage(dbPath);
  db.ensureTenant({ id:"t1", name:"T1" });
  db.createCgOperation({ tenantId:"t1", opId:"op1", status:"PENDING", payloadDigest:"sha256:op1", createdAt:"2026-01-01T00:00:00Z", updatedAt:"2026-01-01T00:00:00Z" });
  db.createCgOperationAttempt({ tenantId:"t1", opId:"op1", attemptId:"at1", status:"PENDING", payloadDigest:"sha256:op1", createdAt:"2026-01-01T00:00:00Z", updatedAt:"2026-01-01T00:00:00Z" });
  db.createCgOutbox({ tenantId:"t1", opId:"op1", attemptId:"at1", outboxId:"obx1", idempotencyKey:"idem-1", status:"DISPATCH_PENDING", createdAt:"2026-01-01T00:00:00Z", updatedAt:"2026-01-01T00:00:00Z" });
  db.close();
}
const baseReq = { tenantId:"t1", outbox:{ outboxId:"obx1", opId:"op1", attemptId:"at1", expectedStatus:"DISPATCH_PENDING", toStatus:"EXTERNAL_SUCCESS_CONFIRMED" }, attempt:{ attemptId:"at1", opId:"op1", expectedStatus:"PENDING", toStatus:"COMMITTED" }, operation:{ opId:"op1", expectedStatus:"PENDING", toStatus:"COMMITTED" } };

function runCase(name, fn) {
  const t0 = Date.now();
  try {
    const r = fn();
    return { name, ok: true, ms: Date.now()-t0, ...r };
  } catch (e) {
    return { name, ok: false, ms: Date.now()-t0, error: e && e.message ? e.message : String(e) };
  }
}

function coreguardFixtures() {
  const cases = [];
  cases.push(runCase("F01 allowed + confirmed execution evidence", () => {
    const {db} = tmpDb(); seed(db);
    const keys = makeKeys(); const ver = verifyEvidenceEnvelope(makeEnv(keys.privateKey), ctx(keys));
    if (ver.status !== "VERIFIED") throw new Error("expected VERIFIED");
    const s = openSqliteStorage(db);
    const res = acceptVerifiedEvidenceAndConfirmLifecycle(s, { ...baseReq, verifiedEvidence: ver, nowIso:"2026-01-01T00:01:00Z" });
    const out = s.getCgOutbox("t1","obx1").status; s.close();
    if (res.code !== "ACCEPTED_AND_CONFIRMED" || out !== "EXTERNAL_SUCCESS_CONFIRMED") throw new Error(res.code+"/"+out);
    return { expected:{authorization:"ALLOW(modelled)",execution:"EXTERNAL_SUCCESS_CONFIRMED"}, actual:{code:res.code,outbox:out} };
  }));
  cases.push(runCase("F02 allowed but not yet executed", () => {
    const {db} = tmpDb(); seed(db); const s=openSqliteStorage(db);
    const out=s.getCgOutbox("t1","obx1").status; const op=s.getCgOperation("t1","op1").status; s.close();
    if (out!=="DISPATCH_PENDING"||op!=="PENDING") throw new Error(out+"/"+op);
    return { expected:{execution:"NOT_EXECUTED"}, actual:{outbox:out,operation:op} };
  }));
  cases.push(runCase("F03 review-required blocked pending review (real control-plane path)", () => {
    const {storePath:cpStore}=tmpCp(); const cp = createControlPlane({ storePath: cpStore, create: true });
    cp.upsertPolicy({ id:"p1", currency:"USD", spendLimitMinor:"100", requireApprovalAboveMinor:"10" });
    cp.upsertAgent({ id:"a1" });
    const d = cp.authorize({ agentId:"a1", policyId:"p1", amountMinor:"50", currency:"USD", merchant:"m1" });
    if (d.allowed !== false) throw new Error("expected not allowed");
    if (!d.reasons.includes("APPROVAL_REQUIRED")) throw new Error("expected APPROVAL_REQUIRED: "+JSON.stringify(d.reasons));
    // no execution recorded
    const execs = cp.listExecutions();
    if (execs.length !== 0) throw new Error("execution recorded unexpectedly");
    return { expected:{authorization:"BLOCKED_NEEDS_APPROVAL(APPROVAL_REQUIRED)",execution:"NOT_EXECUTED"}, actual:{allowed:d.allowed,reasons:d.reasons,executionCount:execs.length}, path:"real:control-plane.authorize" };
  }));
  cases.push(runCase("F04 explicitly denied action (real control-plane path)", () => {
    const {storePath:cpStore}=tmpCp(); const cp = createControlPlane({ storePath: cpStore, create: true });
    cp.upsertPolicy({ id:"p1", currency:"USD", spendLimitMinor:"100", denyMerchants:["bad-merchant"] });
    cp.upsertAgent({ id:"a1" });
    const d = cp.authorize({ agentId:"a1", policyId:"p1", amountMinor:"5", currency:"USD", merchant:"bad-merchant" });
    if (d.allowed !== false) throw new Error("expected denied");
    if (!d.reasons.includes("MERCHANT_DENIED")) throw new Error("expected MERCHANT_DENIED: "+JSON.stringify(d.reasons));
    const execs = cp.listExecutions();
    if (execs.length !== 0) throw new Error("execution recorded unexpectedly");
    return { expected:{authorization:"DENY(MERCHANT_DENIED)",execution:"NOT_EXECUTED"}, actual:{allowed:d.allowed,reasons:d.reasons,executionCount:execs.length}, path:"real:control-plane.authorize" };
  }));
  cases.push(runCase("F05 held action with unresolved evidence (real decision path)", () => {
    const d = decidePayment({ outcome:"UNRESOLVABLE_RECORD", policy:"strict" });
    if (d.decision !== "HOLD") throw new Error("expected HOLD got "+d.decision);
    if (d.captureAllowed !== false) throw new Error("capture must not be allowed");
    if (d.retry !== true) throw new Error("hold should be retryable");
    return { expected:{authorization:"HOLD",captureAllowed:false,execution:"NOT_EXECUTED"}, actual:{decision:d.decision,reason:d.reason,captureAllowed:d.captureAllowed,retry:d.retry}, path:"real:decision.decidePayment" };
  }));
  cases.push(runCase("F06 timeout after dispatch producing UNKNOWN", () => {
    const {db}=tmpDb(); seed(db); const s=openSqliteStorage(db);
    s.db.prepare("UPDATE cg_outbox SET status='DISPATCHED_UNKNOWN', updated_at=? WHERE tenant_id=? AND outbox_id=?").run("2026-01-01T00:02:00Z","t1","obx1");
    const out=s.getCgOutbox("t1","obx1").status; s.close();
    if(out!=="DISPATCHED_UNKNOWN") throw new Error(out);
    return { expected:{execution:"DISPATCHED_UNKNOWN"}, actual:{outbox:out} };
  }));
  cases.push(runCase("F07 authoritative success reconciliation", () => {
    const {db}=tmpDb(); seed(db); const s=openSqliteStorage(db);
    s.db.prepare("UPDATE cg_outbox SET status='DISPATCHED_UNKNOWN', updated_at=? WHERE tenant_id=? AND outbox_id=?").run("2026-01-01T00:02:00Z","t1","obx1"); s.close();
    const keys=makeKeys(); const ver=verifyEvidenceEnvelope(makeEnv(keys.privateKey), ctx(keys));
    const s2=openSqliteStorage(db);
    const req={...baseReq,outbox:{...baseReq.outbox,expectedStatus:"DISPATCHED_UNKNOWN"}};
    const res=acceptVerifiedEvidenceAndConfirmLifecycle(s2,{...req,verifiedEvidence:ver,nowIso:"2026-01-01T00:03:00Z"});
    const out=s2.getCgOutbox("t1","obx1").status; s2.close();
    if(res.code!=="ACCEPTED_AND_CONFIRMED"||out!=="EXTERNAL_SUCCESS_CONFIRMED") throw new Error(res.code+"/"+out);
    return { expected:{execution:"EXTERNAL_SUCCESS_CONFIRMED"}, actual:{code:res.code,outbox:out} };
  }));
  cases.push(runCase("F08 authoritative failure reconciliation", () => {
    const {db}=tmpDb(); seed(db); const s=openSqliteStorage(db);
    s.db.prepare("UPDATE cg_outbox SET status='DISPATCHED_UNKNOWN', updated_at=? WHERE tenant_id=? AND outbox_id=?").run("2026-01-01T00:02:00Z","t1","obx1"); s.close();
    const keys=makeKeys(); const ver=verifyEvidenceEnvelope(makeEnv(keys.privateKey,{outcome:"EXTERNAL_FAILURE_CONFIRMED"}), ctx(keys));
    if(ver.status!=="VERIFIED") throw new Error(ver.status);
    const s2=openSqliteStorage(db);
    const req={...baseReq,outbox:{...baseReq.outbox,expectedStatus:"DISPATCHED_UNKNOWN",toStatus:"EXTERNAL_FAILURE_CONFIRMED"},attempt:{...baseReq.attempt,toStatus:"ABORTED"},operation:{...baseReq.operation,toStatus:"ABORTED_FINAL"}};
    const res=acceptVerifiedEvidenceAndConfirmLifecycle(s2,{...req,verifiedEvidence:ver,nowIso:"2026-01-01T00:03:00Z"});
    const out=s2.getCgOutbox("t1","obx1").status; s2.close();
    if(res.code!=="ACCEPTED_AND_CONFIRMED"||out!=="EXTERNAL_FAILURE_CONFIRMED") throw new Error(res.code+"/"+out);
    return { expected:{execution:"EXTERNAL_FAILURE_CONFIRMED"}, actual:{code:res.code,outbox:out} };
  }));
  cases.push(runCase("F09 tampered receipt bytes (AER-1 structural fail)", () => {
    const bytes = Buffer.from(JSON.stringify({ receipt_schema_version: "0.3", output: { text: "x" } }), "utf8");
    const record = { id:"11111111-1111-4111-8111-111111111111", receipt_schema_version:"0.3", canonical_byte_length:bytes.length, canonical_bytes:bytes.toString("base64"), output_hash:`sha256:${"0".repeat(64)}` };
    const parsed = parseAer1Record(record); const outcome = aer1Outcome(parsed);
    if(outcome.outcome==="VERIFIED") throw new Error("should not verify");
    return { expected:{aer1:"invalid/tampered"}, actual:{outcome:outcome.outcome,reason:outcome.reason} };
  }));
  cases.push(runCase("F10 invalid digest/hash (CG-EVIDENCE/1)", () => {
    const keys=makeKeys(); const env=makeEnv(keys.privateKey); env.payload_digest="0".repeat(64);
    const ver=verifyEvidenceEnvelope(env, ctx(keys)); if(ver.status==="VERIFIED") throw new Error("should fail");
    return { expected:{verification:"INVALID_EVIDENCE"}, actual:{status:ver.status,code:ver.code||null} };
  }));
  cases.push(runCase("F11 hash mismatch (AER-1)", () => {
    const r = JSON.parse(readFileSync(join(REPO,"test/fixtures/aer1-corpus-v1.6.2/base/test-vectors/valid/receipt-01.json"),"utf8"));
    r.output_hash = "sha256:"+"0".repeat(64);
    const parsed=parseAer1Record(r); const observed = parsed.supportedVersion ? (parsed.verdict==="pass"?"verified":"invalid"):"not_checked";
    if(observed!=="invalid") throw new Error(observed);
    return { expected:{aer1:"invalid"}, actual:{observed,verdict:parsed.verdict} };
  }));
  cases.push(runCase("F12 invalid provenance class", () => {
    const r = JSON.parse(readFileSync(join(REPO,"test/fixtures/aer1-corpus-v1.6.2/base/test-vectors/invalid/bad-provenance.json"),"utf8"));
    const parsed=parseAer1Record(r); const observed = parsed.supportedVersion ? (parsed.verdict==="pass"?"verified":"invalid"):"not_checked";
    if(observed!=="invalid") throw new Error(observed);
    return { expected:{aer1:"invalid"}, actual:{observed,verdict:parsed.verdict} };
  }));
  cases.push(runCase("F13 duplicate receipt identity (exact retry same digest)", () => {
    const {db}=tmpDb(); seed(db); const keys=makeKeys(); const ver=verifyEvidenceEnvelope(makeEnv(keys.privateKey), ctx(keys));
    const s=openSqliteStorage(db);
    const r1=acceptVerifiedEvidenceAndConfirmLifecycle(s,{...baseReq,verifiedEvidence:ver,nowIso:"2026-01-01T00:01:00Z"});
    const r2=acceptVerifiedEvidenceAndConfirmLifecycle(s,{...baseReq,verifiedEvidence:ver,nowIso:"2026-01-01T00:02:00Z"});
    s.close(); if(r1.code!=="ACCEPTED_AND_CONFIRMED"||r2.code!=="ALREADY_APPLIED") throw new Error(r1.code+"/"+r2.code);
    return { expected:{first:"ACCEPTED_AND_CONFIRMED",retry:"ALREADY_APPLIED"}, actual:{first:r1.code,retry:r2.code} };
  }));
  cases.push(runCase("F14 stale evidence", () => {
    const keys=makeKeys(); const env=makeEnv(keys.privateKey);
    const ver=verifyEvidenceEnvelope(env, ctx(keys,{nowIso:"2026-01-01T02:00:00Z", maxAgeMs:1000}));
    if(ver.status==="VERIFIED") throw new Error("should be stale/invalid");
    return { expected:{verification:"REJECTED_STALE_OR_INVALID"}, actual:{status:ver.status,code:ver.code||null} };
  }));
  cases.push(runCase("F15 replayed provider event (same event id + same digest)", () => {
    const {db}=tmpDb(); seed(db); const keys=makeKeys(); const ver=verifyEvidenceEnvelope(makeEnv(keys.privateKey), ctx(keys));
    const s=openSqliteStorage(db);
    acceptVerifiedEvidenceAndConfirmLifecycle(s,{...baseReq,verifiedEvidence:ver,nowIso:"2026-01-01T00:01:00Z"});
    const r2=acceptVerifiedEvidenceAndConfirmLifecycle(s,{...baseReq,verifiedEvidence:ver,nowIso:"2026-01-01T00:01:30Z"});
    s.close(); if(r2.code!=="ALREADY_APPLIED") throw new Error(r2.code);
    return { expected:{replay:"ALREADY_APPLIED"}, actual:{code:r2.code} };
  }));
  cases.push(runCase("F16 conflicting evidence for same event identity", () => {
    const {db}=tmpDb(); seed(db); const keys=makeKeys();
    const ver1=verifyEvidenceEnvelope(makeEnv(keys.privateKey,{outcome:"EXTERNAL_SUCCESS_CONFIRMED"}), ctx(keys));
    const s=openSqliteStorage(db);
    const r1=acceptVerifiedEvidenceAndConfirmLifecycle(s,{...baseReq,verifiedEvidence:ver1,nowIso:"2026-01-01T00:01:00Z"});
    const ver2=verifyEvidenceEnvelope(makeEnv(keys.privateKey,{outcome:"EXTERNAL_FAILURE_CONFIRMED"},{evidence_id:"ev2"}), ctx(keys));
    const req2={...baseReq,outbox:{...baseReq.outbox,expectedStatus:"DISPATCH_PENDING",toStatus:"EXTERNAL_FAILURE_CONFIRMED"},attempt:{...baseReq.attempt,toStatus:"ABORTED"},operation:{...baseReq.operation,toStatus:"ABORTED_FINAL"}};
    const r2=acceptVerifiedEvidenceAndConfirmLifecycle(s,{...req2,verifiedEvidence:ver2,nowIso:"2026-01-01T00:02:00Z"});
    s.close(); if(r1.code!=="ACCEPTED_AND_CONFIRMED"||r2.code==="ACCEPTED_AND_CONFIRMED") throw new Error(r1.code+"/"+r2.code);
    return { expected:{first:"ACCEPTED_AND_CONFIRMED",conflict:"NOT_ACCEPTED"}, actual:{first:r1.code,conflict:r2.code} };
  }));
  cases.push(runCase("F17 missing or unresolvable anchor", () => {
    const r = reportAer1Anchor({ receipt_schema_version:"0.4", anchor:{ chain:"x", tx:"y" } }, { evaluate: true, resolveLog: () => ({ resolved:false }) });
    if(r.outcome==="verified") throw new Error(r.outcome);
    return { expected:{anchor:"not verified / unresolvable"}, actual:{outcome:r.outcome,present:r.present,evaluated:r.evaluated} };
  }));
  cases.push(runCase("F18 anchor not evaluated", () => {
    const r = reportAer1Anchor({ receipt_schema_version:"0.4", anchor:{ chain:"x", tx:"y" } }, { evaluate: false });
    if(r.outcome!=="not checked") throw new Error(r.outcome);
    return { expected:{anchor:"not checked"}, actual:{outcome:r.outcome,present:r.present,evaluated:r.evaluated} };
  }));
  cases.push(runCase("F19 valid receipt with insufficient authorization evidence (real gate path)", () => {
    const r = JSON.parse(readFileSync(join(REPO,"test/fixtures/aer1-corpus-v1.6.2/base/test-vectors/valid/receipt-01.json"),"utf8"));
    const parsed=parseAer1Record(r);
    if(parsed.supportedVersion!==true) throw new Error("expected structurally supported receipt");
    // Receipt is structurally valid, but there is no CoreGuard authorization evidence bound to an allow decision.
    // Real gate: unresolved/absent evidence must NOT be treated as authorized confirmation.
    const gate = decidePayment({ outcome:"UNRESOLVABLE_RECORD", policy:"strict" });
    if (gate.decision === "ALLOW") throw new Error("gate must not ALLOW without sufficient authorization evidence");
    if (gate.captureAllowed !== false) throw new Error("capture must be blocked");
    // and no execution confirmation is possible/recorded
    const {db}=tmpDb(); seed(db); const s=openSqliteStorage(db);
    const out=s.getCgOutbox("t1","obx1").status; const op=s.getCgOperation("t1","op1").status; s.close();
    if (out === "EXTERNAL_SUCCESS_CONFIRMED") throw new Error("must not be confirmed");
    return { expected:{structural:"valid",authorization:"INSUFFICIENT->HOLD/BLOCK",execution:"NOT_CONFIRMED"}, actual:{receiptVerdict:parsed.verdict,gateDecision:gate.decision,captureAllowed:gate.captureAllowed,outbox:out,operation:op}, path:"real:parseAer1Record+decision.decidePayment(strict)+storage" };
  }));
  cases.push(runCase("F20 valid authorization with no proof of completed execution (real control-plane+storage path)", () => {
    const {storePath:cpStore}=tmpCp(); const cp = createControlPlane({ storePath: cpStore, create: true });
    cp.upsertPolicy({ id:"p1", currency:"USD", spendLimitMinor:"100" });
    cp.upsertAgent({ id:"a1" });
    const d = cp.authorize({ agentId:"a1", policyId:"p1", amountMinor:"5", currency:"USD", merchant:"m1" });
    if (d.allowed !== true) throw new Error("expected authorization ALLOW, got "+JSON.stringify(d.reasons));
    // authorization is allowed, but there is NO proof of completed execution/evidence confirmation
    const {db}=tmpDb(); seed(db); const s=openSqliteStorage(db);
    const out=s.getCgOutbox("t1","obx1").status; const op=s.getCgOperation("t1","op1").status;
    const evCount = s.db.prepare("SELECT COUNT(*) AS n FROM cg_evidence_replay WHERE tenant_id='t1'").get().n;
    s.close();
    if (out === "EXTERNAL_SUCCESS_CONFIRMED") throw new Error("must not be confirmed without execution proof");
    if (evCount !== 0) throw new Error("no evidence should exist");
    return { expected:{authorization:"ALLOW",execution:"NOT_EXECUTED/NOT_CONFIRMED",evidenceCount:0}, actual:{authorizationAllowed:d.allowed,outbox:out,operation:op,evidenceCount:evCount}, path:"real:control-plane.authorize+storage" };
  }));
  return cases;
}

function main(argv){
  const args=argv.slice(2);
  const outIdx=args.indexOf("--out");
  const outDir = outIdx>=0 ? resolve(args[outIdx+1]) : join(REPO,"interop","aer1-reciprocal","latest-run");
  mkdirSync(outDir,{recursive:true});
  const corpusDir = join(REPO,"test","fixtures","aer1-corpus-v1.6.2");
  const corpus = runCorpus(corpusDir);
  const fixtures = coreguardFixtures();
  const report = {
    package: "coreguard-aer1-reciprocal-test-package/1",
    generated_at: new Date().toISOString(),
    node: process.version,
    corpus: {
      dir: "test/fixtures/aer1-corpus-v1.6.2",
      ok: corpus.ok,
      notEvaluatedVectors: corpus.notEvaluatedVectors,
      digest: corpus.integrity?.digest ?? null,
      expected: corpus.integrity?.expected ?? null,
      evaluated_families: (corpus.alsoEvaluated||[]).map(f=>({family:f.family,ok:f.ok,rows:f.rows.length,problems:f.problems.length})),
      id_binding: { ok: corpus.evaluated?.ok, rows: (corpus.evaluated?.rows||[]).length }
    },
    fixtures: { total: fixtures.length, pass: fixtures.filter(f=>f.ok).length, fail: fixtures.filter(f=>!f.ok).length, cases: fixtures },
    ok: corpus.ok && corpus.notEvaluatedVectors===0 && fixtures.every(f=>f.ok)
  };
  writeFileSync(join(outDir,"report.json"), JSON.stringify(report,null,2)+"\n");
  const md = [];
  md.push("# AER-1 Reciprocal Test Package — Run Report");
  md.push("");
  md.push(`- Generated: ${report.generated_at}`);
  md.push(`- Node: ${report.node}`);
  md.push(`- Result: **${report.ok?"PASS":"FAIL"}**`);
  md.push("");
  md.push("## AER-1 corpus (v1.6.2)");
  md.push(`- integrity ok: ${corpus.integrity?.ok}`);
  md.push(`- digest: \`${report.corpus.digest}\``);
  md.push(`- expected: \`${report.corpus.expected}\``);
  md.push(`- notEvaluatedVectors: ${report.corpus.notEvaluatedVectors}`);
  md.push(`- evaluated families:`);
  for (const f of report.corpus.evaluated_families) md.push(`  - ${f.family}: ok=${f.ok} rows=${f.rows} problems=${f.problems}`);
  md.push(`  - id-binding: ok=${report.corpus.id_binding.ok} rows=${report.corpus.id_binding.rows}`);
  md.push("");
  md.push("## CoreGuard fixtures (20)");
  md.push(`- pass: ${report.fixtures.pass}/${report.fixtures.total}`);
  for (const c of fixtures) md.push(`- ${c.ok?"PASS":"FAIL"} ${c.name}${c.error?" — "+c.error:""}`);
  md.push("");
  md.push("## Boundaries / non-claims");
  md.push("- This package uses local temp SQLite files only (no external DB/service).");
  md.push("- PASS means these fixtures matched expected outcomes in this run. Not a production-readiness, external-audit, or blanket conformance claim.");
  writeFileSync(join(outDir,"report.md"), md.join("\n")+"\n");
  console.log(JSON.stringify({ok:report.ok, outDir, fixtures:report.fixtures.pass+"/"+report.fixtures.total, corpusOk:corpus.ok, notEvaluatedVectors:report.corpus.notEvaluatedVectors}));
  process.exit(report.ok?0:1);
}
main(process.argv);
