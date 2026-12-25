#!/usr/bin/env node
/**
 * Runnable comparison for ACP #340 evidence links.
 *
 * Shows:
 *   1. a three-field link can recompute from the settled record yet not bind
 *      the buyer's approved terms;
 *   2. the exact counterexample 1OF1Research asked for: a matching three-field
 *      link whose settled line differs from the approved line;
 *   3. a four-field link that binds approved terms and passes when the settled
 *      line matches;
 *   4. a four-field link with a changed settled line still fails, because the
 *      verifier must compare the settled line with the approved terms.
 */
import assert from "node:assert/strict";
import {
  computeApprovedTermsDigest,
  computeEvidenceLink,
  verifyEvidenceLink,
} from "./evidence-link.mjs";

const session = {
  deal_id: "deal_demo_340",
  approved_terms: {
    deal_id: "deal_demo_340",
    amount_minor: 12900,
    asset: "USD",
    payee: "merchant_demo",
  },
};

const settledSame = {
  deal_id: "deal_demo_340",
  agent: "agent_demo",
  principal: "buyer_demo",
  settled_line: {
    amount_minor: 12900,
    asset: "USD",
    settlement_reference: "rail:settlement:demo-0001",
  },
  session_claim: { amount_minor: 12900, note: "ignored: session's own account" },
};

const settledChanged = {
  deal_id: "deal_demo_340",
  agent: "agent_demo",
  principal: "buyer_demo",
  settled_line: {
    amount_minor: 22900,
    asset: "USD",
    settlement_reference: "rail:settlement:demo-0002",
  },
  session_claim: { amount_minor: 12900, note: "ignored: session still claims the approved amount" },
};

const approvedDigest = computeApprovedTermsDigest(session.approved_terms);
const threeSame = computeEvidenceLink(settledSame);
const threeChanged = computeEvidenceLink(settledChanged);
const fourSame = computeEvidenceLink(settledSame, approvedDigest);
const fourChanged = computeEvidenceLink(settledChanged, approvedDigest);

const cases = [
  {
    name: "three-field, approved line",
    input: { session, settled: settledSame, link: threeSame.digest },
    expect: {
      verdict: "SETTLED_LINK_CONSISTENT_AUTHORIZATION_UNBOUND",
      settled_link_consistent: true,
      settled_line_matches_approved: true,
      authorization_bound: false,
      ok: false,
      issue: "APPROVED_TERMS_NOT_BOUND",
    },
  },
  {
    name: "three-field counterexample, settled line changed",
    input: { session, settled: settledChanged, link: threeChanged.digest },
    expect: {
      verdict: "REJECTED_SETTLED_LINE_DIFFERS_FROM_APPROVED",
      settled_link_consistent: true,
      settled_line_matches_approved: false,
      authorization_bound: false,
      ok: false,
      issue: "SETTLED_LINE_DIFFERS_FROM_APPROVED",
    },
  },
  {
    name: "four-field, approved line",
    input: { session, settled: settledSame, link: fourSame },
    expect: {
      verdict: "AUTHORIZATION_BOUND",
      mode: "four_field",
      settled_link_consistent: true,
      approved_terms_digest_matches_session: true,
      settled_line_matches_approved: true,
      authorization_bound: true,
      ok: true,
    },
  },
  {
    name: "four-field counterexample, settled line changed",
    input: { session, settled: settledChanged, link: fourChanged },
    expect: {
      verdict: "REJECTED_SETTLED_LINE_DIFFERS_FROM_APPROVED",
      mode: "four_field",
      settled_link_consistent: true,
      approved_terms_digest_matches_session: true,
      settled_line_matches_approved: false,
      authorization_bound: false,
      ok: false,
      issue: "SETTLED_LINE_DIFFERS_FROM_APPROVED",
    },
  },
  {
    name: "four-field bare digest, approved line",
    input: { session, settled: settledSame, link: fourSame.digest },
    expect: {
      verdict: "AUTHORIZATION_BOUND",
      mode: "four_field",
      settled_link_consistent: true,
      authorization_bound: true,
      ok: true,
    },
  },
  {
    name: "approved session, no settled record",
    input: { session, settled: null, link: null },
    expect: {
      verdict: "REJECTED_NOT_SETTLED",
      settled_link_consistent: false,
      authorization_bound: false,
      ok: false,
      issue: "SESSION_NOT_SETTLED_NO_EVIDENCE_LINK",
    },
  },
];

const output = [];
for (const [index, item] of cases.entries()) {
  const verdict = verifyEvidenceLink(item.input);
  assert.equal(verdict.verdict, item.expect.verdict, `${item.name}: verdict ${verdict.verdict} issues ${verdict.issues.join(",")}`);
  for (const [key, value] of Object.entries(item.expect)) {
    if (key === "verdict" || key === "issue") continue;
    assert.equal(verdict[key], value, `${item.name}: ${key}=${JSON.stringify(verdict[key])} expected ${JSON.stringify(value)}`);
  }
  if (item.expect.issue) assert.ok(verdict.issues.includes(item.expect.issue), `${item.name}: missing issue ${item.expect.issue}`);
  output.push({
    case: index + 1,
    name: item.name,
    verdict: verdict.verdict,
    mode: verdict.mode,
    settled_link_consistent: verdict.settled_link_consistent,
    approved_terms_bound_in_link: verdict.approved_terms_bound_in_link,
    approved_terms_digest_matches_session: verdict.approved_terms_digest_matches_session,
    settled_line_matches_approved: verdict.settled_line_matches_approved,
    authorization_bound: verdict.authorization_bound,
    ok: verdict.ok,
    issues: verdict.issues,
    presented_digest: verdict.presented_digest,
    recomputed_digest: verdict.recomputed_digest,
  });
}

process.stdout.write(JSON.stringify({
  spec: "CG-ACP-EVIDENCE-LINK/1",
  session_approved_terms_digest: approvedDigest,
  three_field_digest_same_line: threeSame.digest,
  three_field_digest_changed_line: threeChanged.digest,
  four_field_digest_same_line: fourSame.digest,
  four_field_digest_changed_line: fourChanged.digest,
  cases: output,
}, null, 2) + "\n");
