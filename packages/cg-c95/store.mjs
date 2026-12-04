/**
 * CG-C95/1 — synchronous, in-memory, single-process TEST-ONLY store.
 *
 * This is NOT durable storage, NOT an external adapter, NOT multi-process,
 * NOT production, NOT an audit-retention system. It exists only so the
 * test-mode gate can exercise claim binding, CAS transitions and retention
 * write-freeze deterministically inside one store lifecycle.
 *
 * Capability flags below are DECLARATIONS the gate rejects when unsupported.
 * They are not proof of durability or atomicity.
 */
import { createHash } from "node:crypto";
import { canonicalize } from "../canonical/index.js";

const sha256 = (s) => "sha256:" + createHash("sha256").update(s, "utf8").digest("hex");
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v) => typeof v === "string" && v.length > 0;
const clone = (v) => (v === null || v === undefined ? null : structuredClone(v));

/** The eight operation-to-claim binding fields. Order is fixed and load-bearing. */
export const C95_EVIDENCE_FIELDS = Object.freeze([
  "operationDigest",
  "evidenceDigest",
  "principal",
  "principalRequestId",
  "intentDigest",
  "outcome",
  "authorityId",
  "claimId",
]);

/**
 * Deterministic logical claim slot id. It is NOT identity, NOT a credential,
 * NOT a signature and NOT authorization. It names one (operation, outcome)
 * claim slot so a different binding for the same slot can be detected.
 */
export function claimIdOf({ operationDigest, outcome } = {}) {
  if (!str(operationDigest) || !str(outcome)) {
    throw new TypeError("claimIdOf: operationDigest and outcome required");
  }
  return sha256(canonicalize({ spec: "CG-C95/1", operationDigest, outcome }));
}

/**
 * Deterministic consistency identifier over the eight binding fields.
 * Recomputable by anyone holding the fields; it proves only field agreement.
 */
export function claimBindingIdOf(binding = {}) {
  const fields = {};
  for (const f of C95_EVIDENCE_FIELDS) {
    if (!str(binding[f])) throw new TypeError(`claimBindingIdOf: ${f} required`);
    fields[f] = binding[f];
  }
  return sha256(canonicalize(fields));
}

function allowedTransition(from, to) {
  if (from === "RESERVED") return to === "UNKNOWN" || to === "EXECUTED" || to === "NOT_EXECUTED";
  if (from === "UNKNOWN") return to === "EXECUTED" || to === "NOT_EXECUTED";
  return false;
}

function isTerminalState(state) {
  return state === "EXECUTED" || state === "NOT_EXECUTED";
}

export function createMemoryC95Store() {
  const rows = new Map();
  const claims = new Map();
  const evidence = new Map();
  const conflicts = [];

  const store = {
    kind: "memory",
    durable: false,
    singleProcess: true,
    synchronous: true,
    effectMode: false,
    multiProcess: false,
    global: false,

    insertIfAbsent(key, row) {
      if (typeof row === "function") return { inserted: false, code: "STORE_CALLBACK_FORBIDDEN" };
      if (!str(key) || !isObj(row)) return { inserted: false, code: "STORE_INPUT_INVALID" };
      if (rows.has(key)) return { inserted: false, row: clone(rows.get(key)) };
      rows.set(key, clone(row));
      return { inserted: true, row: clone(row) };
    },

    get(key) {
      return rows.has(key) ? clone(rows.get(key)) : null;
    },

    compareAndSwap(key, expectedVersion, nextRow) {
      if (!rows.has(key)) return { ok: false, code: "NOT_FOUND" };
      const current = rows.get(key);
      if (!Number.isInteger(expectedVersion) || current.version !== expectedVersion) {
        return { ok: false, code: "VERSION_CONFLICT", row: clone(current) };
      }
      if (!isObj(nextRow)) return { ok: false, code: "STORE_INPUT_INVALID", row: clone(current) };
      if (nextRow.reservedAt !== current.reservedAt || nextRow.retainedUntil !== current.retainedUntil) {
        return { ok: false, code: "ANCHOR_MUTATION_FORBIDDEN", row: clone(current) };
      }
      if (isTerminalState(current.state) && nextRow.state !== current.state) {
        return { ok: false, code: "TERMINAL_IMMUTABLE", row: clone(current) };
      }
      if (!allowedTransition(current.state, nextRow.state)) {
        return { ok: false, code: "INVALID_TRANSITION", row: clone(current) };
      }
      const updated = { ...nextRow, version: current.version + 1 };
      rows.set(key, clone(updated));
      return { ok: true, row: clone(updated) };
    },

    insertEvidenceIfAbsent(claimId, claimRow) {
      if (typeof claimRow === "function") return { inserted: false, code: "STORE_CALLBACK_FORBIDDEN" };
      if (!str(claimId) || !isObj(claimRow)) return { inserted: false, code: "STORE_INPUT_INVALID" };
      if (claims.has(claimId)) return { inserted: false, row: clone(claims.get(claimId)) };
      const claim = { ...clone(claimRow), state: "CLAIMED", version: 1 };
      claims.set(claimId, claim);
      evidence.set(claimId, {
        claimId,
        operationDigest: claim.operationDigest,
        claimBindingId: claim.claimBindingId,
        state: "CLAIMED",
        retentionAnchor: claim.retentionAnchor,
        retainedUntil: claim.retainedUntil,
        createdAt: claim.createdAt,
        version: 1,
      });
      return { inserted: true, row: clone(claim) };
    },

    getClaim(claimId) {
      return claims.has(claimId) ? clone(claims.get(claimId)) : null;
    },

    getEvidence(claimId) {
      return evidence.has(claimId) ? clone(evidence.get(claimId)) : null;
    },

    markEvidenceCommitted({ claimId, expectedClaimVersion, binding } = {}) {
      if (!str(claimId) || !isObj(binding)) return { ok: false, code: "STORE_INPUT_INVALID" };
      const claim = claims.get(claimId);
      if (!claim) return { ok: false, code: "CLAIM_NOT_FOUND" };
      const op = rows.get(claim.operationDigest);
      if (!op) return { ok: false, code: "OPERATION_NOT_FOUND" };
      if (claim.retentionAnchor !== op.reservedAt || claim.retainedUntil !== op.retainedUntil) {
        return { ok: false, code: "RECORD_CORRUPT" };
      }
      let expectedClaimId;
      try {
        expectedClaimId = claimIdOf({ operationDigest: binding.operationDigest, outcome: binding.outcome });
      } catch {
        return { ok: false, code: "BINDING_MISMATCH" };
      }
      if (expectedClaimId !== claimId) return { ok: false, code: "BINDING_MISMATCH" };
      for (const f of C95_EVIDENCE_FIELDS) {
        if (claim.binding?.[f] !== binding[f]) return { ok: false, code: "CLAIM_BINDING_CONFLICT" };
      }
      let expectedBindingId;
      try {
        expectedBindingId = claimBindingIdOf(binding);
      } catch {
        return { ok: false, code: "BINDING_MISMATCH" };
      }
      if (claim.claimBindingId !== expectedBindingId) return { ok: false, code: "CLAIM_BINDING_CONFLICT" };
      if (claim.version !== expectedClaimVersion) return { ok: false, code: "VERSION_CONFLICT", row: clone(claim) };
      if (claim.state === "COMMITTED") return { ok: true, alreadyCommitted: true, row: clone(claim) };
      if (claim.state !== "CLAIMED") return { ok: false, code: "RECORD_CORRUPT" };
      const updated = { ...claim, state: "COMMITTED", version: claim.version + 1 };
      claims.set(claimId, clone(updated));
      const ev = evidence.get(claimId);
      if (ev) evidence.set(claimId, { ...ev, state: "COMMITTED", version: ev.version + 1 });
      return { ok: true, row: clone(updated) };
    },

    appendConflict(record) {
      if (!isObj(record) || !str(record.operationDigest)) {
        return { ok: false, code: "STORE_INPUT_INVALID" };
      }
      if (!rows.has(record.operationDigest)) return { ok: false, code: "OPERATION_NOT_FOUND" };
      const entry = { ...clone(record), retainedUntil: null, authoritative: false };
      conflicts.push(entry);
      return { ok: true, record: clone(entry) };
    },

    listConflicts() {
      return conflicts.map(clone);
    },

    conflictCount() {
      return conflicts.length;
    },

    size() {
      return rows.size;
    },

    evidenceSize() {
      return evidence.size;
    },
  };

  return Object.freeze(store);
}
