import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { computeApprovedTermsDigest } from "../../examples/acp-evidence-link/evidence-link.mjs";
import { computeRecordDigest } from "../../examples/acp-evidence-link/record-link.mjs";
import {
  deriveSettledLine,
  extractRecordOctets,
  PROFILE_LINK_SPEC,
  verifyProfileRecordLink,
} from "../../examples/acp-evidence-link/profile-link.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..", "..");
const readText = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

const VAR1_RECEIPT = "examples/var1-offline-assurance/fixtures/var1-receipt.json";
const VAR1_INTENT = "examples/var1-offline-assurance/fixtures/var1-intent.json";
const NACHWEIS_FIXTURE = "test/fixtures/nachweis/demo-allow-reduced.json";
const NACHWEIS_RECEIPT_ID = "3cbb6b2c1031230eb49f3f7169812d2cc9ffd9123ec140287739334bb4136e6b";

const VAR1_CANONICAL = "sha256:5ef764922585a8dd51672a289b0503673d8e5c69864688d9b0c6d491e65cdb00";
const VAR1_PRETTY = "sha256:7fc5e299deba6ba319b17fe7597cf752d9077ff4d34af9f67ef95d219622ba52";
const VAR1_BODY_DIGEST = "sha256:ac271dbc5681d2a719f22fc248efe0df89fe8cfb86df526e35291b21ad4cef90";
const NACHWEIS_CARRIED_OCTETS = "sha256:4bde2fc3c11c1cae7ebcf426b8e45f05bd2e36ea7c60190e01865a8938ee6172";
const NACHWEIS_COMPACT = "sha256:14556d4da1bde2a33e51a3c2bde63a625064f7e85fae8aaed89dbcebff760ae2";
const NACHWEIS_INTERNAL_HASH = "sha256:" + NACHWEIS_RECEIPT_ID;
const NACHWEIS_RECORD_ID = "01M8C9B7AAHJBZ2CQJ2F708YGN";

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
const execCompact = JSON.stringify(execRecord);

const var1Terms = { deal_id: "deal_var1_demo", amount_minor: 12900, asset: "USD", payee: "acct_sandbox_books" };
const nachweisTerms = { deal_id: "deal_nachweis_demo", amount_minor: 1200, asset: "EUR", payee: "demo-store.prokura.network" };

function sessionFor(dealId, terms, recordDigest) {
  return {
    deal_id: dealId,
    approved_terms: terms,
    evidence: { deal_id: dealId, record_digest: recordDigest, terms_digest: computeApprovedTermsDigest(terms) },
  };
}

test("VAR/1 canonical bytes: carried digest equals the internal receipt id hex; pretty bytes split them", () => {
  assert.equal(computeRecordDigest(var1Bytes), VAR1_CANONICAL);
  assert.equal(computeRecordDigest(var1Pretty), VAR1_PRETTY);

  const canonical = verifyProfileRecordLink({
    profile: "VAR/1",
    expectedIntent: var1Intent,
    recordBytes: var1Bytes,
    session: sessionFor(var1Terms.deal_id, var1Terms, VAR1_CANONICAL),
  });
  assert.equal(canonical.spec, PROFILE_LINK_SPEC);
  assert.equal(canonical.verdict, "CONFORMANT");
  assert.equal(canonical.ok, true);
  assert.equal(canonical.carried_record_digest, VAR1_CANONICAL);
  assert.equal(canonical.internal_hash, VAR1_CANONICAL);
  assert.equal(canonical.internal_id, "urn:" + VAR1_CANONICAL);
  assert.equal(canonical.profile_check.body_digest, VAR1_BODY_DIGEST);
  assert.notEqual(canonical.profile_check.body_digest, canonical.internal_hash);
  assert.equal(canonical.profile_check.outcome, "VERIFIED");
  assert.equal(canonical.carried_equals_internal_hash, true);
  assert.deepEqual(canonical.settled_line, { amount_minor: 12900, asset: "USD", settlement_reference: "order-1" });

  const pretty = verifyProfileRecordLink({
    profile: "VAR/1",
    expectedIntent: var1Intent,
    recordBytes: var1Pretty,
    session: sessionFor(var1Terms.deal_id, var1Terms, VAR1_PRETTY),
  });
  assert.equal(pretty.verdict, "CONFORMANT");
  assert.equal(pretty.ok, true);
  assert.equal(pretty.carried_record_digest, VAR1_PRETTY);
  assert.equal(pretty.internal_hash, VAR1_CANONICAL);
  assert.equal(pretty.internal_id, "urn:" + VAR1_CANONICAL);
  assert.equal(pretty.profile_check.body_digest, VAR1_BODY_DIGEST);
  assert.equal(pretty.profile_check.ok, true);
  assert.equal(pretty.carried_equals_internal_hash, false);
  assert.equal(pretty.settled_line_matches_approved, true);

  const quotedInternal = verifyProfileRecordLink({
    profile: "VAR/1",
    expectedIntent: var1Intent,
    recordBytes: var1Pretty,
    session: sessionFor(var1Terms.deal_id, var1Terms, VAR1_CANONICAL),
  });
  assert.equal(quotedInternal.verdict, "REJECTED_RECORD_DIGEST_MISMATCH");
  assert.equal(quotedInternal.ok, false);
  assert.equal(quotedInternal.record_digest_matches, false);
  assert.ok(quotedInternal.issues.includes("RECORD_DIGEST_MISMATCH"));
  assert.equal(quotedInternal.profile_check.ok, true);
});

test("VAR/1: digest and terms matching never overrides an approved-terms or profile failure", () => {
  const amountMismatch = verifyProfileRecordLink({
    profile: "VAR/1",
    expectedIntent: var1Intent,
    recordBytes: var1Bytes,
    session: sessionFor(var1Terms.deal_id, { ...var1Terms, amount_minor: 12000 }, VAR1_CANONICAL),
  });
  assert.equal(amountMismatch.verdict, "REJECTED_SETTLED_LINE_DIFFERS_FROM_APPROVED");
  assert.equal(amountMismatch.record_digest_matches, true);
  assert.equal(amountMismatch.profile_check.ok, true);
  assert.equal(amountMismatch.settled_line_matches_approved, false);
  assert.equal(amountMismatch.ok, false);

  const tamperedDigest = computeRecordDigest(var1TamperedBytes);
  const tampered = verifyProfileRecordLink({
    profile: "VAR/1",
    expectedIntent: var1Intent,
    recordBytes: var1TamperedBytes,
    session: sessionFor(var1Terms.deal_id, { ...var1Terms, amount_minor: 13900 }, tamperedDigest),
  });
  assert.equal(tampered.link_verdict, "CONFORMANT");
  assert.equal(tampered.verdict, "REJECTED_PROFILE_CHECK");
  assert.equal(tampered.ok, false);
  assert.equal(tampered.record_digest_matches, true);
  assert.equal(tampered.settled_line_matches_approved, true);
  assert.equal(tampered.profile_check.ok, false);
  assert.equal(tampered.profile_check.outcome, "VERIFICATION_FAILED");
  assert.ok(tampered.profile_check.drift.includes("total_minor"));
  assert.ok(tampered.issues.includes("PROFILE_CHECK_FAILED"));

  const noIntent = verifyProfileRecordLink({
    profile: "VAR/1",
    recordBytes: var1Bytes,
    session: sessionFor(var1Terms.deal_id, var1Terms, VAR1_CANONICAL),
  });
  assert.equal(noIntent.verdict, "REJECTED_PROFILE_CHECK");
  assert.equal(noIntent.profile_check.ok, false);
  assert.ok(noIntent.profile_check.issues.includes("EXPECTED_INTENT_MISSING"));
});

test("nachweis/v1 fixture: exact record octets differ from the internal record hash and record id", () => {
  assert.equal(typeof execBytes, "string");
  assert.ok(nachweisText.includes(execBytes), "extracted octets must be an exact slice of the export file");
  assert.ok(execBytes.startsWith("{") && execBytes.endsWith("}"));
  assert.equal(computeRecordDigest(execBytes), NACHWEIS_CARRIED_OCTETS);
  assert.equal(computeRecordDigest(execCompact), NACHWEIS_COMPACT);
  assert.notEqual(NACHWEIS_CARRIED_OCTETS, NACHWEIS_INTERNAL_HASH);
  assert.notEqual(NACHWEIS_CARRIED_OCTETS, computeRecordDigest(nachweisText));

  const ok = verifyProfileRecordLink({
    profile: "nachweis/v1",
    exportDoc: nachweisDoc,
    receiptId: NACHWEIS_RECEIPT_ID,
    recordBytes: execBytes,
    session: sessionFor(nachweisTerms.deal_id, nachweisTerms, NACHWEIS_CARRIED_OCTETS),
  });
  assert.equal(ok.verdict, "CONFORMANT");
  assert.equal(ok.ok, true);
  assert.equal(ok.profile_check.ok, true);
  assert.deepEqual(ok.profile_check.codes, []);
  assert.equal(ok.internal_hash, NACHWEIS_INTERNAL_HASH);
  assert.equal(ok.internal_id, NACHWEIS_RECORD_ID);
  assert.equal(ok.carried_record_digest, NACHWEIS_CARRIED_OCTETS);
  assert.equal(ok.carried_equals_internal_hash, false);
  assert.deepEqual(ok.settled_line, {
    amount_minor: 1200,
    asset: "EUR",
    settlement_reference: "tr_m9oN7sH4j52BLxPKk87aJ",
  });

  const quotedInternal = verifyProfileRecordLink({
    profile: "nachweis/v1",
    exportDoc: nachweisDoc,
    receiptId: NACHWEIS_RECEIPT_ID,
    recordBytes: execBytes,
    session: sessionFor(nachweisTerms.deal_id, nachweisTerms, NACHWEIS_INTERNAL_HASH),
  });
  assert.equal(quotedInternal.verdict, "REJECTED_RECORD_DIGEST_MISMATCH");
  assert.equal(quotedInternal.ok, false);
  assert.equal(quotedInternal.record_digest_matches, false);
  assert.equal(quotedInternal.profile_check.ok, true);
  assert.ok(quotedInternal.issues.includes("RECORD_DIGEST_MISMATCH"));
});

test("nachweis/v1: re-serialized bytes change only the carried digest; profile or approval failure still rejects", () => {
  const compact = verifyProfileRecordLink({
    profile: "nachweis/v1",
    exportDoc: nachweisDoc,
    receiptId: NACHWEIS_RECEIPT_ID,
    recordBytes: execCompact,
    session: sessionFor(nachweisTerms.deal_id, nachweisTerms, NACHWEIS_COMPACT),
  });
  assert.equal(compact.verdict, "CONFORMANT");
  assert.equal(compact.ok, true);
  assert.equal(compact.carried_record_digest, NACHWEIS_COMPACT);
  assert.equal(compact.internal_hash, NACHWEIS_INTERNAL_HASH);
  assert.equal(compact.internal_id, NACHWEIS_RECORD_ID);

  const amountMismatch = verifyProfileRecordLink({
    profile: "nachweis/v1",
    exportDoc: nachweisDoc,
    receiptId: NACHWEIS_RECEIPT_ID,
    recordBytes: execBytes,
    session: sessionFor(nachweisTerms.deal_id, { ...nachweisTerms, amount_minor: 1300 }, NACHWEIS_CARRIED_OCTETS),
  });
  assert.equal(amountMismatch.verdict, "REJECTED_SETTLED_LINE_DIFFERS_FROM_APPROVED");
  assert.equal(amountMismatch.record_digest_matches, true);
  assert.equal(amountMismatch.profile_check.ok, true);

  const brokenDecision = structuredClone(nachweisDoc);
  brokenDecision.records.find((r) => r.kind === "pay").decision = "deny";
  const broken = verifyProfileRecordLink({
    profile: "nachweis/v1",
    exportDoc: brokenDecision,
    receiptId: NACHWEIS_RECEIPT_ID,
    recordBytes: execBytes,
    session: sessionFor(nachweisTerms.deal_id, nachweisTerms, NACHWEIS_CARRIED_OCTETS),
  });
  assert.equal(broken.link_verdict, "CONFORMANT");
  assert.equal(broken.verdict, "REJECTED_PROFILE_CHECK");
  assert.equal(broken.ok, false);
  assert.equal(broken.profile_check.ok, false);
  assert.ok(broken.profile_check.codes.includes("REF_HASH_MISMATCH"));
});

test("bridge inputs and extractor fail closed by name", () => {
  assert.equal(extractRecordOctets(nachweisText, "01M8C9B7AAHJBZ2CQJ2F708YGO"), null);
  assert.equal(extractRecordOctets("{\"records\": []}", "anything"), null);
  assert.equal(extractRecordOctets("not json", "anything"), null);
  assert.equal(extractRecordOctets(nachweisText, execRecord.id), execBytes);

  assert.throws(() => deriveSettledLine("VAR/1", { body: {} }), (e) => e.code === "SETTLED_LINE_UNAVAILABLE");
  assert.throws(() => deriveSettledLine("nachweis/v1", {}), (e) => e.code === "SETTLED_LINE_UNAVAILABLE");
  assert.throws(() => deriveSettledLine("nachweis/v1", { amount: "12.345", currency: "EUR", railRef: "x" }), (e) => e.code === "UNSUPPORTED_AMOUNT");
  assert.throws(() => deriveSettledLine("other", {}), (e) => e.code === "PROFILE_UNKNOWN");

  assert.equal(verifyProfileRecordLink({ profile: "other", recordBytes: var1Bytes }).verdict, "REJECTED_PROFILE_UNKNOWN");
  const missing = verifyProfileRecordLink({ profile: "VAR/1" });
  assert.equal(missing.verdict, "REJECTED_INPUT");
  assert.ok(missing.issues.includes("INVALID_RECORD_BYTES"));
  assert.equal(verifyProfileRecordLink(null).verdict, "REJECTED_INPUT");
});

test("runnable bridge exits 0 and prints the pinned carried and internal values", () => {
  const cli = path.join(REPO, "examples", "acp-evidence-link", "run-profile-record-link.mjs");
  const result = spawnSync(process.execPath, [cli], { cwd: REPO, encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.spec, PROFILE_LINK_SPEC);
  assert.equal(parsed.cases.length, 9);
  assert.equal(parsed.fixtures.var1.carried_canonical_digest, VAR1_CANONICAL);
  assert.equal(parsed.fixtures.var1.carried_pretty_digest, VAR1_PRETTY);
  assert.equal(parsed.fixtures.var1.internal_hash, VAR1_CANONICAL);
  assert.equal(parsed.fixtures.var1.body_digest, VAR1_BODY_DIGEST);
  assert.equal(parsed.fixtures.nachweis_v1.record_id, NACHWEIS_RECORD_ID);
  assert.equal(parsed.fixtures.nachweis_v1.internal_record_hash, NACHWEIS_INTERNAL_HASH);
  assert.equal(parsed.fixtures.nachweis_v1.carried_record_octets_digest, NACHWEIS_CARRIED_OCTETS);
  assert.equal(parsed.fixtures.nachweis_v1.carried_compact_digest, NACHWEIS_COMPACT);
  assert.ok(parsed.cases.every((c) => c.ok === (c.verdict === "CONFORMANT")));
  assert.match(parsed.boundary, /VERIFIED != SAFE/);
});
