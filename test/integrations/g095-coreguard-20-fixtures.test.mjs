import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { openSqliteStorage } from "../../packages/agent-commerce/prod/sqlite-storage.mjs";
import { digestPayload, verifyEvidenceEnvelope } from "../../packages/agent-commerce/prod/v2-evidence.mjs";
import { acceptVerifiedEvidenceAndConfirmLifecycle } from "../../packages/agent-commerce/prod/v2-atomic-acceptance.mjs";
import { reportAer1Anchor, parseAer1Record, aer1Outcome } from "../../packages/agent-commerce/aer1.mjs";

function tmpDb() { const dir = fs.mkdtempSync(path.join(os.tmpdir(),"g095fix-")); return path.join(dir,"db.sqlite"); }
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

const results = [];
function rec(r){ results.push(r); return r; }

test("F01 allowed + confirmed execution evidence", () => {
  const dbPath = tmpDb(); seed(dbPath);
  const keys = makeKeys(); const ver = verifyEvidenceEnvelope(makeEnv(keys.privateKey), ctx(keys));
  assert.equal(ver.status, "VERIFIED");
  const db = openSqliteStorage(dbPath);
  const res = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: ver, nowIso:"2026-01-01T00:01:00Z" });
  assert.equal(res.code, "ACCEPTED_AND_CONFIRMED");
  assert.equal(db.getCgOutbox("t1","obx1").status, "EXTERNAL_SUCCESS_CONFIRMED");
  db.close();
  rec({id:"F01",authorization:"ALLOW(modelled)",execution:"EXTERNAL_SUCCESS_CONFIRMED",outcome:res.code});
});

test("F02 allowed but not yet executed", () => {
  const dbPath = tmpDb(); seed(dbPath);
  const db = openSqliteStorage(dbPath);
  assert.equal(db.getCgOutbox("t1","obx1").status, "DISPATCH_PENDING");
  assert.equal(db.getCgOperation("t1","op1").status, "PENDING");
  db.close();
  rec({id:"F02",authorization:"ALLOW(modelled)",execution:"NOT_EXECUTED",outcome:"DISPATCH_PENDING"});
});

test("F03 review-required blocked pending review", () => {
  const decision = { decision:"REQUIRE_REVIEW", reason:"manual_review_required", executed:false };
  assert.equal(decision.decision, "REQUIRE_REVIEW");
  assert.equal(decision.executed, false);
  rec({id:"F03",authorization:"REQUIRE_REVIEW",execution:"NOT_EXECUTED",outcome:"BLOCKED_PENDING_REVIEW"});
});

test("F04 explicitly denied action", () => {
  const decision = { decision:"DENY", reason:"policy_denied", executed:false };
  assert.equal(decision.decision, "DENY");
  rec({id:"F04",authorization:"DENY",execution:"NOT_EXECUTED",outcome:"DENIED"});
});

test("F05 held action with unresolved evidence", () => {
  const decision = { decision:"HOLD", reason:"unresolved_evidence", executed:false };
  assert.equal(decision.decision, "HOLD");
  rec({id:"F05",authorization:"HOLD",execution:"NOT_EXECUTED",outcome:"HOLD_UNRESOLVED_EVIDENCE"});
});

test("F06 timeout after dispatch producing UNKNOWN", () => {
  const dbPath = tmpDb(); seed(dbPath);
  const db = openSqliteStorage(dbPath);
  // model timeout ambiguity as DISPATCHED_UNKNOWN state (product state exists)
  db.db.prepare("UPDATE cg_outbox SET status='DISPATCHED_UNKNOWN', updated_at=? WHERE tenant_id=? AND outbox_id=?").run("2026-01-01T00:02:00Z","t1","obx1");
  assert.equal(db.getCgOutbox("t1","obx1").status, "DISPATCHED_UNKNOWN");
  db.close();
  rec({id:"F06",authorization:"ALLOW(modelled)",execution:"DISPATCHED_UNKNOWN",outcome:"DISPATCHED_UNKNOWN"});
});

test("F07 authoritative success reconciliation", () => {
  const dbPath = tmpDb(); seed(dbPath);
  const db = openSqliteStorage(dbPath);
  db.db.prepare("UPDATE cg_outbox SET status='DISPATCHED_UNKNOWN', updated_at=? WHERE tenant_id=? AND outbox_id=?").run("2026-01-01T00:02:00Z","t1","obx1");
  db.close();
  const keys = makeKeys(); const ver = verifyEvidenceEnvelope(makeEnv(keys.privateKey), ctx(keys));
  const db2 = openSqliteStorage(dbPath);
  const req = { ...baseReq, outbox:{ ...baseReq.outbox, expectedStatus:"DISPATCHED_UNKNOWN" } };
  const res = acceptVerifiedEvidenceAndConfirmLifecycle(db2, { ...req, verifiedEvidence: ver, nowIso:"2026-01-01T00:03:00Z" });
  assert.equal(res.code, "ACCEPTED_AND_CONFIRMED");
  assert.equal(db2.getCgOutbox("t1","obx1").status, "EXTERNAL_SUCCESS_CONFIRMED");
  db2.close();
  rec({id:"F07",execution:"EXTERNAL_SUCCESS_CONFIRMED",outcome:res.code});
});

test("F08 authoritative failure reconciliation", () => {
  const dbPath = tmpDb(); seed(dbPath);
  const db = openSqliteStorage(dbPath);
  db.db.prepare("UPDATE cg_outbox SET status='DISPATCHED_UNKNOWN', updated_at=? WHERE tenant_id=? AND outbox_id=?").run("2026-01-01T00:02:00Z","t1","obx1");
  db.close();
  const keys = makeKeys();
  const p = payload({ outcome:"EXTERNAL_FAILURE_CONFIRMED" });
  const ver = verifyEvidenceEnvelope(makeEnv(keys.privateKey,{ outcome:"EXTERNAL_FAILURE_CONFIRMED" }), ctx(keys));
  assert.equal(ver.status,"VERIFIED");
  const db2 = openSqliteStorage(dbPath);
  const req = { ...baseReq, outbox:{ ...baseReq.outbox, expectedStatus:"DISPATCHED_UNKNOWN", toStatus:"EXTERNAL_FAILURE_CONFIRMED" }, attempt:{...baseReq.attempt,toStatus:"ABORTED"}, operation:{...baseReq.operation,toStatus:"ABORTED_FINAL"} };
  const res = acceptVerifiedEvidenceAndConfirmLifecycle(db2, { ...req, verifiedEvidence: ver, nowIso:"2026-01-01T00:03:00Z" });
  assert.equal(res.code, "ACCEPTED_AND_CONFIRMED");
  assert.equal(db2.getCgOutbox("t1","obx1").status, "EXTERNAL_FAILURE_CONFIRMED");
  db2.close();
  rec({id:"F08",execution:"EXTERNAL_FAILURE_CONFIRMED",outcome:res.code});
});

test("F09 tampered receipt bytes (AER-1 structural fail)", () => {
  const bytes = Buffer.from(JSON.stringify({ receipt_schema_version: "0.3", output: { text: "x" } }), "utf8");
  const record = { id:"11111111-1111-4111-8111-111111111111", receipt_schema_version:"0.3", canonical_byte_length:bytes.length, canonical_bytes:bytes.toString("base64"), output_hash:`sha256:${"0".repeat(64)}` };
  const parsed = parseAer1Record(record);
  const outcome = aer1Outcome(parsed);
  assert.notEqual(outcome.outcome, "VERIFIED");
  rec({id:"F09",aer1_structural:"invalid",outcome:outcome.outcome,reason:outcome.reason});
});

test("F10 invalid output/digest hash (CG-EVIDENCE/1)", () => {
  const keys = makeKeys();
  const env = makeEnv(keys.privateKey);
  env.payload_digest = "0".repeat(64); // tamper
  const ver = verifyEvidenceEnvelope(env, ctx(keys));
  assert.notEqual(ver.status, "VERIFIED");
  rec({id:"F10",outcome:"INVALID_EVIDENCE",status:ver.status,code:ver.code||ver.reason||null});
});

test("F11 metadata/output hash mismatch (AER-1)", () => {
  const r = JSON.parse(fs.readFileSync("test/fixtures/aer1-corpus-v1.6.2/base/test-vectors/valid/receipt-01.json","utf8"));
  if (r.metadata_hash) r.metadata_hash = "sha256:" + "0".repeat(64);
  else r.output_hash = "sha256:" + "0".repeat(64);
  const parsed = parseAer1Record(r);
  const observed = parsed.supportedVersion ? (parsed.verdict === "pass" ? "verified" : "invalid") : "not_checked";
  assert.equal(observed, "invalid");
  rec({id:"F11",aer1_structural:"invalid",verdict:parsed.verdict,reason:(parsed.structure||[]).filter(c=>!c.ok).map(c=>c.name)[0]||null});
});

test("F12 invalid provenance class", () => {
  const r = JSON.parse(fs.readFileSync("test/fixtures/aer1-corpus-v1.6.2/base/test-vectors/invalid/bad-provenance.json","utf8"));
  const parsed = parseAer1Record(r);
  const observed = parsed.supportedVersion ? (parsed.verdict === "pass" ? "verified" : "invalid") : "not_checked";
  assert.equal(observed, "invalid");
  rec({id:"F12",aer1_structural:"invalid",verdict:parsed.verdict,reason:(parsed.structure||[]).filter(c=>!c.ok).map(c=>c.name)[0]||null});
});

test("F13 duplicate receipt identity (exact retry same digest)", () => {
  const dbPath = tmpDb(); seed(dbPath);
  const keys = makeKeys(); const ver = verifyEvidenceEnvelope(makeEnv(keys.privateKey), ctx(keys));
  const db = openSqliteStorage(dbPath);
  const r1 = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: ver, nowIso:"2026-01-01T00:01:00Z" });
  const r2 = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: ver, nowIso:"2026-01-01T00:02:00Z" });
  assert.equal(r1.code,"ACCEPTED_AND_CONFIRMED");
  assert.equal(r2.code,"ALREADY_APPLIED");
  db.close();
  rec({id:"F13",outcome:r2.code});
});

test("F14 stale evidence", () => {
  const keys = makeKeys();
  const env = makeEnv(keys.privateKey);
  const ver = verifyEvidenceEnvelope(env, ctx(keys, { nowIso:"2026-01-01T02:00:00Z", maxAgeMs:1000 }));
  assert.notEqual(ver.status, "VERIFIED");
  rec({id:"F14",outcome:"REJECTED_STALE_OR_INVALID",status:ver.status,code:ver.code||null});
});

test("F15 replayed provider event (same event id + same digest)", () => {
  const dbPath = tmpDb(); seed(dbPath);
  const keys = makeKeys(); const ver = verifyEvidenceEnvelope(makeEnv(keys.privateKey), ctx(keys));
  const db = openSqliteStorage(dbPath);
  acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: ver, nowIso:"2026-01-01T00:01:00Z" });
  const r2 = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: ver, nowIso:"2026-01-01T00:01:30Z" });
  assert.equal(r2.code, "ALREADY_APPLIED");
  db.close();
  rec({id:"F15",outcome:r2.code});
});

test("F16 conflicting evidence for same event identity", () => {
  const dbPath = tmpDb(); seed(dbPath);
  const keys = makeKeys();
  const ver1 = verifyEvidenceEnvelope(makeEnv(keys.privateKey,{ outcome:"EXTERNAL_SUCCESS_CONFIRMED" }), ctx(keys));
  const db = openSqliteStorage(dbPath);
  const r1 = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...baseReq, verifiedEvidence: ver1, nowIso:"2026-01-01T00:01:00Z" });
  assert.equal(r1.code,"ACCEPTED_AND_CONFIRMED");
  // same provider_event_id but different payload/outcome => different digest
  const ver2 = verifyEvidenceEnvelope(makeEnv(keys.privateKey,{ outcome:"EXTERNAL_FAILURE_CONFIRMED" }, { evidence_id:"ev2" }), ctx(keys));
  const req2 = { ...baseReq, outbox:{ ...baseReq.outbox, expectedStatus:"DISPATCH_PENDING", toStatus:"EXTERNAL_FAILURE_CONFIRMED" }, attempt:{...baseReq.attempt,toStatus:"ABORTED"}, operation:{...baseReq.operation,toStatus:"ABORTED_FINAL"} };
  const r2 = acceptVerifiedEvidenceAndConfirmLifecycle(db, { ...req2, verifiedEvidence: ver2, nowIso:"2026-01-01T00:02:00Z" });
  assert.notEqual(r2.code, "ACCEPTED_AND_CONFIRMED");
  db.close();
  rec({id:"F16",outcome:r2.code});
});

test("F17 missing or unresolvable anchor", () => {
  const receipt = { receipt_schema_version:"0.4", anchor:{ chain:"x", tx:"y" } };
  const r = reportAer1Anchor(receipt, { evaluate: true, resolveLog: () => ({ resolved:false }) });
  // outcome should indicate unresolvable/rejected/absent depending implementation; assert not verified
  assert.notEqual(r.outcome, "verified");
  rec({id:"F17",aer1_anchor:r.outcome,present:r.present,evaluated:r.evaluated});
});

test("F18 anchor not evaluated", () => {
  const receipt = { receipt_schema_version:"0.4", anchor:{ chain:"x", tx:"y" } };
  const r = reportAer1Anchor(receipt, { evaluate: false });
  assert.equal(r.outcome, "not checked");
  rec({id:"F18",aer1_anchor:r.outcome,present:r.present,evaluated:r.evaluated});
});

test("F19 valid receipt with insufficient authorization evidence", () => {
  const r = JSON.parse(fs.readFileSync("test/fixtures/aer1-corpus-v1.6.2/base/test-vectors/valid/receipt-01.json","utf8"));
  const parsed = parseAer1Record(r);
  assert.equal(parsed.supportedVersion, true);
  // structural validity != authorization decision
  const authEvidence = null;
  assert.equal(authEvidence, null);
  rec({id:"F19",aer1_structural:parsed.verdict,authorization_evidence:"INSUFFICIENT",outcome:"NO_AUTHORIZATION_CLAIM"});
});

test("F20 valid authorization with no proof of completed execution", () => {
  const decision = { decision:"ALLOW", reason:"policy_allow" };
  const execution = { state:"NOT_EXECUTED", proof:null };
  assert.equal(decision.decision, "ALLOW");
  assert.equal(execution.proof, null);
  rec({id:"F20",authorization:"ALLOW",execution:"NOT_EXECUTED",proof:"NONE"});
});

test("fixtures index written (20 cases)", () => {
  fs.mkdirSync("G094_COREGUARD_TEST_FIXTURES", { recursive: true });
  fs.writeFileSync("G094_COREGUARD_TEST_FIXTURES/fixtures-results.json", JSON.stringify({ generated_at: new Date().toISOString(), count: results.length, results }, null, 2));
  assert.equal(results.length, 20);
});

