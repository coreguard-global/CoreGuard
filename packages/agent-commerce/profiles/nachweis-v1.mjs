/**
 * nachweis/v1 profile resolver (CG-PROFILE-NACHWEIS/2).
 *
 * A receipt pointer carries two strings: `{ receipt_id, profile }`. For
 * `profile: "nachweis/v1"`, the id names the *execution* record, `refId` leads
 * to the decision it follows, and the id is recomputable from the record.
 * This module implements `docs/nachweis-format.md` §8 (prokura-verify,
 * Apache-2.0): locate and recompute the named record, walk and recompute every
 * record reached by `refId`, derive the intent hash from `decision.intent`,
 * and name drift against the approved intent.
 *
 * It does NOT verify signatures, the mandate credential, revocation, the gate,
 * or any server key. It does not contact the network and has no lookup by
 * hash, so the holder must supply the export. VERIFIED != SAFE.
 *
 * Record hashing follows §3.2: SHA-256 over the RFC 8785 canonical JSON array
 * [prevHash, intent, decision, reasons, railRef, createdAt, rest], including
 * the v2 fields and the optional §2.4 receipt/submission fields when present.
 *
 * §8 readings confirmed on prokura-verify #17 (PR #26 and #28):
 * - §2 encodes "no intent" as `intent: null`; §8.3 asks for the derived hash
 *   only when the execution carries its own intent object, so a null own
 *   intent is not hashed (the stored `intentHash` is still compared to the
 *   decision's intent).
 * - §8.2: the record the execution's `refId` names must be a decision
 *   (`check` or `pay`); any other kind, or no kind, is `UNEXPECTED_REF_KIND`,
 *   reported before `REF_HASH_MISMATCH` and after the walk's own codes.
 */

import { createHash } from "node:crypto";

import { canonicalize } from "@coreguard/canonical";

export const NACHWEIS_PROFILE = "nachweis/v1";
export const NACHWEIS_SPEC = "CG-PROFILE-NACHWEIS/2";

export const NACHWEIS_BOUNDARY =
  "recomputes every record reached from the id and derives the intent hash; no signature, credential, revocation, gate or lookup verification; VERIFIED != SAFE";

const RECORD_FIELDS = [
  "id", "kind", "refId", "mandateId", "agentId", "principalId", "intentHash",
  "stepUp", "gateState", "rail", "railStatus", "amount", "currency", "payee",
];

/** §2.4: optional receipt and submission fields. A present key is hashed, including null. */
const OPTIONAL_HASH_FIELDS = [
  "requestedBy", "receivedAt", "receivedAtClock", "revocationSeq", "statusAtSubmission",
];

const DRIFT_FIELDS = ["amount", "currency", "rail"];
/** §8.2: the kinds that are a decision. The other kinds are events. */
const DECISION_KINDS = ["check", "pay"];
const HEX64 = /^[0-9a-f]{64}$/;
const MISSING = Symbol("missing");

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const sha256Hex = (text) => createHash("sha256").update(text, "utf8").digest("hex");

/** A key's value, or MISSING when the key is absent, so absent and null stay distinct (§8.4). */
const field = (record, key) => (isObj(record) && hasOwn(record, key) ? record[key] : MISSING);

/** The record fields that feed the hash, excluding the outer array slots. */
export function recordFields(record) {
  const rest = {};
  for (const key of RECORD_FIELDS) {
    if (record[key] !== undefined) rest[key] = record[key];
  }
  if (record.v === 2) {
    rest.v = 2;
    rest.mandateSeq = record.mandateSeq ?? null;
    rest.mandatePrevHash = record.mandatePrevHash ?? null;
    rest.agentName = record.agentName ?? null;
  }
  for (const key of OPTIONAL_HASH_FIELDS) {
    if (hasOwn(record, key)) rest[key] = record[key];
  }
  return rest;
}

/** Recompute the id of one record: hex SHA-256, no `sha256:` prefix. */
export function recordHash(record) {
  if (!isObj(record)) throw new TypeError("record must be an object");
  const array = [
    record.prevHash ?? null,
    record.intent ?? null,
    record.decision ?? null,
    record.reasons ?? null,
    record.railRef ?? null,
    record.createdAt ?? null,
    recordFields(record),
  ];
  return sha256Hex(canonicalize(array));
}

/** Intent id as the record format carries it, including the `sha256:` prefix. */
export function intentHash(intent) {
  if (!isObj(intent)) throw new TypeError("intent must be an object");
  return "sha256:" + sha256Hex(canonicalize(intent));
}

/** §8.4: two JSON values are the same when both are absent or their RFC 8785 forms are equal. */
const same = (a, b) =>
  a === MISSING || b === MISSING ? a === MISSING && b === MISSING : canonicalize(a) === canonicalize(b);
const payeeValue = (record) => field(field(record, "payee"), "value");
const derivedIntentMatches = (record, intent) =>
  typeof record.intentHash === "string" && isObj(intent) && intentHash(intent) === record.intentHash;

function makeReport(receiptId, drift) {
  const driftList = [];
  return {
    ok: false,
    spec: NACHWEIS_SPEC,
    profile: NACHWEIS_PROFILE,
    receiptId: receiptId === undefined ? null : receiptId,
    codes: [],
    record: null,
    decision: null,
    reached: [],
    intent: "NOT_CHECKED",
    drift: drift ? driftList : "NOT_CHECKED",
    checks: { receiptId: "NOT_CHECKED", kind: null, intent: "NOT_CHECKED", drift: drift ? driftList : "NOT_CHECKED" },
    boundary: NACHWEIS_BOUNDARY,
  };
}

/**
 * Resolve a VAR/1 `receipt_id` against a Nachweis export the holder supplies
 * (docs/nachweis-format.md §8). The report matches the reference resolvers
 * field for field, with `spec`, `checks` and `boundary` added for this package.
 *
 * @param {object|object[]} exportDoc `{ records: [...] }` or a bare record array
 * @param {string} receiptId the `receipt_id` the checkout carries
 * @param {{drift?: boolean}} [opts] pass `{ drift: false }` to skip the §8.4 layer
 * @returns {object} report: `ok`, `codes`, `record`, `decision`, `reached`,
 *          `intent`, `drift`, plus `spec`, `profile`, `receiptId`, `checks`, `boundary`
 */
export function resolveNachweisExport(exportDoc, receiptId, opts = {}) {
  const drift = opts?.drift !== false;
  const out = makeReport(receiptId, drift);
  const codes = out.codes;
  const records = Array.isArray(exportDoc) ? exportDoc : isObj(exportDoc) ? exportDoc.records : undefined;
  if (!Array.isArray(records) || records.length === 0) {
    codes.push("NO_RECORDS");
    out.detail = "export carries no records";
    return out;
  }
  if (typeof receiptId !== "string" || !HEX64.test(receiptId)) {
    codes.push("INVALID_RECEIPT_ID");
    out.detail = "receipt_id must be 64 lowercase hex characters";
    return out;
  }

  const objs = records.filter(isObj);
  const named = objs.filter((r) => r.hash === receiptId);
  if (named.length === 0) {
    codes.push("RECORD_NOT_FOUND");
    out.detail = "no record in this export has that hash";
    return out;
  }
  if (named.length > 1) {
    codes.push("AMBIGUOUS_RECORD");
    out.detail = "more than one record carries that hash";
    return out;
  }
  const ex = named[0];

  // §8.1: the record the id names.
  const exOk = recordHash(ex) === receiptId;
  out.record = { id: ex.id ?? null, kind: ex.kind ?? null, hash: exOk ? "MATCH" : "MISMATCH" };
  out.checks.receiptId = exOk ? "MATCH" : "MISMATCH";
  out.checks.kind = ex.kind ?? null;
  if (!exOk) codes.push("HASH_MISMATCH");
  if (ex.kind !== "execution") codes.push("UNEXPECTED_KIND");

  // §8.2: every record reached from the id, each one recomputed.
  const ref = ex.refId;
  const hits = typeof ref === "string" ? objs.filter((r) => r.id === ref) : [];
  if (hits.length === 0) {
    codes.push("REF_MISSING");
    out.detail = "refId does not resolve inside this export";
    return out;
  }
  if (hits.length > 1) {
    codes.push("AMBIGUOUS_REF");
    out.detail = "refId names more than one record";
    return out;
  }
  const dec = hits[0];
  // §8.2: the record the execution's refId names must be a decision.
  const refKindOk = DECISION_KINDS.includes(dec.kind);
  let refMismatch = false;
  const seen = new Set(typeof ex.id === "string" ? [ex.id] : []);
  let cur = dec;
  while (cur !== undefined) {
    const curOk = recordHash(cur) === cur.hash;
    refMismatch = refMismatch || !curOk;
    out.reached.push({ id: cur.id ?? null, kind: cur.kind ?? null, hash: curOk ? "MATCH" : "MISMATCH" });
    if (typeof cur.id === "string") seen.add(cur.id);
    const next = cur.refId;
    if (typeof next !== "string") break;
    if (seen.has(next)) {
      codes.push("REF_CYCLE");
      break;
    }
    const found = objs.filter((r) => r.id === next);
    if (found.length > 1) {
      codes.push("AMBIGUOUS_REF");
      break;
    }
    if (found.length === 0) {
      out.reached.push({ id: next, kind: null, hash: "EXTERNAL" });
      break;
    }
    cur = found[0];
  }
  if (!refKindOk) codes.push("UNEXPECTED_REF_KIND");
  if (refMismatch) codes.push("REF_HASH_MISMATCH");
  out.decision = {
    id: dec.id ?? null,
    kind: dec.kind ?? null,
    decision: dec.decision ?? null,
    reasons: Array.isArray(dec.reasons) ? dec.reasons : [],
    hash: out.reached[0].hash,
  };

  // §8.3: derive the intent hash from decision.intent; never compare two stored strings.
  const approved = dec.intent;
  if (!isObj(approved)) {
    codes.push("INTENT_MISSING");
    out.intent = "MISMATCH";
    out.checks.intent = "MISMATCH";
  } else {
    let intentOk = derivedIntentMatches(ex, approved) && derivedIntentMatches(dec, approved);
    // §2 encodes "no intent" as null; only a carried intent object is derived and compared.
    if (hasOwn(ex, "intent") && ex.intent !== null) intentOk = intentOk && derivedIntentMatches(ex, ex.intent);
    out.intent = intentOk ? "MATCH" : "MISMATCH";
    out.checks.intent = out.intent;
    if (!intentOk) codes.push("INTENT_HASH_MISMATCH");
  }

  // §8.4: optional drift layer, only against an intent whose hash was derived and matched.
  if (drift && out.intent === "MATCH") {
    for (const f of DRIFT_FIELDS) {
      if (!same(field(ex, f), field(approved, f))) {
        codes.push(`${f.toUpperCase()}_DRIFT`);
        out.drift.push(f);
      }
    }
    if (!same(payeeValue(ex), payeeValue(approved))) {
      codes.push("PAYEE_DRIFT");
      out.drift.push("payee");
    }
  }

  out.ok = codes.length === 0;
  return out;
}

export default resolveNachweisExport;
