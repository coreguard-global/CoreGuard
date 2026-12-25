import test from "node:test";
import assert from "node:assert/strict";
import {
  computeApprovedTermsDigest,
  computeEvidenceLink,
  verifyEvidenceLink,
} from "../../examples/acp-evidence-link/evidence-link.mjs";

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
  session_claim: { amount_minor: 12900 },
};

test("three-field link recomputes from the settled record but does not bind approved terms", () => {
  const link = computeEvidenceLink(settledSame);
  const result = verifyEvidenceLink({ session, settled: settledSame, link: link.digest });
  assert.equal(result.mode, "three_field");
  assert.equal(result.settled_link_consistent, true);
  assert.equal(result.settled_line_matches_approved, true);
  assert.equal(result.authorization_bound, false);
  assert.equal(result.ok, false);
  assert.equal(result.verdict, "SETTLED_LINK_CONSISTENT_AUTHORIZATION_UNBOUND");
  assert.deepEqual(result.issues, ["APPROVED_TERMS_NOT_BOUND"]);
});

test("requested counterexample: matching three-field digest with a settled line that differs from approved terms", () => {
  const link = computeEvidenceLink(settledChanged);
  const result = verifyEvidenceLink({ session, settled: settledChanged, link: link.digest });
  assert.equal(result.presented_digest, result.recomputed_digest);
  assert.equal(result.settled_link_consistent, true);
  assert.equal(result.settled_line_matches_approved, false);
  assert.equal(result.settled_fields.settled_line.amount_minor, 22900);
  assert.equal(result.authorization_bound, false);
  assert.equal(result.ok, false);
  assert.equal(result.verdict, "REJECTED_SETTLED_LINE_DIFFERS_FROM_APPROVED");
  assert.ok(result.issues.includes("SETTLED_LINE_DIFFERS_FROM_APPROVED"));
  assert.ok(result.issues.includes("APPROVED_TERMS_NOT_BOUND"));
});

test("four-field link binds approved terms and verifies when settled line matches", () => {
  const approvedDigest = computeApprovedTermsDigest(session.approved_terms);
  const link = computeEvidenceLink(settledSame, approvedDigest);
  for (const presented of [link, link.digest]) {
    const result = verifyEvidenceLink({ session, settled: settledSame, link: presented });
    assert.equal(result.mode, "four_field");
    assert.equal(result.settled_link_consistent, true);
    assert.equal(result.approved_terms_bound_in_link, true);
    assert.equal(result.approved_terms_digest_matches_session, true);
    assert.equal(result.settled_line_matches_approved, true);
    assert.equal(result.authorization_bound, true);
    assert.equal(result.ok, true);
    assert.equal(result.verdict, "AUTHORIZATION_BOUND");
    assert.deepEqual(result.issues, []);
  }
});

test("fourth input alone is insufficient when the verifier does not compare the settled line", () => {
  const approvedDigest = computeApprovedTermsDigest(session.approved_terms);
  const changed = computeEvidenceLink(settledChanged, approvedDigest);
  const result = verifyEvidenceLink({ session, settled: settledChanged, link: changed });
  assert.equal(result.mode, "four_field");
  assert.equal(result.settled_link_consistent, true);
  assert.equal(result.approved_terms_digest_matches_session, true);
  assert.equal(result.settled_line_matches_approved, false);
  assert.equal(result.authorization_bound, false);
  assert.equal(result.ok, false);
  assert.equal(result.verdict, "REJECTED_SETTLED_LINE_DIFFERS_FROM_APPROVED");
  assert.deepEqual(result.issues, ["SETTLED_LINE_DIFFERS_FROM_APPROVED"]);
});

test("tampered approved terms, pinned mismatch, and approved-but-unsettled sessions fail closed", () => {
  const approvedDigest = computeApprovedTermsDigest(session.approved_terms);
  const otherDigest = computeApprovedTermsDigest({ ...session.approved_terms, amount_minor: 22900 });
  const link = computeEvidenceLink(settledSame, approvedDigest);

  const tamperedLink = verifyEvidenceLink({
    session,
    settled: settledSame,
    link: { digest: link.digest, approved_terms_digest: otherDigest },
  });
  assert.equal(tamperedLink.ok, false);
  assert.equal(tamperedLink.verdict, "REJECTED_LINK_MISMATCH");
  assert.ok(tamperedLink.issues.includes("EVIDENCE_LINK_DIGEST_MISMATCH"));
  assert.ok(tamperedLink.issues.includes("APPROVED_TERMS_DIGEST_MISMATCH"));

  const pinned = verifyEvidenceLink(
    { session, settled: settledSame, link: link.digest },
    { pinnedApprovedTermsDigest: otherDigest },
  );
  assert.equal(pinned.ok, false);
  assert.equal(pinned.authorization_bound, true);
  assert.ok(pinned.issues.includes("APPROVED_TERMS_NOT_PINNED"));

  const unsettled = verifyEvidenceLink({ session, settled: null, link: null });
  assert.equal(unsettled.ok, false);
  assert.equal(unsettled.verdict, "REJECTED_NOT_SETTLED");
  assert.deepEqual(unsettled.issues, ["SESSION_NOT_SETTLED_NO_EVIDENCE_LINK"]);
});
