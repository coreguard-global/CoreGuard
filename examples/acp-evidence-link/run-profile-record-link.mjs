#!/usr/bin/env node
/**
 * Runnable bridge: VAR/1 and nachweis/v1 profile checks wired to the ACP #340
 * record-link checker on the committed fixtures.
 *
 * Shows in practice:
 *   1. VAR/1 canonical fixture: carried record_digest equals the internal
 *      receipt_id hex only because the stored bytes are canonical.
 *   2. VAR/1 pretty-printed bytes: carried digest changes, internal receipt_id
 *      and body_digest stay the same; quoting the internal digest fails.
 *   3. VAR/1 tampered bytes: digest and terms can match while the profile
 *      check fails, so the combined verdict is REJECTED_PROFILE_CHECK.
 *   4. nachweis/v1 fixture: the internal record hash and record id differ from
 *      the carried digest of the exact record octets in the export.
 *   5. Re-serializing the nachweis/v1 record changes the carried digest and
 *      leaves the internal record hash unchanged.
 *
 * Offline only. Uses the committed fixtures; no network, no clock, no signer.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { computeApprovedTermsDigest } from "./evidence-link.mjs";
import { computeRecordDigest } from "./record-link.mjs";
import { extractRecordOctets, PROFILE_LINK_SPEC, verifyProfileRecordLink } from "./profile-link.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..", "..");
const readText = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

const VAR1_RECEIPT = "examples/var1-offline-assurance/fixtures/var1-receipt.json";
const VAR1_INTENT = "examples/var1-offline-assurance/fixtures/var1-intent.json";
const NACHWEIS_FIXTURE = "test/fixtures/nachweis/demo-allow-reduced.json";
const NACHWEIS_RECEIPT_ID = "3cbb6b2c1031230eb49f3f7169812d2cc9ffd9123ec140287739334bb4136e6b";

const var1Bytes = readText(VAR1_RECEIPT);
const var1Intent = JSON.parse(readText(VAR1_INTENT));
const var1Parsed = JSON.parse(var1Bytes);
const var1Pretty = JSON.stringify(var1Parsed, null, 2) + "\n";
const var1Tampered = structuredClone(var1Parsed);
var1Tampered.body.execution.total_minor = 13900;
const var1TamperedBytes = JSON.stringify(var1Tampered, null, 2) + "\n";

const nachweisText = readText(NACHWEIS_FIXTURE);
const nachweisDoc = JSON.parse(nachweisText);
const execRecord = nachweisDoc.records.find((r) => r.kind === "execution");
const execBytes = extractRecordOctets(nachweisText, execRecord.id);
assert.ok(execBytes, "execution record octets must be extracted from the fixture");
const execCompact = JSON.stringify(execRecord);

const canonicalVar1Digest = computeRecordDigest(var1Bytes);
const prettyVar1Digest = computeRecordDigest(var1Pretty);
const tamperedVar1Digest = computeRecordDigest(var1TamperedBytes);
const carriedNachweisDigest = computeRecordDigest(execBytes);
const compactNachweisDigest = computeRecordDigest(execCompact);
const internalNachweisHash = "sha256:" + NACHWEIS_RECEIPT_ID;

const var1Deal = "deal_var1_demo";
const var1Terms = { deal_id: var1Deal, amount_minor: 12900, asset: "USD", payee: "acct_sandbox_books" };
const var1Session = (recordDigest, terms = var1Terms) => ({
  deal_id: var1Deal,
  approved_terms: terms,
  evidence: { deal_id: var1Deal, record_digest: recordDigest, terms_digest: computeApprovedTermsDigest(terms) },
});

const nachweisDeal = "deal_nachweis_demo";
const nachweisTerms = { deal_id: nachweisDeal, amount_minor: 1200, asset: "EUR", payee: "demo-store.prokura.network" };
const nachweisSession = (recordDigest, terms = nachweisTerms) => ({
  deal_id: nachweisDeal,
  approved_terms: terms,
  evidence: { deal_id: nachweisDeal, record_digest: recordDigest, terms_digest: computeApprovedTermsDigest(terms) },
});

const VAR1_BASE = { profile: "VAR/1", expectedIntent: var1Intent };
const NACHWEIS_BASE = { profile: "nachweis/v1", exportDoc: nachweisDoc, receiptId: NACHWEIS_RECEIPT_ID };

const cases = [
  {
    name: "VAR/1 canonical bytes: carried digest equals internal receipt_id hex, terms match",
    input: { ...VAR1_BASE, recordBytes: var1Bytes, session: var1Session(canonicalVar1Digest) },
    expect: {
      verdict: "CONFORMANT",
      ok: true,
      carried_record_digest: canonicalVar1Digest,
      internal_hash: canonicalVar1Digest,
      internal_id: "urn:sha256:5ef764922585a8dd51672a289b0503673d8e5c69864688d9b0c6d491e65cdb00",
      carried_equals_internal_hash: true,
      profile_ok: true,
    },
  },
  {
    name: "VAR/1 pretty bytes: carried digest changes, internal receipt_id stays, link conforms with the carried digest",
    input: { ...VAR1_BASE, recordBytes: var1Pretty, session: var1Session(prettyVar1Digest) },
    expect: {
      verdict: "CONFORMANT",
      ok: true,
      carried_record_digest: prettyVar1Digest,
      internal_hash: canonicalVar1Digest,
      internal_id: "urn:sha256:5ef764922585a8dd51672a289b0503673d8e5c69864688d9b0c6d491e65cdb00",
      carried_equals_internal_hash: false,
      profile_ok: true,
    },
  },
  {
    name: "VAR/1 pretty bytes: internal canonical digest quoted as record_digest rejects",
    input: { ...VAR1_BASE, recordBytes: var1Pretty, session: var1Session(canonicalVar1Digest) },
    expect: {
      verdict: "REJECTED_RECORD_DIGEST_MISMATCH",
      ok: false,
      carried_record_digest: prettyVar1Digest,
      record_digest_matches: false,
      profile_ok: true,
    },
  },
  {
    name: "VAR/1 canonical bytes, approved amount 12000 vs settled 12900: digests match, approval does not",
    input: {
      ...VAR1_BASE,
      recordBytes: var1Bytes,
      session: var1Session(canonicalVar1Digest, { ...var1Terms, amount_minor: 12000 }),
    },
    expect: {
      verdict: "REJECTED_SETTLED_LINE_DIFFERS_FROM_APPROVED",
      ok: false,
      record_digest_matches: true,
      settled_line_matches_approved: false,
      profile_ok: true,
    },
  },
  {
    name: "VAR/1 tampered total: digest and terms match, profile check fails",
    input: {
      ...VAR1_BASE,
      recordBytes: var1TamperedBytes,
      session: var1Session(tamperedVar1Digest, { ...var1Terms, amount_minor: 13900 }),
    },
    expect: {
      verdict: "REJECTED_PROFILE_CHECK",
      ok: false,
      record_digest_matches: true,
      settled_line_matches_approved: true,
      link_verdict: "CONFORMANT",
      profile_ok: false,
      profile_outcome: "VERIFICATION_FAILED",
    },
  },
  {
    name: "nachweis/v1 exact record octets: carried digest differs from internal record hash and record id, link conforms",
    input: { ...NACHWEIS_BASE, recordBytes: execBytes, session: nachweisSession(carriedNachweisDigest) },
    expect: {
      verdict: "CONFORMANT",
      ok: true,
      carried_record_digest: carriedNachweisDigest,
      internal_hash: internalNachweisHash,
      internal_id: execRecord.id,
      carried_equals_internal_hash: false,
      profile_ok: true,
    },
  },
  {
    name: "nachweis/v1 record octets: internal record hash quoted as record_digest rejects",
    input: { ...NACHWEIS_BASE, recordBytes: execBytes, session: nachweisSession(internalNachweisHash) },
    expect: {
      verdict: "REJECTED_RECORD_DIGEST_MISMATCH",
      ok: false,
      carried_record_digest: carriedNachweisDigest,
      record_digest_matches: false,
      profile_ok: true,
    },
  },
  {
    name: "nachweis/v1 compact re-serialization: carried digest changes, internal record hash stays",
    input: { ...NACHWEIS_BASE, recordBytes: execCompact, session: nachweisSession(compactNachweisDigest) },
    expect: {
      verdict: "CONFORMANT",
      ok: true,
      carried_record_digest: compactNachweisDigest,
      internal_hash: internalNachweisHash,
      internal_id: execRecord.id,
      carried_equals_internal_hash: false,
      profile_ok: true,
    },
  },
  {
    name: "nachweis/v1 record octets, approved amount 1300 vs settled 1200: digests match, approval does not",
    input: {
      ...NACHWEIS_BASE,
      recordBytes: execBytes,
      session: nachweisSession(carriedNachweisDigest, { ...nachweisTerms, amount_minor: 1300 }),
    },
    expect: {
      verdict: "REJECTED_SETTLED_LINE_DIFFERS_FROM_APPROVED",
      ok: false,
      record_digest_matches: true,
      settled_line_matches_approved: false,
      profile_ok: true,
    },
  },
];

const output = [];
for (const [index, item] of cases.entries()) {
  const result = verifyProfileRecordLink(item.input);
  for (const [key, value] of Object.entries(item.expect)) {
    const actual = key === "profile_ok" ? result.profile_check?.ok : key === "profile_outcome" ? result.profile_check?.outcome : result[key];
    assert.equal(actual, value, `case ${index + 1} (${item.name}): ${key}=${JSON.stringify(actual)} expected ${JSON.stringify(value)} issues=${result.issues.join(",")}`);
  }
  output.push({
    case: index + 1,
    profile: result.profile,
    name: item.name,
    verdict: result.verdict,
    ok: result.ok,
    link_verdict: result.link_verdict,
    profile_ok: result.profile_check?.ok,
    profile_outcome: result.profile_check?.outcome ?? null,
    carried_record_digest: result.carried_record_digest,
    internal_hash: result.internal_hash,
    internal_id: result.internal_id,
    carried_equals_internal_hash: result.carried_equals_internal_hash,
    record_digest_matches: result.record_digest_matches,
    settled_line_matches_approved: result.settled_line_matches_approved,
    settled_line: result.settled_line,
    issues: result.issues,
  });
}

process.stdout.write(JSON.stringify({
  spec: PROFILE_LINK_SPEC,
  fixtures: {
    var1: {
      file: VAR1_RECEIPT,
      internal_id: output[0].internal_id,
      internal_hash: canonicalVar1Digest,
      carried_canonical_digest: canonicalVar1Digest,
      carried_pretty_digest: prettyVar1Digest,
      carried_tampered_digest: tamperedVar1Digest,
      body_digest: "sha256:ac271dbc5681d2a719f22fc248efe0df89fe8cfb86df526e35291b21ad4cef90",
    },
    nachweis_v1: {
      file: NACHWEIS_FIXTURE,
      record_id: execRecord.id,
      internal_record_hash: internalNachweisHash,
      carried_record_octets_digest: carriedNachweisDigest,
      carried_compact_digest: compactNachweisDigest,
      whole_export_file_digest: computeRecordDigest(nachweisText),
    },
  },
  cases: output,
  boundary: "Offline consistency only. record_digest hashes exact carried octets; profile internal ids and hashes keep their own basis and names. No signature trust outside the pinned key, no clock, no gate, no delivery, no settlement. VERIFIED != SAFE; PASS != SAFE.",
}, null, 2) + "\n");
