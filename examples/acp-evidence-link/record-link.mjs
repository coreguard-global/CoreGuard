/**
 * ACP #340 record-link conformance checker (worked profile).
 *
 * `evidence.record_digest` is SHA-256 over the exact carried octets of the
 * referenced record. This module never re-canonicalizes or re-serializes the
 * record before hashing it. A format's own id or field hash stays separate.
 *
 * Conformance is two duties, not one:
 *   1. recompute record_digest over the exact carried octets and compare;
 *   2. resolve the session's approved terms, check the optional terms_digest,
 *      and compare the settled line's amount_minor and asset against them.
 * A matching digest never replaces step 2.
 *
 * `event_seq` and `prev_record_digest` expose gaps inside a presented chain.
 * They never prove the chain is complete: that needs a digest held by someone
 * other than the producer before the dispute, and this module names no witness.
 */
import { createHash } from "node:crypto";
import { computeApprovedTermsDigest } from "./evidence-link.mjs";

export const RECORD_LINK_SPEC = "CG-ACP-EVIDENCE-RECORD-LINK/1";

function normalizeDigest(value) {
  if (typeof value !== "string") return null;
  const raw = value.startsWith("sha256:") ? value.slice("sha256:".length) : value;
  return /^[0-9a-f]{64}$/i.test(raw) ? "sha256:" + raw.toLowerCase() : null;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}

/** SHA-256 over the exact carried octets. No parsing, normalizing or re-encoding. */
export function computeRecordDigest(recordBytes) {
  let bytes;
  if (typeof recordBytes === "string") bytes = Buffer.from(recordBytes, "utf8");
  else if (Buffer.isBuffer(recordBytes) || recordBytes instanceof Uint8Array) bytes = Buffer.from(recordBytes);
  else {
    const error = new Error("recordBytes must be a string, Buffer or Uint8Array");
    error.code = "INVALID_RECORD_BYTES";
    throw error;
  }
  return "sha256:" + createHash("sha256").update(bytes).digest("hex");
}

function readSettledLine(record) {
  if (!isPlainObject(record)) return { error: "SETTLED_RECORD_INVALID" };
  const line = record.settled_line;
  if (!isPlainObject(line)) return { error: "SETTLED_LINE_MISSING" };
  if (!Number.isSafeInteger(line.amount_minor)) return { error: "INVALID_SETTLED_AMOUNT" };
  if (!nonEmptyString(line.asset)) return { error: "INVALID_SETTLED_ASSET" };
  if (!nonEmptyString(line.settlement_reference)) return { error: "INVALID_SETTLED_SETTLEMENT_REFERENCE" };
  return {
    settledLine: {
      amount_minor: line.amount_minor,
      asset: line.asset,
      settlement_reference: line.settlement_reference,
    },
  };
}

/**
 * Verify a #340 evidence link plus the authorization comparison.
 *
 * `input`: {
 *   session: { deal_id?, approved_terms?, evidence? },
 *   evidence?: { deal_id?, record_digest?, terms_digest? }, // defaults to session.evidence
 *   record?: object | null,
 *   recordBytes?: string | Buffer | Uint8Array | null,
 * }
 *
 * `terms_digest` is checked with the worked profile
 * `CG-ACP-EVIDENCE-LINK/APPROVED-TERMS/1`; the SEP itself leaves the terms
 * commitment encoding to the session profile.
 */
export function verifyRecordLink(input) {
  const base = {
    spec: RECORD_LINK_SPEC,
    ok: false,
    verdict: "REJECTED",
    issues: [],
    presented_record_digest: null,
    carried_record_digest: null,
    record_digest_matches: null,
    approved_terms_digest: null,
    presented_terms_digest: null,
    terms_digest_matches: null,
    settled_line: null,
    settled_line_matches_approved: null,
    deal_id_matches: null,
    no_order: false,
    boundary:
      "A matching record_digest proves the referenced octets are unchanged. It does not prove the settled line equals the approved line; that comparison is part of conformance. event_seq and prev_record_digest show gaps inside a presented chain, not chain completeness.",
  };

  if (!isPlainObject(input)) return { ...base, verdict: "REJECTED_INPUT", issues: ["INPUT_NOT_OBJECT"] };
  const session = input.session;
  if (!isPlainObject(session)) return { ...base, verdict: "REJECTED_SESSION_MISSING", issues: ["SESSION_MISSING"] };

  const evidence = input.evidence !== undefined ? input.evidence : session.evidence;
  if (evidence !== undefined && !isPlainObject(evidence)) {
    return { ...base, verdict: "REJECTED_EVIDENCE_MISSING", issues: ["EVIDENCE_NOT_OBJECT"] };
  }
  const presentedRecordDigest = normalizeDigest(evidence?.record_digest);
  const issues = [];
  if (evidence?.record_digest !== undefined && !presentedRecordDigest) {
    issues.push("INVALID_RECORD_DIGEST");
  }

  const hasRecord = input.record !== undefined && input.record !== null;
  const hasBytes = input.recordBytes !== undefined && input.recordBytes !== null;
  if (!hasRecord && !hasBytes) {
    // Refusal or DENY with no order: the session may still carry deal_id and
    // record_digest so the refused attempt stays tied to the same deal.
    let dealMatches = null;
    if (evidence?.deal_id !== undefined && session.deal_id !== undefined) {
      dealMatches = evidence.deal_id === session.deal_id;
    }
    if (dealMatches === false) {
      return { ...base, no_order: true, deal_id_matches: false, verdict: "REJECTED_DEAL_ID_MISMATCH", issues: ["DEAL_ID_MISMATCH"] };
    }
    if (presentedRecordDigest) {
      return {
        ...base,
        no_order: true,
        deal_id_matches: dealMatches,
        presented_record_digest: presentedRecordDigest,
        verdict: "REFUSED_SESSION_LINK_RETAINED",
        issues: ["NO_ORDER_REFUSAL_RECORD_ABSENT"],
      };
    }
    return { ...base, no_order: true, deal_id_matches: dealMatches, verdict: "NO_ORDER_NO_LINK", issues: ["RECORD_MISSING"] };
  }
  if (!hasBytes) {
    return { ...base, verdict: "REJECTED_RECORD_BYTES_MISSING", issues: ["RECORD_BYTES_MISSING"] };
  }

  let carriedDigest = null;
  try {
    carriedDigest = computeRecordDigest(input.recordBytes);
  } catch (error) {
    return { ...base, verdict: "REJECTED_INPUT", issues: [error.code ?? "INVALID_RECORD_BYTES"] };
  }
  const recordDigestMatches = presentedRecordDigest !== null && presentedRecordDigest === carriedDigest;
  if (presentedRecordDigest === null && !issues.includes("INVALID_RECORD_DIGEST")) issues.push("RECORD_DIGEST_MISSING");
  if (presentedRecordDigest !== null && !recordDigestMatches) issues.push("RECORD_DIGEST_MISMATCH");

  let settled = { error: "SETTLED_RECORD_INVALID" };
  if (hasRecord) settled = readSettledLine(input.record);
  else if (isPlainObject(input.recordBytes) || typeof input.recordBytes === "string" || Buffer.isBuffer(input.recordBytes)) {
    try {
      settled = readSettledLine(JSON.parse(Buffer.from(input.recordBytes).toString("utf8")));
    } catch {
      settled = { error: "SETTLED_RECORD_INVALID" };
    }
  } else {
    settled = { error: "SETTLED_RECORD_INVALID" };
  }
  if (settled.error) issues.push(settled.error);

  let approvedTerms = null;
  let approvedTermsDigest = null;
  if (!isPlainObject(session.approved_terms)) {
    issues.push("APPROVED_TERMS_MISSING");
  } else {
    approvedTerms = session.approved_terms;
    try {
      approvedTermsDigest = computeApprovedTermsDigest(approvedTerms);
    } catch (error) {
      issues.push(error.code ?? "APPROVED_TERMS_INVALID");
    }
  }

  let presentedTermsDigest = null;
  let termsDigestMatches = null;
  if (evidence?.terms_digest !== undefined && evidence.terms_digest !== null) {
    presentedTermsDigest = normalizeDigest(evidence.terms_digest);
    if (!presentedTermsDigest) {
      issues.push("INVALID_TERMS_DIGEST");
    } else if (approvedTermsDigest) {
      termsDigestMatches = presentedTermsDigest === approvedTermsDigest;
      if (!termsDigestMatches) issues.push("TERMS_DIGEST_MISMATCH");
    }
  }

  let settledLineMatchesApproved = null;
  if (settled.settledLine && isPlainObject(approvedTerms)) {
    const amountMatches = settled.settledLine.amount_minor === approvedTerms.amount_minor;
    const assetMatches = settled.settledLine.asset === approvedTerms.asset;
    settledLineMatchesApproved = amountMatches && assetMatches;
    if (!amountMatches || !assetMatches) issues.push("SETTLED_LINE_DIFFERS_FROM_APPROVED");
  }

  let dealMatches = null;
  const deals = [session.deal_id, evidence?.deal_id, input.record?.deal_id].filter((v) => v !== undefined && v !== null);
  if (deals.length > 0) {
    dealMatches = deals.every((v) => v === deals[0]);
    if (!dealMatches) issues.push("DEAL_ID_MISMATCH");
  }

  let verdict = "REJECTED";
  if (issues.includes("INVALID_RECORD_DIGEST") || issues.includes("RECORD_DIGEST_MISSING")) verdict = "REJECTED_RECORD_DIGEST";
  else if (issues.includes("RECORD_DIGEST_MISMATCH")) verdict = "REJECTED_RECORD_DIGEST_MISMATCH";
  else if (issues.includes("RECORD_BYTES_MISSING")) verdict = "REJECTED_RECORD_BYTES_MISSING";
  else if (issues.includes("INVALID_TERMS_DIGEST")) verdict = "REJECTED_TERMS_DIGEST_INVALID";
  else if (issues.includes("TERMS_DIGEST_MISMATCH")) verdict = "REJECTED_TERMS_DIGEST_MISMATCH";
  else if (issues.includes("APPROVED_TERMS_MISSING") || issues.includes("APPROVED_TERMS_INVALID")) verdict = "REJECTED_APPROVED_TERMS";
  else if (issues.includes("DEAL_ID_MISMATCH")) verdict = "REJECTED_DEAL_ID_MISMATCH";
  else if (issues.includes("SETTLED_LINE_DIFFERS_FROM_APPROVED")) verdict = "REJECTED_SETTLED_LINE_DIFFERS_FROM_APPROVED";
  else if (issues.length === 0 && recordDigestMatches && settledLineMatchesApproved) verdict = "CONFORMANT";

  const ok = issues.length === 0 && recordDigestMatches === true && settledLineMatchesApproved === true && dealMatches !== false;

  return {
    ...base,
    ok,
    verdict,
    issues,
    presented_record_digest: presentedRecordDigest,
    carried_record_digest: carriedDigest,
    record_digest_matches: recordDigestMatches,
    approved_terms_digest: approvedTermsDigest,
    presented_terms_digest: presentedTermsDigest,
    terms_digest_matches: termsDigestMatches,
    settled_line: settled.settledLine ?? null,
    settled_line_matches_approved: settledLineMatchesApproved,
    deal_id_matches: dealMatches,
  };
}

function normalizeEntryDigest(value) {
  return normalizeDigest(value);
}

/**
 * Inspect a presented chain via optional event_seq and prev_record_digest.
 * Gap detection only: `completeness_proven` is always false here.
 *
 * `entries`: array of { bytes, record? } in presented order. When `record` is
 * omitted, the carried bytes are parsed as JSON. Each record carries deal_id,
 * event_seq, and prev_record_digest (null/absent on the first presented item),
 * plus settled_line or refusal evidence.
 */
export function verifyPresentedChain(entries) {
  const issues = [];
  const normalized = [];
  const gaps = [];
  if (!Array.isArray(entries) || entries.length === 0) {
    return {
      spec: RECORD_LINK_SPEC,
      chain_consistent: false,
      gap_detected: false,
      gaps: [],
      entries: [],
      completeness_proven: false,
      issues: ["CHAIN_EMPTY"],
      completeness_note:
        "event_seq and prev_record_digest show a gap inside a presented chain; they never prove the chain is complete. Completeness up to record N needs a digest of N or a later record held by someone other than the producer before the dispute, and this extension names no such party.",
    };
  }
  for (const entry of entries) {
    if (!isPlainObject(entry) || (entry.bytes === undefined && entry.record === undefined)) {
      issues.push("CHAIN_ENTRY_INVALID");
      continue;
    }
    let record = entry.record;
    if (!isPlainObject(record)) {
      try {
        record = JSON.parse(Buffer.from(entry.bytes).toString("utf8"));
      } catch {
        issues.push("CHAIN_RECORD_INVALID");
        continue;
      }
    }
    let digest = null;
    if (entry.bytes !== undefined) {
      try {
        digest = computeRecordDigest(entry.bytes);
      } catch {
        issues.push("CHAIN_RECORD_BYTES_INVALID");
        continue;
      }
    }
    if (!Number.isSafeInteger(record.event_seq) || record.event_seq < 1) {
      issues.push("INVALID_EVENT_SEQ");
      continue;
    }
    if (digest && record.record_digest !== undefined && normalizeDigest(record.record_digest) !== digest) {
      issues.push("CHAIN_RECORD_DIGEST_MISMATCH");
    }
    normalized.push({
      deal_id: record.deal_id ?? null,
      event_seq: record.event_seq,
      prev_record_digest: record.prev_record_digest ?? null,
      record_digest: digest ?? normalizeDigest(record.record_digest),
    });
  }

  if (normalized.length === 0) {
    return {
      spec: RECORD_LINK_SPEC,
      chain_consistent: false,
      gap_detected: false,
      gaps: [],
      entries: [],
      completeness_proven: false,
      issues: issues.length > 0 ? issues : ["CHAIN_EMPTY"],
      completeness_note:
        "event_seq and prev_record_digest show a gap inside a presented chain; they never prove the chain is complete. Completeness up to record N needs a digest of N or a later record held by someone other than the producer before the dispute, and this extension names no such party.",
    };
  }

  const dealIds = new Set(normalized.map((e) => e.deal_id));
  if (dealIds.size > 1) issues.push("CHAIN_DEAL_MISMATCH");
  for (let i = 1; i < normalized.length; i++) {
    const prev = normalized[i - 1];
    const cur = normalized[i];
    if (cur.event_seq <= prev.event_seq) issues.push("EVENT_SEQ_NOT_INCREASING");
    else if (cur.event_seq !== prev.event_seq + 1) {
      gaps.push({ after_event_seq: prev.event_seq, before_event_seq: cur.event_seq, missing_count: cur.event_seq - prev.event_seq - 1 });
    }
    if (cur.prev_record_digest === null) issues.push("PREV_RECORD_DIGEST_MISSING");
    else if (prev.record_digest && normalizeEntryDigest(cur.prev_record_digest) !== prev.record_digest) {
      issues.push("PREV_RECORD_DIGEST_MISMATCH");
    }
  }
  const gapDetected = gaps.length > 0;
  const chainConsistent = issues.length === 0 && !gapDetected;
  return {
    spec: RECORD_LINK_SPEC,
    chain_consistent: chainConsistent,
    gap_detected: gapDetected,
    gaps,
    entries: normalized,
    completeness_proven: false,
    issues,
    completeness_note:
      "event_seq and prev_record_digest show a gap inside a presented chain; they never prove the chain is complete. Completeness up to record N needs a digest of N or a later record held by someone other than the producer before the dispute, and this extension names no such party.",
  };
}
