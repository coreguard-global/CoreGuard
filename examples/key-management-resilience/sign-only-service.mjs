// CoreGuard sign-only service reference. This service asks the key provider to
// sign bytes and never receives or returns private key material. It is a local
// reference only: not a hosted signing service, not an HSM, not production KMS.
import { createHash } from "node:crypto";

import { assertKeyProvider, KmsReferenceError } from "./provider-interface.mjs";

export const KEY_SIGNATURE_SCHEMA = "coreguard.key-signature/1";
const SIGNATURE_RE = /^[A-Za-z0-9+/]{86}==$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const ALLOWED_FIELDS = new Set(["schema", "keyId", "keyVersion", "algorithm", "dataDigest", "signedAt", "signature"]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function toBuffer(data) {
  if (typeof data === "string") return Buffer.from(data, "utf8");
  if (Buffer.isBuffer(data)) return Buffer.from(data);
  return null;
}

function digestOf(buf) {
  return "sha256:" + createHash("sha256").update(buf).digest("hex");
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

export function createSignOnlyService({ provider, clock = () => Math.floor(Date.now() / 1000), audit = null } = {}) {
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

  function signData({ keyId, data } = {}) {
    if (typeof keyId !== "string" || keyId.length === 0) throw new KmsReferenceError("KEY_ID_INVALID", "keyId required");
    const buf = toBuffer(data);
    if (buf === null) throw new KmsReferenceError("SIGN_DATA_INVALID", "data must be a string or Buffer");
    const meta = provider.getKey(keyId);
    if (meta.status === "REVOKED") throw new KmsReferenceError("KEY_REVOKED", "revoked keys cannot sign");
    if (meta.usage !== "SIGNING") throw new KmsReferenceError("KEY_USAGE_MISMATCH", "key is not a signing key");
    const signedAt = safeClock(clock);
    const keyVersion = meta.activeVersion;
    const signed = provider.sign({ keyId, version: keyVersion, data: buf });
    const record = {
      schema: KEY_SIGNATURE_SCHEMA,
      keyId,
      keyVersion,
      algorithm: "Ed25519",
      dataDigest: digestOf(buf),
      signedAt,
      signature: signed.signature,
    };
    emit({
      type: "DATA_SIGNED",
      providerId: provider.providerId,
      keyId,
      keyVersion,
      algorithm: "Ed25519",
      dataDigest: record.dataDigest,
      dataBytes: buf.length,
      signedAt,
    });
    return record;
  }

  function verifySignature(record, data) {
    const fail = (code) => ({ ok: false, code });
    try {
      if (!isPlainObject(record)) return fail("SIGNATURE_MALFORMED");
      for (const key of Object.keys(record)) if (!ALLOWED_FIELDS.has(key)) return fail("SIGNATURE_MALFORMED");
      if (record.schema !== KEY_SIGNATURE_SCHEMA) return fail("SIGNATURE_SCHEMA_INVALID");
      if (record.algorithm !== "Ed25519") return fail("SIGNATURE_ALGORITHM_INVALID");
      if (typeof record.keyId !== "string" || record.keyId.length === 0) return fail("SIGNATURE_MALFORMED");
      if (!Number.isInteger(record.keyVersion) || record.keyVersion < 1) return fail("SIGNATURE_MALFORMED");
      if (!Number.isInteger(record.signedAt)) return fail("SIGNATURE_MALFORMED");
      if (typeof record.dataDigest !== "string" || !DIGEST_RE.test(record.dataDigest)) return fail("SIGNATURE_MALFORMED");
      if (typeof record.signature !== "string" || record.signature.length !== 88 || !SIGNATURE_RE.test(record.signature)) {
        return fail("SIGNATURE_INVALID");
      }
      const buf = toBuffer(data);
      if (buf === null) return fail("DATA_INVALID");
      if (digestOf(buf) !== record.dataDigest) return fail("SIGNATURE_DIGEST_MISMATCH");
      let meta;
      try {
        meta = provider.getKey(record.keyId);
      } catch (error) {
        return fail(error?.code === "KEY_NOT_FOUND" ? "SIGNATURE_KEY_UNKNOWN" : "SIGNATURE_KEY_UNAVAILABLE");
      }
      if (meta.status === "REVOKED") return fail("KEY_REVOKED");
      if (meta.usage !== "SIGNING") return fail("KEY_USAGE_MISMATCH");
      if (!meta.versions.some((v) => v.version === record.keyVersion)) return fail("SIGNATURE_VERSION_UNKNOWN");
      const result = provider.verify({ keyId: record.keyId, version: record.keyVersion, data: buf, signature: record.signature });
      if (!result.ok) {
        if (result.code === "SIGNATURE_INVALID") return fail("SIGNATURE_INVALID");
        return fail(result.code || "SIGNATURE_INVALID");
      }
      return {
        ok: true,
        code: "OK",
        keyId: record.keyId,
        keyVersion: record.keyVersion,
        keyStatus: result.keyStatus,
        algorithm: "Ed25519",
        dataDigest: record.dataDigest,
        signedAt: record.signedAt,
      };
    } catch {
      return fail("SIGNATURE_MALFORMED");
    }
  }

  return { providerId: provider.providerId, signData, verifySignature };
}
