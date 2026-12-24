import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildBaselineReport,
  serializeReport,
  BOUNDARY,
  NACHWEIS_RECEIPT_ID,
  VAR1_RECEIPT_ID,
} from "../../examples/var1-offline-assurance/assurance.mjs";
import { checkReport } from "../../examples/var1-offline-assurance/run.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASELINE_PATH = path.join(HERE, "..", "..", "examples", "var1-offline-assurance", "baseline.json");

test("VAR1 offline assurance: committed baseline is byte-identical to a fresh report", () => {
  const fresh = serializeReport(buildBaselineReport());
  const committed = fs.readFileSync(BASELINE_PATH, "utf8");
  assert.equal(committed, fresh);
});

test("VAR1 offline assurance: every probe lands as expected and both profiles name their gaps", () => {
  const report = buildBaselineReport();
  const check = checkReport(report);
  assert.deepEqual(check.failures, []);
  assert.equal(check.ok, true);
  assert.equal(report.records.var1.offline_result, "VERIFIED");
  assert.equal(report.records.var1.subject.receipt_id, VAR1_RECEIPT_ID);
  assert.equal(report.records.nachweis_v1.offline_result, "ok");
  assert.equal(report.records.nachweis_v1.subject.receipt_id, NACHWEIS_RECEIPT_ID);
  assert.equal(report.summary.probes_total, 12);
  assert.equal(report.summary.probes_as_expected, 12);
});

test("VAR1 offline assurance: the clock gap is shown by a future-dated receipt that still verifies", () => {
  const report = buildBaselineReport();
  const future = report.records.var1.probes.find((p) => p.name === "future_dated_receipt");
  assert.ok(future);
  assert.equal(future.actual, "VERIFIED");
  assert.equal(future.ok, true);
  assert.match(future.question, /2027-01-01/);
  assert.match(future.question, /2026-06-01/);
  const gap = report.records.var1.not_established_offline.find((g) => g.code === "CLOCK_ANCHOR_MISSING");
  assert.ok(gap);
  assert.match(gap.why, /future_dated_receipt/);
});

test("VAR1 offline assurance: tamper, signature-valid drift, unpinned key and wrong intent refuse as named", () => {
  const probes = buildBaselineReport().records.var1.probes;
  const byName = Object.fromEntries(probes.map((p) => [p.name, p]));
  assert.match(byName.unsigned_tamper_total.actual, /VERIFICATION_FAILED/);
  assert.match(byName.unsigned_tamper_total.actual, /subject is the receipt body/);
  assert.match(byName.resigned_drift_total.actual, /VERIFICATION_FAILED drift=\[total_minor\]/);
  assert.match(byName.unpinned_issuer.actual, /NOT_CHECKED \(key_status=unknown\)/);
  assert.match(byName.pin_outside_validity.actual, /VERIFICATION_FAILED \(key_status=not-yet-valid\)/);
  assert.match(byName.wrong_expected_intent.actual, /VERIFICATION_FAILED/);
});

test("VAR1 offline assurance: nachweis/v1 baseline resolves and tampering names the right codes", () => {
  const probes = buildBaselineReport().records.nachweis_v1.probes;
  const byName = Object.fromEntries(probes.map((p) => [p.name, p]));
  assert.equal(byName.baseline_resolution.actual, "ok=true codes=[]");
  assert.equal(byName.edited_amount.actual, "ok=false codes=[HASH_MISMATCH, AMOUNT_DRIFT]");
  assert.equal(byName.swapped_payee.actual, "ok=false codes=[HASH_MISMATCH, PAYEE_DRIFT]");
  assert.equal(byName.tampered_decision.actual, "ok=false codes=[REF_HASH_MISMATCH]");
  assert.equal(byName.unknown_receipt_id.actual, "ok=false codes=[RECORD_NOT_FOUND]");
});

test("VAR1 offline assurance: boundary states what is not claimed", () => {
  assert.match(BOUNDARY, /do not establish who the key holder is/);
  assert.match(BOUNDARY, /No network, no wall clock, no account, no key server/);
  const report = buildBaselineReport();
  assert.match(report.what_this_is_not, /Not a Metrecept report/);
  assert.match(report.what_this_is_not, /not a certification/);
  assert.equal(report.records.var1.offline_consistency, "VERIFIED");
  assert.equal(report.records.var1.verified_existence, "NOT_ESTABLISHED_OFFLINE");
  assert.equal(report.records.nachweis_v1.verified_existence, "NOT_ESTABLISHED_OFFLINE");
  assert.equal(report.verification_scope.verified_existence, "NOT_ESTABLISHED_OFFLINE");
  const risks = report.verification_scope.headline_risks.map((r) => r.code);
  assert.deepEqual(risks, ["OFFLINE_VERIFIED_IS_NOT_TIME_PROOF", "PIN_VALIDITY_EVALUATED_AT_SIGNED_ISSUED_AT"]);
  assert.match(report.records.var1.meaning, /Offline consistency only/);
});
