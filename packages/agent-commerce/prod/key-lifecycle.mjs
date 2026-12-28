import { createHash, randomUUID } from "node:crypto";

export const KEY_LIFECYCLE_CONTRACT = "CG-KEY-LIFECYCLE/1";
export const KEY_STATUSES = Object.freeze(["active", "rotating", "revoked", "expired"]);

function nowIso(clock){ return new Date(clock ? clock() : Date.now()).toISOString(); }
function clone(x){ return JSON.parse(JSON.stringify(x)); }
function assert(cond, msg){ if(!cond) { const e=new Error(msg); e.code="KEY_LIFECYCLE_INVALID"; throw e; } }

export function createTrustStore({ tenantId, providerId, clock } = {}) {
  assert(typeof tenantId === "string" && tenantId, "tenantId required");
  assert(typeof providerId === "string" && providerId, "providerId required");
  return {
    contract: KEY_LIFECYCLE_CONTRACT,
    tenant_id: tenantId,
    provider_id: providerId,
    created_at: nowIso(clock),
    updated_at: nowIso(clock),
    keys: [],
    audit: []
  };
}

function audit(store, event, details, clock){
  store.audit.push({ at: nowIso(clock), event, ...details });
  store.updated_at = nowIso(clock);
}

export function addKey(store, { keyId, publicKeyPem, algorithm = "ed25519", status = "active", notBefore, expiresAt, clock } = {}) {
  assert(store && store.contract === KEY_LIFECYCLE_CONTRACT, "invalid store");
  assert(typeof keyId === "string" && keyId, "keyId required");
  assert(typeof publicKeyPem === "string" && publicKeyPem.includes("BEGIN PUBLIC KEY"), "publicKeyPem required");
  assert(KEY_STATUSES.includes(status), "invalid status");
  assert(!store.keys.find(k => k.key_id === keyId), "duplicate keyId");
  const rec = { key_id: keyId, provider_id: store.provider_id, tenant_id: store.tenant_id, public_key_pem: publicKeyPem, algorithm, status, not_before: notBefore || null, expires_at: expiresAt || null, created_at: nowIso(clock), revoked_at: null, revocation_reason: null, rotated_to: null };
  store.keys.push(rec);
  audit(store, "KEY_ADDED", { key_id: keyId, status }, clock);
  return clone(rec);
}

export function revokeKey(store, { keyId, reason = "revoked", clock } = {}) {
  const k = store.keys.find(x => x.key_id === keyId);
  assert(k, "key not found");
  assert(k.status !== "revoked", "already revoked");
  k.status = "revoked";
  k.revoked_at = nowIso(clock);
  k.revocation_reason = reason;
  audit(store, "KEY_REVOKED", { key_id: keyId, reason }, clock);
  return clone(k);
}

export function rotateKey(store, { oldKeyId, newKeyId, newPublicKeyPem, algorithm = "ed25519", overlapUntil, clock } = {}) {
  const oldK = store.keys.find(x => x.key_id === oldKeyId);
  assert(oldK, "old key not found");
  assert(oldK.status === "active" || oldK.status === "rotating", "old key not active/rotating");
  const newK = addKey(store, { keyId: newKeyId, publicKeyPem: newPublicKeyPem, algorithm, status: "active", clock });
  oldK.status = overlapUntil ? "rotating" : "revoked";
  oldK.expires_at = overlapUntil || oldK.expires_at;
  if (!overlapUntil) { oldK.revoked_at = nowIso(clock); oldK.revocation_reason = "rotated"; }
  oldK.rotated_to = newKeyId;
  audit(store, "KEY_ROTATED", { old_key_id: oldKeyId, new_key_id: newKeyId, overlap_until: overlapUntil || null }, clock);
  return { old: clone(oldK), new: clone(newK) };
}

export function expireKeys(store, { clock } = {}) {
  const now = Date.parse(nowIso(clock));
  const changed = [];
  for (const k of store.keys) {
    if ((k.status === "active" || k.status === "rotating") && k.expires_at && Date.parse(k.expires_at) <= now) {
      k.status = "expired";
      changed.push(k.key_id);
      audit(store, "KEY_EXPIRED", { key_id: k.key_id }, clock);
    }
  }
  return changed;
}

export function resolveKey(store, { keyId, atIso } = {}) {
  const k = store.keys.find(x => x.key_id === keyId);
  if (!k) return { ok:false, code:"KEY_NOT_FOUND" };
  const at = Date.parse(atIso || new Date().toISOString());
  if (k.status === "revoked") return { ok:false, code:"KEY_REVOKED", key: clone(k) };
  if (k.expires_at && Date.parse(k.expires_at) <= at) return { ok:false, code:"KEY_EXPIRED", key: clone(k) };
  if (k.not_before && Date.parse(k.not_before) > at) return { ok:false, code:"KEY_NOT_YET_VALID", key: clone(k) };
  if (k.status !== "active" && k.status !== "rotating") return { ok:false, code:"KEY_NOT_ACTIVE", key: clone(k) };
  return { ok:true, key: clone(k) };
}

export function toTrustAnchors(store) {
  // compatible with verifyEvidenceEnvelope ctx.trustAnchors keyed by key_id
  const out = {};
  for (const k of store.keys) {
    out[k.key_id] = {
      providerId: k.provider_id,
      tenantId: k.tenant_id,
      publicKeyPem: k.public_key_pem,
      status: k.status,
      algorithm: k.algorithm,
      notBefore: k.not_before || undefined,
      expiresAt: k.expires_at || undefined,
      revokedAt: k.revoked_at || undefined,
    };
  }
  return out;
}

export function storeDigest(store) {
  const copy = clone(store);
  return "sha256:" + createHash("sha256").update(JSON.stringify(copy)).digest("hex");
}
