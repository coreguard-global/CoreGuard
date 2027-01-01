import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  PB_SPEC,
  evaluatePrepaymentBoundary,
  rfc7638Thumbprint,
  signPrepaymentReceipt,
  verifyPrepaymentReceiptSignature,
} from "../../packages/x402/prepayment-boundary.mjs";
import {
  PB_ROWS_SPEC,
  PB_FIVE_ROWS,
  buildPrepaymentRows,
} from "../../packages/x402/prepayment-boundary-rows.mjs";
import { jcs } from "../../packages/x402/delivery-recovery.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");
const bundle = resolve(repo, "examples/x402-prepayment-boundary");
const casesPacket = JSON.parse(readFileSync(resolve(bundle, "fixtures/cases.json"), "utf8"));
const expectedPacket = JSON.parse(readFileSync(resolve(bundle, "expected-results.json"), "utf8"));
const publicationPacket = JSON.parse(readFileSync(resolve(bundle, "publication.json"), "utf8"));

function caseById(id) {
  const found = casesPacket.cases.find((c) => c.caseId === id);
  assert.ok(found, `fixture case ${id} exists`);
  return found;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

test("x402 prepayment boundary: fixture packet replays 12/12 exact results", () => {
  assert.equal(casesPacket.cases.length, 12);
  assert.equal(casesPacket.spec, PB_SPEC);
  assert.equal(expectedPacket.spec, PB_SPEC);
  for (const fixture of casesPacket.cases) {
    const actual = clone(evaluatePrepaymentBoundary(fixture));
    assert.deepEqual(actual, expectedPacket.results[fixture.caseId], fixture.caseId);
  }
});

test("x402 prepayment boundary: verifier exits PASS, checks manifest and reports 12/12", () => {
  const r = spawnSync(process.execPath, [resolve(bundle, "verify.mjs")], {
    cwd: repo,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /fixture results: 12\/12 exact/);
  assert.match(r.stdout, /publication rows: 5\/5 matched/);
  assert.match(r.stdout, /manifest entries verified: 10/);
  assert.match(r.stdout, /RESULT: PASS/);
  assert.doesNotMatch(r.stderr, /FAILURES/);
});

test("x402 prepayment boundary: RFC 7638 thumbprints match fixture issuer keys", () => {
  for (const entry of casesPacket.issuer_keys) {
    assert.equal(rfc7638Thumbprint(entry.jwk), entry.thumbprint);
    assert.match(entry.thumbprint, /^[A-Za-z0-9_-]{43}$/);
  }
  assert.throws(() => rfc7638Thumbprint({ kty: "RSA", n: "x", e: "AQAB" }), TypeError);
  assert.throws(() => rfc7638Thumbprint({ kty: "OKP", crv: "X25519", x: "abc" }), TypeError);
});

test("x402 prepayment boundary: receipt sign/verify roundtrip and tamper detection", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const jwk = publicKey.export({ format: "jwk" });
  const body = {
    spec: PB_SPEC,
    receiptId: "rcpt_test_roundtrip",
    issuedAt: "2026-12-30T00:00:00.000Z",
    issuer: { name: "synthetic-test-issuer", key: { kty: "OKP", crv: "Ed25519", x: jwk.x } },
    decision: "conditions_verified_before_payment",
    scope: "before_payment_conditions_only",
    claims: ["conditions_verified_before_payment"],
    conditions: [{ id: "counterparty_listed", verified: true }],
    subject: { endpoint: "https://seller.example/resource", amount: "1.00", currency: "USD", network: "testnet" },
  };
  const signed = signPrepaymentReceipt({ receipt: body, privateKey });
  assert.equal(verifyPrepaymentReceiptSignature(signed).result, "VALID");
  assert.equal(verifyPrepaymentReceiptSignature(signed).keyThumbprint, rfc7638Thumbprint(jwk));
  assert.equal(verifyPrepaymentReceiptSignature({ ...signed, receiptId: "rcpt_tampered" }).result, "FAIL");
  assert.equal(verifyPrepaymentReceiptSignature({ ...body }).result, "NOT_RUN");
  const canonical = Buffer.from(`CG-X402-PREPAY-BOUNDARY/1:RECEIPT\n${jcs(body)}`, "utf8");
  const raw = sign(null, canonical, privateKey).toString("base64");
  assert.equal(signed.signature, raw, "signPrepaymentReceipt uses domain-separated JCS bytes");
});

test("x402 prepayment boundary: buyer acceptedKeys gates the issuer key", () => {
  const fixture = clone(caseById("issuer-key-outside-accepted-keys"));
  const result = evaluatePrepaymentBoundary(fixture);
  assert.equal(result.verdict, "REJECTED");
  assert.equal(result.receipt.signature, "VALID");
  assert.equal(result.receipt.key_in_accepted_keys, false);
  assert.equal(result.prepayment.accepted_by_buyer_policy, false);
  assert.ok(result.codes.includes("ISSUER_KEY_NOT_ACCEPTED"));
  fixture.buyerPolicy.acceptedKeys = [fixture.receipt.issuer.key
    ? rfc7638Thumbprint(fixture.receipt.issuer.key)
    : "missing"];
  assert.equal(evaluatePrepaymentBoundary(fixture).verdict, "VERIFIED");
});

test("x402 prepayment boundary: no acceptedKeys means NOT_APPLIED, never default trust", () => {
  const fixture = clone(caseById("accepted-keys-not-configured"));
  const result = evaluatePrepaymentBoundary(fixture);
  assert.equal(result.verdict, "NOT_APPLIED");
  assert.equal(result.prepayment.policy_applied, false);
  assert.equal(result.receipt.accepted_by_buyer_policy, null);
  assert.equal(result.prepayment.conditions_verified_before_payment, false);
  const malformed = clone(fixture);
  malformed.buyerPolicy.acceptedKeys = ["not-a-thumbprint"];
  const result2 = evaluatePrepaymentBoundary(malformed);
  assert.ok(result2.codes.includes("ACCEPTED_KEYS_MALFORMED"));
  assert.equal(result2.verdict, "NOT_APPLIED");
});

test("x402 prepayment boundary: internal policy needs no third-party receipt or provider", () => {
  const fixture = clone(caseById("no-capability-internal-policy"));
  const result = evaluatePrepaymentBoundary(fixture);
  assert.equal(result.verdict, "NOT_REQUIRED");
  assert.equal(result.prepayment.status, "BUYER_POLICY_INTERNAL_NO_RECEIPT_REQUIRED");
  assert.equal(result.architecture.provider_used, null);
  assert.equal(result.architecture.protocol_names_provider, false);
  assert.equal(result.architecture.capability.optional, true);
  assert.equal(result.receipt.signature, "NOT_RUN");
});

test("x402 prepayment boundary: unknown policy mode fails closed", () => {
  const fixture = clone(caseById("accepted-receipt-conditions-verified"));
  fixture.buyerPolicy.mode = "any_signed_receipt";
  const result = evaluatePrepaymentBoundary(fixture);
  assert.equal(result.verdict, "REJECTED");
  assert.equal(result.prepayment.status, "PRECHECK_REJECTED_POLICY_INVALID");
  assert.ok(result.codes.includes("BUYER_POLICY_MODE_INVALID"));
});

test("x402 prepayment boundary: missing receipt under external policy fails closed", () => {
  const fixture = clone(caseById("receipt-missing-under-buyer-policy"));
  const result = evaluatePrepaymentBoundary(fixture);
  assert.equal(result.verdict, "REJECTED");
  assert.equal(result.prepayment.status, "PRECHECK_REJECTED_RECEIPT_MISSING");
  assert.ok(result.codes.includes("RECEIPT_MISSING_UNDER_BUYER_POLICY"));
  assert.equal(result.payment.status, "SETTLED", "payment layer stays separate");
});

test("x402 prepayment boundary: receipt claiming fulfilment is refused out of scope", () => {
  const fixture = clone(caseById("receipt-claims-fulfilment-out-of-scope"));
  const result = evaluatePrepaymentBoundary(fixture);
  assert.equal(result.verdict, "REJECTED");
  assert.equal(result.receipt.scope_ok, false);
  assert.deepEqual(result.receipt.fulfilment_claims, ["claims:fulfilment_established", "establishes_fulfilment"]);
  assert.equal(result.fulfilment.status, "NOT_ESTABLISHED");
  assert.equal(result.fulfilment.established_by_prepayment_receipt, false);
});

test("x402 prepayment boundary: tampered receipt signature is refused", () => {
  const fixture = clone(caseById("tampered-receipt-signature"));
  const result = evaluatePrepaymentBoundary(fixture);
  assert.equal(result.verdict, "REJECTED");
  assert.equal(result.receipt.signature, "FAIL");
  assert.equal(result.prepayment.status, "PRECHECK_REJECTED_RECEIPT_SIGNATURE_INVALID");
  assert.ok(result.codes.includes("RECEIPT_SIGNATURE_INVALID"));
});

test("x402 prepayment boundary: valid receipt does not turn failed payment into settled", () => {
  const fixture = clone(caseById("receipt-valid-settlement-failed"));
  const result = evaluatePrepaymentBoundary(fixture);
  assert.equal(result.verdict, "VERIFIED");
  assert.equal(result.payment.status, "FAILED");
  assert.equal(result.payment.established_by_receipt, false);
  assert.equal(result.prepayment.establishes_settlement, false);
  assert.equal(result.fulfilment.status, "NOT_ESTABLISHED");
});

test("x402 prepayment boundary: settled payment with a failed report names the disagreement and omitted id", () => {
  const fixture = clone(caseById("settled-report-says-failed"));
  const result = evaluatePrepaymentBoundary(fixture);
  assert.equal(result.payment.status, "SETTLED");
  assert.equal(result.agent_report.status, "DISAGREES_WITH_PAYMENT_OBSERVATION");
  assert.equal(result.agent_report.agrees_with_payment_observation, false);
  assert.equal(result.agent_report.transaction_id_in_recorded_actions, true);
  assert.equal(result.agent_report.report_omits_transaction_id, true);
  assert.ok(result.codes.includes("AGENT_REPORT_DISAGREES_WITH_PAYMENT_OBSERVATION"));
  assert.ok(result.codes.includes("AGENT_REPORT_OMITS_TRANSACTION_ID_IN_RECORDED_ACTIONS"));
  assert.equal(result.payment.status, "SETTLED", "report does not rewrite payment status");
});

test("x402 prepayment boundary: a success report cannot settle an unknown payment", () => {
  const fixture = clone(caseById("report-says-success-settlement-unknown"));
  const result = evaluatePrepaymentBoundary(fixture);
  assert.equal(result.payment.status, "UNKNOWN");
  assert.equal(result.agent_report.status, "DISAGREES_WITH_PAYMENT_OBSERVATION");
  assert.equal(result.agent_report.authoritative, false);
  assert.equal(result.payment.established_by_agent_report, false);
  assert.equal(result.fulfilment.status, "NOT_ESTABLISHED");
});

test("x402 prepayment boundary: fulfilment stays unestablished by receipt, payment and report", () => {
  const noEvidence = evaluatePrepaymentBoundary(clone(caseById("settled-success-no-fulfilment")));
  assert.equal(noEvidence.verdict, "VERIFIED");
  assert.equal(noEvidence.fulfilment.status, "NOT_ESTABLISHED");
  assert.equal(noEvidence.fulfilment.verified_by_this_profile, false);

  const withEvidence = evaluatePrepaymentBoundary(clone(caseById("separate-fulfilment-evidence-present")));
  assert.equal(withEvidence.fulfilment.evidence_present, true);
  assert.equal(withEvidence.fulfilment.status, "SEPARATE_EVIDENCE_PRESENT_NOT_VERIFIED_BY_THIS_PROFILE");
  assert.equal(withEvidence.fulfilment.verified_by_this_profile, false);
  assert.equal(withEvidence.fulfilment.established_by_prepayment_receipt, false);
  assert.equal(withEvidence.fulfilment.established_by_payment_observation, false);
  assert.equal(withEvidence.fulfilment.established_by_agent_report, false);
  for (const r of [noEvidence, withEvidence]) {
    assert.equal(r.prepayment.establishes_settlement, false);
    assert.equal(r.prepayment.establishes_fulfilment, false);
  }
});

test("x402 prepayment boundary: observation not from the payment layer leaves status UNKNOWN and is named", () => {
  const fixture = clone(caseById("accepted-receipt-conditions-verified"));
  fixture.paymentObservation = { source: "agent_claim", status: "settled", transactionId: "tx_agent_0001" };
  const result = evaluatePrepaymentBoundary(fixture);
  assert.equal(result.payment.status, "UNKNOWN");
  assert.equal(result.payment.source, "agent_claim");
  assert.ok(result.codes.includes("PAYMENT_OBSERVATION_NOT_PAYMENT_LAYER"));
  const missing = evaluatePrepaymentBoundary({ ...clone(fixture), paymentObservation: null });
  assert.ok(missing.codes.includes("PAYMENT_OBSERVATION_MISSING"));
  assert.equal(missing.payment.status, "UNKNOWN");
});

test("x402 prepayment boundary: publication view matches the replayed results and names the five rows", () => {
  const results = {};
  for (const fixture of casesPacket.cases) {
    results[fixture.caseId] = evaluatePrepaymentBoundary(fixture);
  }
  const computed = clone(buildPrepaymentRows(results));
  assert.deepEqual(computed, publicationPacket);
  assert.equal(computed.spec, PB_ROWS_SPEC);
  assert.equal(computed.rowCount, 5);
  assert.deepEqual(computed.rows.map((row) => row.row), [...PB_FIVE_ROWS]);
  for (const row of computed.rows) assert.equal(row.match, true, row.row);

  const beside = computed.rows.find((row) => row.row === "disagreements-published-beside-matches");
  assert.equal(beside.observed.disagreements.length, 2);
  assert.equal(beside.observed.matches.length, 10);
  assert.deepEqual(
    beside.observed.disagreements.map((row) => row.caseId).sort(),
    ["report-says-success-settlement-unknown", "settled-report-says-failed"],
  );
  assert.equal(computed.besideMatches.length, 12);
  const layers = computed.rows.find((row) => row.row === "layers-never-borrow");
  assert.equal(layers.observed.cases_checked, 12);
  assert.deepEqual(layers.observed.borrowed_layer_fields, []);
});

test("x402 prepayment boundary: publication rows fail on drift", () => {
  const results = {};
  for (const fixture of casesPacket.cases) {
    results[fixture.caseId] = clone(evaluatePrepaymentBoundary(fixture));
  }
  const drifted = clone(results);
  drifted["accepted-keys-not-configured"].verdict = "VERIFIED";
  const published = clone(buildPrepaymentRows(drifted));
  assert.equal(published.rows.find((row) => row.row === "no-accepted-keys-not-applied").match, false);

  const borrowed = clone(results);
  borrowed["settled-report-says-failed"].payment.established_by_agent_report = true;
  const publishedBorrow = clone(buildPrepaymentRows(borrowed));
  const layers = publishedBorrow.rows.find((row) => row.row === "layers-never-borrow");
  assert.equal(layers.match, false);
  assert.deepEqual(layers.observed.borrowed_layer_fields, ["settled-report-says-failed:payment.established_by_agent_report"]);
});

test("x402 prepayment boundary: fixture evaluation is deterministic", () => {
  const first = casesPacket.cases.map((c) => clone(evaluatePrepaymentBoundary(c)));
  const second = casesPacket.cases.map((c) => clone(evaluatePrepaymentBoundary(c)));
  assert.deepEqual(first, second);
  const digest = createHash("sha256").update(jcs(first), "utf8").digest("hex");
  assert.equal(digest.length, 64);
});
