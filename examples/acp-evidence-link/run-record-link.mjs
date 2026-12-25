#!/usr/bin/env node
/**
 * Runnable ACP #340 record-link conformance check.
 *
 * Shows:
 *   1. record_digest hashes exact carried octets, not a re-serialized record;
 *   2. a matching record_digest and matching terms_digest still fail when the
 *      settled amount differs from the approved amount;
 *   3. a refused complete keeps deal_id and record_digest with no order;
 *   4. event_seq/prev_record_digest expose a gap in a presented chain, while
 *      a contiguous chain still does not prove completeness.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { canonicalizeJcs } from "../var1-offline-assurance/rfc8785-jcs.mjs";
import { computeApprovedTermsDigest } from "./evidence-link.mjs";
import {
  computeRecordDigest,
  verifyPresentedChain,
  verifyRecordLink,
} from "./record-link.mjs";

const sha256hex = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
const approvedTerms = { deal_id: "deal_demo_340", amount_minor: 12900, asset: "USD", payee: "merchant_demo" };
const approvedTermsDigest = computeApprovedTermsDigest(approvedTerms);

function makeRecord({ amountMinor = 12900, asset = "USD", eventSeq = 1, prev = null, reference = "rail:settlement:demo-0001" } = {}) {
  const base = {
    deal_id: "deal_demo_340",
    event_seq: eventSeq,
    prev_record_digest: prev,
    settled_line: { amount_minor: amountMinor, asset, settlement_reference: reference },
  };
  // A profile-internal id over canonical selected fields. It is not record_digest.
  const internalId = "sha256:" + sha256hex(canonicalizeJcs({ deal_id: base.deal_id, settled_line: base.settled_line }));
  const record = { ...base, format_internal_id: internalId };
  const prettyBytes = JSON.stringify(record, null, 2) + "\n";
  const compactBytes = JSON.stringify(record);
  return { record, prettyBytes, compactBytes, internalId };
}

const r1 = makeRecord();
const r2 = makeRecord({ amountMinor: 22900, reference: "rail:settlement:demo-0002" });
const r2Digest = computeRecordDigest(r2.prettyBytes);
const r1Digest = computeRecordDigest(r1.prettyBytes);

const session = {
  deal_id: "deal_demo_340",
  approved_terms: approvedTerms,
  evidence: {
    deal_id: "deal_demo_340",
    record_digest: r1Digest,
    terms_digest: approvedTermsDigest,
  },
};

const cases = [
  {
    name: "carried octets match, settled line matches approved",
    input: { session, record: r1.record, recordBytes: r1.prettyBytes },
    expect: {
      verdict: "CONFORMANT",
      ok: true,
      record_digest_matches: true,
      terms_digest_matches: true,
      settled_line_matches_approved: true,
    },
  },
  {
    name: "same record re-serialized: record_digest no longer matches",
    input: { session, record: r1.record, recordBytes: r1.compactBytes },
    expect: {
      verdict: "REJECTED_RECORD_DIGEST_MISMATCH",
      ok: false,
      record_digest_matches: false,
      issue: "RECORD_DIGEST_MISMATCH",
    },
  },
  {
    name: "matching digests, settled amount 22900 vs approved 12900",
    input: {
      session: {
        ...session,
        evidence: { ...session.evidence, record_digest: r2Digest },
      },
      record: r2.record,
      recordBytes: r2.prettyBytes,
    },
    expect: {
      verdict: "REJECTED_SETTLED_LINE_DIFFERS_FROM_APPROVED",
      ok: false,
      record_digest_matches: true,
      terms_digest_matches: true,
      settled_line_matches_approved: false,
      issue: "SETTLED_LINE_DIFFERS_FROM_APPROVED",
    },
  },
  {
    name: "record_digest matches, approved terms differ from terms_digest",
    input: {
      session: {
        ...session,
        evidence: {
          ...session.evidence,
          terms_digest: computeApprovedTermsDigest({ ...approvedTerms, amount_minor: 22900 }),
        },
      },
      record: r1.record,
      recordBytes: r1.prettyBytes,
    },
    expect: {
      verdict: "REJECTED_TERMS_DIGEST_MISMATCH",
      ok: false,
      record_digest_matches: true,
      terms_digest_matches: false,
      issue: "TERMS_DIGEST_MISMATCH",
    },
  },
  {
    name: "refused complete keeps deal_id and record_digest, no order",
    input: {
      session: {
        deal_id: "deal_demo_340",
        status: "refused",
        approved_terms: approvedTerms,
        evidence: { deal_id: "deal_demo_340", record_digest: r1Digest },
      },
      record: null,
      recordBytes: null,
    },
    expect: {
      verdict: "REFUSED_SESSION_LINK_RETAINED",
      ok: false,
      no_order: true,
      deal_id_matches: true,
      issue: "NO_ORDER_REFUSAL_RECORD_ABSENT",
    },
  },
];

const chainOne = makeRecord({ eventSeq: 1, reference: "chain:1" });
const chainOneDigest = computeRecordDigest(chainOne.prettyBytes);
const chainTwo = makeRecord({ eventSeq: 2, prev: chainOneDigest, reference: "chain:2" });
const chainThree = makeRecord({ eventSeq: 3, prev: chainOneDigest, reference: "chain:3" });

const contiguous = verifyPresentedChain([
  { bytes: chainOne.prettyBytes },
  { bytes: chainTwo.prettyBytes },
]);
const gapped = verifyPresentedChain([
  { bytes: chainOne.prettyBytes },
  { bytes: chainThree.prettyBytes },
]);
assert.equal(contiguous.chain_consistent, true);
assert.equal(contiguous.gap_detected, false);
assert.equal(contiguous.completeness_proven, false);
assert.equal(gapped.chain_consistent, false);
assert.equal(gapped.gap_detected, true);
assert.deepEqual(gapped.gaps, [{ after_event_seq: 1, before_event_seq: 3, missing_count: 1 }]);
assert.equal(gapped.completeness_proven, false);

const output = [];
for (const [index, item] of cases.entries()) {
  const result = verifyRecordLink(item.input);
  assert.equal(result.verdict, item.expect.verdict, `${item.name}: ${result.verdict} issues ${result.issues.join(",")}`);
  for (const [key, value] of Object.entries(item.expect)) {
    if (key === "verdict" || key === "issue") continue;
    assert.equal(result[key], value, `${item.name}: ${key}=${JSON.stringify(result[key])} expected ${JSON.stringify(value)}`);
  }
  if (item.expect.issue) assert.ok(result.issues.includes(item.expect.issue), `${item.name}: missing ${item.expect.issue}`);
  output.push({
    case: index + 1,
    name: item.name,
    verdict: result.verdict,
    ok: result.ok,
    record_digest_matches: result.record_digest_matches,
    terms_digest_matches: result.terms_digest_matches,
    settled_line_matches_approved: result.settled_line_matches_approved,
    presented_record_digest: result.presented_record_digest,
    carried_record_digest: result.carried_record_digest,
    issues: result.issues,
  });
}

process.stdout.write(JSON.stringify({
  spec: "CG-ACP-EVIDENCE-RECORD-LINK/1",
  approved_terms_digest: approvedTermsDigest,
  format_internal_id: r1.internalId,
  carried_record_digest: r1Digest,
  compact_reserialized_digest: computeRecordDigest(r1.compactBytes),
  cases: output,
  chain: {
    contiguous: {
      chain_consistent: contiguous.chain_consistent,
      gap_detected: contiguous.gap_detected,
      completeness_proven: contiguous.completeness_proven,
    },
    gapped: {
      chain_consistent: gapped.chain_consistent,
      gap_detected: gapped.gap_detected,
      gaps: gapped.gaps,
      completeness_proven: gapped.completeness_proven,
    },
    completeness_note: gapped.completeness_note,
  },
}, null, 2) + "\n");
