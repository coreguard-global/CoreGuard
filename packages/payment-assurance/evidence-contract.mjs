/**
 * Rail Evidence Contract (reference) — normalizes/validates evidence shapes across rails.
 * Fail-closed: unknown/missing/invalid required fields => invalid.
 */
import { createHash } from "node:crypto";
function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}
function digestObject(obj) { return "sha256:" + createHash("sha256").update(Buffer.from(canonicalJson(obj), "utf8")).digest("hex"); }

export const EVIDENCE_CONTRACT_VERSION = "CG-PAY-EVIDENCE-CONTRACT/1";

export const RAILS = Object.freeze(["base", "stripe", "generic"]);
export const MONEY_EVIDENCE_KINDS = Object.freeze(["onchain_tx", "stripe_object", "attestation", "synthetic"]);
export const OUTCOME_CLASSES = Object.freeze(["LANDED", "NOT_LANDED", "UNKNOWN", "CONFLICT", "PENDING"]);

function isStr(v) { return typeof v === "string" && v.length > 0; }
function isInt(n) { return Number.isInteger(n) && Number.isFinite(n); }
function bad(code, field, detail) { return { code, field, detail }; }

export function validateIntentBinding(intent) {
  const errors = [];
  if (!intent || typeof intent !== "object") return { ok: false, errors: [bad("INTENT_MISSING", "intent", "intent object required")] };
  if (!isStr(intent.intentId)) errors.push(bad("INTENT_ID_MISSING", "intent.intentId", "required"));
  if (!isStr(intent.amount)) errors.push(bad("AMOUNT_MISSING", "intent.amount", "required decimal/string amount"));
  if (!isStr(intent.asset)) errors.push(bad("ASSET_MISSING", "intent.asset", "required"));
  if (!isStr(intent.payee)) errors.push(bad("PAYEE_MISSING", "intent.payee", "required"));
  if (intent.payer !== undefined && !isStr(intent.payer)) errors.push(bad("PAYER_INVALID", "intent.payer", "must be string when present"));
  if (intent.rail !== undefined && !RAILS.includes(intent.rail)) errors.push(bad("RAIL_UNKNOWN", "intent.rail", `must be one of ${RAILS.join(",")}`));
  return { ok: errors.length === 0, errors, normalized: errors.length ? null : {
    intentId: intent.intentId, amount: intent.amount, asset: intent.asset, payee: intent.payee,
    payer: intent.payer || null, rail: intent.rail || "generic", purpose: isStr(intent.purpose) ? intent.purpose : null,
  } };
}

export function validateAuthorization(auth) {
  const errors = [];
  if (!auth || typeof auth !== "object") return { ok: false, errors: [bad("AUTH_MISSING", "authorization", "authorization object required")] };
  if (!isStr(auth.authorizationId)) errors.push(bad("AUTH_ID_MISSING", "authorization.authorizationId", "required"));
  if (!isStr(auth.intentId)) errors.push(bad("AUTH_INTENT_MISSING", "authorization.intentId", "required"));
  if (!isInt(auth.validUntil)) errors.push(bad("AUTH_VALID_UNTIL_INVALID", "authorization.validUntil", "unix seconds int required"));
  if (auth.validFrom !== undefined && !isInt(auth.validFrom)) errors.push(bad("AUTH_VALID_FROM_INVALID", "authorization.validFrom", "unix seconds int when present"));
  if (!isStr(auth.amount)) errors.push(bad("AUTH_AMOUNT_MISSING", "authorization.amount", "required"));
  if (!isStr(auth.payee)) errors.push(bad("AUTH_PAYEE_MISSING", "authorization.payee", "required"));
  if (!isStr(auth.asset)) errors.push(bad("AUTH_ASSET_MISSING", "authorization.asset", "required"));
  return { ok: errors.length === 0, errors, normalized: errors.length ? null : {
    authorizationId: auth.authorizationId, intentId: auth.intentId, validFrom: auth.validFrom ?? null,
    validUntil: auth.validUntil, amount: auth.amount, payee: auth.payee, asset: auth.asset,
    issuer: isStr(auth.issuer) ? auth.issuer : null,
  } };
}

export function validateMoneyEvidence(ev) {
  const errors = [];
  if (!ev || typeof ev !== "object") return { ok: false, errors: [bad("EVIDENCE_MISSING", "evidence", "money-side evidence object required")] };
  if (!isStr(ev.evidenceId)) errors.push(bad("EVIDENCE_ID_MISSING", "evidence.evidenceId", "required"));
  if (!isStr(ev.kind) || !MONEY_EVIDENCE_KINDS.includes(ev.kind)) errors.push(bad("EVIDENCE_KIND_INVALID", "evidence.kind", `must be one of ${MONEY_EVIDENCE_KINDS.join(",")}`));
  if (!isStr(ev.rail) || !RAILS.includes(ev.rail)) errors.push(bad("EVIDENCE_RAIL_INVALID", "evidence.rail", `must be one of ${RAILS.join(",")}`));
  if (!isStr(ev.outcome) || !OUTCOME_CLASSES.includes(ev.outcome)) errors.push(bad("EVIDENCE_OUTCOME_INVALID", "evidence.outcome", `must be one of ${OUTCOME_CLASSES.join(",")}`));
  if (!isInt(ev.observedAt)) errors.push(bad("EVIDENCE_OBSERVED_AT_INVALID", "evidence.observedAt", "unix seconds int required"));
  if (!isStr(ev.source)) errors.push(bad("EVIDENCE_SOURCE_MISSING", "evidence.source", "required"));
  if (!isStr(ev.intentId)) errors.push(bad("EVIDENCE_INTENT_MISSING", "evidence.intentId", "required"));
  // rail-specific minimums
  if (ev.rail === "base") {
    if (!isStr(ev.txHash)) errors.push(bad("BASE_TXHASH_MISSING", "evidence.txHash", "required for base rail"));
    if (ev.blockNumber !== undefined && !isInt(ev.blockNumber)) errors.push(bad("BASE_BLOCK_INVALID", "evidence.blockNumber", "int when present"));
    if (ev.confirmations !== undefined && !isInt(ev.confirmations)) errors.push(bad("BASE_CONFIRMATIONS_INVALID", "evidence.confirmations", "int when present"));
  }
  if (ev.rail === "stripe") {
    if (!isStr(ev.objectId)) errors.push(bad("STRIPE_OBJECT_ID_MISSING", "evidence.objectId", "required for stripe rail"));
    if (ev.eventType !== undefined && !isStr(ev.eventType)) errors.push(bad("STRIPE_EVENT_TYPE_INVALID", "evidence.eventType", "string when present"));
  }
  const normalized = errors.length ? null : {
    evidenceId: ev.evidenceId, kind: ev.kind, rail: ev.rail, outcome: ev.outcome,
    observedAt: ev.observedAt, source: ev.source, intentId: ev.intentId,
    amount: isStr(ev.amount) ? ev.amount : null, asset: isStr(ev.asset) ? ev.asset : null, payee: isStr(ev.payee) ? ev.payee : null,
    txHash: ev.txHash || null, blockNumber: ev.blockNumber ?? null, confirmations: ev.confirmations ?? null,
    objectId: ev.objectId || null, eventType: ev.eventType || null,
    proof: ev.proof && typeof ev.proof === "object" ? ev.proof : null,
    meta: ev.meta && typeof ev.meta === "object" ? ev.meta : null,
  };
  return { ok: errors.length === 0, errors, normalized, digest: normalized ? digestObject(normalized) : null };
}

export function checkIntentAuthorizationBinding(intent, auth) {
  const errors = [];
  const iv = validateIntentBinding(intent);
  const av = validateAuthorization(auth);
  if (!iv.ok) errors.push(...iv.errors.map(e => ({ ...e, scope: "intent" })));
  if (!av.ok) errors.push(...av.errors.map(e => ({ ...e, scope: "authorization" })));
  if (iv.ok && av.ok) {
    if (iv.normalized.intentId !== av.normalized.intentId) errors.push(bad("BINDING_INTENT_MISMATCH", "authorization.intentId", "intentId mismatch"));
    if (iv.normalized.amount !== av.normalized.amount) errors.push(bad("BINDING_AMOUNT_MISMATCH", "authorization.amount", "amount mismatch"));
    if (iv.normalized.payee !== av.normalized.payee) errors.push(bad("BINDING_PAYEE_MISMATCH", "authorization.payee", "payee mismatch"));
    if (iv.normalized.asset !== av.normalized.asset) errors.push(bad("BINDING_ASSET_MISMATCH", "authorization.asset", "asset mismatch"));
  }
  return { ok: errors.length === 0, errors, intent: iv.normalized, authorization: av.normalized };
}

export function checkEvidenceIntentBinding(ev, intent) {
  const errors = [];
  const iv = validateIntentBinding(intent);
  if (!iv.ok) return { ok: false, errors: iv.errors.map(e => ({ ...e, scope: "intent" })) };
  if (ev.intentId !== iv.normalized.intentId) errors.push(bad("EVIDENCE_INTENT_MISMATCH", "evidence.intentId", "evidence intentId does not match request intentId"));
  if (ev.amount != null && ev.amount !== iv.normalized.amount) errors.push(bad("EVIDENCE_AMOUNT_MISMATCH", "evidence.amount", "amount does not match request"));
  if (ev.asset != null && ev.asset !== iv.normalized.asset) errors.push(bad("EVIDENCE_ASSET_MISMATCH", "evidence.asset", "asset does not match request"));
  if (ev.payee != null && ev.payee !== iv.normalized.payee) errors.push(bad("EVIDENCE_PAYEE_MISMATCH", "evidence.payee", "payee does not match request"));
  return { ok: errors.length === 0, errors };
}
