/**
 * Bridge between the ACP #340 record-link checker and the two offline record
 * profiles (VAR/1 and nachweis/v1).
 *
 * `evidence.record_digest` is SHA-256 over the exact carried octets. A profile
 * internal id or record hash keeps its own name and its own basis:
 *
 *   VAR/1        receipt_id  = urn:sha256:<sha256 of canonical envelope bytes>
 *                body_digest = sha256:<sha256 of canonical body bytes>
 *   nachweis/v1  record hash = sha256:<sha256 of canonical field array>
 *                record id   = ULID named by the record's `id` field
 *
 * The two values are never interchangeable. On canonical bytes for VAR/1 they
 * can be numerically equal, which is the trap this module makes visible: the
 * bytes change (pretty-printf, a re-export) and the carried digest changes
 * while the internal id stays.
 *
 * It also maps the profile record's settled fields into the settled_line
 * shape the record-link checker compares with the session's approved terms.
 * Offline consistency only. VERIFIED != SAFE; PASS != SAFE.
 */
import { createHash } from "node:crypto";

import { canonicalize } from "../../packages/canonical/index.js";
import { createKeyring, pinKey } from "../../packages/agent-commerce/trust.mjs";
import { resolveNachweisExport } from "../../packages/agent-commerce/profiles/nachweis-v1.mjs";
import { inspectReceipt } from "../var1-pilot-kit/receipt.mjs";
import { computeRecordDigest, verifyRecordLink } from "./record-link.mjs";

export const PROFILE_LINK_SPEC = "CG-ACP-EVIDENCE-PROFILE-LINK/1";

export const PROFILE_LINK_BOUNDARY =
  "record_digest is SHA-256 of the exact carried octets. A profile internal id or record hash follows the profile's own rule and is not interchangeable with record_digest. Offline consistency only; no signature trust outside the pinned key, no clock, no gate, no delivery, no settlement. VERIFIED != SAFE; PASS != SAFE.";

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const sha256Hex = (text) => createHash("sha256").update(text, "utf8").digest("hex");

function coded(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * Return the exact record text as carried inside a JSON export's `records`
 * array. This slices the source text, so the result is the exact octets that
 * appear in the file, never a re-serialization. Returns null when the id is
 * absent or the structure does not match.
 */
export function extractRecordOctets(exportText, recordId) {
  if (typeof exportText !== "string" || typeof recordId !== "string" || recordId.length === 0) return null;
  const key = exportText.indexOf('"records"');
  if (key < 0) return null;
  let i = key + '"records"'.length;
  while (i < exportText.length && /\s/.test(exportText[i])) i += 1;
  if (exportText[i] !== ":") return null;
  i += 1;
  while (i < exportText.length && /\s/.test(exportText[i])) i += 1;
  if (exportText[i] !== "[") return null;
  i += 1;
  let depth = 0;
  let inString = false;
  let escape = false;
  let start = -1;
  const idNeedle = JSON.stringify(recordId);
  for (; i < exportText.length; i += 1) {
    const ch = exportText[i];
    if (inString) {
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) start = i;
      depth += 1;
      continue;
    }
    if (ch === "}") {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        const candidate = exportText.slice(start, i + 1);
        const idMatch = candidate.match(/"id"\s*:\s*("(?:[^"\\]|\\.)*")/);
        if (idMatch && idMatch[1] === idNeedle) return candidate;
        start = -1;
      }
      continue;
    }
    if (ch === "]" && depth === 0) break;
  }
  return null;
}

function pinnedKeyringFromRecord(parsed) {
  const publicKeyPem = parsed?.attestation?.issuer?.publicKeyPem;
  if (typeof publicKeyPem !== "string") return null;
  return pinKey(createKeyring({ id: "acp-profile-link" }), {
    publicKeyPem,
    issuer: "key carried in the record (self-pinned for offline consistency)",
    notBefore: null,
    notAfter: null,
  });
}

/**
 * VAR/1 profile check over the exact carried receipt bytes.
 *
 * `expectedIntent` is the verifier's own copy of the approved intent. Without
 * it the profile check does not reach VERIFIED. The internal receipt_id is
 * recomputed from parsed fields over canonical envelope bytes, independent of
 * how the carried bytes were formatted.
 */
export function checkVar1Profile({ recordBytes, expectedIntent, keyring } = {}) {
  const base = {
    profile: "VAR/1",
    ok: false,
    outcome: "NOT_CHECKED",
    internal_id: null,
    internal_id_kind: "VAR/1 receipt_id (urn:sha256:<hex>)",
    internal_hash: null,
    body_digest: null,
    internal_basis:
      "receipt_id = SHA-256 over the RFC 8785 canonical receipt envelope bytes (body + attestation), recomputed from parsed fields",
    carried_basis: "record_digest = SHA-256 over the exact carried bytes",
    checks_passed: 0,
    checks_total: 0,
    failed_checks: [],
    drift: [],
    issues: [],
  };
  if (recordBytes === undefined || recordBytes === null) return { ...base, issues: ["RECORD_BYTES_MISSING"] };
  if (!isObj(expectedIntent)) return { ...base, issues: ["EXPECTED_INTENT_MISSING"] };
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(recordBytes).toString("utf8"));
  } catch {
    return { ...base, outcome: "VERIFICATION_FAILED", issues: ["PROFILE_RECORD_INVALID"] };
  }
  if (!isObj(parsed.body) || !isObj(parsed.attestation)) {
    return { ...base, outcome: "VERIFICATION_FAILED", issues: ["VAR1_ENVELOPE_MISSING"] };
  }
  let envelopeHex;
  let bodyDigest;
  try {
    envelopeHex = sha256Hex(canonicalize({ body: parsed.body, attestation: parsed.attestation }));
    bodyDigest = "sha256:" + sha256Hex(canonicalize(parsed.body));
  } catch {
    return { ...base, outcome: "VERIFICATION_FAILED", issues: ["VAR1_CANONICALIZATION_FAILED"] };
  }
  const effectiveKeyring = keyring ?? pinnedKeyringFromRecord(parsed);
  if (!effectiveKeyring) return { ...base, outcome: "NOT_CHECKED", issues: ["KEYRING_UNAVAILABLE"] };
  const result = inspectReceipt({ bytes: recordBytes, expectedIntent, keyring: effectiveKeyring });
  const failed = result.checks.filter((c) => !c.ok).map((c) => c.name);
  const ok = result.outcome === "VERIFIED" && result.drift.length === 0 && failed.length === 0;
  return {
    ...base,
    ok,
    outcome: result.outcome,
    internal_id: "urn:sha256:" + envelopeHex,
    internal_hash: "sha256:" + envelopeHex,
    body_digest: bodyDigest,
    stored_body_digest: parsed.attestation.subject?.digest ?? null,
    key_status: result.keyStatus,
    signature_ok: result.signatureOk,
    checks_passed: result.checks.filter((c) => c.ok).length,
    checks_total: result.checks.length,
    failed_checks: failed,
    drift: result.drift.map((d) => d.field),
    issues: ok ? [] : failed.length > 0 ? failed : ["PROFILE_OUTCOME_" + result.outcome],
  };
}

/**
 * nachweis/v1 profile check over the holder-supplied export.
 *
 * `receiptId` is the 64-hex record hash the order event names. The resolver
 * recomputes every record reached through refId. The record id (ULID) and the
 * record hash are different values with different rules.
 */
export function checkNachweisProfile({ exportDoc, receiptId } = {}) {
  const base = {
    profile: "nachweis/v1",
    ok: false,
    codes: [],
    internal_id: null,
    internal_id_kind: "nachweis/v1 record id (ULID in the record's id field)",
    internal_hash: null,
    internal_hash_hex: null,
    internal_basis:
      "record hash = SHA-256 over the RFC 8785 canonical field array [prevHash, intent, decision, reasons, railRef, createdAt, rest], recomputed from fields",
    carried_basis: "record_digest = SHA-256 over the exact carried bytes",
    decision: null,
    intent: "NOT_CHECKED",
    drift: "NOT_CHECKED",
    issues: [],
  };
  if (!exportDoc || typeof receiptId !== "string" || !/^[0-9a-f]{64}$/.test(receiptId)) {
    return { ...base, codes: ["INVALID_INPUT"], issues: ["EXPORT_OR_RECEIPT_ID_MISSING"] };
  }
  const result = resolveNachweisExport(exportDoc, receiptId);
  return {
    ...base,
    ok: result.ok === true,
    codes: result.codes,
    internal_id: result.record?.id ?? null,
    internal_hash: "sha256:" + receiptId,
    internal_hash_hex: receiptId,
    internal_hash_status: result.record?.hash ?? null,
    decision: result.decision?.decision ?? null,
    intent: result.intent,
    drift: result.drift,
    issues: result.ok ? [] : result.codes.length > 0 ? result.codes : ["PROFILE_FAILED"],
  };
}

function parseMinorUnitsTwoDecimals(amount) {
  if (typeof amount !== "string") throw coded("UNSUPPORTED_AMOUNT", "amount must be a decimal string");
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(amount.trim());
  if (!match) throw coded("UNSUPPORTED_AMOUNT", "worked profile reads up to two decimal places");
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

/**
 * Map the profile record's execution fields into the settled_line shape used
 * by the record-link checker. The derivation is named so a reader can see it
 * is an adapter, not a claim about the record format.
 */
export function deriveSettledLine(profile, record) {
  if (profile === "VAR/1") {
    const execution = record?.body?.execution;
    if (!isObj(execution)) throw coded("SETTLED_LINE_UNAVAILABLE", "VAR/1 body.execution is required");
    const reference = execution.order_ref ?? execution.settlement_reference ?? execution.rail_ref;
    const settledLine = {
      amount_minor: execution.total_minor,
      asset: execution.currency,
      settlement_reference: reference,
    };
    if (!Number.isSafeInteger(settledLine.amount_minor) || typeof settledLine.asset !== "string" || typeof settledLine.settlement_reference !== "string") {
      throw coded("SETTLED_LINE_UNAVAILABLE", "VAR/1 execution lacks total_minor, currency or order_ref");
    }
    return {
      settled_line: settledLine,
      derivation: "VAR/1 body.execution: amount_minor=total_minor, asset=currency, settlement_reference=order_ref",
    };
  }
  if (profile === "nachweis/v1") {
    if (!isObj(record)) throw coded("SETTLED_LINE_UNAVAILABLE", "nachweis/v1 execution record is required");
    const reference = record.railRef ?? record.settlement_reference;
    if (typeof record.amount !== "string" || typeof record.currency !== "string" || typeof reference !== "string") {
      throw coded("SETTLED_LINE_UNAVAILABLE", "nachweis/v1 execution lacks amount, currency or railRef");
    }
    const settledLine = {
      amount_minor: parseMinorUnitsTwoDecimals(record.amount),
      asset: record.currency,
      settlement_reference: reference,
    };
    return {
      settled_line: settledLine,
      derivation: "nachweis/v1 execution: amount_minor=amount with 2 decimal minor units, asset=currency, settlement_reference=railRef",
    };
  }
  throw coded("PROFILE_UNKNOWN", "profile must be VAR/1 or nachweis/v1");
}

/**
 * Run the profile check on the fixture/record and the record-link check on the
 * exact carried bytes, then return one result with both verdicts named.
 *
 * input: {
 *   profile: "VAR/1" | "nachweis/v1",
 *   recordBytes: exact carried octets of the referenced record,
 *   expectedIntent?: verifier-held VAR/1 intent,
 *   keyring?: VAR/1 trust keyring,
 *   exportDoc?: nachweis/v1 export document,
 *   receiptId?: nachweis/v1 internal record hash (64 hex),
 *   session: { deal_id?, approved_terms, evidence? },
 *   evidence?: { deal_id?, record_digest?, terms_digest? },
 * }
 */
export function verifyProfileRecordLink(input = {}) {
  const base = {
    spec: PROFILE_LINK_SPEC,
    ok: false,
    verdict: "REJECTED",
    profile: null,
    carried_record_digest: null,
    internal_id: null,
    internal_hash: null,
    internal_id_kind: null,
    internal_basis: null,
    carried_equals_internal_hash: null,
    presented_record_digest: null,
    record_digest_matches: null,
    terms_digest_matches: null,
    settled_line: null,
    settled_line_derivation: null,
    settled_line_matches_approved: null,
    profile_check: null,
    link_verdict: null,
    link: null,
    issues: [],
    boundary: PROFILE_LINK_BOUNDARY,
  };
  if (!isObj(input)) return { ...base, verdict: "REJECTED_INPUT", issues: ["INPUT_NOT_OBJECT"] };
  const { profile } = input;
  if (profile !== "VAR/1" && profile !== "nachweis/v1") {
    return { ...base, verdict: "REJECTED_PROFILE_UNKNOWN", issues: ["PROFILE_UNKNOWN"] };
  }
  let carriedDigest = null;
  try {
    carriedDigest = computeRecordDigest(input.recordBytes);
  } catch (error) {
    return { ...base, profile, verdict: "REJECTED_INPUT", issues: [error.code ?? "INVALID_RECORD_BYTES"] };
  }

  let profileCheck;
  let recordForSettled;
  if (profile === "VAR/1") {
    profileCheck = checkVar1Profile({
      recordBytes: input.recordBytes,
      expectedIntent: input.expectedIntent,
      keyring: input.keyring,
    });
    try {
      recordForSettled = JSON.parse(Buffer.from(input.recordBytes).toString("utf8"));
    } catch {
      recordForSettled = null;
    }
  } else {
    profileCheck = checkNachweisProfile({ exportDoc: input.exportDoc, receiptId: input.receiptId });
    const records = Array.isArray(input.exportDoc) ? input.exportDoc : input.exportDoc?.records;
    const list = Array.isArray(records) ? records : [];
    recordForSettled = list.find((r) => r?.hash === input.receiptId && r?.kind === "execution") ?? list.find((r) => r?.hash === input.receiptId) ?? null;
  }

  let derived;
  try {
    derived = deriveSettledLine(profile, recordForSettled);
  } catch (error) {
    derived = { error: error.code ?? "SETTLED_LINE_DERIVATION_FAILED" };
  }

  const adapterRecord = derived.settled_line ? { settled_line: derived.settled_line } : {};
  const link = verifyRecordLink({
    session: input.session,
    evidence: input.evidence,
    record: adapterRecord,
    recordBytes: input.recordBytes,
  });

  const profileOk = profileCheck.ok === true;
  const internalHash = profileCheck.internal_hash ?? null;
  const carriedEqualsInternal = internalHash === null ? null : carriedDigest === internalHash;
  const issueList = [...link.issues, ...(derived.error ? [derived.error] : [])];
  if (!profileOk) issueList.push("PROFILE_CHECK_FAILED");

  let verdict = link.verdict;
  if (!profileOk && verdict === "CONFORMANT") verdict = "REJECTED_PROFILE_CHECK";
  const ok = profileOk && link.ok === true && !derived.error;

  return {
    ...base,
    ok,
    verdict,
    profile,
    carried_record_digest: carriedDigest,
    internal_id: profileCheck.internal_id,
    internal_hash: internalHash,
    internal_id_kind: profileCheck.internal_id_kind,
    internal_basis: profileCheck.internal_basis,
    carried_equals_internal_hash: carriedEqualsInternal,
    presented_record_digest: link.presented_record_digest,
    record_digest_matches: link.record_digest_matches,
    terms_digest_matches: link.terms_digest_matches,
    settled_line: derived.settled_line ?? null,
    settled_line_derivation: derived.derivation ?? null,
    settled_line_matches_approved: link.settled_line_matches_approved,
    profile_check: profileCheck,
    link_verdict: link.verdict,
    link,
    issues: issueList,
  };
}

export default verifyProfileRecordLink;
