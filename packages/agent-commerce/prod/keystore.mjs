import fs from "node:fs";
import path from "node:path";
import { createCipheriv, createDecipheriv, randomBytes, scryptSync, generateKeyPairSync, createHash } from "node:crypto";

export const KEYSTORE_CONTRACT = "CG-KEYSTORE/1";
const ALG = "aes-256-gcm";

function kdf(passphrase, salt) {
  return scryptSync(String(passphrase), salt, 32);
}
function nowIso(clock){ return new Date(clock ? clock() : Date.now()).toISOString(); }
function assert(cond,msg){ if(!cond){ const e=new Error(msg); e.code="KEYSTORE_ERROR"; throw e; } }

export function createKeystore({ tenantId, providerId, passphrase, clock } = {}) {
  assert(tenantId && typeof tenantId==="string","tenantId required");
  assert(providerId && typeof providerId==="string","providerId required");
  assert(passphrase && String(passphrase).length >= 8, "passphrase required (min 8 chars)");
  const salt = randomBytes(16).toString("base64");
  return { contract: KEYSTORE_CONTRACT, version:1, tenant_id:tenantId, provider_id:providerId, kdf:{ name:"scrypt", salt }, created_at: nowIso(clock), updated_at: nowIso(clock), keys: [], audit: [] };
}

function encRecord(passphrase, saltB64, obj){
  const salt = Buffer.from(saltB64, "base64");
  const key = kdf(passphrase, salt);
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALG, key, iv);
  const pt = Buffer.from(JSON.stringify(obj), "utf8");
  const ct = Buffer.concat([cipher.update(pt), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { alg: ALG, iv: iv.toString("base64"), tag: tag.toString("base64"), ct: ct.toString("base64") };
}
function decRecord(passphrase, saltB64, rec){
  const salt = Buffer.from(saltB64, "base64");
  const key = kdf(passphrase, salt);
  const decipher = createDecipheriv(ALG, key, Buffer.from(rec.iv,"base64"));
  decipher.setAuthTag(Buffer.from(rec.tag,"base64"));
  const pt = Buffer.concat([decipher.update(Buffer.from(rec.ct,"base64")), decipher.final()]);
  return JSON.parse(pt.toString("utf8"));
}

function audit(store, event, details, clock){ store.audit.push({ at: nowIso(clock), event, ...details }); store.updated_at = nowIso(clock); }

export function generateAndAddKey(store, { keyId, passphrase, status="active", notBefore=null, expiresAt=null, clock } = {}){
  assert(store && store.contract===KEYSTORE_CONTRACT, "invalid keystore");
  assert(keyId && typeof keyId==="string", "keyId required");
  assert(!store.keys.find(k=>k.key_id===keyId), "duplicate keyId");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({type:"spki",format:"pem"});
  const privateKeyPem = privateKey.export({type:"pkcs8",format:"pem"});
  const encrypted_private = encRecord(passphrase, store.kdf.salt, { privateKeyPem });
  const rec = { key_id:keyId, algorithm:"ed25519", status, public_key_pem:publicKeyPem, encrypted_private, not_before:notBefore, expires_at:expiresAt, created_at:nowIso(clock), revoked_at:null, revocation_reason:null, rotated_to:null };
  store.keys.push(rec);
  audit(store,"KEY_GENERATED",{key_id:keyId,status},clock);
  return { key_id:keyId, public_key_pem:publicKeyPem, status };
}

export function decryptPrivateKey(store, { keyId, passphrase } = {}){
  const k = store.keys.find(x=>x.key_id===keyId);
  assert(k, "key not found");
  const obj = decRecord(passphrase, store.kdf.salt, k.encrypted_private);
  return obj.privateKeyPem;
}

export function revokeKey(store,{keyId, reason="revoked", clock}={}){
  const k = store.keys.find(x=>x.key_id===keyId); assert(k,"key not found"); assert(k.status!=="revoked","already revoked");
  k.status="revoked"; k.revoked_at=nowIso(clock); k.revocation_reason=reason; audit(store,"KEY_REVOKED",{key_id:keyId,reason},clock); return {key_id:keyId,status:k.status};
}
export function rotateKey(store,{oldKeyId,newKeyId,passphrase,overlapUntil=null,clock}={}){
  const oldK = store.keys.find(x=>x.key_id===oldKeyId); assert(oldK,"old key not found");
  assert(oldK.status==="active"||oldK.status==="rotating","old key not active/rotating");
  const neu = generateAndAddKey(store,{keyId:newKeyId,passphrase,status:"active",clock});
  oldK.status = overlapUntil ? "rotating" : "revoked";
  oldK.expires_at = overlapUntil || oldK.expires_at;
  if(!overlapUntil){ oldK.revoked_at = nowIso(clock); oldK.revocation_reason="rotated"; }
  oldK.rotated_to = newKeyId;
  audit(store,"KEY_ROTATED",{old_key_id:oldKeyId,new_key_id:newKeyId,overlap_until:overlapUntil||null},clock);
  return { old:{key_id:oldK.key_id,status:oldK.status}, new:neu };
}
export function expireKeys(store,{clock}={}){
  const now = Date.parse(nowIso(clock)); const changed=[];
  for(const k of store.keys){ if((k.status==="active"||k.status==="rotating") && k.expires_at && Date.parse(k.expires_at)<=now){ k.status="expired"; changed.push(k.key_id); audit(store,"KEY_EXPIRED",{key_id:k.key_id},clock); } }
  return changed;
}
export function resolvePublicKey(store,{keyId, atIso}={}){
  const k = store.keys.find(x=>x.key_id===keyId);
  if(!k) return {ok:false,code:"KEY_NOT_FOUND"};
  const at = Date.parse(atIso || new Date().toISOString());
  if(k.status==="revoked") return {ok:false,code:"KEY_REVOKED"};
  if(k.expires_at && Date.parse(k.expires_at) <= at) return {ok:false,code:"KEY_EXPIRED"};
  if(k.not_before && Date.parse(k.not_before) > at) return {ok:false,code:"KEY_NOT_YET_VALID"};
  if(k.status!=="active" && k.status!=="rotating") return {ok:false,code:"KEY_NOT_ACTIVE"};
  return {ok:true,key:{key_id:k.key_id,public_key_pem:k.public_key_pem,algorithm:k.algorithm,status:k.status}};
}
export function toTrustAnchors(store){
  const out={};
  for(const k of store.keys){ out[k.key_id]={ providerId:store.provider_id, tenantId:store.tenant_id, publicKeyPem:k.public_key_pem, status:k.status, algorithm:k.algorithm, notBefore:k.not_before||undefined, expiresAt:k.expires_at||undefined, revokedAt:k.revoked_at||undefined }; }
  return out;
}
export function storeDigest(store){ return "sha256:"+createHash("sha256").update(JSON.stringify(store)).digest("hex"); }
export function saveKeystore(file, store){ fs.mkdirSync(path.dirname(path.resolve(file)),{recursive:true}); fs.writeFileSync(file, JSON.stringify(store,null,2)+"\n"); }
export function loadKeystore(file){ return JSON.parse(fs.readFileSync(file,"utf8")); }
