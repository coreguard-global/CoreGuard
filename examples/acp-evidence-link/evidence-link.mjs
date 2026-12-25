/**
 * ACP evidence-link verifier for the shape discussed in ACP #340.
 *
 * The three-field shape binds the settled record only:
 *   agent, principal, settled_line (amount_minor, asset, settlement_reference)
 *
 * The four-field shape adds the checkout session's approved-terms digest:
 *   agent, principal, settled_line, approved_terms_digest
 *
 * Recomputation is necessary but not sufficient for authorization. The
 * verifier must also compare the settled line with the approved terms derived
 * from the session. A fourth input does not replace that comparison.
 *
 * Canonical input is RFC 8785 JCS. Digests are domain-separated SHA-256.
 */
import { canonicalizeJcs, sha256Hex } from "../var1-offline-assurance/rfc8785-jcs.mjs";

export const EVIDENCE_LINK_SPEC = "CG-ACP-EVIDENCE-LINK/1";
export const EVIDENCE_LINK_DOMAIN_PREFIX = "CG-ACP-EVIDENCE-LINK/1\u0000";
export const APPROVED_TERMS_DOMAIN_PREFIX = "CG-ACP-EVIDENCE-LINK/APPROVED-TERMS/1\u0000";

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function nonEmptyString(value, code) {
  if (typeof value !== "string" || value.length === 0) fail(code, `${code.replace(/^INVALID_/, "").toLowerCase()} must be a non-empty string`);
  return value;
}

function normalizeDigest(value) {
  if (typeof value !== "string") return null;
  const raw = value.startsWith("sha256:") ? value.slice("sha256:".length) : value;
  return /^[0-9a-f]{64}$/i.test(raw) ? "sha256:" + raw.toLowerCase() : null;
}

function requireDigest(value, code) {
  const normalized = normalizeDigest(value);
  if (!normalized) fail(code, "digest must be sha256:<64 hex>");
  return normalized;
}

function domainDigest(prefix, value) {
  const bytes = Buffer.concat([Buffer.from(prefix, "utf8"), Buffer.from(canonicalizeJcs(value), "utf8")]);
  return "sha256:" + sha256Hex(bytes);
}

/** Extract only the three settled fields from the settlement record. */
export function settledLineFromRecord(settled) {
  if (!settled || typeof settled !== "object" || Array.isArray(settled)) fail("SETTLED_RECORD_MISSING", "settled record is required");
  const line = settled.settled_line;
  if (!line || typeof line !== "object" || Array.isArray(line)) fail("SETTLED_LINE_MISSING", "settled_line is required");
  if (!Number.isSafeInteger(line.amount_minor)) fail("INVALID_SETTLED_AMOUNT", "settled amount_minor must be a safe integer");
  nonEmptyString(line.asset, "INVALID_SETTLED_ASSET");
  nonEmptyString(line.settlement_reference, "INVALID_SETTLED_SETTLEMENT_REFERENCE");
  nonEmptyString(settled.agent, "INVALID_SETTLED_AGENT");
  nonEmptyString(settled.principal, "INVALID_SETTLED_PRINCIPAL");
  return {
    agent: settled.agent,
    principal: settled.principal,
    settled_line: {
      amount_minor: line.amount_minor,
      asset: line.asset,
      settlement_reference: line.settlement_reference,
    },
  };
}

/** SHA-256 of the approved-terms object, domain-separated and JCS-encoded. */
export function computeApprovedTermsDigest(approvedTerms) {
  if (!approvedTerms || typeof approvedTerms !== "object" || Array.isArray(approvedTerms)) {
    fail("APPROVED_TERMS_MISSING", "approved_terms must be an object");
  }
  if (!Number.isSafeInteger(approvedTerms.amount_minor)) fail("INVALID_APPROVED_AMOUNT", "approved amount_minor must be a safe integer");
  nonEmptyString(approvedTerms.asset, "INVALID_APPROVED_ASSET");
  return domainDigest(APPROVED_TERMS_DOMAIN_PREFIX, approvedTerms);
}

/**
 * Recompute the evidence link from the settled record. When
 * `approvedTermsDigest` is supplied, it becomes the fourth input.
 */
export function computeEvidenceLink(settled, approvedTermsDigest = null) {
  const base = settledLineFromRecord(settled);
  const preimage = approvedTermsDigest === null
    ? base
    : { ...base, approved_terms_digest: requireDigest(approvedTermsDigest, "INVALID_APPROVED_TERMS_DIGEST") };
  const digest = domainDigest(EVIDENCE_LINK_DOMAIN_PREFIX, preimage);
  return {
    spec: EVIDENCE_LINK_SPEC,
    fields: Object.keys(preimage),
    digest,
    ...(approvedTermsDigest === null ? {} : { approved_terms_digest: normalizeDigest(approvedTermsDigest) }),
  };
}

/**
 * Verify a presented link and the authorization comparison.
 *
 * `input`: { session, settled, link }
 * `link` may be a digest string (three-field mode) or an object
 * `{ digest, approved_terms_digest }` (four-field mode).
 *
 * `options.requireApprovedTermsBinding` defaults to true: a three-field link
 * can be settled-state-consistent and still not be accepted as authorization
 * evidence.
 */
export function verifyEvidenceLink(input, options = {}) {
  const requireBinding = options.requireApprovedTermsBinding !== false;
  const issues = [];
  const baseResult = {
    spec: EVIDENCE_LINK_SPEC,
    settled_link_consistent: false,
    approved_terms_bound_in_link: false,
    approved_terms_digest_matches_session: null,
    settled_line_matches_approved: null,
    authorization_bound: false,
    ok: false,
  };

  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ...baseResult, issues: ["INPUT_NOT_OBJECT"], verdict: "REJECTED_INPUT" };
  }
  const { session, settled, link } = input;
  if (!session || typeof session !== "object" || Array.isArray(session)) {
    return { ...baseResult, issues: ["SESSION_MISSING"], verdict: "REJECTED_SESSION_MISSING" };
  }
  if (!settled || typeof settled !== "object" || Array.isArray(settled)) {
    return { ...baseResult, issues: ["SESSION_NOT_SETTLED_NO_EVIDENCE_LINK"], verdict: "REJECTED_NOT_SETTLED" };
  }

  let settledFields;
  try {
    settledFields = settledLineFromRecord(settled);
  } catch (error) {
    return { ...baseResult, issues: [error.code ?? "SETTLED_RECORD_INVALID"], verdict: "REJECTED_SETTLED_RECORD_INVALID" };
  }

  // Compute the approved-terms digest first, so a bare four-field link digest
  // can be tested against the session's approved terms.
  let computedApprovedDigest = null;
  let approvedTerms = null;
  let settledLineMatchesApproved = null;
  let approvedTermsDigestMatchesSession = null;
  if (session.approved_terms !== undefined) {
    try {
      approvedTerms = session.approved_terms;
      computedApprovedDigest = computeApprovedTermsDigest(approvedTerms);
    } catch (error) {
      issues.push(error.code ?? "APPROVED_TERMS_INVALID");
    }
  } else {
    issues.push("APPROVED_TERMS_MISSING");
  }

  const linkObject = typeof link === "string" ? { digest: link } : link;
  let presentedDigest = null;
  if (!linkObject || typeof linkObject !== "object" || Array.isArray(linkObject)) {
    issues.push("EVIDENCE_LINK_MISSING");
  } else {
    presentedDigest = normalizeDigest(linkObject.digest);
    if (!presentedDigest) issues.push("EVIDENCE_LINK_DIGEST_INVALID");
  }

  let presentedApprovedDigest = null;
  let invalidApprovedDigest = false;
  if (linkObject && linkObject.approved_terms_digest !== undefined && linkObject.approved_terms_digest !== null) {
    presentedApprovedDigest = normalizeDigest(linkObject.approved_terms_digest);
    if (!presentedApprovedDigest) {
      invalidApprovedDigest = true;
      issues.push("INVALID_APPROVED_TERMS_DIGEST");
    }
  }

  const threeFieldDigest = computeEvidenceLink(settled).digest;
  let mode = "three_field";
  let recomputedDigest = threeFieldDigest;
  let settledLinkConsistent = false;
  let approvedTermsBoundInLink = false;
  if (presentedApprovedDigest) {
    mode = "four_field";
    recomputedDigest = computeEvidenceLink(settled, presentedApprovedDigest).digest;
    settledLinkConsistent = presentedDigest !== null && presentedDigest === recomputedDigest;
    if (computedApprovedDigest) {
      approvedTermsDigestMatchesSession = presentedApprovedDigest === computedApprovedDigest;
      if (!approvedTermsDigestMatchesSession) issues.push("APPROVED_TERMS_DIGEST_MISMATCH");
    }
    approvedTermsBoundInLink = approvedTermsDigestMatchesSession === true;
  } else if (presentedDigest !== null && computedApprovedDigest !== null && presentedDigest !== threeFieldDigest) {
    const fourFieldWithSession = computeEvidenceLink(settled, computedApprovedDigest).digest;
    if (presentedDigest === fourFieldWithSession) {
      mode = "four_field";
      recomputedDigest = fourFieldWithSession;
      settledLinkConsistent = true;
      approvedTermsDigestMatchesSession = true;
      approvedTermsBoundInLink = true;
    }
  } else {
    settledLinkConsistent = presentedDigest !== null && presentedDigest === threeFieldDigest;
  }
  if (presentedDigest !== null && !invalidApprovedDigest && !settledLinkConsistent) {
    issues.push("EVIDENCE_LINK_DIGEST_MISMATCH");
  }

  if (options.pinnedApprovedTermsDigest !== undefined && options.pinnedApprovedTermsDigest !== null) {
    const pinned = normalizeDigest(options.pinnedApprovedTermsDigest);
    if (!pinned) issues.push("PINNED_APPROVED_TERMS_DIGEST_INVALID");
    else if (!computedApprovedDigest || computedApprovedDigest !== pinned) issues.push("APPROVED_TERMS_NOT_PINNED");
  }

  if (approvedTerms) {
    const amountMatches = settledFields.settled_line.amount_minor === approvedTerms.amount_minor;
    const assetMatches = settledFields.settled_line.asset === approvedTerms.asset;
    let dealMatches = true;
    if (session.deal_id !== undefined && settled.deal_id !== undefined) dealMatches = session.deal_id === settled.deal_id;
    settledLineMatchesApproved = amountMatches && assetMatches && dealMatches;
    if (!amountMatches || !assetMatches) issues.push("SETTLED_LINE_DIFFERS_FROM_APPROVED");
    if (!dealMatches) issues.push("DEAL_ID_MISMATCH");
  }

  if (mode !== "four_field" && requireBinding) issues.push("APPROVED_TERMS_NOT_BOUND");

  const authorizationBound =
    settledLinkConsistent === true &&
    settledLineMatchesApproved === true &&
    approvedTermsBoundInLink === true;
  const ok = issues.length === 0 && authorizationBound && (!requireBinding || approvedTermsBoundInLink);

  let verdict;
  if (!settledLinkConsistent) verdict = "REJECTED_LINK_MISMATCH";
  else if (settledLineMatchesApproved === false) verdict = "REJECTED_SETTLED_LINE_DIFFERS_FROM_APPROVED";
  else if (mode !== "four_field") verdict = "SETTLED_LINK_CONSISTENT_AUTHORIZATION_UNBOUND";
  else if (approvedTermsDigestMatchesSession !== true) verdict = "REJECTED_APPROVED_TERMS_DIGEST_MISMATCH";
  else if (ok) verdict = "AUTHORIZATION_BOUND";
  else verdict = "REJECTED";

  return {
    ...baseResult,
    mode,
    presented_digest: presentedDigest,
    presented_approved_terms_digest: presentedApprovedDigest,
    recomputed_digest: recomputedDigest,
    recomputed_three_field_digest: threeFieldDigest,
    settled_fields: settledFields,
    settled_link_consistent: settledLinkConsistent,
    approved_terms_bound_in_link: approvedTermsBoundInLink,
    approved_terms_digest_matches_session: approvedTermsDigestMatchesSession,
    settled_line_matches_approved: settledLineMatchesApproved,
    authorization_bound: authorizationBound,
    ok,
    issues,
    verdict,
    boundary:
      "Recomputation proves the presented link matches the settled record and, in four-field mode, the approved-terms digest carried in the link. It does not prove the settled line equals the buyer-approved line unless the verifier also compares those fields. A three-field link is settled-state evidence, not authorization evidence.",
  };
}
