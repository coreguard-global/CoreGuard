// CoreGuard Signing API reference. The service asks the key provider to sign
// canonical bytes and never receives or returns private key material.
import { createHash } from "node:crypto";

import { assertKeyProvider, KmsReferenceError } from "./provider-interface.mjs";

export const SIGNED_RECEIPT_SCHEMA = "coreguard.signed-receipt/1";
export const RECEIPT_TYPES = Object.freeze(["AUTHORIZATION_RECEIPT", "EXECUTION_RECEIPT"]);
const SIGNATURE_RE = /^[A-Za-z0-9+/]{86}==$/;

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export function canonicalJson(value) {
  if (value === null) return "null";
  if (typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new KmsReferenceError("CANONICAL_JSON_INVALID", "non-finite number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  throw new KmsReferenceError("CANONICAL_JSON_INVALID", "value is not JSON-serializable");
}

export function digestObject(value) {
  return "sha256:" + createHash("sha256").update(Buffer.from(canonicalJson(value), "utf8")).digest("hex");
}

function safeClock(clock) {
  try {
    const value = clock();
    if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("clock must return finite seconds");
    return Math.floor(value);
  } catch {
    throw new KmsReferenceError("CLOCK_UNAVAILABLE", "clock source unavailable");
  }
}

export function createSigningService({ provider, clock = () => Math.floor(Date.now() / 1000), audit = null } = {}) {
  assertKeyProvider(provider);
  if (typeof clock !== "function") throw new KmsReferenceError("CLOCK_UNAVAILABLE", "clock must be a function");
  if (audit !== null && typeof audit !== "function") throw new KmsReferenceError("AUDIT_SINK_INVALID", "audit must be a function");

  function emit(event) {
    if (!audit) return;
    try {
      audit(event);
    } catch {
      throw new KmsReferenceError("AUDIT_SINK_FAILED", "audit sink failed");
    }
  }

  function signReceipt({ payload, keyId, receiptType = "AUTHORIZATION_RECEIPT" } = {}) {
    if (!isPlainObject(payload)) throw new KmsReferenceError("RECEIPT_PAYLOAD_INVALID", "payload must be an object");
    if (typeof keyId !== "string" || keyId.length === 0) throw new KmsReferenceError("KEY_ID_INVALID", "keyId required");
    if (!RECEIPT_TYPES.includes(receiptType)) throw new KmsReferenceError("RECEIPT_TYPE_INVALID", "unsupported receipt type");
    const issuedAt = safeClock(clock);
    const meta = provider.getKey(keyId);
    if (meta.status === "REVOKED") throw new KmsReferenceError("KEY_REVOKED", "revoked keys cannot sign receipts");
    if (meta.usage !== "SIGNING") throw new KmsReferenceError("KEY_USAGE_MISMATCH", "key is not a signing key");
    const publicKey = provider.getPublicKey(keyId, meta.activeVersion);
    const payloadDigest = digestObject(payload);
    const unsigned = {
      schema: SIGNED_RECEIPT_SCHEMA,
      receiptType,
      payload,
      payloadDigest,
      keyId,
      keyVersion: meta.activeVersion,
      algorithm: "Ed25519",
      issuedAt,
      verification: {
        method: "provider.verify",
        keyId,
        keyVersion: meta.activeVersion,
        algorithm: "Ed25519",
        publicKeyPem: publicKey.publicKeyPem,
      },
    };
    const signed = provider.sign({ keyId, version: meta.activeVersion, data: Buffer.from(canonicalJson(unsigned), "utf8") });
    const receipt = { ...unsigned, signature: signed.signature };
    emit({ type: "RECEIPT_SIGNED", providerId: provider.providerId, keyId, keyVersion: meta.activeVersion, receiptType, payloadDigest, issuedAt });
    return receipt;
  }

  function verifyReceipt(receipt, { expectedType = null } = {}) {
    const fail = (code, details = {}) => ({ ok: false, code, ...details });
    try {
      if (!isPlainObject(receipt)) return fail("RECEIPT_MALFORMED");
      const allowed = new Set(["schema", "receiptType", "payload", "payloadDigest", "keyId", "keyVersion", "algorithm", "issuedAt", "verification", "signature"]);
      for (const key of Object.keys(receipt)) if (!allowed.has(key)) return fail("RECEIPT_MALFORMED");
      for (const field of ["schema", "receiptType", "payloadDigest", "keyId", "algorithm"]) {
        if (typeof receipt[field] !== "string" || receipt[field].length === 0) return fail("RECEIPT_MALFORMED");
      }
      if (typeof receipt.signature !== "string") return fail("RECEIPT_MALFORMED");
      if (receipt.schema !== SIGNED_RECEIPT_SCHEMA) return fail("RECEIPT_SCHEMA_INVALID");
      if (!RECEIPT_TYPES.includes(receipt.receiptType)) return fail("RECEIPT_TYPE_INVALID");
      if (expectedType !== null && receipt.receiptType !== expectedType) return fail("RECEIPT_TYPE_MISMATCH");
      if (!isPlainObject(receipt.payload)) return fail("RECEIPT_PAYLOAD_INVALID");
      if (receipt.algorithm !== "Ed25519") return fail("RECEIPT_ALGORITHM_INVALID");
      if (!Number.isInteger(receipt.keyVersion) || receipt.keyVersion < 1) return fail("RECEIPT_MALFORMED");
      if (!Number.isInteger(receipt.issuedAt)) return fail("RECEIPT_MALFORMED");
      if (!isPlainObject(receipt.verification)) return fail("RECEIPT_MALFORMED");
      const v = receipt.verification;
      for (const field of ["method", "keyId", "algorithm", "publicKeyPem"]) {
        if (typeof v[field] !== "string" || v[field].length === 0) return fail("RECEIPT_MALFORMED");
      }
      if (!Number.isInteger(v.keyVersion) || v.keyVersion < 1) return fail("RECEIPT_MALFORMED");
      if (v.method !== "provider.verify" || v.algorithm !== "Ed25519" || v.keyId !== receipt.keyId || v.keyVersion !== receipt.keyVersion) {
        return fail("RECEIPT_VERIFICATION_METADATA_INVALID");
      }
      // Validate signature syntax before any decoding/signature operation so a
      // non-ASCII or malformed value becomes a clean fail-closed code.
      if (typeof receipt.signature !== "string" || receipt.signature.length !== 88 || !SIGNATURE_RE.test(receipt.signature)) {
        return fail("RECEIPT_SIGNATURE_INVALID");
      }
      const expectedDigest = digestObject(receipt.payload);
      if (receipt.payloadDigest !== expectedDigest) return fail("RECEIPT_PAYLOAD_MISMATCH");
      let meta;
      try {
        meta = provider.getKey(receipt.keyId);
      } catch (error) {
        return fail(error?.code === "KEY_NOT_FOUND" ? "RECEIPT_KEY_UNKNOWN" : "RECEIPT_KEY_UNAVAILABLE");
      }
      if (meta.status === "REVOKED") return fail("KEY_REVOKED");
      if (meta.usage !== "SIGNING") return fail("KEY_USAGE_MISMATCH");
      let publicKey;
      try {
        publicKey = provider.getPublicKey(receipt.keyId, receipt.keyVersion);
      } catch (error) {
        return fail(error?.code === "KEY_VERSION_NOT_FOUND" ? "RECEIPT_KEY_VERSION_UNKNOWN" : "RECEIPT_KEY_UNAVAILABLE");
      }
      if (publicKey.publicKeyPem !== receipt.verification.publicKeyPem) return fail("RECEIPT_KEY_MISMATCH");
      const { signature, ...unsigned } = receipt;
      const result = provider.verify({ keyId: receipt.keyId, version: receipt.keyVersion, data: Buffer.from(canonicalJson(unsigned), "utf8"), signature });
      if (!result.ok) {
        if (result.code === "KEY_REVOKED") return fail("KEY_REVOKED");
        if (result.code === "SIGNATURE_INVALID") return fail("RECEIPT_SIGNATURE_INVALID");
        return fail(`RECEIPT_${result.code}`);
      }
      return {
        ok: true,
        code: "OK",
        receiptType: receipt.receiptType,
        keyId: receipt.keyId,
        keyVersion: receipt.keyVersion,
        keyStatus: result.keyStatus,
        payload: receipt.payload,
        payloadDigest: receipt.payloadDigest,
        issuedAt: receipt.issuedAt,
      };
    } catch {
      return fail("RECEIPT_MALFORMED");
    }
  }

  return { providerId: provider.providerId, signReceipt, verifyReceipt };
}
