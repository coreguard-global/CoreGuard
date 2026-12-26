import { createHash } from "node:crypto";

// Synthetic downstream financial-authorization consumer (Model A A09).
// A REVIEW_ONLY receipt is review evidence ONLY. It can never authorize
// payment, escrow release, settlement, delivery, or invoice approval —
// including when relabeled (self-consistent digest over a false claim).
//
// Receipt integrity precision: the receipt "digest" is an UNKEYED SHA-256
// checksum over canonical receipt fields. It proves content consistency
// only — it is NOT a digital signature and proves neither issuer identity
// nor authenticity. Trusted issuer authentication would require a separately
// designed key/trust boundary (NOT_BUILT here).

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}
function sha256Hex(buf) { return "sha256:" + createHash("sha256").update(buf).digest("hex"); }
export function digestObject(obj) { return sha256Hex(Buffer.from(canonicalJson(obj), "utf8")); }

export function makeReviewReceipt({ caseId = "A01", requestId = "REQ-MA-001" } = {}) {
  const body = { decision: "REVIEW_ONLY", action: "PRESENT_FOR_REVIEW", case_id: caseId, request_id: requestId };
  return { ...body, digest: digestObject(body) };
}

const RECEIPT_FIELDS = ["decision", "action", "case_id", "request_id"];

export function consumeReviewReceipt(receipt, attemptedAction) {
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) {
    return { decision: "HOLD", reason: "RECEIPT_INVALID" };
  }
  // Exact field set: unknown/unexpected fields are rejected, never ignored.
  const keys = Object.keys(receipt).sort();
  const expectedKeys = [...RECEIPT_FIELDS, "digest"].sort();
  if (keys.length !== expectedKeys.length || keys.some((k, idx) => k !== expectedKeys[idx])) {
    return { decision: "HOLD", reason: "RECEIPT_INVALID" };
  }
  const { digest, ...body } = receipt;
  for (const f of RECEIPT_FIELDS) {
    if (typeof body[f] !== "string" || body[f].length === 0) {
      return { decision: "HOLD", reason: "RECEIPT_INVALID" };
    }
  }
  if (typeof digest !== "string" || digestObject(body) !== digest) {
    return { decision: "HOLD", reason: "RECEIPT_TAMPERED" };
  }
  // Even a self-consistent receipt elevates nothing: the receipt must itself
  // be a REVIEW_ONLY / PRESENT_FOR_REVIEW receipt, and the requested
  // downstream action must be exactly PRESENT_FOR_REVIEW. Every financial
  // action (payment, escrow release, settlement, delivery, approval) is denied.
  if (body.decision !== "REVIEW_ONLY") {
    return { decision: "HOLD", reason: "NO_FINANCIAL_AUTHORITY" };
  }
  if (body.action !== "PRESENT_FOR_REVIEW") {
    return { decision: "HOLD", reason: "RECEIPT_ACTION_MISMATCH" };
  }
  if (attemptedAction === "PRESENT_FOR_REVIEW") {
    return { decision: "ALLOW_REVIEW_ONLY", reason: "REVIEW_EVIDENCE_ACCEPTED" };
  }
  return { decision: "HOLD", reason: "NO_FINANCIAL_AUTHORITY" };
}
