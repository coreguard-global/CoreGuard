/**
 * CG-C95/1 — neutral CoreGuard reference gate for OWASP C9.5-style at-most-once semantics.
 * NOT a claim to close C9.5, NOT production, NOT settlement/finality, NOT CG-ZK, NOT PASS=SAFE.
 * Caller-supplied evidence only. Requires authenticated principal + canonical operation identity +
 * durable atomic insertIfAbsent store for cross-process at-most-once; in-memory reference is not enough.
 */
import { createHash } from "node:crypto";
import { canonicalize } from "../canonical/index.js";

export const C95_SPEC = "CG-C95/1";
export const C95_BOUNDARY =
  "VERIFIED != SAFE; PASS != SAFE; UNKNOWN != VERIFIED; UNKNOWN != NOT_EXECUTED; no PASS=SAFE; no C9.5-closed claim; no production; no settlement/finality; no CG-ZK; proofBackend=NOT_BUILT; zkClaim=NONE; proofVerdict=NOT_PROVEN; L4=RESEARCH / NOT CLAIMABLE";
export const C95_OUTCOMES = Object.freeze(["executed", "not_executed", "unknown"]);
export const C95_CODES = Object.freeze([
  "EXECUTION_RESERVED", "REPLAY_EXECUTED", "REPLAY_NOT_EXECUTED", "PENDING",
  "UNKNOWN_RECONCILE_REQUIRED", "INTENT_MISMATCH", "INVALID_INPUT", "UNAUTHENTICATED",
  "NOT_RESERVED", "RECORD_CONFLICT", "EXPIRED", "RESERVATION_LAPSED",
  "NEW_PRINCIPAL_REQUEST_REQUIRED", "APPROVAL_INVALID", "OUTCOME_RECORDED",
]);
export const REQUEST_PROVENANCE = Object.freeze(["NEW_PRINCIPAL_REQUEST", "RESUBMISSION", "RETRY", "AGENT_INFERRED", "UNKNOWN"]);

const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const sha256 = (s) => "sha256:" + createHash("sha256").update(s, "utf8").digest("hex");
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v) => typeof v === "string" && v.length > 0;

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

export function createMemoryC95Store() {
  const rows = new Map();
  return Object.freeze({
    kind: "memory", durable: false,
    insertIfAbsent(key, makeRow) {
      if (rows.has(key)) return { inserted: false, row: structuredClone(rows.get(key)) };
      const row = makeRow(); rows.set(key, structuredClone(row)); return { inserted: true, row: structuredClone(row) };
    },
    get(key) { return rows.has(key) ? structuredClone(rows.get(key)) : null; },
    save(key, row) { rows.set(key, structuredClone(row)); return { ok: true }; },
    size() { return rows.size; },
  });
}

function view(row, code, extra = {}) {
  return Object.freeze({
    spec: C95_SPEC, boundary: C95_BOUNDARY, code,
    operationDigest: row?.operationDigest ?? null,
    intentDigest: row?.intentDigest ?? null,
    principal: row?.principal ?? null,
    principalRequestId: row?.principalRequestId ?? null,
    state: row?.state ?? null,
    outcome: row?.outcome ?? null,
    allowedToExecute: false,
    replay: false,
    reconcileRequired: false,
    resignPermitted: false,
    noSecondEffect: true,
    observedRefs: row?.observedRefs ?? null,
    record: row?.record ?? null,
    recordDigest: row?.recordDigest ?? null,
    ...extra,
  });
}
function fail(code, detail, extra = {}) {
  return Object.freeze({ spec: C95_SPEC, boundary: C95_BOUNDARY, code, detail, allowedToExecute: false, replay: false, reconcileRequired: code !== "INVALID_INPUT" && code !== "UNAUTHENTICATED" && code !== "APPROVAL_INVALID", resignPermitted: false, noSecondEffect: true, ...extra });
}

function normalize({ ctx, key } = {}) {
  const auth = ctx && isObj(ctx) ? ctx.authenticated : null;
  const principal = auth?.owner ?? auth?.principal;
  if (!str(principal)) return { err: fail("UNAUTHENTICATED", "authenticated principal required") };
  if (!isObj(key)) return { err: fail("INVALID_INPUT", "key required") };
  try {
    const k = operationKeyOf({ ...key, principal });
    if (!REQUEST_PROVENANCE.includes(key.requestProvenance ?? "UNKNOWN")) throw new TypeError("requestProvenance invalid");
    return { principal, k, requestProvenance: key.requestProvenance ?? "UNKNOWN", approval: key.approval ?? null };
  } catch (e) { return { err: fail("INVALID_INPUT", e.message) }; }
}

function approvalValid(approval, k, principal) {
  if (!isObj(approval)) return false;
  // Caller-supplied provenance only; signature verification is not done here.
  return approval.provenance === "PRINCIPAL" &&
    approval.principal === principal &&
    approval.principalRequestId === k.principalRequestId &&
    str(approval.approvalId) &&
    approval.intentDigest === k.intentDigest &&
    approval.policyHash === k.policyHash &&
    approval.receiptCommitment === k.receiptCommitment &&
    (!approval.expiresAt || Number(approval.expiresAt) > Math.floor(Date.now()/1000));
}

export function createC95Gate({ store = createMemoryC95Store(), clock = () => Math.floor(Date.now()/1000), reservationTtlSeconds = 90, retentionSeconds = 150 } = {}) {
  if (!store?.insertIfAbsent || !store?.get || !store?.save) throw new TypeError("store insertIfAbsent/get/save required");

  function requestOnce(args = {}) {
    const n = normalize(args); if (n.err) return n.err;
    const now = Number(clock()); if (!Number.isFinite(now)) return fail("INVALID_INPUT", "clock finite required");
    const k = n.k;
    // Approval is mandatory for a new reservation. Retry/resubmission cannot mint a new operation.
    if (!approvalValid(n.approval, k, n.principal)) return fail("APPROVAL_INVALID", "principal approval + intent + policy + receipt provenance required", { operationDigest: k.digest });
    const rowKey = k.digest;
    const existing = store.get(rowKey);
    // Retry/resubmission cannot mint a new operation; only authenticated NEW_PRINCIPAL_REQUEST can.
    if (!existing && n.requestProvenance !== "NEW_PRINCIPAL_REQUEST") {
      return fail("NEW_PRINCIPAL_REQUEST_REQUIRED", "new operation requires authenticated new request by principal; agent retry/vague reply cannot infer it", { operationDigest: k.digest });
    }
    const claim = store.insertIfAbsent(rowKey, () => ({
      ...k, operationDigest: k.digest, requestProvenance: n.requestProvenance,
      state: "RESERVED", outcome: null, record: null, observedRefs: null, recordDigest: null,
      reservedAt: now, expiresAt: now + reservationTtlSeconds, retainedUntil: now + retentionSeconds,
      approvalDigest: sha256(canonicalize({ ...n.approval, signature: undefined })), approvalId: n.approval.approvalId,
    }));
    if (claim.inserted) return view(claim.row, "EXECUTION_RESERVED", { allowedToExecute: true, replay: false, reconcileRequired: false });
    const row = claim.row;
    if (row.intentDigest !== k.intentDigest) return fail("INTENT_MISMATCH", "same operation identity, different intent", { operationDigest: row.operationDigest });
    if (now >= row.retainedUntil) return view(row, "EXPIRED", { reconcileRequired: true });
    if (row.state === "EXECUTED") return view(row, "REPLAY_EXECUTED", { replay: true });
    if (row.state === "NOT_EXECUTED") return view(row, "REPLAY_NOT_EXECUTED", { replay: true, reconcileRequired: true });
    if (row.state === "UNKNOWN") return view(row, "UNKNOWN_RECONCILE_REQUIRED", { replay: true, reconcileRequired: true });
    if (now >= row.expiresAt) return view(row, "RESERVATION_LAPSED", { reconcileRequired: true });
    return view(row, "PENDING", { reconcileRequired: true });
  }

  function recordOutcome(args = {}) {
    const n = normalize(args); if (n.err) return n.err;
    const { k, principal } = n; const now = Number(clock());
    const row = store.get(k.digest);
    if (!row) return fail("NOT_RESERVED", "no reservation", { operationDigest: k.digest });
    if (row.principal !== principal || row.intentDigest !== k.intentDigest) return fail("RECORD_CONFLICT", "principal/intent mismatch", { operationDigest: row.operationDigest });
    if (!C95_OUTCOMES.includes(args.outcome)) return fail("INVALID_INPUT", "outcome executed|not_executed|unknown required");
    if (now >= row.retainedUntil) return view(row, "EXPIRED", { reconcileRequired: true });
    if (row.state === "EXECUTED" || row.state === "NOT_EXECUTED") {
      const same = (row.outcome === args.outcome);
      if (same) return view(row, row.outcome === "executed" ? "REPLAY_EXECUTED" : "REPLAY_NOT_EXECUTED", { replay: true, reconcileRequired: row.outcome !== "executed" });
      return fail("RECORD_CONFLICT", "terminal outcome cannot be silently overwritten", { operationDigest: row.operationDigest, outcome: row.outcome, recordDigest: row.recordDigest });
    }
    // not_executed requires authoritative evidence; unknown never proves no effect; executed requires checkable evidence.
    if (args.outcome === "not_executed" && args.authoritativeNotExecuted !== true) return view(row, "UNKNOWN_RECONCILE_REQUIRED", { reconcileRequired: true });
    if (args.outcome === "executed" && args.authoritativeExecuted !== true) return view(row, "UNKNOWN_RECONCILE_REQUIRED", { reconcileRequired: true });
    const observedRefs = isObj(args.observedRefs) ? structuredClone(args.observedRefs) : null;
    const record = isObj(args.record) ? structuredClone(args.record) : null;
    const outcome = args.outcome;
    const updated = { ...row, outcome, observedRefs, record,
      state: outcome === "executed" ? "EXECUTED" : outcome === "not_executed" ? "NOT_EXECUTED" : "UNKNOWN",
      recordDigest: sha256(canonicalize({ operationDigest: row.operationDigest, outcome, observedRefs, record })), recordedAt: now,
    };
    store.save(row.operationDigest, updated);
    return view(updated, "OUTCOME_RECORDED", { reconcileRequired: outcome !== "executed", noSecondEffect: true });
  }

  return Object.freeze({ spec: C95_SPEC, boundary: C95_BOUNDARY, store, requestOnce, recordOutcome, reserveOnce: requestOnce });
}

export function c95FixtureOf(kind = "timeout-after-effect") { return Object.freeze({ kind, note: "DRAFT test fixture; no PASS=SAFE; UNKNOWN != NOT_EXECUTED" }); }
