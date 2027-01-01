#!/usr/bin/env node
/**
 * Offline verifier for the x402 pre-payment verification boundary fixture packet.
 *
 * Usage:
 *   node examples/x402-prepayment-boundary/verify.mjs
 *
 * The verifier checks the pinned manifest first, then replays every fixture
 * case against the reference evaluator and compares the full report with
 * expected-results.json. No network, no wallet, no chain access, no payment.
 */
import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import {
  PB_SPEC,
  PB_BOUNDARY,
  evaluatePrepaymentBoundary,
} from "../../packages/x402/prepayment-boundary.mjs";
import {
  PB_ROWS_SPEC,
  PB_FIVE_ROWS,
  buildPrepaymentRows,
} from "../../packages/x402/prepayment-boundary-rows.mjs";

const BUNDLE_DIR = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = resolve(BUNDLE_DIR, "MANIFEST.sha256");
const REQUIRED_MANIFEST_ENTRIES = Object.freeze([
  "README.md",
  "fixtures/cases.json",
  "expected-results.json",
  "publication.json",
  "verify.mjs",
  "../../packages/x402/prepayment-boundary.mjs",
  "../../packages/x402/prepayment-boundary-rows.mjs",
  "../../packages/x402/delivery-recovery.mjs",
  "../../spec/x402-prepayment-boundary-v0.1.md",
  "../../spec/x402-delivery-recovery-v0.1.md",
]);

const failures = [];
const fail = (message) => failures.push(message);

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function verifyManifest() {
  if (!existsSync(MANIFEST_PATH)) {
    fail("MANIFEST.sha256 is missing");
    return 0;
  }
  const seen = new Set();
  const lines = readFileSync(MANIFEST_PATH, "utf8").split(/\r?\n/).filter(Boolean);
  for (const line of lines) {
    const match = /^([0-9a-f]{64})  (.+)$/.exec(line);
    if (!match) {
      fail(`malformed manifest line: ${JSON.stringify(line)}`);
      continue;
    }
    const [, expected, rel] = match;
    if (seen.has(rel)) fail(`duplicate manifest entry: ${rel}`);
    seen.add(rel);
    const abs = resolve(BUNDLE_DIR, rel);
    if (!existsSync(abs)) {
      fail(`manifest entry missing on disk: ${rel}`);
      continue;
    }
    const actual = sha256File(abs);
    if (actual !== expected) {
      fail(`manifest hash mismatch for ${rel}: expected ${expected}, actual ${actual}`);
    }
  }
  for (const rel of REQUIRED_MANIFEST_ENTRIES) {
    if (!seen.has(rel)) fail(`required manifest entry missing: ${rel}`);
  }
  return seen.size;
}

function evaluateAll(cases) {
  const results = {};
  for (const fixture of cases) {
    results[fixture.caseId] = evaluatePrepaymentBoundary(fixture);
  }
  return results;
}

function assertInvariants(cases, results) {
  if (cases.length !== 12) fail(`expected 12 fixture cases, found ${cases.length}`);
  const expect = (condition, message) => {
    if (!condition) fail(message);
  };

  for (const fixture of cases) {
    const r = results[fixture.caseId];
    if (!r) {
      fail(`missing result for ${fixture.caseId}`);
      continue;
    }
    expect(r.spec === PB_SPEC, `${fixture.caseId}: wrong spec`);
    expect(r.architecture?.trust_policy_owner === "buyer",
      `${fixture.caseId}: trust policy owner must be the buyer`);
    expect(r.architecture?.protocol_names_provider === false,
      `${fixture.caseId}: protocol must not name a provider`);
    expect(r.architecture?.issuer_independence === "NOT_VERIFIED_BY_THIS_PROFILE",
      `${fixture.caseId}: issuer independence must stay unverified`);
    expect(r.prepayment?.establishes_settlement === false,
      `${fixture.caseId}: prepayment must not establish settlement`);
    expect(r.prepayment?.establishes_fulfilment === false,
      `${fixture.caseId}: prepayment must not establish fulfilment`);
    expect(r.payment?.chain_verified_by_this_profile === false,
      `${fixture.caseId}: payment observation must not be chain-verified here`);
    expect(r.payment?.established_by_receipt === false,
      `${fixture.caseId}: receipt must not establish payment`);
    expect(r.payment?.established_by_agent_report === false,
      `${fixture.caseId}: agent report must not establish payment`);
    expect(r.fulfilment?.established_by_prepayment_receipt === false,
      `${fixture.caseId}: receipt must not establish fulfilment`);
    expect(r.fulfilment?.established_by_payment_observation === false,
      `${fixture.caseId}: payment observation must not establish fulfilment`);
    expect(r.fulfilment?.established_by_agent_report === false,
      `${fixture.caseId}: agent report must not establish fulfilment`);
    expect(r.fulfilment?.verified_by_this_profile === false,
      `${fixture.caseId}: this profile never verifies fulfilment`);
    expect(r.agent_report?.authoritative === false,
      `${fixture.caseId}: agent report must stay non-authoritative`);
    if (r.verdict === "VERIFIED") {
      expect(r.prepayment?.conditions_verified_before_payment === true,
        `${fixture.caseId}: VERIFIED requires conditions verified`);
      expect(r.receipt?.key_in_accepted_keys === true,
        `${fixture.caseId}: VERIFIED requires an accepted issuer key`);
    } else {
      expect(r.prepayment?.conditions_verified_before_payment === false,
        `${fixture.caseId}: non-VERIFIED must not report conditions verified`);
    }
    if (r.verdict === "NOT_APPLIED") {
      expect(r.prepayment?.policy_applied === false,
        `${fixture.caseId}: NOT_APPLIED must not report policy applied`);
      expect(r.prepayment?.accepted_keys_configured === false,
        `${fixture.caseId}: NOT_APPLIED requires no accepted keys`);
    }
  }

  const internal = results["no-capability-internal-policy"];
  expect(internal?.verdict === "NOT_REQUIRED", "internal policy must be NOT_REQUIRED");
  expect(internal?.prepayment?.status === "BUYER_POLICY_INTERNAL_NO_RECEIPT_REQUIRED",
    "internal policy status must name the buyer policy");
  expect(internal?.architecture?.capability?.required === false,
    "capability must remain optional");
  expect(internal?.architecture?.provider_used === null,
    "internal policy must name no provider");

  const accepted = results["accepted-receipt-conditions-verified"];
  expect(accepted?.verdict === "VERIFIED", "accepted receipt must be VERIFIED");
  expect(accepted?.prepayment?.status === "PRECHECK_CONDITIONS_VERIFIED",
    "accepted receipt status must be PRECHECK_CONDITIONS_VERIFIED");

  const foreignKey = results["issuer-key-outside-accepted-keys"];
  expect(foreignKey?.verdict === "REJECTED", "foreign issuer key must be REJECTED");
  expect(foreignKey?.prepayment?.status === "PRECHECK_REJECTED_KEY_NOT_ACCEPTED",
    "foreign issuer key must fail with KEY_NOT_ACCEPTED");
  expect(foreignKey?.receipt?.signature === "VALID",
    "foreign issuer key receipt must still verify under its own key");
  expect(foreignKey?.codes?.includes("ISSUER_KEY_NOT_ACCEPTED"),
    "foreign issuer key must name ISSUER_KEY_NOT_ACCEPTED");

  const notConfigured = results["accepted-keys-not-configured"];
  expect(notConfigured?.verdict === "NOT_APPLIED",
    "unconfigured acceptedKeys must be NOT_APPLIED");
  expect(notConfigured?.prepayment?.status === "POLICY_NOT_APPLIED_NO_ACCEPTED_KEYS",
    "unconfigured acceptedKeys must name POLICY_NOT_APPLIED_NO_ACCEPTED_KEYS");
  expect(notConfigured?.receipt?.accepted_by_buyer_policy === null,
    "unconfigured acceptedKeys must not accept or reject the issuer");

  const scope = results["receipt-claims-fulfilment-out-of-scope"];
  expect(scope?.verdict === "REJECTED", "fulfilment claim must be REJECTED");
  expect(scope?.prepayment?.status === "PRECHECK_REJECTED_SCOPE_VIOLATION",
    "fulfilment claim must fail with SCOPE_VIOLATION");
  expect(scope?.receipt?.scope_ok === false, "fulfilment claim must fail scope check");
  expect(scope?.fulfilment?.status === "NOT_ESTABLISHED",
    "fulfilment claim in a receipt must not establish fulfilment");
  expect(scope?.codes?.includes("RECEIPT_CLAIMS_FULFILMENT_OUT_OF_SCOPE"),
    "fulfilment claim must name RECEIPT_CLAIMS_FULFILMENT_OUT_OF_SCOPE");

  const failedSettlement = results["receipt-valid-settlement-failed"];
  expect(failedSettlement?.verdict === "VERIFIED",
    "valid receipt with failed settlement must still be VERIFIED for pre-check");
  expect(failedSettlement?.payment?.status === "FAILED",
    "payment observation must stay FAILED");
  expect(failedSettlement?.payment?.established_by_receipt === false,
    "receipt must not turn failed payment into settled");

  const reportDisagrees = results["settled-report-says-failed"];
  expect(reportDisagrees?.payment?.status === "SETTLED",
    "payment observation must stay SETTLED");
  expect(reportDisagrees?.agent_report?.status === "DISAGREES_WITH_PAYMENT_OBSERVATION",
    "failed report must disagree with settled payment");
  expect(reportDisagrees?.agent_report?.report_omits_transaction_id === true,
    "failed report must be recorded as omitting the transaction id");
  expect(reportDisagrees?.codes?.includes("AGENT_REPORT_DISAGREES_WITH_PAYMENT_OBSERVATION"),
    "disagreement must be named");
  expect(reportDisagrees?.codes?.includes("AGENT_REPORT_OMITS_TRANSACTION_ID_IN_RECORDED_ACTIONS"),
    "omitted transaction id must be named");

  const successVsUnknown = results["report-says-success-settlement-unknown"];
  expect(successVsUnknown?.payment?.status === "UNKNOWN",
    "unknown payment observation must stay UNKNOWN");
  expect(successVsUnknown?.agent_report?.status === "DISAGREES_WITH_PAYMENT_OBSERVATION",
    "success report must disagree with unknown payment");
  expect(successVsUnknown?.payment?.established_by_agent_report === false,
    "agent report must not settle an unknown payment");

  const noFulfilment = results["settled-success-no-fulfilment"];
  expect(noFulfilment?.verdict === "VERIFIED", "settled-success case must be VERIFIED");
  expect(noFulfilment?.payment?.status === "SETTLED", "settled-success payment must be SETTLED");
  expect(noFulfilment?.fulfilment?.status === "NOT_ESTABLISHED",
    "settled success without evidence must leave fulfilment NOT_ESTABLISHED");

  const missing = results["receipt-missing-under-buyer-policy"];
  expect(missing?.verdict === "REJECTED", "missing receipt must be REJECTED");
  expect(missing?.prepayment?.status === "PRECHECK_REJECTED_RECEIPT_MISSING",
    "missing receipt must fail with RECEIPT_MISSING");
  expect(missing?.codes?.includes("RECEIPT_MISSING_UNDER_BUYER_POLICY"),
    "missing receipt must name RECEIPT_MISSING_UNDER_BUYER_POLICY");

  const tampered = results["tampered-receipt-signature"];
  expect(tampered?.verdict === "REJECTED", "tampered signature must be REJECTED");
  expect(tampered?.prepayment?.status === "PRECHECK_REJECTED_RECEIPT_SIGNATURE_INVALID",
    "tampered signature must fail with RECEIPT_SIGNATURE_INVALID");
  expect(tampered?.receipt?.signature === "FAIL",
    "tampered receipt signature must be FAIL");

  const separate = results["separate-fulfilment-evidence-present"];
  expect(separate?.verdict === "VERIFIED",
    "separate fulfilment evidence must not change pre-payment verdict");
  expect(separate?.fulfilment?.evidence_present === true,
    "separate fulfilment evidence presence must be recorded");
  expect(separate?.fulfilment?.verified_by_this_profile === false,
    "separate fulfilment evidence must not be verified here");
  expect(separate?.fulfilment?.status === "SEPARATE_EVIDENCE_PRESENT_NOT_VERIFIED_BY_THIS_PROFILE",
    "separate fulfilment evidence must keep its own status");
}

function main() {
  const manifestEntries = verifyManifest();
  const casesPath = resolve(BUNDLE_DIR, "fixtures/cases.json");
  const expectedPath = resolve(BUNDLE_DIR, "expected-results.json");
  if (!existsSync(casesPath) || !existsSync(expectedPath)) {
    fail("fixture cases or expected results are missing");
  } else {
    const casesPacket = JSON.parse(readFileSync(casesPath, "utf8"));
    const expectedPacket = JSON.parse(readFileSync(expectedPath, "utf8"));
    if (casesPacket.packetId !== "x402-prepayment-boundary-v0.1") {
      fail(`unexpected cases packetId: ${casesPacket.packetId}`);
    }
    if (expectedPacket.spec !== PB_SPEC) fail(`unexpected expected spec: ${expectedPacket.spec}`);
    if (casesPacket.cases.length !== Object.keys(expectedPacket.results).length) {
      fail("fixture case count and expected result count differ");
    }
    const actualResults = evaluateAll(casesPacket.cases);
    let exact = 0;
    for (const fixture of casesPacket.cases) {
      const id = fixture.caseId;
      if (isDeepStrictEqual(JSON.parse(JSON.stringify(actualResults[id])), expectedPacket.results[id])) {
        exact += 1;
      } else {
        fail(`result drift for ${id}`);
      }
    }
    assertInvariants(casesPacket.cases, actualResults);

    const publicationPath = resolve(BUNDLE_DIR, "publication.json");
    if (!existsSync(publicationPath)) {
      fail("publication.json is missing");
    } else {
      const expectedPublication = JSON.parse(readFileSync(publicationPath, "utf8"));
      const actualPublication = JSON.parse(JSON.stringify(buildPrepaymentRows(actualResults)));
      if (expectedPublication.spec !== PB_ROWS_SPEC) {
        fail(`unexpected publication spec: ${expectedPublication.spec}`);
      }
      if (!isDeepStrictEqual(actualPublication, expectedPublication)) {
        fail("publication drift: publication.json does not match the recomputed five-row view");
      }
      const rows = actualPublication.rows ?? [];
      if (rows.length !== PB_FIVE_ROWS.length) {
        fail(`expected ${PB_FIVE_ROWS.length} publication rows, found ${rows.length}`);
      }
      for (let i = 0; i < PB_FIVE_ROWS.length; i += 1) {
        if (rows[i]?.row !== PB_FIVE_ROWS[i]) {
          fail(`publication row ${i} must be ${PB_FIVE_ROWS[i]}, found ${rows[i]?.row}`);
        }
        if (rows[i]?.match !== true) {
          fail(`publication row ${PB_FIVE_ROWS[i]} does not match the expected finding`);
        }
      }
      const matchedRows = rows.filter((row) => row.match === true).length;
      console.log(`publication rows: ${matchedRows}/${PB_FIVE_ROWS.length} matched`);
    }

    console.log("packet: x402-prepayment-boundary-v0.1");
    console.log("spec: " + PB_SPEC);
    console.log("cases:");
    for (const fixture of casesPacket.cases) {
      const r = actualResults[fixture.caseId];
      console.log(`  ${fixture.caseId}: ${r.verdict} (${r.prepayment.status})`);
    }
    console.log("fixture results: " + (failures.length === 0
      ? `${exact}/${casesPacket.cases.length} exact`
      : "FAILED"));
  }
  console.log("manifest entries verified: " + manifestEntries);
  console.log("boundary: " + PB_BOUNDARY);
  if (failures.length > 0) {
    console.error("FAILURES:");
    for (const message of failures) console.error("  - " + message);
    process.exitCode = 1;
  } else {
    console.log("RESULT: PASS");
    process.exitCode = 0;
  }
}

main();
