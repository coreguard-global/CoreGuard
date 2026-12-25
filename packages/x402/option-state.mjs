/**
 * option-state.mjs — CG-X402-OPTION-STATE/1
 *
 * Separates three things that must never collapse:
 *   - ABSENT: no options list was served.
 *   - UNNAMEABLE: a list exists, but cannot be named under RFC 8785.
 *   - NAMED: a list exists and has a canonical SHA-256 digest.
 *
 * A digest is a value a checker may compare. A state is a value a checker may
 * only branch on. State in the digest slot, or a digest beside UNNAMEABLE, is
 * INVALID_STATE and grades UNKNOWN with the reservation held.
 *
 * Offline, deterministic, fail-closed. No network, no wall clock.
 */

import { createHash } from "node:crypto";

export const OPTION_STATE_SPEC = "CG-X402-OPTION-STATE/1";
export const OPTION_STATE_BOUNDARY =
  "Offline option-list naming only; no network, no signing, no settlement. UNKNOWN holds the reservation. VERIFIED != SAFE";

export const OPTION_STATES = Object.freeze({
  NAMED: "NAMED",
  UNNAMEABLE: "UNNAMEABLE",
  ABSENT: "ABSENT",
});

export const OPTION_STATE_CODES = Object.freeze({
  NAMED: "NAMED",
  UNNAMEABLE: "UNNAMEABLE",
  ABSENT: "ABSENT",
  INVALID_STATE: "INVALID_STATE",
  SAME_LIST: "SAME_LIST",
  LIST_MOVED: "LIST_MOVED",
  UNKNOWN_HOLDS: "UNKNOWN_HOLDS",
  RESOLVABLE: "RESOLVABLE",
  NAMED_BUT_UNRESOLVABLE: "NAMED_BUT_UNRESOLVABLE",
});

/** Strict RFC 8785-style JSON: sorted keys, no spaces, JSON number/string forms. */
export function jcsStringify(value) {
  if (value === null) return "null";
  const t = typeof value;
  if (t === "boolean") return value ? "true" : "false";
  if (t === "number") {
    if (!Number.isFinite(value)) throw new TypeError("JCS cannot represent non-finite numbers");
    if (Object.is(value, -0)) return "0";
    return JSON.stringify(value);
  }
  if (t === "string") return JSON.stringify(value);
  if (t === "undefined" || t === "bigint" || t === "function" || t === "symbol") {
    throw new TypeError(`JCS cannot represent ${t}`);
  }
  if (Array.isArray(value)) return "[" + value.map((v) => jcsStringify(v)).join(",") + "]";
  if (t === "object") {
    const parts = [];
    for (const key of Object.keys(value).sort()) {
      const v = value[key];
      if (v === undefined) throw new TypeError("JCS cannot represent undefined object values");
      parts.push(JSON.stringify(key) + ":" + jcsStringify(v));
    }
    return "{" + parts.join(",") + "}";
  }
  throw new TypeError(`JCS cannot represent ${t}`);
}

function sha256(text) {
  return "sha256:" + createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Name an options list. An absent list is ABSENT, never NAMED and never an
 * empty digest. A list containing a value JCS cannot represent is UNNAMEABLE.
 */
export function nameOptionsList(options) {
  if (options === undefined || options === null) {
    return Object.freeze({
      spec: OPTION_STATE_SPEC,
      state: OPTION_STATES.ABSENT,
      digest: null,
      digestAlg: "sha256",
      canonical: "rfc8785",
      reason: "no_options_list",
    });
  }
  try {
    const canonical = jcsStringify(options);
    return Object.freeze({
      spec: OPTION_STATE_SPEC,
      state: OPTION_STATES.NAMED,
      digest: sha256(canonical),
      digestAlg: "sha256",
      canonical: "rfc8785",
      reason: null,
    });
  } catch (error) {
    return Object.freeze({
      spec: OPTION_STATE_SPEC,
      state: OPTION_STATES.UNNAMEABLE,
      digest: null,
      digestAlg: "sha256",
      canonical: "rfc8785",
      reason: error.message,
    });
  }
}

/** Validate the split between state and digest. Never picks the half it likes. */
export function classifyOptionState(record) {
  if (record === undefined || record === null) {
    return Object.freeze({ code: OPTION_STATE_CODES.ABSENT, valid: true, state: OPTION_STATES.ABSENT, digest: null });
  }
  if (typeof record !== "object" || Array.isArray(record)) {
    return Object.freeze({ code: OPTION_STATE_CODES.INVALID_STATE, valid: false, reason: "record_not_object" });
  }
  const state = record.state;
  const digest = record.digest;
  if (state === OPTION_STATES.NAMED) {
    if (typeof digest === "string" && /^sha256:[0-9a-f]{64}$/.test(digest)) {
      return Object.freeze({ code: OPTION_STATE_CODES.NAMED, valid: true, state, digest });
    }
    return Object.freeze({ code: OPTION_STATE_CODES.INVALID_STATE, valid: false, reason: "named_without_digest" });
  }
  if (state === OPTION_STATES.UNNAMEABLE) {
    if (digest === null || digest === undefined) {
      return Object.freeze({ code: OPTION_STATE_CODES.UNNAMEABLE, valid: true, state, digest: null });
    }
    return Object.freeze({ code: OPTION_STATE_CODES.INVALID_STATE, valid: false, reason: "digest_beside_unnameable" });
  }
  if (state === OPTION_STATES.ABSENT) {
    if (digest === null || digest === undefined) {
      return Object.freeze({ code: OPTION_STATE_CODES.ABSENT, valid: true, state, digest: null });
    }
    return Object.freeze({ code: OPTION_STATE_CODES.INVALID_STATE, valid: false, reason: "digest_absent_state" });
  }
  if (digest === null || digest === undefined) {
    return Object.freeze({ code: OPTION_STATE_CODES.INVALID_STATE, valid: false, reason: "state_missing" });
  }
  if (typeof digest === "string" && /^sha256:[0-9a-f]{64}$/.test(digest)) {
    return Object.freeze({ code: OPTION_STATE_CODES.INVALID_STATE, valid: false, reason: "digest_without_state" });
  }
  return Object.freeze({ code: OPTION_STATE_CODES.INVALID_STATE, valid: false, reason: "state_in_digest_slot" });
}

/**
 * Compare two option-list records. Digest equality is meaningful only when both
 * sides are NAMED. Any other pair holds the reservation as UNKNOWN.
 */
export function compareOptionLists(left, right) {
  const a = classifyOptionState(left);
  const b = classifyOptionState(right);
  if (!a.valid || !b.valid) {
    return Object.freeze({
      code: OPTION_STATE_CODES.UNKNOWN_HOLDS,
      equal: null,
      reason: "invalid_state",
      left: a,
      right: b,
      reserveHeld: true,
    });
  }
  if (a.state === OPTION_STATES.ABSENT || b.state === OPTION_STATES.ABSENT) {
    return Object.freeze({
      code: OPTION_STATE_CODES.UNKNOWN_HOLDS,
      equal: null,
      reason: "absent",
      left: a,
      right: b,
      reserveHeld: true,
    });
  }
  if (a.state === OPTION_STATES.UNNAMEABLE || b.state === OPTION_STATES.UNNAMEABLE) {
    return Object.freeze({
      code: OPTION_STATE_CODES.UNKNOWN_HOLDS,
      equal: null,
      reason: "unnameable",
      left: a,
      right: b,
      reserveHeld: true,
    });
  }
  if (a.digest === b.digest) {
    return Object.freeze({ code: OPTION_STATE_CODES.SAME_LIST, equal: true, left: a, right: b, reserveHeld: false });
  }
  return Object.freeze({ code: OPTION_STATE_CODES.LIST_MOVED, equal: false, left: a, right: b, reserveHeld: true });
}

/**
 * Resolve one option against a served accepts list.
 * - NAMED + digest present: RESOLVABLE or NAMED_BUT_UNRESOLVABLE.
 * - UNNAMEABLE: UNNAMEABLE, never RESOLVABLE and never ABSENT.
 * - ABSENT: ABSENT.
 * - Any state/digest mismatch: UNKNOWN_HOLDS.
 */
export function resolveOption({ optionState, optionDigest, accepts } = {}) {
  const record = { state: optionState, digest: optionDigest ?? null };
  const cls = classifyOptionState(record);
  if (!cls.valid) {
    return Object.freeze({ code: OPTION_STATE_CODES.UNKNOWN_HOLDS, reason: cls.reason, resolve: null, reserveHeld: true });
  }
  if (cls.state === OPTION_STATES.ABSENT) {
    return Object.freeze({ code: OPTION_STATE_CODES.ABSENT, resolve: "absent", reserveHeld: false });
  }
  if (cls.state === OPTION_STATES.UNNAMEABLE) {
    return Object.freeze({ code: OPTION_STATE_CODES.UNNAMEABLE, resolve: "unnameable", reserveHeld: true });
  }
  if (!Array.isArray(accepts)) {
    return Object.freeze({ code: OPTION_STATE_CODES.UNKNOWN_HOLDS, reason: "accepts_not_array", resolve: null, reserveHeld: true });
  }
  const matched = accepts.some((entry) => {
    try {
      return nameOptionsList([entry]).digest === cls.digest;
    } catch {
      return false;
    }
  });
  if (matched) {
    return Object.freeze({ code: OPTION_STATE_CODES.RESOLVABLE, resolve: "present", reserveHeld: false });
  }
  return Object.freeze({
    code: OPTION_STATE_CODES.NAMED_BUT_UNRESOLVABLE,
    resolve: "named_but_unresolvable",
    reserveHeld: true,
  });
}
