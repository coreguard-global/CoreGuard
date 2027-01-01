/**
 * prepayment-boundary-rows.mjs -- CG-X402-PREPAY-BOUNDARY-ROWS/1.
 *
 * Publication view over the CG-X402-PREPAY-BOUNDARY/1 results, shaped to the
 * five rows named in x402 #4253 comment 8240572723:
 *
 *   1. no-accepted-keys-not-applied
 *   2. unlisted-issuer-rejected
 *   3. fulfilment-claim-out-of-scope
 *   4. layers-never-borrow
 *   5. disagreements-published-beside-matches
 *
 * The view only reads evaluated results. It does not add trust, does not read
 * a chain or wallet, and does not turn VERIFIED or PASS into a safety claim.
 * VERIFIED != SAFE; PASS != SAFE.
 */

export const PB_ROWS_SPEC = "CG-X402-PREPAY-BOUNDARY-ROWS/1";

export const PB_FIVE_ROWS = Object.freeze([
  "no-accepted-keys-not-applied",
  "unlisted-issuer-rejected",
  "fulfilment-claim-out-of-scope",
  "layers-never-borrow",
  "disagreements-published-beside-matches",
]);

function sortedCodes(result) {
  return Array.isArray(result?.codes) ? [...result.codes].sort() : [];
}

function pickReport(result) {
  const report = result?.agent_report ?? {};
  return {
    claim: report.claim ?? null,
    status: report.status ?? "ABSENT",
    agrees_with_payment_observation: report.agrees_with_payment_observation ?? null,
    report_omits_transaction_id: report.report_omits_transaction_id === true,
  };
}

/**
 * Build the publication view from evaluated results keyed by caseId.
 * The result is deterministic: case order is the input key order and row
 * order is PB_FIVE_ROWS.
 */
export function buildPrepaymentRows(results = {}) {
  const entries = Object.entries(results);
  const get = (id) => results[id];

  const notApplied = get("accepted-keys-not-configured");
  const notAppliedRow = {
    row: "no-accepted-keys-not-applied",
    rule: "no accepted keys configured means NOT_APPLIED; no issuer is trusted by default",
    caseIds: ["accepted-keys-not-configured"],
    observed: notApplied
      ? {
          verdict: notApplied.verdict,
          status: notApplied.prepayment?.status ?? null,
          policy_applied: notApplied.prepayment?.policy_applied ?? null,
          accepted_keys_configured: notApplied.prepayment?.accepted_keys_configured ?? null,
          accepted_by_buyer_policy: notApplied.receipt?.accepted_by_buyer_policy ?? null,
          conditions_verified_before_payment: notApplied.prepayment?.conditions_verified_before_payment ?? null,
        }
      : null,
    match: Boolean(
      notApplied
      && notApplied.verdict === "NOT_APPLIED"
      && notApplied.prepayment?.status === "POLICY_NOT_APPLIED_NO_ACCEPTED_KEYS"
      && notApplied.prepayment?.policy_applied === false
      && notApplied.prepayment?.accepted_keys_configured === false
      && notApplied.receipt?.accepted_by_buyer_policy === null
      && notApplied.prepayment?.conditions_verified_before_payment === false
    ),
  };

  const unlisted = get("issuer-key-outside-accepted-keys");
  const unlistedRow = {
    row: "unlisted-issuer-rejected",
    rule: "a valid signature from an issuer outside the buyer's acceptedKeys is rejected; signature validity and issuer acceptance are separate findings",
    caseIds: ["issuer-key-outside-accepted-keys"],
    observed: unlisted
      ? {
          verdict: unlisted.verdict,
          status: unlisted.prepayment?.status ?? null,
          signature: unlisted.receipt?.signature ?? null,
          key_in_accepted_keys: unlisted.receipt?.key_in_accepted_keys ?? null,
          accepted_by_buyer_policy: unlisted.receipt?.accepted_by_buyer_policy ?? null,
          codes: sortedCodes(unlisted),
        }
      : null,
    match: Boolean(
      unlisted
      && unlisted.verdict === "REJECTED"
      && unlisted.prepayment?.status === "PRECHECK_REJECTED_KEY_NOT_ACCEPTED"
      && unlisted.receipt?.signature === "VALID"
      && unlisted.receipt?.key_in_accepted_keys === false
      && unlisted.receipt?.accepted_by_buyer_policy === false
      && sortedCodes(unlisted).includes("ISSUER_KEY_NOT_ACCEPTED")
    ),
  };

  const scope = get("receipt-claims-fulfilment-out-of-scope");
  const scopeRow = {
    row: "fulfilment-claim-out-of-scope",
    rule: "a receipt that claims fulfilment is refused even when its signature and issuer key are accepted",
    caseIds: ["receipt-claims-fulfilment-out-of-scope"],
    observed: scope
      ? {
          verdict: scope.verdict,
          status: scope.prepayment?.status ?? null,
          scope_ok: scope.receipt?.scope_ok ?? null,
          fulfilment_claims: scope.receipt?.fulfilment_claims ?? [],
          fulfilment_status: scope.fulfilment?.status ?? null,
          codes: sortedCodes(scope),
        }
      : null,
    match: Boolean(
      scope
      && scope.verdict === "REJECTED"
      && scope.prepayment?.status === "PRECHECK_REJECTED_SCOPE_VIOLATION"
      && scope.receipt?.scope_ok === false
      && scope.fulfilment?.status === "NOT_ESTABLISHED"
      && sortedCodes(scope).includes("RECEIPT_CLAIMS_FULFILMENT_OUT_OF_SCOPE")
    ),
  };

  const borrowViolations = [];
  for (const [caseId, r] of entries) {
    const checks = [
      ["prepayment.establishes_settlement", r?.prepayment?.establishes_settlement === false],
      ["prepayment.establishes_fulfilment", r?.prepayment?.establishes_fulfilment === false],
      ["payment.established_by_receipt", r?.payment?.established_by_receipt === false],
      ["payment.established_by_agent_report", r?.payment?.established_by_agent_report === false],
      ["payment.chain_verified_by_this_profile", r?.payment?.chain_verified_by_this_profile === false],
      ["agent_report.authoritative", r?.agent_report?.authoritative === false],
      ["fulfilment.established_by_prepayment_receipt", r?.fulfilment?.established_by_prepayment_receipt === false],
      ["fulfilment.established_by_payment_observation", r?.fulfilment?.established_by_payment_observation === false],
      ["fulfilment.established_by_agent_report", r?.fulfilment?.established_by_agent_report === false],
      ["fulfilment.verified_by_this_profile", r?.fulfilment?.verified_by_this_profile === false],
    ];
    for (const [field, ok] of checks) {
      if (!ok) borrowViolations.push(`${caseId}:${field}`);
    }
  }
  const layersRow = {
    row: "layers-never-borrow",
    rule: "receipt verification, payment observation and agent self-report are separate; none fills another's gap and none establishes fulfilment",
    caseIds: entries.map(([caseId]) => caseId),
    observed: {
      cases_checked: entries.length,
      borrowed_layer_fields: borrowViolations,
    },
    match: entries.length > 0 && borrowViolations.length === 0,
  };

  const matches = [];
  const disagreements = [];
  const absent = [];
  const besideMatches = entries.map(([caseId, r]) => {
    const report = pickReport(r);
    const row = {
      caseId,
      prepayment_verdict: r?.verdict ?? null,
      payment_status: r?.payment?.status ?? null,
      report_claim: report.claim,
      report_status: report.status,
      agrees_with_payment_observation: report.agrees_with_payment_observation,
    };
    if (report.status === "DISAGREES_WITH_PAYMENT_OBSERVATION") {
      disagreements.push(row);
    } else if (report.status === "AGREES_WITH_PAYMENT_OBSERVATION") {
      matches.push(row);
    } else {
      absent.push(row);
    }
    return row;
  });
  const besideRow = {
    row: "disagreements-published-beside-matches",
    rule: "agent-report disagreements are published beside matches in one table; neither rewrites payment status",
    caseIds: entries.map(([caseId]) => caseId),
    observed: {
      matches,
      disagreements,
      absent,
    },
    match: disagreements.length > 0 && matches.length > 0,
  };

  return Object.freeze({
    spec: PB_ROWS_SPEC,
    source_spec: "CG-X402-PREPAY-BOUNDARY/1",
    boundary:
      "Publication view only: matches and disagreements are shown side by side. It adds no trust and no safety claim. VERIFIED != SAFE; PASS != SAFE.",
    rowCount: PB_FIVE_ROWS.length,
    rows: Object.freeze([notAppliedRow, unlistedRow, scopeRow, layersRow, besideRow]),
    besideMatches: Object.freeze(besideMatches),
  });
}

export default buildPrepaymentRows;
