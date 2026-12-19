/**
 * DETE authenticator (Phase 5 prototype) — Ed25519 signatures over sealed
 * ledger/binding digests, stdlib-only (node:crypto), no custom algorithms.
 *
 * Threat boundary (honest): a valid signature proves the holder of the
 * private key endorsed this exact digest. It does NOT prove the recorded
 * execution happened, that authorization was legitimate, or anything about
 * safety. Key custody here is a local file (0600) for prototype purposes —
 * production requires KMS/HSM (NOT_BUILT). Keys generated for tests are
 * throwaway and never persisted by the test harness beyond tmp dirs.
 *
 * Every signature covers: domain || keyId || payloadDigest — cross-domain
 * and cross-key replay fails verification.
 */
import { createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify, generateKeyPairSync, createHash } from "node:crypto";
import { findDuplicateMembers } from "./aer1.mjs";

export const DETE_AUTH_ALG = "Ed25519";
const DOMAIN = "coreguard-dete-auth/1";

/** Generate a fresh keypair (prototype/test use). Returns {keyId, privatePem, publicPem}. */
export function generateKeys() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pubPem = publicKey.export({ type: "spki", format: "pem" });
  const der = publicKey.export({ type: "spki", format: "der" });
  const keyId = createHash("sha256").update(der).digest("hex").slice(0, 16);
  return {
    keyId,
    privatePem: privateKey.export({ type: "pkcs8", format: "pem" }),
    publicPem: pubPem,
  };
}

/** signDigest(privatePem, keyId, digestHex) -> base64 signature over domain||keyId||digest */
export function signDigest(privatePem, keyId, digestHex) {
  if (!/^sha256:[0-9a-f]{64}$/.test(digestHex)) throw new Error("DETE-AUTH: digest must be sha256:<64 hex>");
  const key = createPrivateKey(privatePem);
  const msg = Buffer.from(`${DOMAIN}\n${keyId}\n${digestHex}`, "utf8");
  return cryptoSign(null, msg, key).toString("base64");
}

/**
 * verifyDigest(publicPem, keyId, digestHex, signatureB64) -> boolean.
 * Fails closed: any malformed input returns false, never throws.
 * Algorithm is pinned to Ed25519 by the key type itself; a non-Ed25519
 * public key is rejected rather than negotiated (no downgrade path).
 */
function keyIdOf(publicPem) {
  const key = createPublicKey(publicPem);
  const der = key.export({ type: "spki", format: "der" });
  return createHash("sha256").update(der).digest("hex").slice(0, 16);
}

export function verifyDigest(publicPem, keyId, digestHex, signatureB64) {
  try {
    if (!/^sha256:[0-9a-f]{64}$/.test(digestHex ?? "")) return false;
    const key = createPublicKey(publicPem);
    if (key.asymmetricKeyType !== "ed25519") return false;
    // keyId must be the fingerprint of the presented public key — a
    // signature made under key A cannot be relabeled as key B (or vice versa).
    if (keyIdOf(publicPem) !== keyId) return false;
    const msg = Buffer.from(`${DOMAIN}\n${keyId}\n${digestHex}`, "utf8");
    return cryptoVerify(null, msg, key, Buffer.from(String(signatureB64), "base64"));
  } catch {
    return false;
  }
}

/** Attach a signature bundle to a sealed record digest. */
export function signRecord(privatePem, keyId, digestHex) {
  return Object.freeze({ alg: DETE_AUTH_ALG, keyId, digest: digestHex, signature: signDigest(privatePem, keyId, digestHex) });
}

/**
 * verifyBundleRaw(rawText, publicPem) — strict raw-text entry point
 * (Phase 3B.4): duplicate JSON keys at ANY depth refuse BEFORE parsing
 * semantics or signature verification (escaped-equivalent keys count as
 * duplicates, via the shared findDuplicateMembers scanner). Valid
 * reordered keys still verify. Returns {ok, problems[]}; never throws.
 */
export const BUNDLE_MAX_BYTES = 65536;
export const BUNDLE_MAX_DEPTH = 100;

/** Iterative depth/size pre-scan (no recursion): returns refusal reason or null. Lone surrogates in string literals refuse (see contract). */
function bundleResourceRefusal(text) {
  if (Buffer.byteLength(text, "utf8") > BUNDLE_MAX_BYTES) return `bundle exceeds ${BUNDLE_MAX_BYTES} bytes`;
  if (text.charCodeAt(0) === 0xfeff) return "UTF-8 BOM refused";
  let depth = 0;
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (ch === "\\") {
        const n = text[i + 1];
        if (n === "u") {
          const hex = text.slice(i + 2, i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) return "malformed unicode escape";
          const code = parseInt(hex, 16);
          if (code >= 0xd800 && code <= 0xdbff) {
            // high surrogate: valid only paired with \uDC00-\uDFFF next
            if (text[i + 6] !== "\\" || text[i + 7] !== "u") return "lone high surrogate refused";
            const hex2 = text.slice(i + 8, i + 12);
            if (!/^[0-9a-fA-F]{4}$/.test(hex2)) return "malformed unicode escape";
            const lo = parseInt(hex2, 16);
            if (!(lo >= 0xdc00 && lo <= 0xdfff)) return "lone high surrogate refused";
            i += 11;
            continue;
          }
          if (code >= 0xdc00 && code <= 0xdfff) return "lone low surrogate refused";
          i += 5;
          continue;
        }
        i += 1;
        continue;
      }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === "{" || ch === "[") { depth++; if (depth > BUNDLE_MAX_DEPTH) return `nesting depth exceeds ${BUNDLE_MAX_DEPTH}`; continue; }
    if (ch === "}" || ch === "]") { depth = Math.max(0, depth - 1); continue; }
  }
  // Raw lone surrogates in unescaped string content (UTF-16 code units in JS strings)
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = text.charCodeAt(i + 1);
      if (!(n >= 0xdc00 && n <= 0xdfff)) return "lone high surrogate refused";
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) return "lone low surrogate refused";
  }
  return null;
}

// Internal helper (not exported, Phase 3B.10): accepts only text already
// strictly decoded by verifyBundleBytes. No string-based public API exists.
function verifyBundleRaw(rawText, publicPem) {
  const problems = [];
  if (typeof rawText !== "string") return { ok: false, problems: ["bundle raw text must be a string"] };
  const resourceRefusal = bundleResourceRefusal(rawText);
  if (resourceRefusal) return { ok: false, problems: [`resource limit: ${resourceRefusal}`] };
  const dups = findDuplicateMembers(rawText);
  if (dups.length) {
    return { ok: false, problems: [`duplicate JSON keys refused: ${dups.map((d) => `${d.path}:${d.key}`).join(", ")}`] };
  }
  let bundle;
  try { bundle = JSON.parse(rawText); } catch (e) { return { ok: false, problems: [`malformed JSON: ${e.message}`] }; }
  return verifyRecord(bundle, publicPem);
}

/**
 * verifyBundleBytes(bytes, publicPem) — raw-byte entry point (Phase 3B.7).
 * The ONLY entry point that accepts unvalidated input bytes: enforces the
 * 65,536-byte limit on the ORIGINAL bytes, refuses a UTF-8 BOM, and decodes
 * UTF-8 strictly (fatal) — invalid continuation bytes, overlong forms,
 * truncated sequences, and UTF-8-encoded surrogates all refuse HERE, before
 * any text exists. Only strictly decoded text enters verifyBundleRaw.
 * `verifyBundleRaw` itself takes already-decoded text: callers supplying
 * file/network bytes MUST call this function instead of decoding lossily
 * (e.g. Buffer.toString("utf8") silently substitutes U+FFFD).
 * Degenerate input refuses, never throws.
 */
export function verifyBundleBytes(bytes, publicPem) {
  if (!(bytes instanceof Uint8Array)) {
    return { ok: false, problems: ["bundle bytes must be a Buffer or Uint8Array"] };
  }
  if (bytes.byteLength > BUNDLE_MAX_BYTES) {
    return { ok: false, problems: [`resource limit: bundle exceeds ${BUNDLE_MAX_BYTES} bytes`] };
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { ok: false, problems: ["resource limit: UTF-8 BOM refused"] };
  }
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, problems: ["resource limit: invalid UTF-8"] };
  }
  return verifyBundleRaw(text, publicPem);
}

/**
 * verifyRecord(bundle, publicPem) — object-level verification ONLY.
 * Precondition: `bundle` must be an object produced by trusted in-process
 * construction. It must NOT be fed objects produced by lossy decoding or by
 * JSON.parse of untrusted bytes — at object level, byte validity, encoding,
 * and duplicate keys are invisible. Byte-holding callers MUST use
 * verifyBundleBytes instead. Returns {ok, problems[]}.
 */
export function verifyRecord(bundle, publicPem) {
  const problems = [];
  if (!bundle || typeof bundle !== "object") return { ok: false, problems: ["bundle is not an object"] };
  // Exact-keys contract (Phase 3B.3, resolves F1): unknown fields refuse in
  // both verifiers — no silent tolerance for smuggled members.
  const expectedKeys = ["alg", "digest", "keyId", "signature"];
  const actualKeys = Object.keys(bundle).sort();
  if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) {
    problems.push(`bundle keys must be exactly alg/digest/keyId/signature, got ${actualKeys.join(",")}`);
  }
  if (bundle.alg !== DETE_AUTH_ALG) problems.push(`unsupported alg: ${bundle.alg}`);
  if (!verifyDigest(publicPem, bundle.keyId, bundle.digest, bundle.signature)) problems.push("signature does not verify");
  return { ok: problems.length === 0, problems };
}
