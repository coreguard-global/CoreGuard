import { createHash, createPublicKey, generateKeyPairSync, randomUUID, sign as edSign, verify as edVerify } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Reference/in-process integrations for CG-HOLD/1.
 * These are real, fail-closed reference implementations (offline / file-backed).
 * They are NOT hosted production services, NOT live IdP/KMS connections, and NOT a
 * browser WebAuthn ceremony. Production deployments must wire equivalent controls
 * to managed queue/KMS/identity infrastructure.
 */

export const HOLD_INTEGRATION_VERSION = "CG-HOLD/1-REF-INTEGRATIONS";

function nowIso(now) {
  if (now instanceof Date) return now.toISOString();
  if (typeof now === "string" && !Number.isNaN(Date.parse(now))) return new Date(now).toISOString();
  return new Date().toISOString();
}
function parseMs(v) { const n = Date.parse(v); return Number.isNaN(n) ? null : n; }
function mustIso(name, v) { if (typeof v !== "string" || Number.isNaN(Date.parse(v))) throw new TypeError(`${name} must be an ISO instant`); return v; }
function atomicWriteJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${randomUUID()}`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
  renameSync(tmp, path);
}
function readJson(path, fallback) {
  if (!path || !existsSync(path)) return fallback;
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return { __corrupt: true }; }
}
function sha256hex(bufOrStr) { return createHash("sha256").update(bufOrStr).digest("hex"); }
function digest(obj) { return `sha256:${sha256hex(JSON.stringify(obj))}`; }

function pubFrom(privOrPub) {
  const k = createPublicKey(privOrPub);
  if (k.asymmetricKeyType !== "ed25519") throw new TypeError("Ed25519 key required");
  return k;
}
function keyIdOf(privOrPub) {
  const der = pubFrom(privOrPub).export({ type: "spki", format: "der" });
  return `sha256:${sha256hex(der)}`;
}
function verifySig(publicKeyPem, message, signatureHex) {
  try {
    return edVerify(null, Buffer.from(message, "utf8"), createPublicKey(publicKeyPem), Buffer.from(signatureHex, "hex"));
  } catch { return false; }
}

/* -------------------------- Human Review Queue (reference) -------------------------- */
export function createHoldReviewQueue({ storePath = null, now = () => new Date() } = {}) {
  function load() {
    const s = readJson(storePath, { version: HOLD_INTEGRATION_VERSION, items: [] });
    if (s && s.__corrupt) return { version: HOLD_INTEGRATION_VERSION, items: [], corrupt: true };
    if (!Array.isArray(s.items)) s.items = [];
    return s;
  }
  function save(s) { if (storePath) atomicWriteJson(storePath, s); return s; }

  function enqueue({ holdId, ownerId = null, backupOwnerId = null, reasonCodes = [], severity = "HIGH", evidenceDigest = null, applicationId = null, sla = null, metadata = {} } = {}) {
    if (typeof holdId !== "string" || !holdId) throw new TypeError("holdId required");
    const s = load();
    if (s.corrupt) return { ok: false, code: "REVIEW_QUEUE_CORRUPT" };
    const existing = s.items.find((i) => i.holdId === holdId && i.status === "OPEN");
    if (existing) return { ok: true, item: existing, deduped: true };
    const item = {
      queueItemId: `hq_${randomUUID()}`,
      holdId,
      status: "OPEN", // OPEN | ACKED | ESCALATED | RESOLVED | CANCELLED
      ownerId,
      backupOwnerId,
      assignedTo: ownerId,
      reasonCodes: Array.isArray(reasonCodes) ? [...reasonCodes] : [],
      severity,
      evidenceDigest: evidenceDigest || null,
      applicationId: applicationId || null,
      createdAt: nowIso(now()),
      updatedAt: nowIso(now()),
      ackedAt: null,
      ackedBy: null,
      resolvedAt: null,
      resolution: null,
      sla: sla && typeof sla === "object" ? { ...sla } : null,
      events: [{ type: "HOLD_QUEUED", at: nowIso(now()), actorId: "system" }],
      metadata: metadata && typeof metadata === "object" ? { ...metadata } : {},
    };
    s.items.push(item);
    save(s);
    return { ok: true, item, deduped: false };
  }

  function get(holdId) {
    const s = load();
    if (s.corrupt) return { ok: false, code: "REVIEW_QUEUE_CORRUPT" };
    const item = [...s.items].reverse().find((i) => i.holdId === holdId);
    return item ? { ok: true, item } : { ok: false, code: "NO_SUCH_QUEUE_ITEM" };
  }

  function ack({ holdId, actorId, note = null } = {}) {
    const s = load();
    if (s.corrupt) return { ok: false, code: "REVIEW_QUEUE_CORRUPT" };
    const item = [...s.items].reverse().find((i) => i.holdId === holdId && (i.status === "OPEN" || i.status === "ESCALATED"));
    if (!item) return { ok: false, code: "NO_SUCH_QUEUE_ITEM" };
    if (typeof actorId !== "string" || !actorId) return { ok: false, code: "UNAUTHORIZED_ACTOR" };
    if (actorId !== item.ownerId && actorId !== item.backupOwnerId && actorId !== item.assignedTo) return { ok: false, code: "UNAUTHORIZED_ACTOR" };
    item.status = "ACKED";
    item.ackedAt = nowIso(now());
    item.ackedBy = actorId;
    item.updatedAt = item.ackedAt;
    item.events.push({ type: "HOLD_ACKED", at: item.ackedAt, actorId, note: note || null });
    save(s);
    return { ok: true, item };
  }

  function resolve({ holdId, actorId, resolution, note = null } = {}) {
    const s = load();
    if (s.corrupt) return { ok: false, code: "REVIEW_QUEUE_CORRUPT" };
    const item = [...s.items].reverse().find((i) => i.holdId === holdId && i.status !== "RESOLVED" && i.status !== "CANCELLED");
    if (!item) return { ok: false, code: "NO_SUCH_QUEUE_ITEM" };
    if (!["RELEASED", "CLOSED", "REFUNDED", "DENIED_UPHELD"].includes(resolution)) return { ok: false, code: "INVALID_RESOLUTION" };
    item.status = "RESOLVED";
    item.resolvedAt = nowIso(now());
    item.updatedAt = item.resolvedAt;
    item.resolution = { by: actorId || null, resolution, note: note || null, at: item.resolvedAt };
    item.events.push({ type: "HOLD_RESOLVED", at: item.resolvedAt, actorId: actorId || null, resolution, note: note || null });
    save(s);
    return { ok: true, item };
  }

  function markEscalated({ holdId, reason = "SLA_BREACH", actorId = "system" } = {}) {
    const s = load();
    if (s.corrupt) return { ok: false, code: "REVIEW_QUEUE_CORRUPT" };
    const item = [...s.items].reverse().find((i) => i.holdId === holdId && (i.status === "OPEN" || i.status === "ACKED"));
    if (!item) return { ok: false, code: "NO_SUCH_QUEUE_ITEM" };
    item.status = "ESCALATED";
    item.updatedAt = nowIso(now());
    item.events.push({ type: "HOLD_QUEUE_ESCALATED", at: item.updatedAt, actorId, reason });
    save(s);
    return { ok: true, item };
  }

  function list({ status = null } = {}) {
    const s = load();
    if (s.corrupt) return { ok: false, code: "REVIEW_QUEUE_CORRUPT", items: [] };
    const items = status ? s.items.filter((i) => i.status === status) : [...s.items];
    return { ok: true, items };
  }

  return Object.freeze({ enqueue, get, ack, resolve, markEscalated, list, _load: load });
}

/* -------------------------- Named-owner SLA enforcement (reference) -------------------------- */
export function evaluateHoldSla({ item, now = new Date(), slaPolicy = null } = {}) {
  if (!item || typeof item !== "object") return { ok: false, code: "NO_SUCH_QUEUE_ITEM" };
  const policy = slaPolicy || item.sla || {};
  const ackWithinMs = Number.isFinite(policy.ackWithinMs) ? policy.ackWithinMs : 15 * 60 * 1000;
  const resolveWithinMs = Number.isFinite(policy.resolveWithinMs) ? policy.resolveWithinMs : 60 * 60 * 1000;
  const escalateOnBreach = policy.escalateOnBreach !== false;
  const created = parseMs(item.createdAt);
  const t = parseMs(nowIso(now));
  if (created === null || t === null) return { ok: false, code: "INVALID_SLA_CLOCK" };

  const ackDeadline = new Date(created + ackWithinMs).toISOString();
  const resolveDeadline = new Date(created + resolveWithinMs).toISOString();
  const ackBreached = !item.ackedAt && t > (created + ackWithinMs);
  const resolveBreached = !item.resolvedAt && t > (created + resolveWithinMs);
  const breached = ackBreached || resolveBreached;
  return {
    ok: true,
    holdId: item.holdId,
    ownerId: item.ownerId || null,
    backupOwnerId: item.backupOwnerId || null,
    assignedTo: item.assignedTo || null,
    status: item.status,
    ackDeadline,
    resolveDeadline,
    ackBreached,
    resolveBreached,
    breached,
    escalateOnBreach,
    decision: breached ? "SLA_BREACHED" : "SLA_OK",
  };
}

export function enforceHoldSla({ queue, now = new Date(), slaPolicy = null } = {}) {
  if (!queue || typeof queue.list !== "function") throw new TypeError("queue with list() required");
  const listed = queue.list();
  if (!listed.ok) return { ok: false, code: listed.code || "REVIEW_QUEUE_UNAVAILABLE", breaches: [] };
  const breaches = [];
  for (const item of listed.items) {
    if (["RESOLVED", "CANCELLED"].includes(item.status)) continue;
    const r = evaluateHoldSla({ item, now, slaPolicy: slaPolicy || item.sla });
    if (!r.ok) continue;
    if (r.breached) {
      let escalated = null;
      if (r.escalateOnBreach && item.status !== "ESCALATED" && typeof queue.markEscalated === "function") {
        escalated = queue.markEscalated({ holdId: item.holdId, reason: r.ackBreached ? "SLA_ACK_BREACH" : "SLA_RESOLVE_BREACH" });
      }
      breaches.push({ ...r, escalated: escalated?.ok ? true : false });
    }
  }
  return { ok: true, breached: breaches.length > 0, breaches };
}

/* -------------------------- KMS / signer provider reference -------------------------- */
/**
 * Signer provider interface (reference):
 *   getPublicKeyPem() -> string
 *   getKeyId() -> string
 *   signApproval(digestUtf8) -> { signatureHex, keyId, publicKeyPem, provider }
 *   rotate() / revoke() / status()
 *
 * LocalFileKmsProvider is a reference provider: keys are stored on local disk (file permissions
 * are the operator's responsibility). This is NOT an HSM/KMS. Production should supply a provider
 * backed by AWS KMS/GCP KMS/Azure Key Vault/HSM that implements the same interface.
 */
export function createLocalFileKmsProvider({ storePath, keyLabel = "hold-authority", now = () => new Date() } = {}) {
  if (typeof storePath !== "string" || !storePath) throw new TypeError("storePath required");
  function load() {
    const s = readJson(storePath, null);
    if (s && s.__corrupt) return { corrupt: true };
    return s;
  }
  function save(s) { atomicWriteJson(storePath, s); return s; }
  function ensure() {
    let st = load();
    if (st && st.corrupt) throw new Error("KMS_STORE_CORRUPT");
    if (!st) {
      const { publicKey, privateKey } = generateKeyPairSync("ed25519");
      const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
      const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
      st = {
        version: HOLD_INTEGRATION_VERSION,
        provider: "LOCAL_FILE_KMS_REFERENCE",
        keyLabel,
        active: { keyId: keyIdOf(publicKeyPem), publicKeyPem, privateKeyPem, status: "ACTIVE", createdAt: nowIso(now()) },
        history: [],
      };
      save(st);
    }
    return st;
  }

  function getActive() {
    const s = ensure();
    if (!s.active || s.active.status !== "ACTIVE") return { ok: false, code: "KMS_KEY_NOT_ACTIVE" };
    return { ok: true, active: s.active, store: s };
  }
  return Object.freeze({
    provider: "LOCAL_FILE_KMS_REFERENCE",
    getPublicKeyPem() { const r = getActive(); if (!r.ok) throw new Error(r.code); return r.active.publicKeyPem; },
    getKeyId() { const r = getActive(); if (!r.ok) throw new Error(r.code); return r.active.keyId; },
    signDigest(digestUtf8) {
      const r = getActive();
      if (!r.ok) return { ok: false, code: r.code };
      if (typeof digestUtf8 !== "string" || !digestUtf8) return { ok: false, code: "INVALID_DIGEST" };
      const signatureHex = edSign(null, Buffer.from(digestUtf8, "utf8"), r.active.privateKeyPem).toString("hex");
      return { ok: true, signatureHex, keyId: r.active.keyId, publicKeyPem: r.active.publicKeyPem, provider: "LOCAL_FILE_KMS_REFERENCE" };
    },
    rotate() {
      const st = ensure();
      if (!st.active || st.active.status !== "ACTIVE") return { ok: false, code: "KMS_KEY_NOT_ACTIVE" };
      const { publicKey, privateKey } = generateKeyPairSync("ed25519");
      const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
      const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
      const prev = st.active;
      st.history.push({ ...prev, status: "ROTATED", rotatedAt: nowIso(now()) });
      st.active = { keyId: keyIdOf(publicKeyPem), publicKeyPem, privateKeyPem, status: "ACTIVE", createdAt: nowIso(now()), previousKeyId: prev.keyId };
      save(st);
      return { ok: true, keyId: st.active.keyId, previousKeyId: prev.keyId, publicKeyPem };
    },
    revoke() {
      const st = ensure();
      if (!st.active || st.active.status !== "ACTIVE") return { ok: false, code: "KMS_KEY_NOT_ACTIVE" };
      const prev = st.active;
      st.history.push({ ...prev, status: "REVOKED", revokedAt: nowIso(now()) });
      st.active = { ...prev, status: "REVOKED", revokedAt: nowIso(now()) };
      save(st);
      return { ok: true, keyId: prev.keyId, status: "REVOKED" };
    },
    status() {
      const s = load();
      if (!s) return { ok: true, configured: false };
      if (s.corrupt) return { ok: false, code: "KMS_STORE_CORRUPT" };
      return { ok: true, configured: true, provider: s.provider, keyLabel: s.keyLabel, activeKeyId: s.active?.keyId || null, activeStatus: s.active?.status || null, historyCount: Array.isArray(s.history) ? s.history.length : 0 };
    },
    audit() {
      const s = load();
      if (!s || s.corrupt) return { ok: false, code: s?.corrupt ? "KMS_STORE_CORRUPT" : "KMS_NOT_CONFIGURED" };
      return { ok: true, provider: s.provider, keyLabel: s.keyLabel, active: { keyId: s.active?.keyId, status: s.active?.status, createdAt: s.active?.createdAt, previousKeyId: s.active?.previousKeyId || null }, history: (s.history || []).map(h => ({ keyId: h.keyId, status: h.status, createdAt: h.createdAt, rotatedAt: h.rotatedAt || null, revokedAt: h.revokedAt || null })) };
    },
  });
}

/* -------------------------- Identity status feed reference -------------------------- */
/**
 * Reference signed identity-status feed.
 * Feed format (signed by feed attester Ed25519 key):
 * { feedId, issuedAt, expiresAt, subjects: [{ subjectId, status, updatedAt, reason? }] }
 * signature is Ed25519 over canonical JSON of body.
 * Statuses: ACTIVE | SUSPENDED | REVOKED | UNKNOWN.
 * This is a reference/offline verifier; production should connect to real IdP status endpoints.
 */
export function signIdentityStatusFeed({ body, privateKeyPem, attesterId } = {}) {
  if (!body || typeof body !== "object") throw new TypeError("body required");
  const b = { ...body, attesterId: attesterId || body.attesterId || null };
  b.issuedAt = mustIso("issuedAt", b.issuedAt);
  b.expiresAt = mustIso("expiresAt", b.expiresAt);
  if (parseMs(b.expiresAt) <= parseMs(b.issuedAt)) throw new TypeError("expiresAt must be after issuedAt");
  if (!Array.isArray(b.subjects)) throw new TypeError("subjects array required");
  const digestHex = sha256hex(JSON.stringify(b));
  const signature = edSign(null, Buffer.from(digestHex, "utf8"), privateKeyPem).toString("hex");
  return { body: b, signature, keyId: keyIdOf(privateKeyPem), digest: `sha256:${digestHex}` };
}

export function verifyIdentityStatusFeed({ feed, attesterPublicKeyPem, now = new Date(), maxAgeMs = 24*60*60*1000 } = {}) {
  if (!feed || typeof feed !== "object" || !feed.body || typeof feed.signature !== "string") {
    return { ok: false, code: "IDENTITY_FEED_INVALID" };
  }
  if (typeof attesterPublicKeyPem !== "string" || !attesterPublicKeyPem) return { ok: false, code: "IDENTITY_FEED_ATTESTER_UNKNOWN" };
  const b = feed.body;
  if (typeof b.issuedAt !== "string" || typeof b.expiresAt !== "string" || !Array.isArray(b.subjects)) return { ok: false, code: "IDENTITY_FEED_INVALID" };
  const digestHex = sha256hex(JSON.stringify(b));
  if (!verifySig(attesterPublicKeyPem, digestHex, feed.signature)) return { ok: false, code: "IDENTITY_FEED_SIGNATURE_INVALID" };
  const t = parseMs(nowIso(now));
  const issued = parseMs(b.issuedAt); const expires = parseMs(b.expiresAt);
  if (issued === null || expires === null) return { ok: false, code: "IDENTITY_FEED_INVALID" };
  if (t < issued - 5*60*1000) return { ok: false, code: "IDENTITY_FEED_NOT_YET_VALID" };
  if (t > expires) return { ok: false, code: "IDENTITY_FEED_EXPIRED" };
  if (maxAgeMs !== null && maxAgeMs !== undefined && t - issued > maxAgeMs) return { ok: false, code: "IDENTITY_FEED_STALE" };
  return { ok: true, feedId: b.feedId || null, attesterId: b.attesterId || null, issuedAt: b.issuedAt, expiresAt: b.expiresAt, subjects: b.subjects };
}

export function checkIdentityStatusInFeed({ feed, subjectId, now = new Date(), attesterPublicKeyPem = null } = {}) {
  let verified = feed;
  if (attesterPublicKeyPem) {
    verified = verifyIdentityStatusFeed({ feed, attesterPublicKeyPem, now });
    if (!verified.ok) return { ok: false, code: verified.code, subjectId };
  } else if (feed && feed.ok === true && Array.isArray(feed.subjects)) {
    // already-verified shape
  } else {
    return { ok: false, code: "IDENTITY_FEED_UNVERIFIED" };
  }
  const subjects = Array.isArray(verified.subjects) ? verified.subjects : [];
  const rec = subjects.find((s) => s && s.subjectId === subjectId);
  if (!rec) return { ok: false, code: "IDENTITY_STATUS_UNKNOWN", subjectId };
  const status = String(rec.status || "UNKNOWN").toUpperCase();
  if (status === "ACTIVE") return { ok: true, subjectId, status: "ACTIVE", record: rec };
  if (status === "REVOKED") return { ok: false, code: "IDENTITY_STATUS_REVOKED", subjectId, status };
  if (status === "SUSPENDED") return { ok: false, code: "IDENTITY_STATUS_SUSPENDED", subjectId, status };
  return { ok: false, code: "IDENTITY_STATUS_UNKNOWN", subjectId, status };
}

/* -------------------------- OIDC reference verifier (offline) -------------------------- */
/**
 * Reference OIDC-like ID token verifier (offline, Ed25519-signed JWT-like structure).
 * NOT a live OIDC provider integration. It verifies a signed token payload with the
 * standard claims shape (iss, sub, aud, exp, iat, nonce) using a configured issuer key.
 * Production should verify real OIDC ID tokens/JWKS from the identity provider.
 */
function b64urlEncode(buf) { return Buffer.from(buf).toString("base64url"); }
function b64urlDecode(str) { return Buffer.from(String(str), "base64url"); }

export function signOidcReferenceToken({ header = { alg: "EdDSA", typ: "JWT" }, payload, privateKeyPem } = {}) {
  if (!payload || typeof payload !== "object") throw new TypeError("payload required");
  const h = b64urlEncode(JSON.stringify(header));
  const p = b64urlEncode(JSON.stringify(payload));
  const signingInput = `${h}.${p}`;
  const sig = edSign(null, Buffer.from(signingInput, "utf8"), privateKeyPem).toString("base64url");
  return { token: `${signingInput}.${sig}`, header, payload, keyId: keyIdOf(privateKeyPem) };
}

export function verifyOidcReferenceToken({ token, issuer, audience, nonce = null, issuerPublicKeyPem, now = new Date() } = {}) {
  if (typeof token !== "string" || !token) return { ok: false, code: "OIDC_TOKEN_INVALID" };
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, code: "OIDC_TOKEN_INVALID" };
  let header, payload;
  try { header = JSON.parse(b64urlDecode(parts[0]).toString("utf8")); payload = JSON.parse(b64urlDecode(parts[1]).toString("utf8")); }
  catch { return { ok: false, code: "OIDC_TOKEN_INVALID" }; }
  if (!header || header.alg !== "EdDSA") return { ok: false, code: "OIDC_ALG_UNSUPPORTED" };
  if (typeof issuerPublicKeyPem !== "string" || !issuerPublicKeyPem) return { ok: false, code: "OIDC_ISSUER_KEY_UNKNOWN" };
  const signingInput = `${parts[0]}.${parts[1]}`;
  let sigOk = false;
  try { sigOk = edVerify(null, Buffer.from(signingInput, "utf8"), createPublicKey(issuerPublicKeyPem), b64urlDecode(parts[2])); } catch { sigOk = false; }
  if (!sigOk) return { ok: false, code: "OIDC_SIGNATURE_INVALID" };
  if (typeof issuer === "string" && payload.iss !== issuer) return { ok: false, code: "OIDC_ISSUER_MISMATCH" };
  if (typeof audience === "string") {
    const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!aud.includes(audience)) return { ok: false, code: "OIDC_AUDIENCE_MISMATCH" };
  }
  if (nonce !== null && payload.nonce !== nonce) return { ok: false, code: "OIDC_NONCE_MISMATCH" };
  const t = Math.floor(parseMs(nowIso(now)) / 1000);
  if (!Number.isFinite(payload.exp) || t >= payload.exp) return { ok: false, code: "OIDC_TOKEN_EXPIRED" };
  if (Number.isFinite(payload.iat) && payload.iat > t + 300) return { ok: false, code: "OIDC_TOKEN_NOT_YET_VALID" };
  if (typeof payload.sub !== "string" || !payload.sub) return { ok: false, code: "OIDC_SUB_MISSING" };
  return { ok: true, issuer: payload.iss || null, subject: payload.sub, audience: payload.aud || null, nonce: payload.nonce || null, expiresAt: new Date(payload.exp * 1000).toISOString(), issuedAt: Number.isFinite(payload.iat) ? new Date(payload.iat * 1000).toISOString() : null, claims: payload, header };
}

/* -------------------------- WebAuthn reference verifier (offline) -------------------------- */
/**
 * Reference WebAuthn-like assertion verifier (offline).
 * NOT a browser WebAuthn ceremony. It verifies an assertion-shaped payload signed by an
 * Ed25519 credential public key over (authenticatorData || sha256(clientDataJSON)).
 * Production should use a real WebAuthn RP library and browser ceremony.
 */
export function signWebAuthnReferenceAssertion({ challenge, origin, rpId, credentialId, privateKeyPem, userHandle = null, counter = 1 } = {}) {
  if (typeof challenge !== "string" || !challenge) throw new TypeError("challenge required");
  if (typeof origin !== "string" || !origin) throw new TypeError("origin required");
  if (typeof rpId !== "string" || !rpId) throw new TypeError("rpId required");
  const clientData = { type: "webauthn.get", challenge, origin, crossOrigin: false };
  const clientDataJSON = JSON.stringify(clientData);
  const clientDataHash = createHash("sha256").update(clientDataJSON).digest();
  // minimal authenticatorData: rpIdHash(32) + flags(1) + signCount(4)
  const rpIdHash = createHash("sha256").update(rpId).digest();
  const flags = Buffer.from([0x05]); // UP + UV
  const signCount = Buffer.alloc(4); signCount.writeUInt32BE(counter);
  const authenticatorData = Buffer.concat([rpIdHash, flags, signCount]);
  const payload = Buffer.concat([authenticatorData, clientDataHash]);
  const signature = edSign(null, payload, privateKeyPem).toString("hex");
  return {
    credentialId: credentialId || keyIdOf(privateKeyPem),
    authenticatorData: authenticatorData.toString("base64url"),
    clientDataJSON: b64urlEncode(clientDataJSON),
    signature,
    userHandle,
    publicKeyPem: createPublicKey(privateKeyPem).export({ type: "spki", format: "pem" }).toString(),
  };
}

export function verifyWebAuthnReferenceAssertion({ assertion, expectedChallenge, expectedOrigin, expectedRpId, credentialPublicKeyPem, now = null } = {}) {
  if (!assertion || typeof assertion !== "object") return { ok: false, code: "WEBAUTHN_ASSERTION_INVALID" };
  if (typeof expectedChallenge !== "string" || !expectedChallenge) return { ok: false, code: "WEBAUTHN_CHALLENGE_REQUIRED" };
  if (typeof expectedOrigin !== "string" || !expectedOrigin) return { ok: false, code: "WEBAUTHN_ORIGIN_REQUIRED" };
  if (typeof expectedRpId !== "string" || !expectedRpId) return { ok: false, code: "WEBAUTHN_RPID_REQUIRED" };
  if (typeof credentialPublicKeyPem !== "string" || !credentialPublicKeyPem) return { ok: false, code: "WEBAUTHN_CREDENTIAL_UNKNOWN" };
  let clientData;
  try { clientData = JSON.parse(b64urlDecode(assertion.clientDataJSON).toString("utf8")); } catch { return { ok: false, code: "WEBAUTHN_CLIENT_DATA_INVALID" }; }
  if (clientData.type !== "webauthn.get") return { ok: false, code: "WEBAUTHN_TYPE_INVALID" };
  if (clientData.challenge !== expectedChallenge) return { ok: false, code: "WEBAUTHN_CHALLENGE_MISMATCH" };
  if (clientData.origin !== expectedOrigin) return { ok: false, code: "WEBAUTHN_ORIGIN_MISMATCH" };
  let authData;
  try { authData = b64urlDecode(assertion.authenticatorData); } catch { return { ok: false, code: "WEBAUTHN_AUTH_DATA_INVALID" }; }
  if (authData.length < 37) return { ok: false, code: "WEBAUTHN_AUTH_DATA_INVALID" };
  const rpIdHash = createHash("sha256").update(expectedRpId).digest();
  if (!authData.subarray(0, 32).equals(rpIdHash)) return { ok: false, code: "WEBAUTHN_RPID_MISMATCH" };
  const flags = authData[32];
  if ((flags & 0x01) !== 0x01) return { ok: false, code: "WEBAUTHN_USER_PRESENCE_REQUIRED" };
  const clientDataHash = createHash("sha256").update(b64urlDecode(assertion.clientDataJSON)).digest();
  const payload = Buffer.concat([authData, clientDataHash]);
  let okSig = false;
  try { okSig = edVerify(null, payload, createPublicKey(credentialPublicKeyPem), Buffer.from(assertion.signature, "hex")); } catch { okSig = false; }
  if (!okSig) return { ok: false, code: "WEBAUTHN_SIGNATURE_INVALID" };
  return { ok: true, credentialId: assertion.credentialId || null, rpId: expectedRpId, origin: expectedOrigin, challenge: expectedChallenge, userHandle: assertion.userHandle || null, verifiedAt: nowIso(now || new Date()) };
}

/* -------------------------- Reference bridges (integration-ready) -------------------------- */
/**
 * Builds a reference identity claim payload from a verified OIDC token.
 * The attester is the local reference attester (operator system) that witnessed verification.
 * NOT a live OIDC->hold binding; it's an offline bridge for integration testing / controlled envs.
 */
export function identityClaimFromVerifiedOidc({ verifiedOidc, actorId, role, keyId, holdId = null, requestDigest = null, attesterId = "oidc-reference-attester", attesterPrivateKeyPem, assurance = "VERIFIED", issuedAt = null, expiresAt = null }) {
  if (!verifiedOidc || verifiedOidc.ok !== true) throw new TypeError("verifiedOidc required");
  if (typeof attesterPrivateKeyPem !== "string") throw new TypeError("attesterPrivateKeyPem required");
  const nowS = issuedAt ? Math.floor(parseMs(mustIso("issuedAt", issuedAt)) / 1000) : Math.floor(Date.now() / 1000);
  const expS = expiresAt ? Math.floor(parseMs(mustIso("expiresAt", expiresAt)) / 1000) : (Math.floor(parseMs(verifiedOidc.expiresAt) / 1000) || (nowS + 300));
  const body = {
    schema: "CG-HOLD/1",
    version: "CG-HOLD/1",
    type: "IDENTITY_CLAIM",
    domain: "CGEP/1:HOLD_IDENTITY",
    attesterId,
    actorId,
    role,
    subjectId: verifiedOidc.subject,
    keyId,
    provider: `oidc:${verifiedOidc.issuer || "reference"}`,
    assurance,
    evidenceDigest: `sha256:${sha256hex(JSON.stringify({ iss: verifiedOidc.issuer, sub: verifiedOidc.subject, aud: verifiedOidc.audience, nonce: verifiedOidc.nonce || null }))}`,
    holdId: holdId || null,
    requestDigest: requestDigest || null,
    issuedAt: new Date(nowS * 1000).toISOString(),
    expiresAt: new Date(expS * 1000).toISOString(),
  };
  const digestHex = sha256hex(JSON.stringify(body));
  const signature = edSign(null, Buffer.from(digestHex, "utf8"), attesterPrivateKeyPem).toString("hex");
  return { ...body, signature };
}

/**
 * Reference approval bridge from a verified WebAuthn assertion.
 * Produces a signed hold approval (Ed25519) using the operator's authority key,
 * but only after WebAuthn assertion verification succeeds. The WebAuthn evidence is
 * attached as proof metadata for audit (does not replace hold approval signature).
 */
export function approvalFromVerifiedWebAuthn({ verifiedAssertion, action, holdId, actorId, role = null, disposition = null, eventId = null, reason = null, issuedAt, expiresAt, authorityPrivateKeyPem, signHoldApprovalFn }) {
  if (!verifiedAssertion || verifiedAssertion.ok !== true) return { ok: false, code: "WEBAUTHN_ASSERTION_REQUIRED" };
  if (typeof signHoldApprovalFn !== "function") throw new TypeError("signHoldApprovalFn required");
  const pk = authorityPrivateKeyPem;
  const authority = signHoldApprovalFn({ action, holdId, actorId, role, disposition, eventId, reason, issuedAt, expiresAt, privateKey: pk });
  return { ok: true, authority, webauthnEvidence: { credentialId: verifiedAssertion.credentialId, rpId: verifiedAssertion.rpId, origin: verifiedAssertion.origin, challenge: verifiedAssertion.challenge, verifiedAt: verifiedAssertion.verifiedAt } };
}
