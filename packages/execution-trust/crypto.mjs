/**
 * CoreGuard Execution Trust cryptographic primitives.
 *
 * Ed25519 signatures over canonical JSON, plus a key registry that supports
 * rotation and revocation without silently trusting the newest key for old
 * records. Pure: no network, no filesystem, no process state.
 */

import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  sign as cryptoSign,
  verify as cryptoVerify,
} from "node:crypto";

export const EXECUTION_TRUST_PROTOCOL = "CG-ET/1";
export const KEY_REGISTRY_PROTOCOL = "CG-ET/1:KEY-REGISTRY";
export const DEFAULT_KEY_STATUSES = Object.freeze(["ACTIVE", "RETIRED", "REVOKED"]);

export class ExecutionTrustError extends Error {
  constructor(code, message, detail = undefined) {
    super(message || code);
    this.name = "ExecutionTrustError";
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}

export function canonicalJson(value) {
  if (value === null) return "null";
  if (value === undefined) return "null";
  if (typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new ExecutionTrustError("NON_FINITE_NUMBER", "canonical JSON refuses non-finite numbers");
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys
    .filter((key) => value[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    .join(",")}}`;
}

export function sha256Hex(input) {
  const data = Buffer.isBuffer(input) ? input : Buffer.from(String(input), "utf8");
  return createHash("sha256").update(data).digest("hex");
}

export function digestObject(value) {
  return `sha256:${sha256Hex(canonicalJson(value))}`;
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}

function isInteger(value) {
  return typeof value === "number" && Number.isInteger(value) && Number.isFinite(value);
}

/** Create an Ed25519 signer. The private key stays inside the closure/KeyObject. */
export function createSigner({ keyId, status = "ACTIVE", notBefore = 0, notAfter = null, retiredAt = null, revokedAt = null } = {}) {
  if (!isNonEmptyString(keyId)) {
    throw new ExecutionTrustError("INVALID_KEY_ID", "signer keyId must be a non-empty string");
  }
  const pair = generateKeyPairSync("ed25519");
  const publicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
  const signingKeyObject = pair.privateKey;

  const signer = {
    keyId,
    publicKey: publicKeyPem,
    registryEntry() {
      return {
        keyId,
        publicKey: publicKeyPem,
        status,
        notBefore,
        notAfter,
        retiredAt,
        revokedAt,
      };
    },
    sign(payload) {
      const bytes = Buffer.from(canonicalJson(payload), "utf8");
      return {
        alg: "Ed25519",
        keyId,
        value: cryptoSign(null, bytes, signingKeyObject).toString("base64url"),
      };
    },
    signRecord(record) {
      const { signature: _ignored, ...payload } = record;
      return { ...payload, signature: signer.sign(payload) };
    },
  };
  return signer;
}

/** Build a verifier-only identity from a public key. */
export function publicIdentity(keyId, publicKeyPem, options = {}) {
  if (!isNonEmptyString(keyId) || !isNonEmptyString(publicKeyPem)) {
    throw new ExecutionTrustError("INVALID_PUBLIC_KEY", "keyId and publicKey are required");
  }
  return {
    keyId,
    publicKey: publicKeyPem,
    registryEntry() {
      return {
        keyId,
        publicKey: publicKeyPem,
        status: options.status ?? "ACTIVE",
        notBefore: options.notBefore ?? 0,
        notAfter: options.notAfter ?? null,
        retiredAt: options.retiredAt ?? null,
        revokedAt: options.revokedAt ?? null,
      };
    },
  };
}

export class KeyRegistry {
  constructor(entries = []) {
    this.entries = new Map();
    for (const entry of entries) this.addKey(entry);
  }

  addKey(entry) {
    if (!entry || typeof entry !== "object") {
      throw new ExecutionTrustError("INVALID_KEY_ENTRY", "key entry must be an object");
    }
    const { keyId, publicKey } = entry;
    if (!isNonEmptyString(keyId)) throw new ExecutionTrustError("INVALID_KEY_ID", "keyId required");
    if (!isNonEmptyString(publicKey)) throw new ExecutionTrustError("INVALID_PUBLIC_KEY", "publicKey required");
    const status = entry.status ?? "ACTIVE";
    if (!DEFAULT_KEY_STATUSES.includes(status)) {
      throw new ExecutionTrustError("INVALID_KEY_STATUS", `unknown key status: ${status}`);
    }
    if (this.entries.has(keyId)) {
      throw new ExecutionTrustError("DUPLICATE_KEY_ID", `duplicate keyId: ${keyId}`);
    }
    this.entries.set(keyId, {
      keyId,
      publicKey,
      status,
      notBefore: entry.notBefore ?? 0,
      notAfter: entry.notAfter ?? null,
      retiredAt: entry.retiredAt ?? null,
      revokedAt: entry.revokedAt ?? null,
    });
    return this;
  }

  get(keyId) {
    return this.entries.get(keyId) ?? null;
  }

  toJSON() {
    return {
      protocol: KEY_REGISTRY_PROTOCOL,
      version: 1,
      keys: [...this.entries.values()].map((entry) => ({ ...entry })),
    };
  }

  static fromJSON(input) {
    if (!input || typeof input !== "object" || input.protocol !== KEY_REGISTRY_PROTOCOL) {
      throw new ExecutionTrustError("INVALID_KEY_REGISTRY", "key registry protocol mismatch");
    }
    if (!Array.isArray(input.keys)) {
      throw new ExecutionTrustError("INVALID_KEY_REGISTRY", "key registry keys must be an array");
    }
    return new KeyRegistry(input.keys);
  }
}

function keyValidity(entry, issuedAt) {
  if (!isInteger(issuedAt) || issuedAt < 0) {
    return { ok: false, code: "INVALID_ISSUED_AT", message: "record issuedAt must be a non-negative integer" };
  }
  if (entry.status === "REVOKED") {
    return { ok: false, code: "KEY_REVOKED", message: `key ${entry.keyId} is revoked` };
  }
  if (entry.notBefore !== null && issuedAt < entry.notBefore) {
    return { ok: false, code: "KEY_NOT_YET_VALID", message: `key ${entry.keyId} was not valid at issuedAt` };
  }
  if (entry.notAfter !== null && issuedAt > entry.notAfter) {
    return { ok: false, code: "KEY_EXPIRED", message: `key ${entry.keyId} has expired` };
  }
  if (entry.status === "RETIRED" && entry.retiredAt !== null && issuedAt > entry.retiredAt) {
    return { ok: false, code: "KEY_RETIRED", message: `key ${entry.keyId} was retired before issuedAt` };
  }
  return { ok: true };
}

/** Verify a record signature against a KeyRegistry. Fail closed on every gap. */
export function verifyRecordSignature(record, registry) {
  if (!record || typeof record !== "object") {
    return { ok: false, code: "RECORD_INVALID", message: "record must be an object" };
  }
  const { signature, ...payload } = record;
  if (!signature || typeof signature !== "object") {
    return { ok: false, code: "SIGNATURE_MISSING", message: "record has no signature" };
  }
  if (signature.alg !== "Ed25519") {
    return { ok: false, code: "SIGNATURE_ALG_UNSUPPORTED", message: "only Ed25519 is accepted" };
  }
  if (!isNonEmptyString(signature.keyId) || !isNonEmptyString(signature.value)) {
    return { ok: false, code: "SIGNATURE_MALFORMED", message: "signature keyId/value required" };
  }
  if (!(registry instanceof KeyRegistry)) {
    return { ok: false, code: "REGISTRY_INVALID", message: "KeyRegistry instance required" };
  }
  const entry = registry.get(signature.keyId);
  if (!entry) {
    return { ok: false, code: "KEY_UNKNOWN", message: `unknown signing key: ${signature.keyId}` };
  }
  const validity = keyValidity(entry, record.issuedAt);
  if (!validity.ok) return validity;

  try {
    const keyObject = createPublicKey(entry.publicKey);
    if (keyObject.asymmetricKeyType !== "ed25519") {
      return { ok: false, code: "KEY_TYPE_UNSUPPORTED", message: "public key must be Ed25519" };
    }
    const verified = cryptoVerify(
      null,
      Buffer.from(canonicalJson(payload), "utf8"),
      keyObject,
      Buffer.from(signature.value, "base64url")
    );
    if (!verified) {
      return { ok: false, code: "SIGNATURE_INVALID", message: "signature does not match payload" };
    }
  } catch (error) {
    return { ok: false, code: "SIGNATURE_ERROR", message: error instanceof Error ? error.message : String(error) };
  }
  return { ok: true, keyId: signature.keyId };
}

export function signRecord(signer, record) {
  if (!signer || typeof signer.signRecord !== "function") {
    throw new ExecutionTrustError("SIGNER_REQUIRED", "signer with signRecord() required");
  }
  return signer.signRecord(record);
}

export function payloadDigest(record) {
  const { signature: _ignored, ...payload } = record;
  return digestObject(payload);
}
