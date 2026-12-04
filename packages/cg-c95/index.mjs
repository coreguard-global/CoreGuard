/**
 * CG-C95/1 — neutral CoreGuard reference gate for OWASP C9.5-style semantics.
 *
 * TEST-ONLY. In-memory, synchronous, single-process, single-store lifecycle.
 * NOT production, NOT durable, NOT multi-process, NOT settlement/finality,
 * NOT CG-ZK, NOT PASS=SAFE, NOT external-effect authorization, NOT dispatch.
 *
 * The gate returns a logical state decision only. It does not dispatch,
 * consume permission or observe effects. `claimBindingId` is a deterministic
 * data-consistency identifier, not identity, a credential or authorization.
 */
import { createHash } from "node:crypto";
import { canonicalize } from "../canonical/index.js";
import {
  C95_EVIDENCE_FIELDS,
  claimBindingIdOf,
  claimIdOf,
  createMemoryC95Store,
} from "./store.mjs";

export { C95_EVIDENCE_FIELDS, claimBindingIdOf, claimIdOf, createMemoryC95Store } from "./store.mjs";

export const C95_SPEC = "CG-C95/1";
export const C95_BOUNDARY =
  "VERIFIED != SAFE; PASS != SAFE; UNKNOWN != VERIFIED; UNKNOWN != NOT_EXECUTED; no PASS=SAFE; no C9.5-closed claim; no production; no settlement/finality; no CG-ZK; proofBackend=NOT_BUILT; zkClaim=NONE; proofVerdict=NOT_PROVEN; L4=RESEARCH / NOT CLAIMABLE; TEST_ONLY; no external effect; no dispatch; claimBindingId != identity/authorization; principalAuthentication=NOT_PROVEN; retention=test-store-lifecycle-only";
export const C95_OUTCOMES = Object.freeze(["executed", "not_executed", "unknown"]);
export const C95_CODES = Object.freeze([
  "EXECUTION_RESERVED", "REPLAY_EXECUTED", "REPLAY_NOT_EXECUTED", "PENDING",
  "UNKNOWN_RECONCILE_REQUIRED", "UNKNOWN_RECORDED", "UNKNOWN_OBSERVATION_DIVERGENT",
  "INTENT_MISMATCH", "INVALID_INPUT", "UNAUTHENTICATED", "NOT_RESERVED", "RECORD_CONFLICT",
  "EXPIRED", "RESERVATION_LAPSED", "NEW_PRINCIPAL_REQUEST_REQUIRED", "APPROVAL_INVALID",
  "OUTCOME_RECORDED", "OUTCOME_UNAUTHORIZED", "RECONCILE_UNAUTHORIZED",
  "CLAIM_BINDING_CONFLICT", "BINDING_MISMATCH", "CLAIM_INSERT_UNCONFIRMED",
  "EVIDENCE_COMMIT_UNCONFIRMED", "RECORD_AMBIGUOUS", "RECORD_CORRUPT",
  "CLOCK_INVALID", "CLOCK_REGRESSION", "PERMISSION_NONE",
  "STORE_CAPABILITY_UNSUPPORTED", "STORE_ASYNC_FORBIDDEN", "STORE_CALLBACK_FORBIDDEN",
  "STORE_ERROR", "CONFIG_REQUIRED", "CONFIG_INVALID", "ALREADY_COMMITTED",
]);
export const REQUEST_PROVENANCE = Object.freeze(["NEW_PRINCIPAL_REQUEST", "RESUBMISSION", "RETRY", "AGENT_INFERRED", "UNKNOWN"]);

const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const sha256 = (s) => "sha256:" + createHash("sha256").update(s, "utf8").digest("hex");
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v) => typeof v === "string" && v.length > 0;
const isThenable = (v) => v !== null && (typeof v === "object" || typeof v === "function") && typeof v.then === "function";
const isTerminal = (state) => state === "EXECUTED" || state === "NOT_EXECUTED";

export function intentDigestOf(intent) { return sha256(canonicalize(intent)); }

export function operationKeyOf(k = {}) {
  const key = {
    spec: C95_SPEC,
    principal: k.principal,
    principalRequestId: k.principalRequestId,
    tool: k.tool,
    target: k.target,
    action: k.action ?? k.tool,
    intentDigest: k.intentDigest,
    policyHash: k.policyHash,
    receiptCommitment: k.receiptCommitment,
    chainId: k.chainId,
    networkDomain: k.networkDomain,
    protocolVersion: k.protocolVersion,
    circuitVersion: k.circuitVersion,
    asset: k.asset ?? null,
    amount: k.amount ?? null,
    recipient: k.recipient ?? null,
    scheme: k.scheme ?? null,
  };
  for (const f of ["principal","principalRequestId","tool","target","action","intentDigest","policyHash","receiptCommitment","chainId","networkDomain","protocolVersion","circuitVersion"]) {
    if (!str(String(key[f] ?? ""))) throw new TypeError(`operationKeyOf: ${f} required`);
  }
  if (!DIGEST_RE.test(key.intentDigest)) throw new TypeError("operationKeyOf: intentDigest sha256 required");
  if (!DIGEST_RE.test(key.policyHash)) throw new TypeError("operationKeyOf: policyHash sha256 required");
  if (!DIGEST_RE.test(key.receiptCommitment)) throw new TypeError("operationKeyOf: receiptCommitment sha256 required");
  const digest = sha256(canonicalize(key));
  return Object.freeze({ ...key, operationDigest: digest, digest });
}

function evidenceDigestOf({ operationDigest, outcome, observedRefs, record }) {
  return sha256(canonicalize({
    operationDigest,
    outcome,
    observedRefs: observedRefs ?? null,
    record: record ?? null,
  }));
}

function replayCode(outcome) {
  if (outcome === "executed") return "REPLAY_EXECUTED";
  if (outcome === "not_executed") return "REPLAY_NOT_EXECUTED";
  return "UNKNOWN_RECONCILE_REQUIRED";
}

function operationRowProblem(row) {
  if (!isObj(row)) return "operation row required";
  if (!Number.isInteger(row.reservedAt) || row.reservedAt < 0) return "reservedAt invalid";
  if (!Number.isInteger(row.retainedUntil) || row.retainedUntil < row.reservedAt) return "retainedUntil invalid";
  if (!Number.isInteger(row.expiresAt) || row.expiresAt < row.reservedAt) return "expiresAt invalid";
  if (!Number.isInteger(row.version) || row.version < 1) return "version invalid";
  if (!str(row.operationDigest) || !str(row.principal) || !str(row.principalRequestId) || !str(row.intentDigest)) {
    return "operation binding fields invalid";
  }
  if (isTerminal(row.state) && (!str(row.claimId) || !str(row.claimBindingId))) {
    return "terminal claim binding required";
  }
  return null;
}

function normalize({ ctx, key } = {}) {
  const auth = ctx && isObj(ctx) ? ctx.authenticated : null;
  const principal = auth?.owner ?? auth?.principal;
  if (!str(principal)) {
    return { err: { code: "UNAUTHENTICATED", detail: "structural principal required (not proof of authentication)" } };
  }
  if (!isObj(key)) return { err: { code: "INVALID_INPUT", detail: "key required" } };
  try {
    const k = operationKeyOf({ ...key, principal });
    const requestProvenance = key.requestProvenance ?? "UNKNOWN";
    if (!REQUEST_PROVENANCE.includes(requestProvenance)) throw new TypeError("requestProvenance invalid");
    return { principal, k, requestProvenance, approval: key.approval ?? null };
  } catch (e) {
    return { err: { code: "INVALID_INPUT", detail: e.message } };
  }
}

function approvalValid(approval, k, principal, now) {
  if (!isObj(approval)) return false;
  // Caller-supplied approval shape only; no signature or issuer verification.
  if (approval.provenance !== "PRINCIPAL") return false;
  if (approval.principal !== principal) return false;
  if (approval.principalRequestId !== k.principalRequestId) return false;
  if (!str(approval.approvalId)) return false;
  if (approval.intentDigest !== k.intentDigest) return false;
  if (approval.policyHash !== k.policyHash) return false;
  if (approval.receiptCommitment !== k.receiptCommitment) return false;
  const expiresAt = Number(approval.expiresAt);
  if (!Number.isInteger(expiresAt)) return false;
  if (expiresAt <= now) return false;
  return true;
}

function validateAuthority(name, authority) {
  if (!isObj(authority)) throw new TypeError(`CONFIG_INVALID: ${name} object required`);
  if (!str(authority.id)) throw new TypeError(`CONFIG_INVALID: ${name}.id required`);
  if (typeof authority.authorize !== "function") throw new TypeError(`CONFIG_INVALID: ${name}.authorize required`);
}

const REQUIRED_STORE_METHODS = Object.freeze([
  "insertIfAbsent", "get", "compareAndSwap", "insertEvidenceIfAbsent",
  "getClaim", "markEvidenceCommitted", "appendConflict",
]);

function validateStore(store) {
  if (!isObj(store)) throw new TypeError("STORE_CAPABILITY_UNSUPPORTED: store object required");
  if (store.kind !== "memory") throw new TypeError("STORE_CAPABILITY_UNSUPPORTED: memory store required");
  if (store.durable !== false) throw new TypeError("STORE_CAPABILITY_UNSUPPORTED: durable store is not supported in test mode");
  if (store.singleProcess !== true) throw new TypeError("STORE_CAPABILITY_UNSUPPORTED: single-process store required");
  if (store.synchronous !== true) throw new TypeError("STORE_CAPABILITY_UNSUPPORTED: synchronous store required");
  if (store.effectMode === true) throw new TypeError("STORE_CAPABILITY_UNSUPPORTED: effect mode is not supported");
  if (store.multiProcess === true) throw new TypeError("STORE_CAPABILITY_UNSUPPORTED: multi-process store is not supported");
  if (store.global === true) throw new TypeError("STORE_CAPABILITY_UNSUPPORTED: global store is not supported");
  for (const m of REQUIRED_STORE_METHODS) {
    if (typeof store[m] !== "function") throw new TypeError(`STORE_CAPABILITY_UNSUPPORTED: ${m} required`);
  }
}

function view(permissionScope, row, code, extra = {}) {
  return Object.freeze({
    spec: C95_SPEC,
    boundary: C95_BOUNDARY,
    code,
    operationDigest: row?.operationDigest ?? null,
    intentDigest: row?.intentDigest ?? null,
    principal: row?.principal ?? null,
    principalRequestId: row?.principalRequestId ?? null,
    state: row?.state ?? null,
    outcome: row?.outcome ?? null,
    permissionScope,
    replay: false,
    reconcileRequired: false,
    resignPermitted: false,
    retentionExpired: false,
    clockStatus: "OK",
    observedRefs: row?.observedRefs ?? null,
    record: row?.record ?? null,
    recordDigest: row?.recordDigest ?? null,
    claimId: row?.claimId ?? null,
    claimBindingId: row?.claimBindingId ?? null,
    claimState: row?.claimState ?? null,
    ...extra,
  });
}

function fail(permissionScope, code, detail, extra = {}) {
  return Object.freeze({
    spec: C95_SPEC,
    boundary: C95_BOUNDARY,
    code,
    detail,
    permissionScope,
    replay: false,
    reconcileRequired: false,
    resignPermitted: false,
    retentionExpired: false,
    clockStatus: "OK",
    ...extra,
  });
}

export function createC95Gate(config = {}) {
  const {
    store, clock, reservationTtlSeconds, retentionSeconds,
    outcomeAuthority, reconciliationAuthority, permissionScope, mode,
  } = config;

  for (const [name, value] of [
    ["store", store], ["clock", clock],
    ["reservationTtlSeconds", reservationTtlSeconds], ["retentionSeconds", retentionSeconds],
    ["outcomeAuthority", outcomeAuthority], ["reconciliationAuthority", reconciliationAuthority],
    ["permissionScope", permissionScope], ["mode", mode],
  ]) {
    if (value === undefined || value === null) throw new TypeError(`CONFIG_REQUIRED: ${name}`);
  }
  if (mode !== "test") throw new TypeError("MODE_UNSUPPORTED: only test mode is supported");
  if (permissionScope !== "TEST_ONLY" && permissionScope !== "NONE") {
    throw new TypeError("CONFIG_INVALID: permissionScope must be TEST_ONLY or NONE");
  }
  if (!Number.isInteger(reservationTtlSeconds) || reservationTtlSeconds <= 0) {
    throw new TypeError("CONFIG_INVALID: reservationTtlSeconds positive integer required");
  }
  if (!Number.isInteger(retentionSeconds) || retentionSeconds < reservationTtlSeconds) {
    throw new TypeError("CONFIG_INVALID: retentionSeconds integer >= reservationTtlSeconds required");
  }
  if (typeof clock !== "function") throw new TypeError("CONFIG_INVALID: clock function required");
  validateAuthority("outcomeAuthority", outcomeAuthority);
  validateAuthority("reconciliationAuthority", reconciliationAuthority);
  validateStore(store);

  const V = (row, code, extra) => view(permissionScope, row, code, extra);
  const F = (code, detail, extra) => fail(permissionScope, code, detail, extra);

  let lastNow = null;
  let clockFrozen = false;
  const ambiguous = new Map();

  function readClock() {
    let raw;
    try {
      raw = clock();
    } catch {
      return { err: F("CLOCK_INVALID", "clock threw") };
    }
    if (isThenable(raw)) return { err: F("CLOCK_INVALID", "clock must be synchronous") };
    const now = Number(raw);
    if (!Number.isInteger(now) || now < 0) {
      return { err: F("CLOCK_INVALID", "clock must return a non-negative integer second") };
    }
    if (lastNow !== null && now < lastNow) {
      clockFrozen = true;
      return { now: lastNow, clockStatus: "FROZEN", frozen: true };
    }
    if (!clockFrozen) lastNow = now;
    return { now: clockFrozen ? lastNow : now, clockStatus: clockFrozen ? "FROZEN" : "OK", frozen: clockFrozen };
  }

  function writesAllowed(c) {
    if (permissionScope === "NONE") {
      return F("PERMISSION_NONE", "permissionScope NONE forbids writes", { clockStatus: c.clockStatus });
    }
    if (c.frozen) {
      return F("CLOCK_REGRESSION", "clock regression permanently froze writes for this gate instance", {
        clockStatus: c.clockStatus,
        retryBlocked: true,
      });
    }
    return null;
  }

  function storeCall(name, ...args) {
    if (typeof store[name] !== "function") {
      return { err: F("STORE_CAPABILITY_UNSUPPORTED", `${name} required`) };
    }
    let result;
    try {
      result = store[name](...args);
    } catch (e) {
      return { err: F("STORE_ERROR", `${name}: ${e.message}`) };
    }
    if (isThenable(result)) return { err: F("STORE_ASYNC_FORBIDDEN", `${name} returned a thenable`) };
    return { result };
  }

  function authorize(authority, request, failCode) {
    let decision;
    try {
      decision = authority.authorize(request);
    } catch {
      return { ok: false, code: failCode };
    }
    if (isThenable(decision)) return { ok: false, code: failCode };
    if (!isObj(decision) || decision.authorized !== true || decision.authorityId !== authority.id) {
      return { ok: false, code: failCode };
    }
    return { ok: true, authorityId: authority.id };
  }

  function markAmbiguous(operationDigest, code) {
    ambiguous.set(operationDigest, code);
  }

  function ambiguousFailure(operationDigest) {
    if (!ambiguous.has(operationDigest)) return null;
    return F(ambiguous.get(operationDigest), "previous ambiguous outcome; no retry", {
      ambiguous: true,
      retryBlocked: true,
    });
  }

  function maybeAppendConflict(row, attemptedOutcome, evidenceDigest, now, c) {
    if (c.frozen) return false;
    const r = storeCall("appendConflict", {
      operationDigest: row.operationDigest,
      existingOutcome: row.outcome,
      attemptedOutcome,
      evidenceDigest,
      recordedAt: now,
      reason: "outcome conflict; non-authoritative audit record",
    });
    if (r.err) return false;
    return isObj(r.result) && r.result.ok === true;
  }

  function safeCas(key, expectedVersion, nextRow, c) {
    const r = storeCall("compareAndSwap", key, expectedVersion, nextRow);
    if (r.err) return r;
    const res = r.result;
    if (!isObj(res) || typeof res.ok !== "boolean") {
      markAmbiguous(key, "RECORD_AMBIGUOUS");
      return { err: F("RECORD_AMBIGUOUS", "operation transition unconfirmed", { operationDigest: key, ambiguous: true, clockStatus: c.clockStatus }) };
    }
    if (res.ok === true) return { ok: true, row: res.row };
    if (res.code === "TERMINAL_IMMUTABLE") {
      return { err: F("RECORD_CONFLICT", "terminal state cannot be mutated", { operationDigest: key, clockStatus: c.clockStatus }) };
    }
    if (res.code === "ANCHOR_MUTATION_FORBIDDEN" || res.code === "INVALID_TRANSITION" || res.code === "STORE_INPUT_INVALID") {
      return { err: F("RECORD_CORRUPT", `transition rejected: ${res.code}`, { operationDigest: key, clockStatus: c.clockStatus }) };
    }
    if (res.code === "NOT_FOUND") {
      return { err: F("NOT_RESERVED", "operation disappeared during transition", { operationDigest: key, ambiguous: true, clockStatus: c.clockStatus }) };
    }
    markAmbiguous(key, "RECORD_AMBIGUOUS");
    return { err: F("RECORD_AMBIGUOUS", "operation transition unconfirmed; no retry", { operationDigest: key, ambiguous: true, clockStatus: c.clockStatus }) };
  }

  function requestOnce(args = {}) {
    const n = normalize(args);
    if (n.err) return F(n.err.code, n.err.detail);
    const c = readClock();
    if (c.err) return c.err;
    const now = c.now;
    const k = n.k;

    const amb = ambiguousFailure(k.digest);
    if (amb) return amb;

    const got = storeCall("get", k.digest);
    if (got.err) return got.err;
    const existing = got.result;
    if (existing !== null && existing !== undefined) {
      const bad = operationRowProblem(existing);
      if (bad) return F("RECORD_CORRUPT", bad, { operationDigest: k.digest, clockStatus: c.clockStatus });
      if (existing.operationDigest !== k.digest) return F("BINDING_MISMATCH", "operation digest mismatch", { clockStatus: c.clockStatus });
      if (existing.intentDigest !== k.intentDigest) return F("INTENT_MISMATCH", "same operation identity, different intent", { operationDigest: existing.operationDigest, clockStatus: c.clockStatus });
      if (existing.principal !== n.principal) return F("BINDING_MISMATCH", "principal mismatch", { operationDigest: existing.operationDigest, clockStatus: c.clockStatus });
      if (existing.principalRequestId !== k.principalRequestId) return F("BINDING_MISMATCH", "principalRequestId mismatch", { operationDigest: existing.operationDigest, clockStatus: c.clockStatus });

      const expired = now >= existing.retainedUntil;
      if (isTerminal(existing.state)) {
        return V(existing, replayCode(existing.outcome), {
          replay: true,
          reconcileRequired: existing.outcome !== "executed",
          retentionExpired: expired,
          clockStatus: c.clockStatus,
          claimState: existing.claimState ?? "COMMITTED",
        });
      }
      if (existing.state === "UNKNOWN") {
        return V(existing, "UNKNOWN_RECONCILE_REQUIRED", {
          replay: true,
          reconcileRequired: true,
          retentionExpired: expired,
          clockStatus: c.clockStatus,
        });
      }
      if (expired) return V(existing, "EXPIRED", { reconcileRequired: true, retentionExpired: true, clockStatus: c.clockStatus });
      if (now >= existing.expiresAt) return V(existing, "RESERVATION_LAPSED", { reconcileRequired: true, clockStatus: c.clockStatus });
      return V(existing, "PENDING", { reconcileRequired: true, clockStatus: c.clockStatus });
    }

    const w = writesAllowed(c);
    if (w) return w;
    if (!approvalValid(n.approval, k, n.principal, now)) {
      return F("APPROVAL_INVALID", "principal approval + intent + policy + receipt provenance + expiresAt required", { operationDigest: k.digest, clockStatus: c.clockStatus });
    }
    if (n.requestProvenance !== "NEW_PRINCIPAL_REQUEST") {
      return F("NEW_PRINCIPAL_REQUEST_REQUIRED", "new operation requires an explicit new principal request", { operationDigest: k.digest, clockStatus: c.clockStatus });
    }

    const row = {
      ...k,
      operationDigest: k.digest,
      requestProvenance: n.requestProvenance,
      state: "RESERVED",
      outcome: null,
      record: null,
      observedRefs: null,
      recordDigest: null,
      reservedAt: now,
      expiresAt: now + reservationTtlSeconds,
      retainedUntil: now + retentionSeconds,
      approvalId: n.approval.approvalId,
      approvalDigest: sha256(canonicalize({ ...n.approval, signature: undefined })),
      claimId: null,
      claimBindingId: null,
      claimState: null,
      version: 1,
    };

    const ins = storeCall("insertIfAbsent", k.digest, row);
    if (ins.err) return ins.err;
    const res = ins.result;
    if (!isObj(res) || typeof res.inserted !== "boolean") {
      return F("RECORD_AMBIGUOUS", "reservation insert unconfirmed", { operationDigest: k.digest, ambiguous: true, clockStatus: c.clockStatus });
    }
    if (!res.inserted) {
      const again = storeCall("get", k.digest);
      if (again.err) return again.err;
      const row2 = again.result;
      if (!isObj(row2)) {
        return F("RECORD_AMBIGUOUS", "reservation insert lost and row unreadable", { operationDigest: k.digest, ambiguous: true, clockStatus: c.clockStatus });
      }
      const bad2 = operationRowProblem(row2);
      if (bad2) return F("RECORD_CORRUPT", bad2, { operationDigest: k.digest, clockStatus: c.clockStatus });
      return V(row2, "PENDING", { reconcileRequired: true, clockStatus: c.clockStatus });
    }
    return V(res.row, "EXECUTION_RESERVED", { clockStatus: c.clockStatus });
  }

  function recordOutcome(args = {}) {
    const n = normalize(args);
    if (n.err) return F(n.err.code, n.err.detail);
    const c = readClock();
    if (c.err) return c.err;
    const now = c.now;
    const { k, principal } = n;
    const outcome = args.outcome;

    if (!C95_OUTCOMES.includes(outcome)) {
      return F("INVALID_INPUT", "outcome executed|not_executed|unknown required", { clockStatus: c.clockStatus });
    }
    if (!isObj(args.observedRefs)) {
      return F("INVALID_INPUT", "observedRefs object required", { clockStatus: c.clockStatus });
    }
    if (args.record !== undefined && !isObj(args.record)) {
      return F("INVALID_INPUT", "record must be an object when present", { clockStatus: c.clockStatus });
    }

    const amb = ambiguousFailure(k.digest);
    if (amb) return amb;

    const got = storeCall("get", k.digest);
    if (got.err) return got.err;
    const row = got.result;
    if (row === null || row === undefined) return F("NOT_RESERVED", "no reservation", { operationDigest: k.digest, clockStatus: c.clockStatus });
    const bad = operationRowProblem(row);
    if (bad) return F("RECORD_CORRUPT", bad, { operationDigest: k.digest, clockStatus: c.clockStatus });
    if (row.operationDigest !== k.digest) return F("BINDING_MISMATCH", "operation digest mismatch", { clockStatus: c.clockStatus });
    if (row.principal !== principal || row.intentDigest !== k.intentDigest) {
      return F("RECORD_CONFLICT", "principal/intent mismatch", { operationDigest: row.operationDigest, clockStatus: c.clockStatus });
    }

    const observedRefs = structuredClone(args.observedRefs);
    const record = args.record === undefined ? null : structuredClone(args.record);
    const evidenceDigest = evidenceDigestOf({ operationDigest: row.operationDigest, outcome, observedRefs, record });
    const expired = now >= row.retainedUntil;

    // Terminal records are immutable. Same outcome is a read/replay; a different
    // outcome is a non-authoritative conflict append, never a state write.
    if (isTerminal(row.state)) {
      if (row.outcome === outcome) {
        return V(row, replayCode(row.outcome), {
          replay: true,
          reconcileRequired: row.outcome !== "executed",
          retentionExpired: expired,
          clockStatus: c.clockStatus,
          claimState: row.claimState ?? "COMMITTED",
        });
      }
      const appended = maybeAppendConflict(row, outcome, evidenceDigest, now, c);
      return F("RECORD_CONFLICT", "terminal outcome cannot be silently overwritten", {
        operationDigest: row.operationDigest,
        outcome: row.outcome,
        recordDigest: row.recordDigest,
        retentionExpired: expired,
        conflictRecorded: appended,
        clockStatus: c.clockStatus,
      });
    }

    // UNKNOWN -> UNKNOWN with the same observation is an idempotent read.
    if (row.state === "UNKNOWN" && outcome === "unknown" && row.recordDigest === evidenceDigest) {
      return V(row, "UNKNOWN_RECORDED", { replay: true, reconcileRequired: true, retentionExpired: expired, clockStatus: c.clockStatus });
    }

    // Expiration is inclusive and blocks writes. The only exception is a
    // non-authoritative conflict append for a divergent UNKNOWN observation.
    if (expired) {
      if (row.state === "UNKNOWN" && outcome === "unknown") {
        const auth = authorize(reconciliationAuthority, { operationDigest: row.operationDigest, outcome, evidenceDigest }, "RECONCILE_UNAUTHORIZED");
        if (!auth.ok) {
          return F("RECONCILE_UNAUTHORIZED", "reconciliation authority required", { operationDigest: row.operationDigest, retentionExpired: true, clockStatus: c.clockStatus });
        }
        const appended = maybeAppendConflict(row, outcome, evidenceDigest, now, c);
        return F("UNKNOWN_OBSERVATION_DIVERGENT", "UNKNOWN observation differs; no state write after retention", {
          operationDigest: row.operationDigest,
          retentionExpired: true,
          conflictRecorded: appended,
          clockStatus: c.clockStatus,
        });
      }
      return V(row, "EXPIRED", { reconcileRequired: true, retentionExpired: true, clockStatus: c.clockStatus });
    }

    const w = writesAllowed(c);
    if (w) return w;

    if (outcome === "unknown") {
      const auth = authorize(reconciliationAuthority, { operationDigest: row.operationDigest, outcome, evidenceDigest }, "RECONCILE_UNAUTHORIZED");
      if (!auth.ok) {
        return F("RECONCILE_UNAUTHORIZED", "reconciliation authority required", { operationDigest: row.operationDigest, clockStatus: c.clockStatus });
      }
      if (row.state === "UNKNOWN") {
        const appended = maybeAppendConflict(row, outcome, evidenceDigest, now, c);
        return F("UNKNOWN_OBSERVATION_DIVERGENT", "UNKNOWN observation differs; no state write", {
          operationDigest: row.operationDigest,
          conflictRecorded: appended,
          clockStatus: c.clockStatus,
        });
      }
      // UNKNOWN never creates a claim or an evidence-index entry.
      const next = {
        ...row,
        state: "UNKNOWN",
        outcome: "unknown",
        observedRefs,
        record,
        recordDigest: evidenceDigest,
        recordedAt: now,
        claimId: null,
        claimBindingId: null,
        claimState: null,
      };
      const cas = safeCas(row.operationDigest, row.version, next, c);
      if (cas.err) return cas.err;
      return V(cas.row, "UNKNOWN_RECORDED", { reconcileRequired: true, clockStatus: c.clockStatus });
    }

    const auth = authorize(outcomeAuthority, { operationDigest: row.operationDigest, outcome, evidenceDigest }, "OUTCOME_UNAUTHORIZED");
    if (!auth.ok) {
      return F("OUTCOME_UNAUTHORIZED", "outcome authority required", { operationDigest: row.operationDigest, clockStatus: c.clockStatus });
    }

    const claimId = claimIdOf({ operationDigest: row.operationDigest, outcome });
    const binding = {
      operationDigest: row.operationDigest,
      evidenceDigest,
      principal: row.principal,
      principalRequestId: row.principalRequestId,
      intentDigest: row.intentDigest,
      outcome,
      authorityId: auth.authorityId,
      claimId,
    };
    const claimBindingId = claimBindingIdOf(binding);
    const claimRow = {
      spec: C95_SPEC,
      claimId,
      operationDigest: row.operationDigest,
      state: "CLAIMED",
      binding,
      claimBindingId,
      retentionAnchor: row.reservedAt,
      retainedUntil: row.retainedUntil,
      createdAt: row.reservedAt,
      version: 1,
    };

    const ins = storeCall("insertEvidenceIfAbsent", claimId, claimRow);
    if (ins.err) return ins.err;
    const insRes = ins.result;
    if (!isObj(insRes) || typeof insRes.inserted !== "boolean" || (insRes.inserted === false && !isObj(insRes.row))) {
      markAmbiguous(row.operationDigest, "CLAIM_INSERT_UNCONFIRMED");
      return F("CLAIM_INSERT_UNCONFIRMED", "claim insertion unconfirmed; no transition", {
        operationDigest: row.operationDigest,
        ambiguous: true,
        clockStatus: c.clockStatus,
      });
    }

    let claim = insRes.row;
    if (claim.retentionAnchor !== row.reservedAt || claim.retainedUntil !== row.retainedUntil) {
      return F("RECORD_CORRUPT", "claim retention anchor does not inherit the operation anchor", {
        operationDigest: row.operationDigest,
        clockStatus: c.clockStatus,
      });
    }
    if (claim.claimBindingId !== claimBindingId) {
      return F("CLAIM_BINDING_CONFLICT", "existing claim carries a different binding", {
        operationDigest: row.operationDigest,
        claimId,
        clockStatus: c.clockStatus,
      });
    }

    if (claim.state !== "COMMITTED") {
      const commit = storeCall("markEvidenceCommitted", { claimId, expectedClaimVersion: claim.version, binding });
      if (commit.err) return commit.err;
      const commitRes = commit.result;
      if (!isObj(commitRes) || typeof commitRes.ok !== "boolean") {
        markAmbiguous(row.operationDigest, "EVIDENCE_COMMIT_UNCONFIRMED");
        return F("EVIDENCE_COMMIT_UNCONFIRMED", "evidence commit unconfirmed; no transition", {
          operationDigest: row.operationDigest,
          ambiguous: true,
          clockStatus: c.clockStatus,
        });
      }
      if (commitRes.ok !== true) {
        const code = commitRes.code;
        if (code === "CLAIM_BINDING_CONFLICT" || code === "BINDING_MISMATCH") {
          return F(code, "claim binding rejected", { operationDigest: row.operationDigest, claimId, clockStatus: c.clockStatus });
        }
        if (code === "RECORD_CORRUPT" || code === "ANCHOR_MUTATION_FORBIDDEN") {
          return F("RECORD_CORRUPT", "claim/operation record corrupt", { operationDigest: row.operationDigest, claimId, clockStatus: c.clockStatus });
        }
        if (code === "CLAIM_NOT_FOUND" || code === "OPERATION_NOT_FOUND") {
          return F("RECORD_AMBIGUOUS", "claim/operation vanished during commit", {
            operationDigest: row.operationDigest,
            claimId,
            ambiguous: true,
            clockStatus: c.clockStatus,
          });
        }
        markAmbiguous(row.operationDigest, "EVIDENCE_COMMIT_UNCONFIRMED");
        return F("EVIDENCE_COMMIT_UNCONFIRMED", "evidence commit unconfirmed; no transition", {
          operationDigest: row.operationDigest,
          claimId,
          ambiguous: true,
          clockStatus: c.clockStatus,
        });
      }
      claim = commitRes.row ?? claim;
    }

    const next = {
      ...row,
      state: outcome === "executed" ? "EXECUTED" : "NOT_EXECUTED",
      outcome,
      observedRefs,
      record,
      recordDigest: evidenceDigest,
      recordedAt: now,
      claimId,
      claimBindingId,
      claimState: claim.state ?? "COMMITTED",
    };
    const cas = safeCas(row.operationDigest, row.version, next, c);
    if (cas.err) return cas.err;
    return V(cas.row, "OUTCOME_RECORDED", {
      reconcileRequired: outcome !== "executed",
      clockStatus: c.clockStatus,
      claimId,
      claimBindingId,
      claimState: cas.row.claimState ?? "COMMITTED",
    });
  }

  return Object.freeze({
    spec: C95_SPEC,
    boundary: C95_BOUNDARY,
    store,
    permissionScope,
    mode: "test",
    requestOnce,
    recordOutcome,
    reserveOnce: requestOnce,
  });
}

export function c95FixtureOf(kind = "timeout-after-effect") {
  return Object.freeze({ kind, note: "DRAFT test fixture; no PASS=SAFE; UNKNOWN != NOT_EXECUTED" });
}
