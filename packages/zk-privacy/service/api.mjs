/**
 * CG-ZK/1 HTTP surface — reference production server.
 *
 * Operations: seal an envelope, verify binding against an expectation, read
 * persisted records/verifications, delete a subject's records, and read the
 * scope on /v1/health. Every response keeps the honest boundary:
 *
 *   status: RESEARCH · zkClaim: NONE · proofBackend: NOT_BUILT · l4Claimable: false
 *
 * The review gate is explicit: zkClaim stays NONE while independent review is
 * ABSENT (GAP-REVIEW). No code path here can return another value.
 *
 * Production properties:
 *   - auth: Bearer API keys, stored only as tagged SHA-256 hashes, scoped,
 *     revocable and optionally expiring; /v1/health and unknown-route 404 are
 *     public. Authentication failures are throttled per IP.
 *   - persistence: SQLite (node:sqlite) for keys, sealed envelopes,
 *     verification results, rate windows and auth-failure counters. Records
 *     carry a retention expiry and subject deletion tombstones them.
 *   - keys: keys are API authentication keys, NOT signing keys. Sealing binds
 *     a claim; it does not sign one and does not prove one.
 *   - rate limits: per-key fixed window (default 60 requests / 60 s), 429 with
 *     Retry-After.
 *
 * Production properties added:
 *   - tenant isolation: every API key belongs to one tenant; sealing,
 *     verification, record reads/deletes and verification reads are scoped to
 *     the authenticated key's tenant. Cross-tenant IDs behave as not found.
 *   - key rotation: rotateKey() issues a replacement with the same tenant,
 *     scopes, rate limit and expiry, then revokes the old key immediately or
 *     after a bounded grace window. The authenticated admin HTTP route is
 *     POST /v1/admin/keys/:keyId/rotate and requires the admin scope. It is
 *     scoped to the caller key's tenant and writes an audit event for every
 *     attempt (success, refusal, or missing scope). Audit events never store
 *     key plaintext or key hashes.
 *   - TLS: optional in-process HTTPS (cert/key, TLSv1.2+, optional mTLS).
 *     TLS can also be terminated at a reverse proxy; see deploy/zk-api-tls.conf.
 *
 * Not claimed: proof generation or verification (the envelope gate consumes
 * no proof backend), SSO/RBAC/user identity, independent review, or KMS/HSM
 * key custody.
 */

import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { loadTlsConfig } from "./tls.mjs";
import { PROOF_FAMILIES, PROOF_FAMILY_IDS, PRIVACY_MODE_IDS, sealEnvelope, verifyEnvelope } from "../index.mjs";
import { PROOF_SYSTEM_IDS } from "../proof-systems.mjs";
import { openZkApiStore } from "./api-store.mjs";

export const ZK_API_PROTOCOL = "CG-ZK/1";
export const ZK_API_PROTOCOL_VERSION = "0.1";
export const ZK_API_STATUS = "RESEARCH";
/** Pinned to NONE while ZK_API_REVIEW_STATUS is ABSENT; see GAP-REVIEW. */
export const ZK_API_ZK_CLAIM = "NONE";
export const ZK_API_PROOF_BACKEND = "NOT_BUILT";
export const ZK_API_REVIEW_STATUS = "ABSENT";

export const ZK_API_SCOPES = Object.freeze(["seal", "verify", "read", "delete", "admin"]);
export const DEFAULT_RATE_LIMIT = Object.freeze({ windowMs: 60_000, maxRequests: 60 });
export const DEFAULT_RETENTION_DAYS = 30;
export const MAX_RETENTION_DAYS = 365;
export const DEFAULT_AUTH_FAILURE_LIMIT = 30;
export const DEFAULT_AUTH_FAILURE_WINDOW_MS = 60_000;

const MAX_BODY_BYTES = 64 * 1024;
const KEY_HASH_TAG = "CG-ZK/1/api-key";

export const OPERATIONS = Object.freeze([
  "GET /v1/health",
  "POST /v1/seal",
  "POST /v1/verify",
  "GET /v1/records/:id",
  "GET /v1/verifications/:id",
  "POST /v1/subjects/:id/delete",
  "POST /v1/admin/keys/:keyId/rotate",
]);

const apiError = (code, message) => Object.assign(new Error(message), { code });

const sha256Hex = (text) => createHash("sha256").update(text, "utf8").digest("hex");
export const hashApiKey = (apiKey) => `sha256:${sha256Hex(`${KEY_HASH_TAG}\u0000${apiKey}`)}`;

function newApiKey() {
  const keyId = `key_${randomBytes(8).toString("hex")}`;
  const apiKey = `cgzk_${randomBytes(32).toString("base64url")}`;
  return { keyId, apiKey };
}

const iso = (ms) => new Date(ms).toISOString();

function normalizeScopes(scopes) {
  const list = scopes === undefined ? [...ZK_API_SCOPES] : Array.isArray(scopes) ? scopes : null;
  if (!list || list.length === 0) throw apiError("SCOPE_INVALID", `scopes must be a non-empty subset of ${ZK_API_SCOPES.join(", ")}`);
  const out = [...new Set(list.map((s) => String(s)))];
  for (const scope of out) {
    if (!ZK_API_SCOPES.includes(scope)) throw apiError("SCOPE_INVALID", `unknown scope: ${scope}`);
  }
  return out;
}

function normalizeRateLimit(value, fallback) {
  const n = value === undefined || value === null ? fallback : Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 1_000_000) throw apiError("RATE_LIMIT_INVALID", "rateLimit must be an integer 1..1000000");
  return n;
}

function normalizeExpiresAt(value) {
  if (value === undefined || value === null) return null;
  const t = Date.parse(String(value));
  if (!Number.isFinite(t)) throw apiError("EXPIRES_INVALID", "expiresAt must be an ISO timestamp");
  return new Date(t).toISOString();
}

function normalizeTenantId(value) {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 128) {
    throw apiError("TENANT_INVALID", "tenantId must be a non-empty string of at most 128 characters");
  }
  return value;
}

function tenantIdOf(scope, fallback) {
  const value = scope && typeof scope === "object" ? scope.tenantId : scope;
  return normalizeTenantId(value ?? fallback);
}

function normalizeRetentionDays(value, fallback, max) {
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > max) {
    throw apiError("RETENTION_INVALID", `retentionDays must be integer 1..${max}`);
  }
  return n;
}

function normalizeSubjectId(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 200) {
    throw apiError("SUBJECT_INVALID", "subjectId must be a non-empty string of at most 200 characters");
  }
  return value;
}

/* ------------------------------------------------------------------ store */

export function createZkApiService({
  storePath = ":memory:",
  tenantId = "default",
  defaultRateLimit = DEFAULT_RATE_LIMIT,
  defaultRetentionDays = DEFAULT_RETENTION_DAYS,
  maxRetentionDays = MAX_RETENTION_DAYS,
  authFailureLimit = DEFAULT_AUTH_FAILURE_LIMIT,
  authFailureWindowMs = DEFAULT_AUTH_FAILURE_WINDOW_MS,
  now = () => Date.now(),
} = {}) {
  const store = openZkApiStore(storePath);
  const defaultTenantId = normalizeTenantId(tenantId);
  const scopeTenant = (scope) => tenantIdOf(scope, defaultTenantId);
  const rateWindowMs = Math.max(1000, Number(defaultRateLimit.windowMs ?? DEFAULT_RATE_LIMIT.windowMs));
  const defaultMaxRequests = normalizeRateLimit(defaultRateLimit.maxRequests, DEFAULT_RATE_LIMIT.maxRequests);

  const publicKey = (rec) => ({
    keyId: rec.keyId,
    tenantId: rec.tenantId,
    label: rec.label,
    scopes: [...rec.scopes],
    rateLimit: rec.rateLimit,
    createdAt: rec.createdAt,
    expiresAt: rec.expiresAt,
    revokedAt: rec.revokedAt,
    revocationReason: rec.revocationReason,
    lastUsedAt: rec.lastUsedAt,
  });

  const publicEnvelopeRecord = (rec, { withEnvelope = false } = {}) => ({
    id: rec.id,
    tenantId: rec.tenantId,
    kind: "sealed_envelope",
    envelopeDigest: rec.envelopeDigest,
    proofFamily: rec.proofFamily,
    privacyMode: rec.privacyMode,
    subjectId: rec.subjectId,
    createdAt: rec.createdAt,
    expiresAt: rec.expiresAt,
    retentionDays: rec.retentionDays,
    zkClaim: ZK_API_ZK_CLAIM,
    proofBackend: ZK_API_PROOF_BACKEND,
    ...(withEnvelope ? { envelope: JSON.parse(rec.envelopeJson) } : {}),
  });

  const publicVerificationRecord = (rec) => ({
    id: rec.id,
    tenantId: rec.tenantId,
    kind: "verification_result",
    envelopeDigest: rec.envelopeDigest,
    bindingVerdict: rec.bindingVerdict,
    verdict: rec.verdict,
    code: rec.code ?? null,
    l4Verdict: rec.l4Verdict,
    zkClaim: rec.zkClaim,
    proofBackend: rec.proofBackend,
    checks: rec.checks,
    createdAt: rec.createdAt,
    expiresAt: rec.expiresAt,
    retentionDays: rec.retentionDays,
  });

  const writeAudit = ({
    tenantId: eventTenant,
    at = iso(now()),
    actorKeyId = null,
    action,
    targetKeyId = null,
    outcome,
    code = null,
    requestId = null,
    detail = {},
  }) =>
    store.insertAuditEvent({
      tenantId: normalizeTenantId(eventTenant),
      at,
      actorKeyId: actorKeyId === null || actorKeyId === undefined ? null : String(actorKeyId).slice(0, 128),
      action: String(action).slice(0, 128),
      targetKeyId: targetKeyId === null || targetKeyId === undefined ? null : String(targetKeyId).slice(0, 128),
      outcome: String(outcome).slice(0, 32),
      code: code === null || code === undefined ? null : String(code).slice(0, 64),
      requestId: requestId === null || requestId === undefined ? null : String(requestId).slice(0, 128),
      detail,
    });

  const insertKey = (apiKey, opts = {}) => {
    const scopes = normalizeScopes(opts.scopes);
    const rateLimit = normalizeRateLimit(opts.rateLimit, defaultMaxRequests);
    const expiresAt = normalizeExpiresAt(opts.expiresAt);
    const keyId = opts.keyId ?? `key_${randomBytes(8).toString("hex")}`;
    const rec = store.insertKey({
      keyId,
      tenantId: normalizeTenantId(opts.tenantId ?? defaultTenantId),
      keyHash: hashApiKey(apiKey),
      label: opts.label ?? null,
      scopes,
      rateLimit,
      createdAt: iso(now()),
      expiresAt,
    });
    return { keyId: rec.keyId, apiKey, record: publicKey(rec) };
  };

  return {
    store,
    tenantId: defaultTenantId,
    now,
    close() {
      store.close();
    },
    issueKey({ label = null, scopes, rateLimit, expiresAt, tenantId: keyTenant } = {}) {
      const { keyId, apiKey } = newApiKey();
      const issued = insertKey(apiKey, { keyId, label, scopes, rateLimit, expiresAt, tenantId: keyTenant });
      return { ...issued, apiKey };
    },
    /** Register an externally supplied key (for example from ZK_API_KEY); idempotent by hash. */
    ensureKey(apiKey, opts = {}) {
      if (typeof apiKey !== "string" || apiKey.length < 16) throw apiError("API_KEY_INVALID", "apiKey must be a string of at least 16 characters");
      const existing = store.getKeyByHash(hashApiKey(apiKey));
      if (existing) return { keyId: existing.keyId, record: publicKey(existing), created: false };
      const issued = insertKey(apiKey, opts);
      return { ...issued, created: true };
    },
    revokeKey(keyId, reason = "revoked", { tenantId: keyTenant = defaultTenantId } = {}) {
      const tenant = normalizeTenantId(keyTenant);
      const rec = store.getKeyById(keyId);
      if (!rec || rec.tenantId !== tenant) throw apiError("KEY_NOT_FOUND", "api key not found");
      const updated = store.revokeKey(keyId, iso(now()), reason);
      return publicKey(updated);
    },
    /**
     * Rotate one API key: issue a replacement in the same tenant with the same
     * scopes, rate limit and expiry, then revoke the old key immediately (or
     * let it expire after `graceSeconds`, bounded to 30 days). The replacement
     * plaintext key is returned once and is never stored.
     */
    rotateKey(keyId, {
      reason = "rotated",
      graceSeconds = 0,
      label,
      scopes,
      rateLimit,
      expiresAt,
      tenantId: keyTenant = defaultTenantId,
      actorKeyId = null,
      requestId = null,
    } = {}) {
      const tenant = normalizeTenantId(keyTenant);
      const auditReason = typeof reason === "string" ? reason.slice(0, 200) : null;
      const auditBase = {
        tenantId: tenant,
        actorKeyId,
        action: "key.rotate",
        targetKeyId: keyId,
        requestId,
      };
      const ts = now();
      try {
        const current = store.getKeyById(keyId);
        if (!current || current.tenantId !== tenant) throw apiError("KEY_NOT_FOUND", "api key not found");
        if (current.revokedAt) throw apiError("KEY_REVOKED", "api key is already revoked");
        if (current.expiresAt && Date.parse(current.expiresAt) <= ts) {
          throw apiError("KEY_EXPIRED", "api key is already expired");
        }
        const grace = graceSeconds === undefined || graceSeconds === null ? 0 : Number(graceSeconds);
        if (!Number.isInteger(grace) || grace < 0 || grace > 30 * 24 * 60 * 60) {
          throw apiError("ROTATION_INVALID", "graceSeconds must be an integer 0..2592000");
        }
        const replacement = insertKey(newApiKey().apiKey, {
          label: label ?? current.label,
          scopes: scopes ?? current.scopes,
          rateLimit: rateLimit ?? current.rateLimit,
          expiresAt: expiresAt !== undefined ? expiresAt : current.expiresAt,
          tenantId: current.tenantId,
        });
        let previous;
        if (grace > 0) {
          const graceUntil = iso(ts + grace * 1000);
          const effective = current.expiresAt && Date.parse(current.expiresAt) < Date.parse(graceUntil) ? current.expiresAt : graceUntil;
          previous = publicKey(store.updateKeyExpiry(current.keyId, effective));
        } else {
          previous = publicKey(store.revokeKey(current.keyId, iso(ts), reason));
        }
        const auditEvent = writeAudit({
          ...auditBase,
          at: iso(ts),
          outcome: "allowed",
          detail: { reason: auditReason, graceSeconds: grace, replacementKeyId: replacement.keyId },
        });
        return {
          rotated: true,
          rotatedAt: iso(ts),
          graceSeconds: grace,
          tenantId: current.tenantId,
          previous,
          replacement: { keyId: replacement.keyId, apiKey: replacement.apiKey, record: replacement.record },
          auditEventId: auditEvent.id,
        };
      } catch (error) {
        writeAudit({
          ...auditBase,
          at: iso(ts),
          outcome: "denied",
          code: error.code ?? "ERROR",
          detail: { reason: auditReason },
        });
        throw error;
      }
    },
    recordAuditEvent(event) {
      return writeAudit(event);
    },
    listAuditEvents({ tenantId: eventTenant = defaultTenantId, limit = 100 } = {}) {
      const n = Number(limit);
      const bounded = Number.isInteger(n) && n > 0 ? Math.min(n, 500) : 100;
      return store.listAuditEvents(normalizeTenantId(eventTenant), bounded);
    },
    listKeys({ tenantId: keyTenant = defaultTenantId } = {}) {
      return store.listKeys(normalizeTenantId(keyTenant)).map(publicKey);
    },
    activeKeyCount(keyTenant = defaultTenantId) {
      return store.countActiveKeys(normalizeTenantId(keyTenant), iso(now()));
    },
    hasAnyActiveKey() {
      return store.countAllActiveKeys(iso(now())) > 0;
    },
    authenticate(apiKey) {
      if (typeof apiKey !== "string" || apiKey.length === 0) {
        return { ok: false, code: "UNAUTHORIZED", reason: "a bearer API key is required" };
      }
      const rec = store.getKeyByHash(hashApiKey(apiKey));
      if (!rec) return { ok: false, code: "UNAUTHORIZED", reason: "API key is not recognized" };
      if (rec.revokedAt) return { ok: false, code: "UNAUTHORIZED", reason: "API key is revoked" };
      if (rec.expiresAt && Date.parse(rec.expiresAt) <= now()) {
        return { ok: false, code: "UNAUTHORIZED", reason: "API key is expired" };
      }
      store.touchKey(rec.keyId, iso(now()));
      return { ok: true, key: publicKey(rec) };
    },
    authThrottle(ip) {
      const windowMs = Math.max(1000, Number(authFailureWindowMs));
      const windowStart = Math.floor(now() / windowMs) * windowMs;
      const count = store.getAuthFailureCount(ip, windowStart);
      return {
        throttled: count >= authFailureLimit,
        count,
        limit: authFailureLimit,
        windowStart,
        retryAfterSeconds: Math.max(1, Math.ceil((windowStart + windowMs - now()) / 1000)),
      };
    },
    recordAuthFailure(ip) {
      const windowMs = Math.max(1000, Number(authFailureWindowMs));
      const windowStart = Math.floor(now() / windowMs) * windowMs;
      return store.recordAuthFailure(ip, windowStart);
    },
    consumeRateLimit(key) {
      const windowStart = Math.floor(now() / rateWindowMs) * rateWindowMs;
      const limit = key.rateLimit ?? defaultMaxRequests;
      const result = store.consumeRateLimit(key.keyId, windowStart, limit);
      return {
        allowed: result.allowed,
        limit,
        remaining: result.remaining,
        windowSeconds: Math.ceil(rateWindowMs / 1000),
        retryAfterSeconds: Math.max(1, Math.ceil((windowStart + rateWindowMs - now()) / 1000)),
      };
    },
    seal(body, key, requestId = null) {
      let retentionDays;
      let subjectId;
      try {
        retentionDays = normalizeRetentionDays(body?.retentionDays, defaultRetentionDays, maxRetentionDays);
        subjectId = normalizeSubjectId(body?.subjectId);
      } catch (error) {
        return {
          status: 400,
          payload: { ok: false, code: error.code ?? "RETENTION_INVALID", reason: error.message },
        };
      }
      const sealed = sealRequest(body);
      if (sealed.status !== 201) return sealed;
      const ts = now();
      const rec = store.insertEnvelope({
        id: `rec_${randomUUID()}`,
        tenantId: scopeTenant(key),
        keyId: key.keyId,
        envelopeDigest: sealed.payload.envelope.envelopeDigest,
        proofFamily: sealed.payload.envelope.proofFamily,
        privacyMode: sealed.payload.envelope.privacyMode,
        subjectId,
        envelopeJson: JSON.stringify(sealed.payload.envelope),
        createdAt: iso(ts),
        expiresAt: iso(ts + retentionDays * 24 * 60 * 60 * 1000),
        retentionDays,
        metadata: { requestId },
      });
      return {
        status: 201,
        payload: {
          ...sealed.payload,
          record: { ...publicEnvelopeRecord(rec), recordId: rec.id },
        },
      };
    },
    verify(body, key, requestId = null) {
      if (!body || typeof body.envelope !== "object" || body.envelope === null) {
        return {
          status: 400,
          payload: { ok: false, code: "ENVELOPE_INVALID", reason: "body.envelope is required" },
        };
      }
      const result = verifyEnvelope(body.envelope, body.expectation ?? {});
      const ts = now();
      const retentionDays = defaultRetentionDays;
      const rec = store.insertVerification({
        id: `ver_${randomUUID()}`,
        tenantId: scopeTenant(key),
        keyId: key.keyId,
        envelopeDigest: result.envelopeDigest ?? null,
        bindingVerdict: result.bindingVerdict,
        verdict: result.verdict,
        code: result.code ?? null,
        l4Verdict: result.l4Verdict,
        zkClaim: result.zkClaim,
        proofBackend: result.proofBackend,
        checks: result.checks,
        createdAt: iso(ts),
        expiresAt: iso(ts + retentionDays * 24 * 60 * 60 * 1000),
        retentionDays,
      });
      return {
        status: 200,
        payload: {
          verificationId: rec.id,
          bindingVerdict: result.bindingVerdict,
          verdict: result.verdict,
          code: result.code ?? null,
          l4Verdict: result.l4Verdict,
          zkClaim: result.zkClaim,
          proofBackend: result.proofBackend,
          checks: result.checks,
          envelopeDigest: result.envelopeDigest ?? null,
        },
      };
    },
    getRecord(id, scope = defaultTenantId) {
      const rec = store.getEnvelope(scopeTenant(scope), String(id));
      if (!rec) return null;
      if (rec.tombstone) return null;
      if (Date.parse(rec.expiresAt) <= now()) return null;
      return publicEnvelopeRecord(rec, { withEnvelope: true });
    },
    getVerification(id, scope = defaultTenantId) {
      const rec = store.getVerification(scopeTenant(scope), String(id));
      if (!rec) return null;
      if (Date.parse(rec.expiresAt) <= now()) return null;
      return publicVerificationRecord(rec);
    },
    deleteSubject(subjectId, reason = "subject_request", scope = defaultTenantId) {
      const id = normalizeSubjectId(subjectId);
      if (id === null) throw apiError("SUBJECT_INVALID", "subjectId is required");
      return store.deleteSubjectEnvelopes(scopeTenant(scope), id, iso(now()), reason);
    },
  };
}

/* ------------------------------------------------------------- pure routes */

const json = (res, status, payload, extraHeaders = {}) => {
  const body = `${JSON.stringify(payload, null, 2)}\n`;
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...extraHeaders,
  });
  res.end(body);
};

const readBody = (req) =>
  new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        // Keep draining so the client can read the 413 instead of seeing a
        // reset socket; stop buffering and reject at end of stream.
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (tooLarge) return;
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) {
        reject(Object.assign(new Error("request body too large"), { code: "REQUEST_TOO_LARGE" }));
        return;
      }
      const text = Buffer.concat(chunks).toString("utf8");
      if (text.trim() === "") return resolve({});
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        return reject(Object.assign(new Error("body is not JSON"), { code: "ENVELOPE_INVALID" }));
      }
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        return reject(Object.assign(new Error("body must be a JSON object"), { code: "ENVELOPE_INVALID" }));
      }
      return resolve(parsed);
    });
    req.on("error", reject);
  });

/** Health is the whole claim, stated once. */
export const healthOf = ({
  persistence = "in-memory",
  rateLimit = DEFAULT_RATE_LIMIT,
  reviewStatus = ZK_API_REVIEW_STATUS,
  transport = "http",
  tls = null,
} = {}) => ({
  protocol: ZK_API_PROTOCOL,
  protocolVersion: ZK_API_PROTOCOL_VERSION,
  status: ZK_API_STATUS,
  zkClaim: ZK_API_ZK_CLAIM,
  proofBackend: ZK_API_PROOF_BACKEND,
  l4Claimable: false,
  reviewStatus,
  auth: "bearer-api-key",
  tenantIsolation: "enforced-per-key",
  transport,
  tls: tls ? { minVersion: tls.minVersion, clientAuth: tls.clientAuth } : null,
  persistence,
  rateLimit: {
    windowSeconds: Math.ceil(Number(rateLimit.windowMs ?? DEFAULT_RATE_LIMIT.windowMs) / 1000),
    maxRequestsPerKey: Number(rateLimit.maxRequests ?? DEFAULT_RATE_LIMIT.maxRequests),
  },
  operations: ["POST /v1/seal", "POST /v1/verify", "POST /v1/admin/keys/:keyId/rotate"],
  families: [...PROOF_FAMILY_IDS],
  privacyModes: [...PRIVACY_MODE_IDS],
  proofSystems: [...PROOF_SYSTEM_IDS],
  limits: [
    "The envelope gate consumes no proof backend; every verdict is NOT_PROVEN. A scoped PSL policy circuit (SIGMA_PSL_MODP14) exists separately and is not exposed by this API.",
    "Sealing binds a claim; it does not prove one.",
    "zkClaim stays NONE and proofBackend stays NOT_BUILT until an independent review exists; this service cannot change either.",
    "API keys authenticate callers; they do not sign envelopes or prove authorship. Keys are stored only as SHA-256 hashes.",
    "Tenant isolation is enforced by binding every API key to one tenant; it is not SSO, RBAC, or user identity.",
    "TLS is optional in-process (TLSv1.2+ with certificate/key) or terminated at a reverse proxy.",
    "Persistence stores envelopes and verdicts; storage does not raise a binding into a proof.",
    "Key rotation is API-key rotation over an authenticated HTTP admin route with tenant scoping and audit events; it is not SSO/RBAC, HSM/KMS custody, or signing-key rotation.",
  ],
});

/** Seal one envelope. A refusal is returned as 400 plus the code, never as 500. */
export function sealRequest(body) {
  try {
    const envelope = sealEnvelope({
      proofFamily: body.proofFamily,
      privacyMode: body.privacyMode,
      proofSystemId: body.proofSystemId,
      domain: body.domain,
      publicInputs: body.publicInputs,
      disclosures: body.disclosures ?? [],
    });
    return {
      status: 201,
      payload: { ok: true, envelope, zkClaim: ZK_API_ZK_CLAIM, proofBackend: ZK_API_PROOF_BACKEND },
    };
  } catch (error) {
    return {
      status: 400,
      payload: {
        ok: false,
        code: error.code ?? "ENVELOPE_INVALID",
        reason: error.message,
        zkClaim: ZK_API_ZK_CLAIM,
        proofBackend: ZK_API_PROOF_BACKEND,
      },
    };
  }
}

/** Verify one envelope against an expectation. The verdict is never upgraded. */
export function verifyRequest(body) {
  if (!body || typeof body.envelope !== "object" || body.envelope === null) {
    return {
      status: 400,
      payload: {
        ok: false,
        code: "ENVELOPE_INVALID",
        reason: "body.envelope is required",
        zkClaim: ZK_API_ZK_CLAIM,
        proofBackend: ZK_API_PROOF_BACKEND,
      },
    };
  }
  const result = verifyEnvelope(body.envelope, body.expectation ?? {});
  return {
    status: 200,
    payload: {
      bindingVerdict: result.bindingVerdict,
      verdict: result.verdict,
      code: result.code ?? null,
      l4Verdict: result.l4Verdict,
      zkClaim: result.zkClaim,
      proofBackend: result.proofBackend,
      checks: result.checks,
      envelopeDigest: result.envelopeDigest ?? null,
    },
  };
}

/* ------------------------------------------------------------------ server */

function bearerOf(header) {
  if (typeof header !== "string") return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

function routeScope(method, pathname) {
  if (method === "POST" && pathname === "/v1/seal") return "seal";
  if (method === "POST" && pathname === "/v1/verify") return "verify";
  if (method === "GET" && /^\/v1\/records\/[^/]+$/.test(pathname)) return "read";
  if (method === "GET" && /^\/v1\/verifications\/[^/]+$/.test(pathname)) return "read";
  if (method === "POST" && /^\/v1\/subjects\/[^/]+\/delete$/.test(pathname)) return "delete";
  if (method === "POST" && /^\/v1\/admin\/keys\/[^/]+\/rotate$/.test(pathname)) return "admin";
  return null;
}

export function createZkApiServer(options = {}) {
  const tls = loadTlsConfig(options.tls);
  const service = createZkApiService(options);
  const persistence = options.storePath && options.storePath !== ":memory:" ? "sqlite" : "in-memory";
  let bootstrapApiKey = null;
  try {
    if (typeof options.bootstrapKey === "string" && options.bootstrapKey.length > 0) {
      service.ensureKey(options.bootstrapKey, { label: "bootstrap", scopes: [...ZK_API_SCOPES] });
    } else if (options.bootstrapKey === true && !service.hasAnyActiveKey()) {
      const issued = service.issueKey({ label: "bootstrap", scopes: [...ZK_API_SCOPES] });
      bootstrapApiKey = issued.apiKey;
    }
    if (!service.hasAnyActiveKey()) {
      throw apiError("API_KEY_REQUIRED", "no active API key exists; issue one first (--create-key) or pass bootstrapKey");
    }
  } catch (error) {
    service.close();
    throw error;
  }

  const deny = (res, status, code, reason, extraHeaders = {}) =>
    json(
      res,
      status,
      {
        ok: false,
        code,
        reason,
        zkClaim: ZK_API_ZK_CLAIM,
        proofBackend: ZK_API_PROOF_BACKEND,
        l4Claimable: false,
      },
      extraHeaders,
    );

  const handler = async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = url.pathname;
    const method = req.method ?? "GET";

    if (method === "GET" && pathname === "/v1/health") {
      return json(
        res,
        200,
        healthOf({
          persistence,
          rateLimit: options.defaultRateLimit ?? DEFAULT_RATE_LIMIT,
          transport: tls ? "tls" : "http",
          tls: tls?.summary ?? null,
        }),
      );
    }

    const scope = routeScope(method, pathname);
    if (!scope) {
      return json(res, 404, {
        ok: false,
        code: "NOT_FOUND",
        operations: [...OPERATIONS],
        zkClaim: ZK_API_ZK_CLAIM,
        proofBackend: ZK_API_PROOF_BACKEND,
        l4Claimable: false,
      });
    }

    const ip = req.socket?.remoteAddress ?? "unknown";
    const throttle = service.authThrottle(ip);
    if (throttle.throttled) {
      return deny(res, 429, "RATE_LIMITED", "too many authentication failures", {
        "retry-after": String(throttle.retryAfterSeconds),
      });
    }

    const auth = service.authenticate(bearerOf(req.headers.authorization));
    if (!auth.ok) {
      service.recordAuthFailure(ip);
      return deny(res, 401, "UNAUTHORIZED", auth.reason);
    }

    const rate = service.consumeRateLimit(auth.key);
    if (rate.allowed !== true) {
      return json(
        res,
        429,
        {
          ok: false,
          code: "RATE_LIMITED",
          reason: "rate limit exceeded for this API key",
          limit: rate.limit,
          windowSeconds: rate.windowSeconds,
          retryAfterSeconds: rate.retryAfterSeconds,
          remaining: 0,
          zkClaim: ZK_API_ZK_CLAIM,
          proofBackend: ZK_API_PROOF_BACKEND,
          l4Claimable: false,
        },
        { "retry-after": String(rate.retryAfterSeconds) },
      );
    }

    const requestId = typeof req.headers["x-request-id"] === "string" ? req.headers["x-request-id"].slice(0, 128) : randomUUID();

    if (!auth.key.scopes.includes(scope)) {
      if (scope === "admin") {
        const forbiddenRotate = /^\/v1\/admin\/keys\/([^/]+)\/rotate$/.exec(pathname);
        try {
          service.recordAuditEvent({
            tenantId: auth.key.tenantId,
            actorKeyId: auth.key.keyId,
            action: "key.rotate",
            targetKeyId: forbiddenRotate ? decodeURIComponent(forbiddenRotate[1]) : null,
            outcome: "denied",
            code: "FORBIDDEN",
            requestId,
            detail: {},
          });
        } catch {
          // Audit failure must not turn a refusal into a different answer.
        }
      }
      return deny(res, 403, "FORBIDDEN", `API key lacks required scope: ${scope}`);
    }
    const finish = (routed) =>
      json(
        res,
        routed.status,
        {
          ...routed.payload,
          zkClaim: ZK_API_ZK_CLAIM,
          proofBackend: ZK_API_PROOF_BACKEND,
          l4Claimable: false,
        },
        { "x-request-id": requestId, "ratelimit-remaining": String(rate.remaining) },
      );

    try {
      if (method === "POST" && pathname === "/v1/seal") {
        const body = await readBody(req);
        return finish(service.seal(body, auth.key, requestId));
      }
      if (method === "POST" && pathname === "/v1/verify") {
        const body = await readBody(req);
        return finish(service.verify(body, auth.key, requestId));
      }
      const recordMatch = /^\/v1\/records\/([^/]+)$/.exec(pathname);
      if (method === "GET" && recordMatch) {
        const record = service.getRecord(decodeURIComponent(recordMatch[1]), auth.key);
        if (!record) return deny(res, 404, "NOT_FOUND", "record not found, expired, or deleted");
        return finish({ status: 200, payload: { ok: true, record } });
      }
      const verificationMatch = /^\/v1\/verifications\/([^/]+)$/.exec(pathname);
      if (method === "GET" && verificationMatch) {
        const verification = service.getVerification(decodeURIComponent(verificationMatch[1]), auth.key);
        if (!verification) return deny(res, 404, "NOT_FOUND", "verification not found or expired");
        return finish({ status: 200, payload: { ok: true, verification } });
      }
      const deleteMatch = /^\/v1\/subjects\/([^/]+)\/delete$/.exec(pathname);
      if (method === "POST" && deleteMatch) {
        const body = await readBody(req);
        const deletedCount = service.deleteSubject(decodeURIComponent(deleteMatch[1]), body.reason ?? "subject_request", auth.key);
        return finish({ status: 200, payload: { ok: true, subjectId: decodeURIComponent(deleteMatch[1]), deletedCount } });
      }
      const rotateMatch = /^\/v1\/admin\/keys\/([^/]+)\/rotate$/.exec(pathname);
      if (method === "POST" && rotateMatch) {
        const body = await readBody(req);
        const rotated = service.rotateKey(decodeURIComponent(rotateMatch[1]), {
          reason: body.reason ?? "admin_http",
          graceSeconds: body.graceSeconds ?? 0,
          tenantId: auth.key.tenantId,
          actorKeyId: auth.key.keyId,
          requestId,
        });
        return finish({ status: 200, payload: { ok: true, ...rotated } });
      }
      return deny(res, 404, "NOT_FOUND", "route not found");
    } catch (error) {
      if (error.code === "REQUEST_TOO_LARGE") return deny(res, 413, "REQUEST_TOO_LARGE", error.message);
      if (error.code === "ENVELOPE_INVALID" || error.code === "SUBJECT_INVALID") {
        return deny(res, 400, error.code, error.message);
      }
      if (error.code === "KEY_NOT_FOUND") return deny(res, 404, "NOT_FOUND", "api key not found");
      if (error.code === "KEY_REVOKED" || error.code === "KEY_EXPIRED") {
        return deny(res, 409, error.code, error.message);
      }
      if (error.code === "ROTATION_INVALID") return deny(res, 400, error.code, error.message);
      return deny(res, 500, "INTERNAL_ERROR", "internal error");
    }
  };

  const server = tls ? createHttpsServer(tls.options, handler) : createHttpServer(handler);
  server.zkService = service;
  server.bootstrapApiKey = bootstrapApiKey;
  server.zkTransport = tls ? "tls" : "http";
  server.zkTls = tls?.summary ?? null;
  return server;
}

export async function startZkApi({ port = 0, host = "127.0.0.1", ...options } = {}) {
  const server = createZkApiServer(options);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  const transport = server.zkTransport === "tls" ? "https" : "http";
  return {
    server,
    origin: `${transport}://${host}:${address.port}`,
    transport: server.zkTransport,
    tls: server.zkTls,
    service: server.zkService,
    bootstrapApiKey: server.bootstrapApiKey,
    storePath: options.storePath ?? ":memory:",
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          try {
            server.zkService.close();
          } catch {
            // already closed
          }
          resolve();
        });
      }),
  };
}
