import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { createTrustStore, addKey, revokeKey, rotateKey, expireKeys, resolveKey, toTrustAnchors, storeDigest } from "../../packages/agent-commerce/prod/key-lifecycle.mjs";
import { digestPayload, verifyEvidenceEnvelope } from "../../packages/agent-commerce/prod/v2-evidence.mjs";

function makeKeys(){ const {publicKey, privateKey}=generateKeyPairSync("ed25519"); return { publicKeyPem: publicKey.export({type:"spki",format:"pem"}), privateKey }; }
function payload(overrides={}) { return { tenant_id:"t1", operation_id:"op1", attempt_id:"at1", outbox_id:"obx1", provider_id:"prov1", provider_event_id:"evt-1", outcome:"EXTERNAL_SUCCESS_CONFIRMED", observed_at:"2026-01-01T00:00:10Z", ...overrides }; }
function makeEnv(privateKey, pOver={}, eOver={}) {
  const p = payload(pOver);
  const payload_digest = digestPayload(p);
  const env = { contract:"CG-EVIDENCE/1", canonicalization_version:"JCS-CG/1", evidence_id:"ev1", tenant_id:p.tenant_id, operation_id:p.operation_id, attempt_id:p.attempt_id, outbox_id:p.outbox_id, provider_id:p.provider_id, provider_event_id:p.provider_event_id, outcome:p.outcome, observed_at:p.observed_at, payload_digest, signature_algorithm:"ed25519", key_id:"k1", payload:p, ...eOver };
  env.signature = cryptoSign(null, Buffer.from(env.payload_digest,"utf8"), privateKey).toString("base64");
  return env;
}
function ctx(anchors){ return { tenantId:"t1", operation:{tenantId:"t1",opId:"op1"}, attempt:{tenantId:"t1",opId:"op1",attemptId:"at1"}, outbox:{tenantId:"t1",opId:"op1",attemptId:"at1",outboxId:"obx1"}, nowIso:"2026-01-01T00:01:00Z", maxAgeMs:300000, seenProviderEventIds:new Set(), trustAnchors:anchors }; }

test("key lifecycle: active key verifies", () => {
  const {publicKeyPem, privateKey} = makeKeys();
  const store = createTrustStore({tenantId:"t1", providerId:"prov1"});
  addKey(store,{keyId:"k1", publicKeyPem});
  const ver = verifyEvidenceEnvelope(makeEnv(privateKey), ctx(toTrustAnchors(store)));
  assert.equal(ver.status, "VERIFIED");
});

test("key lifecycle: revoked key is rejected", () => {
  const {publicKeyPem, privateKey} = makeKeys();
  const store = createTrustStore({tenantId:"t1", providerId:"prov1"});
  addKey(store,{keyId:"k1", publicKeyPem});
  revokeKey(store,{keyId:"k1", reason:"compromised"});
  const ver = verifyEvidenceEnvelope(makeEnv(privateKey), ctx(toTrustAnchors(store)));
  assert.notEqual(ver.status, "VERIFIED");
});

test("key lifecycle: rotated key old expires / new verifies", () => {
  const oldK = makeKeys();
  const newK = makeKeys();
  const store = createTrustStore({tenantId:"t1", providerId:"prov1"});
  addKey(store,{keyId:"k1", publicKeyPem: oldK.publicKeyPem});
  rotateKey(store,{oldKeyId:"k1", newKeyId:"k2", newPublicKeyPem:newK.publicKeyPem, overlapUntil:"2026-01-01T00:02:00Z"});
  // new key verifies
  const envNew = makeEnv(newK.privateKey, {}, {key_id:"k2"});
  const verNew = verifyEvidenceEnvelope(envNew, ctx(toTrustAnchors(store)));
  assert.equal(verNew.status, "VERIFIED");
  // expire old key
  expireKeys(store,{clock: () => Date.parse("2026-01-01T00:03:00Z")});
  const r = resolveKey(store,{keyId:"k1", atIso:"2026-01-01T00:03:00Z"});
  assert.equal(r.ok, false);
});

test("key lifecycle: store digest is deterministic", () => {
  const {publicKeyPem} = makeKeys();
  const store = createTrustStore({tenantId:"t1", providerId:"prov1", clock: () => Date.parse("2026-01-01T00:00:00Z")});
  addKey(store,{keyId:"k1", publicKeyPem, clock: () => Date.parse("2026-01-01T00:00:00Z")});
  const a = storeDigest(store);
  const b = storeDigest(store);
  assert.equal(a,b);
  assert.match(a,/^sha256:/);
});
