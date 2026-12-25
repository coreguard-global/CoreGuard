import test from "node:test";
import assert from "node:assert/strict";
import {
  computeRecordDigest,
  verifyPresentedChain,
  verifyRecordLink,
} from "../../examples/acp-evidence-link/record-link.mjs";
import { computeApprovedTermsDigest } from "../../examples/acp-evidence-link/evidence-link.mjs";

const approvedTerms = { deal_id: "deal_demo_340", amount_minor: 12900, asset: "USD", payee: "merchant_demo" };
const termsDigest = computeApprovedTermsDigest(approvedTerms);

function recordBytes({ amountMinor = 12900, asset = "USD", eventSeq = 1, prev = null } = {}) {
  return JSON.stringify(
    {
      deal_id: "deal_demo_340",
      event_seq: eventSeq,
      prev_record_digest: prev,
      settled_line: { amount_minor: amountMinor, asset, settlement_reference: "rail:settlement:demo" },
    },
    null,
    2,
  ) + "\n";
}

function sessionWith(recordDigest, extra = {}) {
  return {
    deal_id: "deal_demo_340",
    approved_terms: approvedTerms,
    evidence: { deal_id: "deal_demo_340", record_digest: recordDigest, terms_digest: termsDigest, ...extra },
  };
}

test("record_digest hashes exact carried octets; re-serializing the same record fails", () => {
  const pretty = recordBytes();
  const compact = JSON.stringify(JSON.parse(pretty));
  const digest = computeRecordDigest(pretty);
  assert.notEqual(digest, computeRecordDigest(compact));
  const ok = verifyRecordLink({ session: sessionWith(digest), recordBytes: pretty });
  assert.equal(ok.verdict, "CONFORMANT");
  assert.equal(ok.ok, true);
  assert.equal(ok.record_digest_matches, true);
  assert.equal(ok.settled_line_matches_approved, true);

  const reserialized = verifyRecordLink({ session: sessionWith(digest), recordBytes: compact });
  assert.equal(reserialized.verdict, "REJECTED_RECORD_DIGEST_MISMATCH");
  assert.equal(reserialized.ok, false);
  assert.equal(reserialized.record_digest_matches, false);
  assert.ok(reserialized.issues.includes("RECORD_DIGEST_MISMATCH"));
});

test("matching record_digest and terms_digest still fail on settled amount or asset mismatch", () => {
  for (const [label, bytes, issue] of [
    ["amount", recordBytes({ amountMinor: 22900 }), "SETTLED_LINE_DIFFERS_FROM_APPROVED"],
    ["asset", recordBytes({ asset: "EUR" }), "SETTLED_LINE_DIFFERS_FROM_APPROVED"],
  ]) {
    const result = verifyRecordLink({ session: sessionWith(computeRecordDigest(bytes)), recordBytes: bytes });
    assert.equal(result.record_digest_matches, true, label);
    assert.equal(result.terms_digest_matches, true, label);
    assert.equal(result.settled_line_matches_approved, false, label);
    assert.equal(result.ok, false, label);
    assert.equal(result.verdict, "REJECTED_SETTLED_LINE_DIFFERS_FROM_APPROVED", label);
    assert.ok(result.issues.includes(issue), label);
  }
});

test("terms_digest mismatch rejects, refused complete keeps deal link, and chain gap is not completeness", () => {
  const bytes = recordBytes();
  const digest = computeRecordDigest(bytes);
  const wrongTerms = computeApprovedTermsDigest({ ...approvedTerms, amount_minor: 22900 });
  const termsMismatch = verifyRecordLink({ session: sessionWith(digest, { terms_digest: wrongTerms }), recordBytes: bytes });
  assert.equal(termsMismatch.verdict, "REJECTED_TERMS_DIGEST_MISMATCH");
  assert.equal(termsMismatch.record_digest_matches, true);
  assert.equal(termsMismatch.terms_digest_matches, false);

  const refused = verifyRecordLink({
    session: {
      deal_id: "deal_demo_340",
      status: "refused",
      approved_terms: approvedTerms,
      evidence: { deal_id: "deal_demo_340", record_digest: digest },
    },
    record: null,
    recordBytes: null,
  });
  assert.equal(refused.verdict, "REFUSED_SESSION_LINK_RETAINED");
  assert.equal(refused.no_order, true);
  assert.equal(refused.deal_id_matches, true);
  assert.equal(refused.ok, false);
  assert.ok(refused.issues.includes("NO_ORDER_REFUSAL_RECORD_ABSENT"));

  const one = recordBytes({ eventSeq: 1 });
  const two = recordBytes({ eventSeq: 2, prev: computeRecordDigest(one) });
  const three = recordBytes({ eventSeq: 3, prev: computeRecordDigest(one) });
  const contiguous = verifyPresentedChain([{ bytes: one }, { bytes: two }]);
  assert.equal(contiguous.chain_consistent, true);
  assert.equal(contiguous.gap_detected, false);
  assert.equal(contiguous.completeness_proven, false);

  const gapped = verifyPresentedChain([{ bytes: one }, { bytes: three }]);
  assert.equal(gapped.chain_consistent, false);
  assert.equal(gapped.gap_detected, true);
  assert.equal(gapped.completeness_proven, false);
  assert.deepEqual(gapped.gaps, [{ after_event_seq: 1, before_event_seq: 3, missing_count: 1 }]);
});
