// Optional OpenBao Transit adapter for the CoreGuard key provider interface.
//
// SCOPE: this is an OPTIONAL PRODUCTION ADAPTER target for a self-hosted
// OpenBao server with the Transit secrets engine enabled. It is not the
// default provider and it is not production-approved. SoftHSM2/local providers
// remain the offline reference. OpenBao is not an HSM by itself.
//
// The adapter delegates key creation, rotation, signing, verification and
// wrap/unwrap to OpenBao Transit over HTTP:
//   SIGNING keys  -> Transit key type "ed25519"
//   ENVELOPE keys -> Transit key type "aes256-gcm96"
// OpenBao holds the private key material. Public Ed25519 keys are read from
// the Transit key metadata as SPKI PEM. Wrapped envelope keys are opaque
// OpenBao ciphertext strings ("vault:v<version>:...") in the `ciphertext`
// field; unlike the local/PKCS#11 providers there are no separate iv/tag
// fields because Transit owns the AEAD nonce and tag.
//
// Every method is async because it performs HTTP. verify() returns
// { ok: false, code: "PROVIDER_UNAVAILABLE" } when OpenBao cannot be reached;
// operations that need a key operation throw PROVIDER_UNAVAILABLE.
//
// Limits this adapter does NOT solve: token renewal/rotation, TLS setup,
// OpenBao policies, seal/unseal, auto-unseal, backup/restore, HA/cluster
// operation, namespaces, multi-process metadata recovery, audit-device
// delivery, key ceremony or independent security review. The key metadata
// registry is process-local: createKey/rotateKey/revokeKey are tracked in this
// object; a restart does not rediscover keys created by an earlier process.
import { randomBytes } from "node:crypto";

import { KeyProvider, KmsReferenceError } from "./provider-interface.mjs";

const KEY_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const SIGNATURE_RE = /^[A-Za-z0-9+/]{86}==$/;
const B64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const OPENBAO_CIPHERTEXT_RE = /^vault:v([1-9][0-9]*):([A-Za-z0-9+/]+={0,2})$/;
const OPENBAO_SIGNATURE_RE = /^vault:v([1-9][0-9]*):([A-Za-z0-9+/]{86}==)$/;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const USAGES = new Set(["SIGNING", "ENVELOPE"]);
const ADAPTER_SCOPE = "OPTIONAL_PRODUCTION_ADAPTER";

function clone(value) { return JSON.parse(JSON.stringify(value)); }
function spkiPem(raw32) {
  const der = Buffer.concat([ED25519_SPKI_PREFIX, raw32]);
  const b64 = der.toString("base64").match(/.{1,64}/g) ?? [];
  return ["-----BEGIN PUBLIC KEY-----", ...b64, "-----END PUBLIC KEY-----", ""].join("\n");
}

class OpenBaoHttpError extends Error {
  constructor(status, errors) {
    super(`OpenBao Transit returned HTTP ${status}`);
    this.name = "OpenBaoHttpError";
    this.status = status;
    this.errors = errors;
  }
}

function encodeKeyName(name) { return encodeURIComponent(name); }

export class OpenBaoTransitProvider extends KeyProvider {
  constructor({
    providerId = "openbao-transit",
    baseUrl = "http://127.0.0.1:8200",
    token = null,
    mount = "transit",
    keyPrefix = "coreguard-",
    fetchImpl = null,
    timeoutMs = 5000,
    audit = null,
    now = () => new Date().toISOString(),
  } = {}) {
    super(providerId);
    if (typeof providerId !== "string" || providerId.length === 0) throw new KmsReferenceError("PROVIDER_INVALID", "providerId required");
    if (typeof baseUrl !== "string" || baseUrl.length === 0) throw new KmsReferenceError("PROVIDER_INVALID", "baseUrl required");
    let parsed;
    try { parsed = new URL(baseUrl); } catch { throw new KmsReferenceError("PROVIDER_INVALID", "baseUrl must be a valid URL"); }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new KmsReferenceError("PROVIDER_INVALID", "baseUrl must use http or https");
    if (typeof token !== "string" || token.length === 0) throw new KmsReferenceError("PROVIDER_AUTH_FAILED", "OpenBao token required");
    if (typeof mount !== "string" || mount.length === 0) throw new KmsReferenceError("PROVIDER_INVALID", "mount path required");
    if (typeof keyPrefix !== "string" || !/^[A-Za-z0-9._-]*$/.test(keyPrefix)) throw new KmsReferenceError("PROVIDER_INVALID", "keyPrefix contains unsupported characters");
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 60000) throw new KmsReferenceError("PROVIDER_INVALID", "timeoutMs must be an integer from 1 to 60000");
    if (typeof now !== "function") throw new KmsReferenceError("CLOCK_UNAVAILABLE", "now function required");
    if (audit !== null && typeof audit !== "function") throw new KmsReferenceError("AUDIT_SINK_INVALID", "audit must be a function");
    this.adapterScope = ADAPTER_SCOPE;
    this.providerKind = "openbao-transit";
    this.baseUrl = parsed.toString().replace(/\/+$/, "");
    this.mount = mount.replace(/^\/+|\/+$/g, "");
    this.keyPrefix = keyPrefix;
    this.timeoutMs = timeoutMs;
    this._token = token;
    this._fetch = fetchImpl ?? globalThis.fetch;
    if (typeof this._fetch !== "function") throw new KmsReferenceError("PROVIDER_INVALID", "fetch implementation required");
    this._audit = audit;
    this._now = now;
    this._keys = new Map();
  }

  _openbaoName(keyId) { return `${this.keyPrefix}${keyId}`; }

  _auditEvent(event) {
    if (!this._audit) return;
    try {
      this._audit({ ...event, adapterScope: ADAPTER_SCOPE, backend: "openbao-transit" });
    } catch {
      throw new KmsReferenceError("AUDIT_SINK_FAILED", "audit sink failed");
    }
  }

  async _request(method, apiPath, body = undefined, { expected = [200, 204] } = {}) {
    const mountPath = this.mount.split("/").filter(Boolean).map(encodeURIComponent).join("/");
    const url = `${this.baseUrl}/v1/${mountPath}${apiPath}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response;
    try {
      response = await this._fetch(url, {
        method,
        headers: {
          "X-Vault-Token": this._token,
          "Accept": "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal,
      });
    } catch {
      clearTimeout(timer);
      throw new KmsReferenceError("PROVIDER_UNAVAILABLE", "OpenBao Transit is unavailable");
    }
    let text = "";
    try {
      text = await response.text();
    } catch {
      clearTimeout(timer);
      throw new KmsReferenceError("PROVIDER_UNAVAILABLE", "OpenBao Transit response could not be read");
    } finally {
      clearTimeout(timer);
    }
    let json = null;
    if (text.length > 0) {
      try { json = JSON.parse(text); } catch { json = null; }
    }
    if (!expected.includes(response.status)) {
      const errors = Array.isArray(json?.errors) ? json.errors.map(String) : [];
      if (response.status === 401 || response.status === 403) {
        throw new KmsReferenceError("PROVIDER_AUTH_FAILED", "OpenBao Transit rejected the token");
      }
      if (response.status >= 500 || response.status === 429) {
        throw new KmsReferenceError("PROVIDER_UNAVAILABLE", `OpenBao Transit returned HTTP ${response.status}`);
      }
      throw new OpenBaoHttpError(response.status, errors);
    }
    return json;
  }

  _remoteVersionData(data, usage) {
    if (!data || typeof data !== "object" || !Number.isInteger(data.latest_version) || data.latest_version < 1 || !data.keys || typeof data.keys !== "object") {
      throw new KmsReferenceError("PROVIDER_RESPONSE_INVALID", "OpenBao Transit key metadata invalid");
    }
    const publicKeys = new Map();
    if (usage === "SIGNING") {
      for (let version = 1; version <= data.latest_version; version += 1) {
        const entry = data.keys[String(version)];
        const raw = entry && typeof entry === "object" ? entry.public_key : null;
        if (typeof raw !== "string") throw new KmsReferenceError("PROVIDER_RESPONSE_INVALID", "OpenBao Transit Ed25519 public key missing");
        const bytes = Buffer.from(raw, "base64");
        if (bytes.length !== 32) throw new KmsReferenceError("PROVIDER_RESPONSE_INVALID", "OpenBao Transit Ed25519 public key length invalid");
        publicKeys.set(version, spkiPem(bytes));
      }
    }
    return { latestVersion: data.latest_version, publicKeys };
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

  async _readRemoteKey(key) {
    let json;
    try {
      json = await this._request("GET", `/keys/${encodeKeyName(key.openbaoName)}`);
    } catch (error) {
      if (error instanceof KmsReferenceError) throw error;
      throw new KmsReferenceError("KEY_NOT_FOUND", "OpenBao Transit key not found");
    }
    return json?.data;
  }

  async createKey({ keyId = null, usage = "SIGNING" } = {}) {
    if (!USAGES.has(usage)) throw new KmsReferenceError("KEY_USAGE_INVALID", "usage must be SIGNING or ENVELOPE");
    const id = keyId ?? `key-${randomBytes(6).toString("hex")}`;
    if (typeof id !== "string" || !KEY_ID_RE.test(id)) throw new KmsReferenceError("KEY_ID_INVALID", "invalid keyId");
    if (this._keys.has(id)) throw new KmsReferenceError("KEY_ALREADY_EXISTS", `key already exists: ${id}`);
    const openbaoName = this._openbaoName(id);
    const type = usage === "SIGNING" ? "ed25519" : "aes256-gcm96";
    let json;
    try {
      json = await this._request("POST", `/keys/${encodeKeyName(openbaoName)}`, { type, derived: false }, { expected: [200, 204] });
    } catch (error) {
      if (error instanceof KmsReferenceError) throw error;
      if (error instanceof OpenBaoHttpError && error.status === 400 && error.errors.some((e) => /already exists/i.test(e))) {
        throw new KmsReferenceError("KEY_ALREADY_EXISTS", `key already exists in OpenBao: ${id}`);
      }
      throw new KmsReferenceError("KEY_CREATE_FAILED", "OpenBao Transit key creation failed");
    }
    let data = json?.data;
    if (!data || !Number.isInteger(data.latest_version)) data = await this._readRemoteKey({ openbaoName });
    let remote;
    try { remote = this._remoteVersionData(data, usage); } catch (error) { if (error instanceof KmsReferenceError) throw error; throw new KmsReferenceError("PROVIDER_RESPONSE_INVALID", "OpenBao Transit key metadata invalid"); }
    const now = this._now();
    const versions = [];
    for (let version = 1; version <= remote.latestVersion; version += 1) {
      const isActive = version === remote.latestVersion;
      versions.push({
        version,
        algorithm: usage === "SIGNING" ? "Ed25519" : "AES-256-GCM",
        status: isActive ? "ACTIVE" : "RETIRED",
        createdAt: now,
        ...(isActive ? {} : { retiredAt: now }),
        ...(usage === "SIGNING" ? { publicKeyPem: remote.publicKeys.get(version) } : {}),
      });
    }
    const key = {
      keyId: id,
      openbaoName,
      usage,
      status: "ACTIVE",
      activeVersion: remote.latestVersion,
      createdAt: now,
      versions,
      _remoteRevoked: false,
      _remoteDeletionPending: false,
    };
    this._keys.set(id, key);
    try {
      this._auditEvent({ type: "KEY_CREATED", providerId: this.providerId, keyId: id, usage, version: key.activeVersion, algorithm: versions[versions.length - 1].algorithm });
    } catch (error) {
      this._keys.delete(id);
      throw error;
    }
    return this._publicMeta(key);
  }

  async getKey(keyId) { return this._publicMeta(this._key(keyId)); }

  getPublicKey(keyId, version = undefined) {
    const key = this._key(keyId);
    if (key.usage !== "SIGNING") throw new KmsReferenceError("KEY_USAGE_MISMATCH", "key is not a signing key");
    const v = version === undefined ? key.activeVersion : version;
    const entry = key.versions.find((x) => x.version === v);
    if (!entry) throw new KmsReferenceError("KEY_VERSION_NOT_FOUND", `key version not found: ${v}`);
    return { keyId, version: v, algorithm: "Ed25519", publicKeyPem: entry.publicKeyPem };
  }

  listKeys() { return [...this._keys.values()].map((k) => this._publicMeta(k)).sort((a, b) => a.keyId.localeCompare(b.keyId)); }

  async rotateKey(keyId) {
    const key = this._key(keyId);
    if (key.status === "REVOKED") throw new KmsReferenceError("KEY_REVOKED", "revoked keys cannot be rotated");
    const current = key.versions.find((v) => v.version === key.activeVersion);
    let json;
    try {
      json = await this._request("POST", `/keys/${encodeKeyName(key.openbaoName)}/rotate`, {}, { expected: [200, 204] });
    } catch (error) {
      if (error instanceof KmsReferenceError) throw error;
      throw new KmsReferenceError("ROTATE_FAILED", "OpenBao Transit key rotation failed");
    }
    let data = json?.data;
    if (!data || !Number.isInteger(data.latest_version)) data = await this._readRemoteKey(key);
    let remote;
    try { remote = this._remoteVersionData(data, key.usage); } catch (error) { if (error instanceof KmsReferenceError) throw error; throw new KmsReferenceError("PROVIDER_RESPONSE_INVALID", "OpenBao Transit key metadata invalid"); }
    if (remote.latestVersion <= key.activeVersion) throw new KmsReferenceError("PROVIDER_RESPONSE_INVALID", "OpenBao Transit rotation did not advance the key version");
    const now = this._now();
    current.status = "RETIRED";
    current.retiredAt = now;
    const maxKnown = Math.max(...key.versions.map((v) => v.version));
    for (let version = maxKnown + 1; version <= remote.latestVersion; version += 1) {
      const isActive = version === remote.latestVersion;
      key.versions.push({
        version,
        algorithm: key.usage === "SIGNING" ? "Ed25519" : "AES-256-GCM",
        status: isActive ? "ACTIVE" : "RETIRED",
        createdAt: now,
        ...(isActive ? {} : { retiredAt: now }),
        ...(key.usage === "SIGNING" ? { publicKeyPem: remote.publicKeys.get(version) } : {}),
      });
    }
    key.activeVersion = remote.latestVersion;
    this._auditEvent({ type: "KEY_ROTATED", providerId: this.providerId, keyId, retiredVersion: current.version, activeVersion: key.activeVersion, algorithm: key.versions[key.versions.length - 1].algorithm });
    return this._publicMeta(key);
  }

  async _deleteRemoteKey(key) {
    const name = encodeKeyName(key.openbaoName);
    try {
      await this._request("POST", `/keys/${name}/config`, { deletion_allowed: true }, { expected: [200, 204] });
    } catch (error) {
      if (error instanceof OpenBaoHttpError && error.status === 404) return;
      if (error instanceof KmsReferenceError) throw error;
      throw new KmsReferenceError("REVOKE_FAILED", "OpenBao Transit key deletion permission failed");
    }
    try {
      await this._request("DELETE", `/keys/${name}`, undefined, { expected: [200, 204] });
    } catch (error) {
      if (error instanceof OpenBaoHttpError && error.status === 404) return;
      if (error instanceof KmsReferenceError) throw error;
      throw new KmsReferenceError("REVOKE_FAILED", "OpenBao Transit key deletion failed");
    }
  }

  async revokeKey(keyId, { reason = "unspecified" } = {}) {
    const key = this._key(keyId);
    const wasRevoked = key.status === "REVOKED";
    if (wasRevoked && key._remoteRevoked) return this._publicMeta(key);
    if (!wasRevoked) {
      key.status = "REVOKED";
      key.revokedAt = this._now();
      key.revokedReason = typeof reason === "string" ? reason : "unspecified";
      key._remoteDeletionPending = true;
      this._auditEvent({ type: "KEY_REVOKED", providerId: this.providerId, keyId, activeVersion: key.activeVersion, reason: key.revokedReason, remoteDeletionPending: true });
    }
    try {
      await this._deleteRemoteKey(key);
      key._remoteRevoked = true;
      key._remoteDeletionPending = false;
    } catch (error) {
      // Local state stays REVOKED (fail closed); retry revokeKey after recovery to finish remote deletion.
      if (error instanceof KmsReferenceError) throw error;
      throw new KmsReferenceError("REVOKE_FAILED", "OpenBao Transit key deletion failed");
    }
    return this._publicMeta(key);
  }

  async sign({ keyId, data, version = undefined } = {}) {
    const key = this._key(keyId);
    if (key.status === "REVOKED") throw new KmsReferenceError("KEY_REVOKED", "revoked keys cannot sign");
    if (key.usage !== "SIGNING") throw new KmsReferenceError("KEY_USAGE_MISMATCH", "key is not a signing key");
    const v = version === undefined ? key.activeVersion : version;
    const entry = key.versions.find((x) => x.version === v);
    if (!entry) throw new KmsReferenceError("KEY_VERSION_NOT_FOUND", `key version not found: ${v}`);
    if (entry.status !== "ACTIVE") throw new KmsReferenceError("KEY_VERSION_NOT_ACTIVE", "only the active key version can sign");
    if (typeof data !== "string" && !Buffer.isBuffer(data)) throw new KmsReferenceError("SIGN_DATA_INVALID", "data must be a string or Buffer");
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
    let json;
    try {
      json = await this._request("POST", `/sign/${encodeKeyName(key.openbaoName)}`, { input: buf.toString("base64"), key_version: v }, { expected: [200] });
    } catch (error) {
      if (error instanceof KmsReferenceError) throw error;
      throw new KmsReferenceError("SIGN_FAILED", "OpenBao Transit sign operation failed");
    }
    const signature = json?.data?.signature;
    const match = typeof signature === "string" ? OPENBAO_SIGNATURE_RE.exec(signature) : null;
    if (!match) throw new KmsReferenceError("PROVIDER_RESPONSE_INVALID", "OpenBao Transit signature response invalid");
    if (Number(match[1]) !== v || Buffer.from(match[2], "base64").length !== 64) throw new KmsReferenceError("PROVIDER_RESPONSE_INVALID", "OpenBao Transit signature version or length invalid");
    this._auditEvent({ type: "KEY_SIGNED", providerId: this.providerId, keyId, version: v, algorithm: "Ed25519", dataBytes: buf.length });
    return { keyId, version: v, algorithm: "Ed25519", signature: match[2] };
  }

  async verify({ keyId, version = undefined, data, signature } = {}) {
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
      let json;
      try {
        json = await this._request("POST", `/verify/${encodeKeyName(key.openbaoName)}`, { input: buf.toString("base64"), signature: `vault:v${v}:${signature}` }, { expected: [200] });
      } catch (error) {
        if (error instanceof KmsReferenceError && (error.code === "PROVIDER_UNAVAILABLE" || error.code === "PROVIDER_AUTH_FAILED")) return fail(error.code);
        return fail("SIGNATURE_INVALID");
      }
      if (json?.data?.valid !== true) return fail("SIGNATURE_INVALID");
      return { ok: true, code: "OK", keyId, version: v, algorithm: "Ed25519", keyStatus: entry.status, keyRevoked: false };
    } catch {
      return fail("SIGNATURE_INVALID");
    }
  }

  async wrapKey({ keyId, plaintextKey } = {}) {
    const key = this._key(keyId);
    if (key.status === "REVOKED") throw new KmsReferenceError("KEY_REVOKED", "revoked keys cannot wrap");
    if (key.usage !== "ENVELOPE") throw new KmsReferenceError("KEY_USAGE_MISMATCH", "key is not an envelope key");
    if (!Buffer.isBuffer(plaintextKey) || plaintextKey.length !== 32) throw new KmsReferenceError("WRAP_KEY_INVALID", "plaintextKey must be a 32-byte Buffer");
    const v = key.activeVersion;
    const entry = key.versions.find((x) => x.version === v);
    if (!entry || entry.status !== "ACTIVE") throw new KmsReferenceError("KEY_VERSION_NOT_ACTIVE", "active envelope key version unavailable");
    let json;
    try {
      json = await this._request("POST", `/encrypt/${encodeKeyName(key.openbaoName)}`, {
        plaintext: plaintextKey.toString("base64"),
        associated_data: Buffer.from(`wrap:${keyId}:${v}`, "utf8").toString("base64"),
        key_version: v,
      }, { expected: [200] });
    } catch (error) {
      if (error instanceof KmsReferenceError) throw error;
      throw new KmsReferenceError("WRAP_FAILED", "OpenBao Transit wrap operation failed");
    }
    const ciphertext = json?.data?.ciphertext;
    const match = typeof ciphertext === "string" ? OPENBAO_CIPHERTEXT_RE.exec(ciphertext) : null;
    if (!match || Number(match[1]) !== v) throw new KmsReferenceError("PROVIDER_RESPONSE_INVALID", "OpenBao Transit ciphertext response invalid");
    this._auditEvent({ type: "KEY_WRAPPED", providerId: this.providerId, keyId, version: v, algorithm: "AES-256-GCM" });
    return { keyId, version: v, algorithm: "AES-256-GCM", ciphertext };
  }

  async unwrapKey(wrapped = {}) {
    try {
      if (!wrapped || typeof wrapped !== "object" || Array.isArray(wrapped)) throw new KmsReferenceError("WRAPPED_KEY_INVALID", "wrapped key object required");
      const { keyId, version, algorithm, ciphertext } = wrapped;
      if (typeof keyId !== "string" || !Number.isInteger(version) || algorithm !== "AES-256-GCM") throw new KmsReferenceError("WRAPPED_KEY_INVALID", "wrapped key metadata invalid");
      if (typeof ciphertext !== "string") throw new KmsReferenceError("WRAPPED_KEY_INVALID", "wrapped key ciphertext required");
      const match = OPENBAO_CIPHERTEXT_RE.exec(ciphertext);
      if (!match || Number(match[1]) !== version) throw new KmsReferenceError("WRAPPED_KEY_INVALID", "wrapped key ciphertext invalid");
      const key = this._key(keyId);
      if (key.status === "REVOKED") throw new KmsReferenceError("KEY_REVOKED", "revoked keys cannot unwrap");
      if (key.usage !== "ENVELOPE") throw new KmsReferenceError("KEY_USAGE_MISMATCH", "key is not an envelope key");
      const entry = key.versions.find((x) => x.version === version);
      if (!entry) throw new KmsReferenceError("KEY_VERSION_NOT_FOUND", "wrapped key version not found");
      if (entry.status === "REVOKED") throw new KmsReferenceError("KEY_REVOKED", "key version revoked");
      let json;
      try {
        json = await this._request("POST", `/decrypt/${encodeKeyName(key.openbaoName)}`, {
          ciphertext,
          associated_data: Buffer.from(`wrap:${keyId}:${version}`, "utf8").toString("base64"),
        }, { expected: [200] });
      } catch (error) {
        if (error instanceof KmsReferenceError) throw error;
        if (error instanceof OpenBaoHttpError && error.status === 400) throw new KmsReferenceError("WRAP_AUTH_FAILED", "wrapped key authentication failed");
        throw new KmsReferenceError("WRAP_AUTH_FAILED", "wrapped key decryption failed");
      }
      const plaintextB64 = json?.data?.plaintext;
      if (typeof plaintextB64 !== "string" || !B64_RE.test(plaintextB64)) throw new KmsReferenceError("PROVIDER_RESPONSE_INVALID", "OpenBao Transit plaintext response invalid");
      const plaintext = Buffer.from(plaintextB64, "base64");
      if (plaintext.length !== 32) throw new KmsReferenceError("PROVIDER_RESPONSE_INVALID", "OpenBao Transit unwrapped key length invalid");
      this._auditEvent({ type: "KEY_UNWRAPPED", providerId: this.providerId, keyId, version });
      return plaintext;
    } catch (error) {
      if (error instanceof KmsReferenceError) throw error;
      throw new KmsReferenceError("WRAP_AUTH_FAILED", "wrapped key authentication failed");
    }
  }

  dispose() {
    // Local registry only; remote OpenBao keys are not revoked or deleted here.
    this._keys.clear();
  }
}

export function createOpenBaoTransitProvider(options = {}) {
  return new OpenBaoTransitProvider(options);
}

