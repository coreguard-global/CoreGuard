// Envelope encryption reference: AES-256-GCM payload with a per-message data
// key wrapped by the key provider. The provider never releases its KEK.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import { assertKeyProvider, KmsReferenceError } from "./provider-interface.mjs";

const B64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
export const ENVELOPE_SCHEMA = "coreguard.envelope/1";

export function encryptEnvelope({ provider, keyId, plaintext, context = "" } = {}) {
  assertKeyProvider(provider);
  if (typeof keyId !== "string" || keyId.length === 0) throw new KmsReferenceError("KEY_ID_INVALID", "keyId required");
  if (typeof context !== "string") throw new KmsReferenceError("ENVELOPE_CONTEXT_INVALID", "context must be a string");
  if (typeof plaintext !== "string" && !Buffer.isBuffer(plaintext)) throw new KmsReferenceError("ENVELOPE_PLAINTEXT_INVALID", "plaintext must be a string or Buffer");
  const dataKey = randomBytes(32);
  try {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", dataKey, iv);
    cipher.setAAD(Buffer.from(context, "utf8"));
    const body = Buffer.concat([cipher.update(Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext, "utf8")), cipher.final()]);
    const tag = cipher.getAuthTag();
    const wrappedKey = provider.wrapKey({ keyId, plaintextKey: dataKey });
    return {
      schema: ENVELOPE_SCHEMA,
      algorithm: "AES-256-GCM",
      context,
      iv: iv.toString("base64"),
      tag: tag.toString("base64"),
      ciphertext: body.toString("base64"),
      wrappedKey,
    };
  } finally {
    dataKey.fill(0);
  }
}

export function decryptEnvelope({ provider, envelope } = {}) {
  assertKeyProvider(provider);
  try {
    if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) throw new Error("envelope object required");
    if (envelope.schema !== ENVELOPE_SCHEMA || envelope.algorithm !== "AES-256-GCM") throw new Error("envelope schema/algorithm invalid");
    if (typeof envelope.context !== "string") throw new Error("envelope context invalid");
    if (typeof envelope.iv !== "string" || typeof envelope.tag !== "string" || typeof envelope.ciphertext !== "string") throw new Error("envelope fields missing");
    if (!B64_RE.test(envelope.iv) || !B64_RE.test(envelope.tag) || !B64_RE.test(envelope.ciphertext)) throw new Error("envelope encoding invalid");
    const iv = Buffer.from(envelope.iv, "base64");
    const tag = Buffer.from(envelope.tag, "base64");
    const body = Buffer.from(envelope.ciphertext, "base64");
    if (iv.length !== 12 || tag.length !== 16) throw new Error("envelope nonce/tag length invalid");
    const dataKey = provider.unwrapKey(envelope.wrappedKey);
    try {
      if (!Buffer.isBuffer(dataKey) || dataKey.length !== 32) throw new Error("data key invalid");
      const decipher = createDecipheriv("aes-256-gcm", dataKey, iv);
      decipher.setAAD(Buffer.from(envelope.context, "utf8"));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(body), decipher.final()]);
    } finally {
      dataKey.fill(0);
    }
  } catch (error) {
    if (error instanceof KmsReferenceError && error.code === "KEY_REVOKED") throw error;
    if (error instanceof KmsReferenceError && error.code === "KEY_USAGE_MISMATCH") throw error;
    throw new KmsReferenceError("ENVELOPE_DECRYPT_FAILED", "envelope decryption failed");
  }
}
