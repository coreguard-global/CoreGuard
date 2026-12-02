/**
 * reconciliation.mjs — CG-X402-RECON/0, a neutral settlement-reconciliation contract.
 *
 * What this is: a deterministic, offline, caller-supplied state contract for the
 * gap between "a payment was attempted" and "the outcome is known". It names
 * outcomes, binds them to idempotency/intent keys, and makes reconciliation a
 * checkable record instead of prose.
 *
 * What this is NOT, and never becomes from inside this file:
 *   - it is NOT a signer, facilitator, chain client, payment processor, or ledger;
 *   - it is NOT settlement finality, safety, fraud prevention, or endorsement;
 *   - it makes NO cross-process/cross-worker durability claim unless the caller
 *     injects an atomic durable store and records that fact honestly;
 *   - it makes NO claim to solve the full x402 settlement/reconciliation problem.
 *
 * VERIFIED ≠ SAFE. A reconciled/verified record is evidence of a named state
 * transition, not proof that value moved safely or that no other harm exists.
 */
import { createHash } from "node:crypto";
import { canonicalize } from "../canonical/index.js";

export const RECON_SPEC = "CG-X402-RECON/0";
export const RECON_BOUNDARY =
  "VERIFIED != SAFE — draft reconciliation contract only; no signing, no network, no settlement, no finality claim; caller-supplied evidence only";

export const RECON_OUTCOMES = Object.freeze(["settled", "not_settled", "unknown"]);
export const RECON_STATES = Object.freeze([
  "RESERVED", "SIGNED", "SUBMITTED", "SETTLED", "NOT_SETTLED", "UNKNOWN",
]);
export const RECON_CODES = Object.freeze([
  "RESERVED",
  "PENDING",
  "REPLAY_SETTLED",
  "REPLAY_NOT_SETTLED",
  "UNKNOWN_RECONCILE_REQUIRED",
  "INTENT_MISMATCH",
  "RESERVATION_LAPSED",
  "EXPIRED",
  "INVALID_INPUT",
  "UNAUTHENTICATED",
  "NOT_RESERVED",
  "RECORD_CONFLICT",
  "OUTCOME_RECORDED",
  "RECONCILED",
]);

export const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

function digestOf(value) {
  return "sha256:" + createHash("sha256").update(canonicalize(value), "utf8").digest("hex");
}

export function reconciliationKeyOf(input = {}) {
  const key = {
    spec: RECON_SPEC,
    network: input.network ?? null,
    asset: input.asset ?? null,
    payer: input.payer ?? null,
    scheme: input.scheme ?? null,
    purchaseId: input.purchaseId ?? null,
    authorizationNonce: input.authorizationNonce ?? null,
    intentDigest: input.intentDigest ?? null,
  };
  for (const [k, v] of Object.entries(key)) {
    if (k === "spec") continue;
    if (typeof v !== "string" || v.length === 0) {
      throw new TypeError(`reconciliationKeyOf: ${k} must be a non-empty string`);
    }
  }
  if (!DIGEST_RE.test(key.intentDigest)) throw new TypeError("reconciliationKeyOf: intentDigest must be sha256:<64hex>");
  const scope = { ...key }; delete scope.intentDigest;
  return Object.freeze({ ...key, scopeDigest: digestOf(scope), digest: digestOf(scope) });
}

export function createMemoryReconStore() {
  const rows = new Map();
  return Object.freeze({
    insertIfAbsent(key, makeRow) {
      if (rows.has(key)) return { inserted: false, row: rows.get(key) };
      const row = makeRow();
      rows.set(key, row);
      return { inserted: true, row };
    },
    get(key) { return rows.has(key) ? rows.get(key) : null; },
    size() { return rows.size; },
  });
}

function isObj(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
function isPosInt(v) { return Number.isInteger(v) && v > 0; }
function cleanStr(v) { return typeof v === "string" && v.length > 0 ? v : null; }

function view(row, code, extra = {}) {
  return Object.freeze({
    spec: RECON_SPEC,
    boundary: RECON_BOUNDARY,
    code,
    state: row?.state ?? null,
    outcome: row?.outcome ?? null,
    keyDigest: row?.keyDigest ?? null,
    intentDigest: row?.intentDigest ?? null,
    purchaseId: row?.purchaseId ?? null,
    replay: ["REPLAY_SETTLED", "REPLAY_NOT_SETTLED", "PENDING", "UNKNOWN_RECONCILE_REQUIRED"].includes(code),
    reconcileRequired: code === "UNKNOWN_RECONCILE_REQUIRED" || code === "PENDING",
    resignPermitted: false,
    observedRefs: row?.observedRefs ?? null,
    record: row?.record ?? null,
    detail: null,
    ...extra,
  });
}

function fail(code, detail, extra = {}) {
  return Object.freeze({
    spec: RECON_SPEC, boundary: RECON_BOUNDARY, code, state: null, outcome: null,
    keyDigest: null, intentDigest: null, purchaseId: null, replay: false,
    reconcileRequired: code !== "INVALID_INPUT" && code !== "UNAUTHENTICATED",
    resignPermitted: false, observedRefs: null, record: null, detail, ...extra,
  });
}

export function createReconciliationGate({
  store = createMemoryReconStore(),
  authenticate,
  clock = () => Math.floor(Date.now() / 1000),
  reservationTtlSeconds = 90,
  artifactRetentionSeconds = 150,
} = {}) {
  if (typeof authenticate !== "function") throw new TypeError("createReconciliationGate: authenticate(ctx) is required");
  if (!store || typeof store.insertIfAbsent !== "function" || typeof store.get !== "function") {
    throw new TypeError("createReconciliationGate: store must provide insertIfAbsent/get");
  }
  if (!isPosInt(reservationTtlSeconds) || !isPosInt(artifactRetentionSeconds) || artifactRetentionSeconds < reservationTtlSeconds) {
    throw new TypeError("createReconciliationGate: invalid ttl/retention");
  }

  function authOwner(ctx) {
    const a = authenticate(ctx);
    return a && typeof a.owner === "string" && a.owner.length > 0 ? a.owner : null;
  }

  function normalizeInput({ ctx, key } = {}) {
    const owner = authOwner(ctx);
    if (!owner) return { err: fail("UNAUTHENTICATED", "authenticated owner required; caller-asserted owner is never trusted") };
    let k;
    try { k = reconciliationKeyOf(key); } catch (e) { return { err: fail("INVALID_INPUT", e.message) }; }
    const now = Number(clock());
    if (!Number.isFinite(now)) return { err: fail("INVALID_INPUT", "clock must return finite epoch seconds") };
    return { owner, k, now };
  }

  function reserve({ ctx, key } = {}) {
    const n = normalizeInput({ ctx, key }); if (n.err) return n.err;
    const { owner, k, now } = n;
    const rowKey = `${owner}\u0000${k.digest}`;
    const claim = store.insertIfAbsent(rowKey, () => ({
      owner, keyDigest: k.digest, scopeDigest: k.scopeDigest, intentDigest: k.intentDigest, purchaseId: k.purchaseId,
      key: k, state: "RESERVED", outcome: null, record: null, observedRefs: null,
      reservedAt: now, expiresAt: now + reservationTtlSeconds, retainedUntil: now + artifactRetentionSeconds,
    }));
    if (claim.inserted) return view(claim.row, "RESERVED", { resignPermitted: true, detail: "first reservation; caller may proceed to sign/submit per its own policy" });
    const row = claim.row;
    if (row.owner !== owner) return fail("RECORD_CONFLICT", "opaque conflict; owner mismatch is never disclosed");
    if (row.intentDigest !== k.intentDigest) return view(row, "INTENT_MISMATCH", { reconcileRequired: true, resignPermitted: false, storedIntentDigest: row.intentDigest, incomingIntentDigest: k.intentDigest, detail: "same key scope but different intent digest; reconcile required, do not re-sign" });
    if (now >= row.retainedUntil) return view(row, "EXPIRED", { reconcileRequired: true, resignPermitted: false, detail: "retention ended; choose a new purchase id / reconcile externally" });
    if (row.state === "SETTLED") return view(row, "REPLAY_SETTLED", { resignPermitted: false, detail: "settled outcome already recorded; return recorded result, do not re-sign" });
    if (row.state === "NOT_SETTLED") return view(row, "REPLAY_NOT_SETTLED", { resignPermitted: false, detail: "not_settled outcome already recorded; reconcile before any new attempt" });
    if (row.state === "UNKNOWN") return view(row, "UNKNOWN_RECONCILE_REQUIRED", { resignPermitted: false, detail: "outcome unknown; reconcile using observed refs before any new signing/settlement step" });
    if (row.state === "RESERVED" && now >= row.expiresAt) return view(row, "RESERVATION_LAPSED", { replay: false, reconcileRequired: true, resignPermitted: false, detail: "reservation window closed without a terminal outcome; reconcile before new purchase id" });
    return view(row, "PENDING", { detail: "in-flight; reconcile/wait, do not re-sign" });
  }

  function markSubmitted({ ctx, key, submissionRef = null } = {}) {
    const n = normalizeInput({ ctx, key }); if (n.err) return n.err;
    const { owner, k } = n;
    const row = store.get(`${owner}\u0000${k.digest}`);
    if (!row || row.owner !== owner) return fail("NOT_RESERVED", "no reservation for authenticated owner+key");
    if (row.intentDigest !== k.intentDigest) return fail("RECORD_CONFLICT", "intent digest mismatch");
    if (row.state !== "RESERVED") return view(row, row.state === "UNKNOWN" ? "UNKNOWN_RECONCILE_REQUIRED" : "RECORD_CONFLICT", { detail: "submission only valid from RESERVED" });
    row.state = "SUBMITTED";
    row.observedRefs = Object.freeze({ ...(row.observedRefs || {}), submissionRef: cleanStr(submissionRef) });
    return view(row, "OUTCOME_RECORDED", { reconcileRequired: false, resignPermitted: false, detail: "submitted; outcome still unknown until recorded/reconciled" });
  }

  function recordOutcome({ ctx, key, outcome, observedRefs = null, record = null } = {}) {
    const n = normalizeInput({ ctx, key }); if (n.err) return n.err;
    const { owner, k, now } = n;
    const row = store.get(`${owner}\u0000${k.digest}`);
    if (!row || row.owner !== owner) return fail("NOT_RESERVED", "no reservation for authenticated owner+key");
    if (row.intentDigest !== k.intentDigest) return fail("RECORD_CONFLICT", "intent digest mismatch");
    if (!RECON_OUTCOMES.includes(outcome)) return fail("INVALID_INPUT", "outcome must be settled|not_settled|unknown");
    if (row.state === "SETTLED" || row.state === "NOT_SETTLED") {
      if (row.outcome === outcome) return view(row, row.outcome === "settled" ? "REPLAY_SETTLED" : "REPLAY_NOT_SETTLED", { detail: "idempotent outcome replay" });
      return fail("RECORD_CONFLICT", "terminal outcome conflict; no silent overwrite", { keyDigest: row.keyDigest, state: row.state, outcome: row.outcome });
    }
    const refs = isObj(observedRefs) ? Object.freeze({ ...observedRefs }) : null;
    const rec = isObj(record) ? Object.freeze({ ...record }) : null;
    row.outcome = outcome;
    row.observedRefs = refs;
    row.record = rec;
    row.state = outcome === "settled" ? "SETTLED" : outcome === "not_settled" ? "NOT_SETTLED" : "UNKNOWN";
    row.recordedAt = now;
    row.recordDigest = digestOf({ keyDigest: row.keyDigest, outcome, observedRefs: refs, record: rec });
    const code = outcome === "settled" ? "REPLAY_SETTLED" : outcome === "not_settled" ? "REPLAY_NOT_SETTLED" : "UNKNOWN_RECONCILE_REQUIRED";
    return view(row, code, {
      resignPermitted: false,
      reconcileRequired: outcome !== "settled",
      detail: outcome === "unknown" ? "unknown outcome; reconcile before any new signing/settlement step" : "outcome recorded; duplicates replay recorded result",
    });
  }

  return Object.freeze({ spec: RECON_SPEC, boundary: RECON_BOUNDARY, reserve, markSubmitted, recordOutcome, store });
}
