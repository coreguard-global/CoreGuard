/**
 * CoreGuard Agent Guard — signed license tokens (CG-LIC/1).
 *
 * Token shape:  CG1.<base64url(payload JSON)>.<base64url(ed25519 signature)>
 * Signed bytes: the exact string "CG1.<payloadB64url>".
 *
 * The private key never belongs in this repository. The owner keeps it in a
 * secret store and issues tokens with:
 *   COREGUARD_LICENSE_PRIVATE_KEY=... node commercial/product/cli.mjs issue ...
 * Verification needs only the public key and is offline + deterministic.
 */

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { planFor } from "./plans.mjs";

export const LICENSE_VERSION = "CG-LIC/1";
const PREFIX = "CG1";

function b64url(buffer) {
  return Buffer.from(buffer).toString("base64url");
}

function unb64url(text) {
  return Buffer.from(String(text), "base64url");
}

/** Generate an Ed25519 key pair as PEM strings. */
export function generateKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

function requireInt(value, name) {
  if (!Number.isInteger(value)) throw new Error(`${name} must be an integer (seconds since epoch)`);
  return value;
}

/**
 * Issue a signed license token. Throws on bad input (issuer side).
 */
export function issueLicense({
  plan,
  customerId,
  expiresAtSeconds,
  nowSeconds,
  privateKeyPem,
  seats = 1,
}) {
  const p = planFor(plan);
  if (!p) throw new Error(`unknown plan: ${plan}`);
  if (!customerId || typeof customerId !== "string") throw new Error("customerId is required");
  requireInt(expiresAtSeconds, "expiresAtSeconds");
  requireInt(nowSeconds, "nowSeconds");
  if (expiresAtSeconds <= nowSeconds) throw new Error("expiresAtSeconds must be after nowSeconds");
  if (!privateKeyPem) throw new Error("privateKeyPem is required");
  if (!Number.isInteger(seats) || seats < 1) throw new Error("seats must be a positive integer");

  const payload = {
    v: 1,
    plan: p.key,
    sub: customerId,
    iat: nowSeconds,
    exp: expiresAtSeconds,
    seats,
  };
  const payloadB64 = b64url(JSON.stringify(payload));
  const signingInput = `${PREFIX}.${payloadB64}`;
  const key = createPrivateKey({ key: privateKeyPem, format: "pem", type: "pkcs8" });
  const signature = sign(null, Buffer.from(signingInput, "utf8"), key);
  return `${signingInput}.${b64url(signature)}`;
}

function invalid(code, detail) {
  return { valid: false, code, detail };
}

/**
 * Verify a license token. Never throws; every failure is a named code.
 * Codes: LICENSE_MALFORMED · LICENSE_BAD_SIGNATURE · LICENSE_UNKNOWN_PLAN ·
 *        LICENSE_NOT_YET_VALID · LICENSE_EXPIRED.
 */
export function verifyLicense(token, { publicKeyPem, nowSeconds }) {
  if (typeof token !== "string" || !token.startsWith(`${PREFIX}.`)) return invalid("LICENSE_MALFORMED", "token prefix");
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== PREFIX) return invalid("LICENSE_MALFORMED", "token shape");
  let payload;
  try {
    payload = JSON.parse(unb64url(parts[1]).toString("utf8"));
  } catch {
    return invalid("LICENSE_MALFORMED", "payload is not JSON");
  }
  if (!payload || typeof payload !== "object" || payload.v !== 1) return invalid("LICENSE_MALFORMED", "payload version");
  if (typeof payload.plan !== "string" || typeof payload.sub !== "string" || !payload.sub) return invalid("LICENSE_MALFORMED", "payload fields");
  if (!Number.isInteger(payload.iat) || !Number.isInteger(payload.exp)) return invalid("LICENSE_MALFORMED", "payload times");
  if (payload.exp <= payload.iat) return invalid("LICENSE_MALFORMED", "payload window");

  let key;
  try {
    key = createPublicKey({ key: String(publicKeyPem ?? ""), format: "pem", type: "spki" });
  } catch {
    return invalid("LICENSE_MALFORMED", "public key is not a valid SPKI PEM");
  }
  let signatureOk = false;
  try {
    signatureOk = verify(null, Buffer.from(`${parts[0]}.${parts[1]}`, "utf8"), key, unb64url(parts[2]));
  } catch {
    signatureOk = false;
  }
  if (!signatureOk) return invalid("LICENSE_BAD_SIGNATURE", "signature check failed");

  const plan = planFor(payload.plan);
  if (!plan) return invalid("LICENSE_UNKNOWN_PLAN", payload.plan);
  if (!Number.isInteger(nowSeconds)) return invalid("LICENSE_MALFORMED", "nowSeconds is required");
  if (nowSeconds < payload.iat) return invalid("LICENSE_NOT_YET_VALID", "license not active yet");
  if (nowSeconds >= payload.exp) return invalid("LICENSE_EXPIRED", "license expired");

  return {
    valid: true,
    code: "LICENSE_VALID",
    plan: plan.key,
    customerId: payload.sub,
    issuedAtSeconds: payload.iat,
    expiresAtSeconds: payload.exp,
    seats: payload.seats ?? 1,
    licenseId: licenseId(token),
  };
}

/** Stable, non-secret identifier for a token (used as the meter bucket key). */
export function licenseId(token) {
  return createHash("sha256").update(String(token), "utf8").digest("hex").slice(0, 16);
}
