// SoftHSM2 / PKCS#11-shaped key provider adapter (SIMULATION).
//
// HONEST BOUNDARY: the default backend here is an in-process PKCS#11-shaped
// simulator. It is NOT a physical HSM, NOT a real SoftHSM2 token, and NOT
// production key custody. SoftHSM2 itself is software simulation, not hardware.
// A real PKCS#11 binding (for example a native pkcs11 module plus SoftHSM2)
// can be injected through `backend`; see softhsm-pkcs11-native-backend.mjs and
// docs/execution-trust/SOFTHSM2-PKCS11-NATIVE-RUN-2027-01-01.md. No native
// binding is bundled. SoftHSM2 is software simulation, not a physical HSM.
//
// The adapter implements the same provider contract as LocalKeyProvider:
// createKey / getKey / getPublicKey / listKeys / rotateKey / revokeKey / sign /
// verify / wrapKey / unwrapKey. Private key material stays inside the backend
// object and is never returned in public metadata.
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

import { KeyProvider, KmsReferenceError } from "./provider-interface.mjs";

const KEY_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const SIGNATURE_RE = /^[A-Za-z0-9+/]{86}==$/;
const B64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const USAGES = new Set(["SIGNING", "ENVELOPE"]);

function b64(buf) { return buf.toString("base64"); }
function fromB64(value) { return Buffer.from(value, "base64"); }
function clone(value) { return JSON.parse(JSON.stringify(value)); }

/**
 * In-process PKCS#11-shaped simulator. It keeps private material inside a map
 * keyed by opaque handles. This is a test backend, not a real PKCS#11 module.
 */
export function createSimulatedPkcs11Backend({ tokenLabel = "coreguard-sim-token" } = {}) {
  const objects = new Map();
  let nextHandle = 0x100;
  const add = (object) => {
    const handle = nextHandle++;
    objects.set(handle, object);
    return handle;
  };
  return {
    simulation: true,
    tokenLabel,
    generateSigningKey() {
      const pair = generateKeyPairSync("ed25519");
      const privateDer = pair.privateKey.export({ type: "pkcs8", format: "der" });
      const publicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" });
      const handle = add({ type: "ED25519_PRIVATE", material: privateDer });
      return { handle, publicKeyPem };
    },
    generateEnvelopeKey() {
      const handle = add({ type: "AES256_SECRET", material: randomBytes(32) });
      return { handle };
    },
    signEd25519(handle, data) {
      const object = objects.get(handle);
      if (!object || object.type !== "ED25519_PRIVATE") throw new Error("PKCS11_OBJECT_NOT_FOUND");
      const signerKey = createPrivateKey({ key: object.material, format: "der", type: "pkcs8" });
      return edSign(null, data, signerKey);
    },
    wrapAesGcm(handle, plaintextKey, aad) {
      const object = objects.get(handle);
      if (!object || object.type !== "AES256_SECRET") throw new Error("PKCS11_OBJECT_NOT_FOUND");
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", object.material, iv);
      cipher.setAAD(Buffer.from(aad, "utf8"));
      const ciphertext = Buffer.concat([cipher.update(plaintextKey), cipher.final()]);
      return { iv: b64(iv), tag: b64(cipher.getAuthTag()), ciphertext: b64(ciphertext) };
    },
    unwrapAesGcm(handle, wrapped, aad) {
      const object = objects.get(handle);
      if (!object || object.type !== "AES256_SECRET") throw new Error("PKCS11_OBJECT_NOT_FOUND");
      const iv = fromB64(wrapped.iv);
      const tag = fromB64(wrapped.tag);
      const ciphertext = fromB64(wrapped.ciphertext);
      if (iv.length !== 12 || tag.length !== 16 || ciphertext.length !== 32) throw new Error("PKCS11_WRAPPED_LENGTH");
      const decipher = createDecipheriv("aes-256-gcm", object.material, iv);
      decipher.setAAD(Buffer.from(aad, "utf8"));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    },
    destroyObject(handle) {
      const object = objects.get(handle);
      if (object && Buffer.isBuffer(object.material)) object.material.fill(0);
      return objects.delete(handle);
    },
    dispose() {
      for (const handle of [...objects.keys()]) this.destroyObject(handle);
    },
  };
}

export class SoftHsmPkcs11Provider extends KeyProvider {
  constructor({
    providerId = "softhsm2-pkcs11-sim",
    tokenLabel = "coreguard-sim-token",
    backend = null,
    audit = null,
    now = () => new Date().toISOString(),
  } = {}) {
    super(providerId);
    if (typeof providerId !== "string" || providerId.length === 0) throw new KmsReferenceError("PROVIDER_INVALID", "providerId required");
    if (typeof now !== "function") throw new KmsReferenceError("CLOCK_UNAVAILABLE", "now function required");
    if (audit !== null && typeof audit !== "function") throw new KmsReferenceError("AUDIT_SINK_INVALID", "audit must be a function");
    this.tokenLabel = tokenLabel;
    this._backend = backend ?? createSimulatedPkcs11Backend({ tokenLabel });
    this._backendLabel = typeof this._backend.auditLabel === "string" && this._backend.auditLabel.length > 0 ? this._backend.auditLabel : "pkcs11-simulation";
    this._audit = audit;
    this._now = now;
    this._keys = new Map();
  }

  _auditEvent(event) {
    if (!this._audit) return;
    try {
      this._audit(event);
    } catch {
      throw new KmsReferenceError("AUDIT_SINK_FAILED", "audit sink failed");
    }
  }

  _publicMeta(key) {
    return clone({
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
    });
  }

  _key(keyId) {
    if (typeof keyId !== "string" || !KEY_ID_RE.test(keyId)) throw new KmsReferenceError("KEY_ID_INVALID", "invalid keyId");
    const key = this._keys.get(keyId);
    if (!key) throw new KmsReferenceError("KEY_NOT_FOUND", `key not found: ${keyId}`);
    return key;
  }

  _newVersion(key, version) {
    if (key.usage === "SIGNING") {
      const { handle, publicKeyPem } = this._backend.generateSigningKey();
      key.versions.push({ version, algorithm: "Ed25519", status: "ACTIVE", createdAt: this._now(), publicKeyPem, handle });
      return;
    }
    if (key.usage === "ENVELOPE") {
      const { handle } = this._backend.generateEnvelopeKey();
      key.versions.push({ version, algorithm: "AES-256-GCM", status: "ACTIVE", createdAt: this._now(), handle });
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
    this._newVersion(key, 1);
    try {
      this._auditEvent({ type: "KEY_CREATED", providerId: this.providerId, keyId: id, usage, version: 1, algorithm: key.versions[0].algorithm, backend: this._backendLabel });
    } catch (error) {
      this._keys.delete(id);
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
    this._auditEvent({ type: "KEY_ROTATED", providerId: this.providerId, keyId, retiredVersion: current.version, activeVersion: nextVersion, algorithm: key.versions[key.versions.length - 1].algorithm, backend: this._backendLabel });
    return this._publicMeta(key);
  }

  revokeKey(keyId, { reason = "unspecified" } = {}) {
    const key = this._key(keyId);
    if (key.status === "REVOKED") return this._publicMeta(key);
    key.status = "REVOKED";
    key.revokedAt = this._now();
    key.revokedReason = typeof reason === "string" ? reason : "unspecified";
    // Destroy private objects in the simulated token; verify still fails closed by status.
    for (const entry of key.versions) {
      if (entry.handle !== undefined) this._backend.destroyObject(entry.handle);
      delete entry.handle;
    }
    this._auditEvent({ type: "KEY_REVOKED", providerId: this.providerId, keyId, activeVersion: key.activeVersion, reason: key.revokedReason, backend: this._backendLabel });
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
    let signature;
    try {
      signature = b64(this._backend.signEd25519(entry.handle, buf));
    } catch {
      throw new KmsReferenceError("SIGN_FAILED", "signature operation failed");
    }
    this._auditEvent({ type: "KEY_SIGNED", providerId: this.providerId, keyId, version: v, algorithm: "Ed25519", dataBytes: buf.length, backend: this._backendLabel });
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
      const sigBytes = fromB64(signature);
      if (sigBytes.length !== 64 || b64(sigBytes) !== signature) return fail("SIGNATURE_INVALID");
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
    let wrapped;
    try {
      wrapped = this._backend.wrapAesGcm(entry.handle, plaintextKey, `wrap:${keyId}:${v}`);
    } catch {
      throw new KmsReferenceError("WRAP_FAILED", "wrap operation failed");
    }
    this._auditEvent({ type: "KEY_WRAPPED", providerId: this.providerId, keyId, version: v, algorithm: "AES-256-GCM", backend: this._backendLabel });
    return { keyId, version: v, algorithm: "AES-256-GCM", iv: wrapped.iv, tag: wrapped.tag, ciphertext: wrapped.ciphertext };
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
      const ivBuf = fromB64(iv);
      const tagBuf = fromB64(tag);
      const ctBuf = fromB64(ciphertext);
      if (ivBuf.length !== 12 || tagBuf.length !== 16 || ctBuf.length !== 32) throw new KmsReferenceError("WRAPPED_KEY_INVALID", "wrapped key length invalid");
      const plaintext = this._backend.unwrapAesGcm(entry.handle, { iv, tag, ciphertext }, `wrap:${keyId}:${version}`);
      this._auditEvent({ type: "KEY_UNWRAPPED", providerId: this.providerId, keyId, version, backend: this._backendLabel });
      return plaintext;
    } catch (error) {
      if (error instanceof KmsReferenceError) throw error;
      throw new KmsReferenceError("WRAP_AUTH_FAILED", "wrapped key authentication failed");
    }
  }

  dispose() {
    if (typeof this._backend.dispose === "function") this._backend.dispose();
    this._keys.clear();
  }
}

export function createSimulatedSoftHsmProvider(options = {}) {
  return new SoftHsmPkcs11Provider(options);
}
