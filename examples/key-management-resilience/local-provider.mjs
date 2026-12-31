// Local reference key provider (software keys, encrypted local keystore).
//
// HONEST BOUNDARY: this is a local development/reference implementation. The
// master key is supplied by the caller (for tests/demos, usually a local file).
// It is NOT an HSM, NOT a certified KMS, and NOT production key custody.
// SoftHSM2 / PKCS#11, OpenBao Transit and cloud KMS adapters are separate
// production work and must document their own non-exportability limits.
import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign as edSign,
  verify as edVerify,
} from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { KeyProvider, KmsReferenceError } from "./provider-interface.mjs";

const KEY_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const SIGNATURE_RE = /^[A-Za-z0-9+/]{86}==$/;
const B64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const USAGES = new Set(["SIGNING", "ENVELOPE"]);
const KEYSTORE_SCHEMA = "coreguard.kms.local-keystore/1";

function b64(buf) { return buf.toString("base64"); }
function fromB64(value) { return Buffer.from(value, "base64"); }
function clone(value) { return JSON.parse(JSON.stringify(value)); }

function validateStoredKeystore(doc, providerId) {
  if (!doc || typeof doc !== "object" || doc.schema !== KEYSTORE_SCHEMA) throw new KmsReferenceError("KEYSTORE_INVALID", "keystore schema invalid");
  if (doc.providerId !== providerId) throw new KmsReferenceError("KEYSTORE_PROVIDER_MISMATCH", "keystore belongs to another provider");
  if (!Array.isArray(doc.keys)) throw new KmsReferenceError("KEYSTORE_INVALID", "keystore keys array required");
  for (const key of doc.keys) {
    if (!key || typeof key !== "object" || typeof key.keyId !== "string" || !KEY_ID_RE.test(key.keyId)) throw new KmsReferenceError("KEYSTORE_INVALID", "invalid key entry");
    if (!USAGES.has(key.usage)) throw new KmsReferenceError("KEYSTORE_INVALID", "invalid key usage");
    if (!Array.isArray(key.versions) || key.versions.length === 0) throw new KmsReferenceError("KEYSTORE_INVALID", "key versions required");
    for (const v of key.versions) {
      if (!Number.isInteger(v.version) || v.version < 1 || typeof v.algorithm !== "string") throw new KmsReferenceError("KEYSTORE_INVALID", "invalid key version");
      if (!v.wrappedPrivateKey || typeof v.wrappedPrivateKey !== "object" || typeof v.wrappedPrivateKey.iv !== "string" || typeof v.wrappedPrivateKey.tag !== "string" || typeof v.wrappedPrivateKey.ciphertext !== "string") {
        throw new KmsReferenceError("KEYSTORE_INVALID", "wrapped private key required");
      }
    }
    if (!Number.isInteger(key.activeVersion) || !key.versions.some((v) => v.version === key.activeVersion)) {
      throw new KmsReferenceError("KEYSTORE_INVALID", "active key version invalid");
    }
  }
}

export class LocalKeyProvider extends KeyProvider {
  constructor({ providerId = "local-reference-kms", storePath = null, masterKey = null, audit = null, now = () => new Date().toISOString() } = {}) {
    super(providerId);
    if (typeof providerId !== "string" || providerId.length === 0) throw new KmsReferenceError("PROVIDER_INVALID", "providerId required");
    if (typeof now !== "function") throw new KmsReferenceError("CLOCK_UNAVAILABLE", "now function required");
    if (storePath !== null && (typeof storePath !== "string" || storePath.length === 0)) throw new KmsReferenceError("KEYSTORE_INVALID", "storePath must be a non-empty string or null");
    if (storePath && masterKey === null) throw new KmsReferenceError("KMS_MASTER_KEY_REQUIRED", "masterKey is required when storePath is used");
    if (masterKey !== null && (!Buffer.isBuffer(masterKey) || masterKey.length !== 32)) throw new KmsReferenceError("KMS_MASTER_KEY_INVALID", "masterKey must be a 32-byte Buffer");
    this.storePath = storePath;
    this._masterKey = masterKey ? Buffer.from(masterKey) : randomBytes(32);
    this._audit = audit;
    this._now = now;
    this._keys = new Map();
    this._material = new Map(); // keyId -> Map(version -> private material Buffer)
    if (this._audit !== null && typeof this._audit !== "function") throw new KmsReferenceError("AUDIT_SINK_INVALID", "audit must be a function");
    this._load();
  }

  _auditEvent(event) {
    if (!this._audit) return;
    try {
      this._audit(event);
    } catch {
      throw new KmsReferenceError("AUDIT_SINK_FAILED", "audit sink failed");
    }
  }

  _encrypt(plain, aad) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this._masterKey, iv);
    cipher.setAAD(Buffer.from(aad, "utf8"));
    const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    return { iv: b64(iv), tag: b64(tag), ciphertext: b64(ciphertext) };
  }

  _decrypt(wrapped, aad) {
    try {
      const iv = fromB64(wrapped.iv);
      const tag = fromB64(wrapped.tag);
      const ciphertext = fromB64(wrapped.ciphertext);
      if (iv.length !== 12 || tag.length !== 16) throw new Error("bad envelope shape");
      const decipher = createDecipheriv("aes-256-gcm", this._masterKey, iv);
      decipher.setAAD(Buffer.from(aad, "utf8"));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch {
      throw new KmsReferenceError("KEYSTORE_UNLOCK_FAILED", "key material cannot be unlocked with this master key");
    }
  }

  _aad(keyId, version, usage) { return `${keyId}:${version}:${usage}`; }

  _load() {
    if (!this.storePath) return;
    if (!fs.existsSync(this.storePath)) {
      this._persist();
      return;
    }
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(this.storePath, "utf8"));
    } catch {
      throw new KmsReferenceError("KEYSTORE_INVALID", "keystore is not valid JSON");
    }
    validateStoredKeystore(doc, this.providerId);
    for (const key of doc.keys) {
      this._keys.set(key.keyId, clone(key));
      const versions = new Map();
      for (const v of key.versions) {
        const material = this._decrypt(v.wrappedPrivateKey, this._aad(key.keyId, v.version, key.usage));
        if (key.usage === "ENVELOPE" && material.length !== 32) throw new KmsReferenceError("KEYSTORE_INVALID", "envelope key length invalid");
        versions.set(v.version, material);
      }
      this._material.set(key.keyId, versions);
    }
  }

  _persist() {
    if (!this.storePath) return;
    const doc = {
      schema: KEYSTORE_SCHEMA,
      providerId: this.providerId,
      updatedAt: this._now(),
      keys: [...this._keys.values()].sort((a, b) => a.keyId.localeCompare(b.keyId)),
    };
    const tmp = `${this.storePath}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tmp, this.storePath);
    } catch {
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore cleanup error */ }
      throw new KmsReferenceError("KEYSTORE_WRITE_FAILED", "keystore write failed");
    }
  }

  _publicMeta(key) {
    const meta = {
      keyId: key.keyId,
      usage: key.usage,
      status: key.status,
      activeVersion: key.activeVersion,
      createdAt: key.createdAt,
      ...(key.revokedAt ? { revokedAt: key.revokedAt } : {}),
      ...(key.revokedReason ? { revokedReason: key.revokedReason } : {}),
      versions: key.versions.map((v) => ({
        version: v.version,
        algorithm: v.algorithm,
        status: v.status,
        createdAt: v.createdAt,
        ...(v.retiredAt ? { retiredAt: v.retiredAt } : {}),
        ...(v.publicKeyPem ? { publicKeyPem: v.publicKeyPem } : {}),
      })),
    };
    return clone(meta);
  }

  _key(keyId) {
    if (typeof keyId !== "string" || !KEY_ID_RE.test(keyId)) throw new KmsReferenceError("KEY_ID_INVALID", "invalid keyId");
    const key = this._keys.get(keyId);
    if (!key) throw new KmsReferenceError("KEY_NOT_FOUND", `key not found: ${keyId}`);
    return key;
  }

  _newVersion(key, version) {
    if (key.usage === "SIGNING") {
      const pair = generateKeyPairSync("ed25519");
      const privateDer = pair.privateKey.export({ type: "pkcs8", format: "der" });
      const publicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" });
      const wrappedPrivateKey = this._encrypt(privateDer, this._aad(key.keyId, version, key.usage));
      const meta = { version, algorithm: "Ed25519", status: "ACTIVE", createdAt: this._now(), publicKeyPem, wrappedPrivateKey };
      key.versions.push(meta);
      this._material.get(key.keyId).set(version, privateDer);
      return;
    }
    if (key.usage === "ENVELOPE") {
      const kek = randomBytes(32);
      const wrappedPrivateKey = this._encrypt(kek, this._aad(key.keyId, version, key.usage));
      const meta = { version, algorithm: "AES-256-GCM", status: "ACTIVE", createdAt: this._now(), wrappedPrivateKey };
      key.versions.push(meta);
      this._material.get(key.keyId).set(version, kek);
      return;
    }
    throw new KmsReferenceError("KEY_USAGE_INVALID", "unsupported key usage");
  }

  createKey({ keyId = null, usage = "SIGNING" } = {}) {
    if (!USAGES.has(usage)) throw new KmsReferenceError("KEY_USAGE_INVALID", "usage must be SIGNING or ENVELOPE");
    const id = keyId ?? `key-${randomBytes(6).toString("hex")}`;
    if (typeof id !== "string" || !KEY_ID_RE.test(id)) throw new KmsReferenceError("KEY_ID_INVALID", "invalid keyId");
    if (this._keys.has(id)) throw new KmsReferenceError("KEY_ALREADY_EXISTS", `key already exists: ${id}`);
    const key = { keyId: id, usage, status: "ACTIVE", activeVersion: 1, createdAt: this._now(), versions: [] };
    this._keys.set(id, key);
    this._material.set(id, new Map());
    this._newVersion(key, 1);
    try {
      this._persist();
      this._auditEvent({ type: "KEY_CREATED", providerId: this.providerId, keyId: id, usage, version: 1, algorithm: key.versions[0].algorithm });
    } catch (error) {
      this._keys.delete(id);
      this._material.delete(id);
      try { this._persist(); } catch { /* best-effort rollback of persisted state */ }
      throw error;
    }
    return this._publicMeta(key);
  }

  getKey(keyId) { return this._publicMeta(this._key(keyId)); }

  getPublicKey(keyId, version = undefined) {
    const key = this._key(keyId);
    if (key.usage !== "SIGNING") throw new KmsReferenceError("KEY_USAGE_MISMATCH", "key is not a signing key");
    const v = version === undefined ? key.activeVersion : version;
    const entry = key.versions.find((x) => x.version === v);
    if (!entry) throw new KmsReferenceError("KEY_VERSION_NOT_FOUND", `key version not found: ${v}`);
    return { keyId, version: v, algorithm: "Ed25519", publicKeyPem: entry.publicKeyPem };
  }

  listKeys() { return [...this._keys.values()].map((k) => this._publicMeta(k)).sort((a, b) => a.keyId.localeCompare(b.keyId)); }

  rotateKey(keyId) {
    const key = this._key(keyId);
    if (key.status === "REVOKED") throw new KmsReferenceError("KEY_REVOKED", "revoked keys cannot be rotated");
    const current = key.versions.find((v) => v.version === key.activeVersion);
    current.status = "RETIRED";
    current.retiredAt = this._now();
    const nextVersion = Math.max(...key.versions.map((v) => v.version)) + 1;
    key.activeVersion = nextVersion;
    this._newVersion(key, nextVersion);
    this._persist();
    this._auditEvent({ type: "KEY_ROTATED", providerId: this.providerId, keyId, retiredVersion: current.version, activeVersion: nextVersion, algorithm: key.versions[key.versions.length - 1].algorithm });
    return this._publicMeta(key);
  }

  revokeKey(keyId, { reason = "unspecified" } = {}) {
    const key = this._key(keyId);
    if (key.status === "REVOKED") return this._publicMeta(key);
    key.status = "REVOKED";
    key.revokedAt = this._now();
    key.revokedReason = typeof reason === "string" ? reason : "unspecified";
    this._persist();
    this._auditEvent({ type: "KEY_REVOKED", providerId: this.providerId, keyId, activeVersion: key.activeVersion, reason: key.revokedReason });
    return this._publicMeta(key);
  }

  sign({ keyId, data, version = undefined } = {}) {
    const key = this._key(keyId);
    if (key.status === "REVOKED") throw new KmsReferenceError("KEY_REVOKED", "revoked keys cannot sign");
    if (key.usage !== "SIGNING") throw new KmsReferenceError("KEY_USAGE_MISMATCH", "key is not a signing key");
    const v = version === undefined ? key.activeVersion : version;
    const entry = key.versions.find((x) => x.version === v);
    if (!entry) throw new KmsReferenceError("KEY_VERSION_NOT_FOUND", `key version not found: ${v}`);
    if (entry.status !== "ACTIVE") throw new KmsReferenceError("KEY_VERSION_NOT_ACTIVE", "only the active key version can sign");
    if (typeof data !== "string" && !Buffer.isBuffer(data)) throw new KmsReferenceError("SIGN_DATA_INVALID", "data must be a string or Buffer");
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
    const material = this._material.get(keyId)?.get(v);
    if (!material) throw new KmsReferenceError("KEY_MATERIAL_UNAVAILABLE", "key material unavailable");
    let signature;
    try {
      const signerKey = createPrivateKey({ key: material, format: "der", type: "pkcs8" });
      signature = edSign(null, buf, signerKey).toString("base64");
    } catch {
      throw new KmsReferenceError("SIGN_FAILED", "signature operation failed");
    }
    this._auditEvent({ type: "KEY_SIGNED", providerId: this.providerId, keyId, version: v, algorithm: "Ed25519", dataBytes: buf.length });
    return { keyId, version: v, algorithm: "Ed25519", signature };
  }

  verify({ keyId, version = undefined, data, signature } = {}) {
    const fail = (code) => ({ ok: false, code });
    try {
      if (!keyId || typeof keyId !== "string") return fail("KEY_NOT_FOUND");
      const key = this._keys.get(keyId);
      if (!key) return fail("KEY_NOT_FOUND");
      if (key.status === "REVOKED") return fail("KEY_REVOKED");
      if (key.usage !== "SIGNING") return fail("KEY_USAGE_MISMATCH");
      const v = version === undefined ? key.activeVersion : version;
      if (!Number.isInteger(v)) return fail("KEY_VERSION_NOT_FOUND");
      const entry = key.versions.find((x) => x.version === v);
      if (!entry) return fail("KEY_VERSION_NOT_FOUND");
      if (entry.status === "REVOKED") return fail("KEY_REVOKED");
      if (typeof signature !== "string" || !SIGNATURE_RE.test(signature)) return fail("SIGNATURE_INVALID");
      const sigBytes = Buffer.from(signature, "base64");
      if (sigBytes.length !== 64 || sigBytes.toString("base64") !== signature) return fail("SIGNATURE_INVALID");
      if (typeof data !== "string" && !Buffer.isBuffer(data)) return fail("VERIFY_DATA_INVALID");
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
      const publicKey = createPublicKey(entry.publicKeyPem);
      const ok = edVerify(null, buf, publicKey, sigBytes);
      if (!ok) return fail("SIGNATURE_INVALID");
      return { ok: true, code: "OK", keyId, version: v, algorithm: "Ed25519", keyStatus: entry.status, keyRevoked: false };
    } catch {
      return fail("SIGNATURE_INVALID");
    }
  }

  wrapKey({ keyId, plaintextKey } = {}) {
    const key = this._key(keyId);
    if (key.status === "REVOKED") throw new KmsReferenceError("KEY_REVOKED", "revoked keys cannot wrap");
    if (key.usage !== "ENVELOPE") throw new KmsReferenceError("KEY_USAGE_MISMATCH", "key is not an envelope key");
    if (!Buffer.isBuffer(plaintextKey) || plaintextKey.length !== 32) throw new KmsReferenceError("WRAP_KEY_INVALID", "plaintextKey must be a 32-byte Buffer");
    const v = key.activeVersion;
    const entry = key.versions.find((x) => x.version === v);
    if (!entry || entry.status !== "ACTIVE") throw new KmsReferenceError("KEY_VERSION_NOT_ACTIVE", "active envelope key version unavailable");
    const kek = this._material.get(keyId)?.get(v);
    if (!kek) throw new KmsReferenceError("KEY_MATERIAL_UNAVAILABLE", "key material unavailable");
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", kek, iv);
    cipher.setAAD(Buffer.from(`wrap:${keyId}:${v}`, "utf8"));
    const ciphertext = Buffer.concat([cipher.update(plaintextKey), cipher.final()]);
    const tag = cipher.getAuthTag();
    this._auditEvent({ type: "KEY_WRAPPED", providerId: this.providerId, keyId, version: v, algorithm: "AES-256-GCM" });
    return { keyId, version: v, algorithm: "AES-256-GCM", iv: b64(iv), tag: b64(tag), ciphertext: b64(ciphertext) };
  }

  unwrapKey(wrapped = {}) {
    try {
      if (!wrapped || typeof wrapped !== "object") throw new KmsReferenceError("WRAPPED_KEY_INVALID", "wrapped key object required");
      const { keyId, version, algorithm, iv, tag, ciphertext } = wrapped;
      if (typeof keyId !== "string" || !Number.isInteger(version) || algorithm !== "AES-256-GCM") {
        throw new KmsReferenceError("WRAPPED_KEY_INVALID", "wrapped key metadata invalid");
      }
      if (typeof iv !== "string" || typeof tag !== "string" || typeof ciphertext !== "string" || !B64_RE.test(iv) || !B64_RE.test(tag) || !B64_RE.test(ciphertext)) {
        throw new KmsReferenceError("WRAPPED_KEY_INVALID", "wrapped key encoding invalid");
      }
      const key = this._key(keyId);
      if (key.status === "REVOKED") throw new KmsReferenceError("KEY_REVOKED", "revoked keys cannot unwrap");
      if (key.usage !== "ENVELOPE") throw new KmsReferenceError("KEY_USAGE_MISMATCH", "key is not an envelope key");
      const entry = key.versions.find((x) => x.version === version);
      if (!entry) throw new KmsReferenceError("KEY_VERSION_NOT_FOUND", "wrapped key version not found");
      if (entry.status === "REVOKED") throw new KmsReferenceError("KEY_REVOKED", "key version revoked");
      const kek = this._material.get(keyId)?.get(version);
      if (!kek) throw new KmsReferenceError("KEY_MATERIAL_UNAVAILABLE", "key material unavailable");
      const ivBuf = fromB64(iv);
      const tagBuf = fromB64(tag);
      const ctBuf = fromB64(ciphertext);
      if (ivBuf.length !== 12 || tagBuf.length !== 16 || ctBuf.length !== 32) throw new KmsReferenceError("WRAPPED_KEY_INVALID", "wrapped key length invalid");
      const decipher = createDecipheriv("aes-256-gcm", kek, ivBuf);
      decipher.setAAD(Buffer.from(`wrap:${keyId}:${version}`, "utf8"));
      decipher.setAuthTag(tagBuf);
      const plaintext = Buffer.concat([decipher.update(ctBuf), decipher.final()]);
      this._auditEvent({ type: "KEY_UNWRAPPED", providerId: this.providerId, keyId, version: version });
      return plaintext;
    } catch (error) {
      if (error instanceof KmsReferenceError) throw error;
      throw new KmsReferenceError("WRAP_AUTH_FAILED", "wrapped key authentication failed");
    }
  }

  dispose() {
    for (const versions of this._material.values()) {
      for (const material of versions.values()) material.fill(0);
    }
    this._material.clear();
    this._masterKey.fill(0);
  }
}

export function generateMasterKey() { return randomBytes(32); }
