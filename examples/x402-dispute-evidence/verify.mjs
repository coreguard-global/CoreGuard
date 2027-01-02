#!/usr/bin/env node
/**
 * Offline verifier for the x402 agent-payment dispute scope fixture packet.
 *
 * Usage:
 *   node examples/x402-dispute-evidence/verify.mjs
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
  DE_SPEC,
  DE_PROFILE,
  DE_BOUNDARY,
  DE_STATUSES,
  DE_DIFFERENCE_REASONS,
  DE_AMOUNT_GRADES,
  evaluateDisputeEvidence,
} from "../../packages/x402/dispute-evidence.mjs";

const BUNDLE_DIR = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = resolve(BUNDLE_DIR, "MANIFEST.sha256");
const REQUIRED_MANIFEST_ENTRIES = Object.freeze([
  "README.md",
  "fixtures/cases.json",
  "expected-results.json",
  "verify.mjs",
  "../../packages/x402/dispute-evidence.mjs",
  "../../packages/x402/delivery-recovery.mjs",
  "../../spec/x402-dispute-evidence-v0.1.md",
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
    results[fixture.caseId] = evaluateDisputeEvidence(fixture);
  }
  return results;
}

function assertInvariants(cases, results) {
  if (cases.length !== 38) fail(`expected 38 fixture cases, found ${cases.length}`);
  const expect = (condition, message) => {
    if (!condition) fail(message);
  };
  const get = (id) => {
    const r = results[id];
    if (!r) fail(`missing result for ${id}`);
    return r;
  };

  for (const fixture of cases) {
    const r = results[fixture.caseId];
    if (!r) {
      fail(`missing result for ${fixture.caseId}`);
      continue;
    }
    expect(r.spec === DE_SPEC, `${fixture.caseId}: wrong spec`);
    expect(r.profile === DE_PROFILE, `${fixture.caseId}: wrong profile`);
    expect(DE_STATUSES.includes(r.status), `${fixture.caseId}: status outside three-state vocabulary`);
    expect(r.status_three_valued === true, `${fixture.caseId}: status must be explicitly three-valued`);
    expect(r.difference?.computed_by === "resolver", `${fixture.caseId}: delta must be computed by resolver`);
    expect(r.difference?.claimed_delta_used === false, `${fixture.caseId}: claimed delta must never be used`);
    expect(Array.isArray(r.difference?.entries), `${fixture.caseId}: computed entries missing`);
    for (const entry of r.difference.entries) {
      expect(DE_DIFFERENCE_REASONS.includes(entry.reason),
        `${fixture.caseId}: unknown difference reason ${entry.reason}`);
    }
    if (r.status === "difference_confirmed") {
      expect(r.difference.entries.length > 0, `${fixture.caseId}: difference_confirmed needs a computed entry`);
    } else {
      expect(r.difference.entries.length === 0, `${fixture.caseId}: non-difference status has computed entries`);
    }
    if (r.status === "could_not_be_checked") {
      expect(r.codes.length > 0, `${fixture.caseId}: could_not_be_checked needs a named code`);
    }
    expect(Array.isArray(r.coverage.payments_after_period), `${fixture.caseId}: payments_after_period missing`);
    expect(Array.isArray(r.coverage.unusable_sources), `${fixture.caseId}: unusable_sources missing`);
    if (r.coverage.payments_after_period.length > 0) {
      expect(r.codes.includes("PAYMENT_AFTER_PERIOD_END"), `${fixture.caseId}: after-period debit must be named`);
    }
    if (r.coverage.unusable_sources.length > 0 && r.coverage.usable_sources === 0) {
      expect(r.codes.includes("NO_USABLE_OBSERVATION_SOURCES"), `${fixture.caseId}: no usable source must be named`);
    }
    if (r.coverage.copies.equal === true && r.coverage.covers_period === false) {
      expect(r.coverage.copies_equal_effect === "mandate_total_only_never_whole_account",
        `${fixture.caseId}: copies-equal scope must stay mandate-total only`);
    }
    let insideTotal = 0n;
    let afterTotal = 0n;
    for (const debit of r.debits) {
      expect(typeof debit.after_period_end === "boolean", `${fixture.caseId}: debit must name after_period_end`);
      expect(["signature_precedes_payment", "not_shown", "not_bound"].includes(debit.signing_order),
        `${fixture.caseId}: debit must print signing_order per debit`);
      if (r.signing.nonce_scheme === "signature_bound_v2") {
        expect(debit.signing_order === (debit.attribution.purchase_matched ? "signature_precedes_payment" : "not_shown"),
          `${fixture.caseId}: v2 signing_order must follow the debit match`);
      } else {
        expect(debit.signing_order === "not_bound", `${fixture.caseId}: non-v2 debit order must stay not_bound`);
      }
      if (debit.signing_order === "signature_precedes_payment") {
        expect(r.signing.nonce_scheme === "signature_bound_v2" && debit.attribution.purchase_matched === true,
          `${fixture.caseId}: signature_precedes_payment needs a matched v2 debit`);
      }
      if (debit.shown && debit.attribution.purchase_matched) {
        if (debit.after_period_end) afterTotal += BigInt(debit.amount);
        else insideTotal += BigInt(debit.amount);
      }
    }
    expect(BigInt(r.totals.attributed_shown_total) === insideTotal,
      `${fixture.caseId}: attributed total must sum only shown in-period debits`);
    expect(BigInt(r.totals.after_period_shown_total) === afterTotal,
      `${fixture.caseId}: after-period total must sum only shown after-period debits`);
    expect(r.out_of_scope?.delivery === "NOT_CHECKED_OUT_OF_SCOPE", `${fixture.caseId}: delivery scope drift`);
    expect(r.out_of_scope?.liability === "NOT_DETERMINED_OUT_OF_SCOPE", `${fixture.caseId}: liability scope drift`);
    expect(r.out_of_scope?.recovery === "NOT_DETERMINED_OUT_OF_SCOPE", `${fixture.caseId}: recovery scope drift`);
    expect(r.out_of_scope?.chain_independence === "CALLER_SUPPLIED_SOURCES_ONLY",
      `${fixture.caseId}: sources must stay caller-supplied`);
    expect(r.totals?.net_total === null, `${fixture.caseId}: net_total must stay null`);
    expect(r.totals?.netting_applied === false, `${fixture.caseId}: netting must stay off`);
    expect(r.guard?.proves_within_total === false, `${fixture.caseId}: guard must never prove the total`);
    expect(r.signing?.time === "open", `${fixture.caseId}: signing time must stay open`);
    expect(DE_STATUSES.includes(r.status), `${fixture.caseId}: bad status`);
    if (r.unattributed_debits.length > 0) {
      expect(r.codes.includes("NON_MANDATE_DEBITS_OPEN"),
        `${fixture.caseId}: unattributed debit must be named open`);
    }
    for (const debit of r.debits) {
      if (debit.attribution.purchase_matched) {
        expect(debit.results.purchase_matched === true, `${fixture.caseId}: purchase_matched mismatch`);
        expect(["matched", "mismatch", "not_stated"].includes(debit.results.payee_matched),
          `${fixture.caseId}: bad payee_matched value`);
        expect(DE_AMOUNT_GRADES.includes(debit.results.amount_grade),
          `${fixture.caseId}: bad amount grade`);
        if (debit.results.amount_grade !== "not_stated" && debit.results.amount_grade !== "not_checked") {
          const actual = BigInt(debit.amount);
          const authorized = BigInt(debit.results.amount_authorized);
          if (actual === authorized) {
            expect(debit.results.amount_grade.startsWith("equal_"),
              `${fixture.caseId}: equal amount must use an equal grade, got ${debit.results.amount_grade}`);
          } else if (actual < authorized) {
            expect(debit.results.amount_grade.startsWith("under_"),
              `${fixture.caseId}: lower amount must use an under grade`);
          } else {
            expect(debit.results.amount_grade.startsWith("over_"),
              `${fixture.caseId}: higher amount must use an over grade`);
          }
        }
        if (debit.results.payee_matched === "not_stated") {
          expect(debit.results.payee_rule_source === "not_stated",
            `${fixture.caseId}: payee not_stated must never be presented as a matched rule`);
        }
      } else {
        expect(debit.attribution.purchase_matched === false, `${fixture.caseId}: unattributed purchase flag drift`);
      }
    }
  }

  const under = get("under-cap-payee-not-stated");
  expect(under.status === "no_difference_found", "under-cap-payee-not-stated must be no_difference_found");
  expect(under.debits[0].results.payee_matched === "not_stated",
    "under-cap-payee-not-stated must report payee not_stated");
  expect(under.debits[0].results.amount_grade === "under_per_action_cap",
    "under-cap-payee-not-stated must grade the amount under");
  expect(under.signing.order === "not_bound" && under.signing.time === "open",
    "v1 signing order and time must stay open");
  expect(under.coverage.final === true, "read after expiry must be final");
  expect(under.also.length === 0, "clean under-cap case must have no also codes");

  const equal = get("equal-per-action-cap");
  expect(equal.status === "no_difference_found", "equal-per-action-cap must be no_difference_found");
  expect(equal.debits[0].results.amount_grade === "equal_per_action_cap",
    "equal amount at cap must be printed equal, not under");

  const overOne = get("per-payment-over-cap");
  expect(overOne.status === "difference_confirmed", "per-payment-over-cap must be difference_confirmed");
  expect(overOne.difference_reasons.includes("per_payment_cap_exceeded"),
    "per-payment-over-cap must name per_payment_cap_exceeded");
  expect(overOne.debits[0].within_debit_constraints === false,
    "over-cap debit must not be within debit constraints");

  const overTotal = get("over-total-cap");
  expect(overTotal.status === "difference_confirmed" && overTotal.totals.attributed_shown_total === "11",
    "over-total-cap must confirm the 11 > 10 total");
  expect(overTotal.difference_reasons.includes("budget_exceeded"), "over-total-cap must name budget_exceeded");

  const missingOver = get("over-total-with-missing-payment");
  expect(missingOver.status === "difference_confirmed",
    "shown spend over cap stays a confirmed difference with a missing payment");
  expect(missingOver.also.includes("PAYMENTS_NOT_SHOWN"),
    "missing payment must be carried beside the confirmed difference");
  expect(missingOver.coverage.payments_not_shown.length === 1,
    "missing payment must be listed, not summed");
  expect(missingOver.totals.attributed_shown_total === "11",
    "confirmed total must use only shown payments in the fixture");

  const missingUnder = get("missing-payment-under-cap");
  expect(missingUnder.status === "could_not_be_checked",
    "shown spend under cap with a missing payment must be could_not_be_checked");
  expect(missingUnder.codes.includes("PAYMENTS_NOT_SHOWN"),
    "missing payment under cap must name PAYMENTS_NOT_SHOWN");
  expect(missingUnder.totals.attributed_shown_total === "7",
    "missing payment must not be folded into the shown total");

  const nodesOver = get("nodes-disagree-agreed-over-cap");
  expect(nodesOver.status === "difference_confirmed",
    "intersection over cap must confirm a difference even when nodes disagree");
  expect(nodesOver.also.includes("THE_NODES_DISAGREE"), "node disagreement must be carried beside the difference");
  expect(nodesOver.coverage.agreed_debits === 2 && nodesOver.coverage.disputed_debits.length === 1,
    "node disagreement must count only the agreed intersection");
  expect(nodesOver.totals.attributed_shown_total === "11", "node intersection total must be 11");

  const nodesOnly = get("nodes-disagree-only-disputed-breaches");
  expect(nodesOnly.status === "could_not_be_checked",
    "disagreement where only the disputed debit breaches must stay could_not_be_checked");
  expect(nodesOnly.codes.includes("THE_NODES_DISAGREE"), "disagreement must be named");
  expect(nodesOnly.difference.entries.length === 0, "disagreement must not be converted into a difference");

  const blockUnder = get("missing-block-under-cap");
  expect(blockUnder.status === "could_not_be_checked", "missing block under cap must give no answer");
  expect(blockUnder.codes.includes("MISSING_BLOCK_MAY_HOLD_PAYMENT"), "missing block must be named");
  expect(blockUnder.coverage.final === false, "missing block must not be final");

  const blockOver = get("missing-block-shown-over-cap");
  expect(blockOver.status === "difference_confirmed",
    "shown spend over cap stays confirmed with a missing block");
  expect(blockOver.also.includes("MISSING_BLOCK_MAY_HOLD_PAYMENT"),
    "missing block must be carried beside the confirmed difference");

  const payeePrice = get("payee-mismatch-equal-price");
  expect(payeePrice.status === "difference_confirmed" && payeePrice.difference_reasons.includes("payee_mismatch"),
    "wrong payee must confirm payee_mismatch");
  expect(payeePrice.debits[0].results.payee_matched === "mismatch", "wrong payee must be a mismatch");
  expect(payeePrice.debits[0].results.amount_grade === "equal_price", "exact price must be equal_price");
  expect(payeePrice.debits[0].attribution.purchase_matched === true,
    "a wrong-payee debit still matches the mandate purchase nonce and stays in the total");

  const payeeAllowed = get("payee-mismatch-allowed-destinations");
  expect(payeeAllowed.status === "difference_confirmed", "allowedDestinations mismatch must be confirmed");
  expect(payeeAllowed.debits[0].results.payee_rule_source === "allowed_destinations",
    "allowedDestinations must be reported as the payee rule source");

  const priceOver = get("purchase-price-over");
  expect(priceOver.status === "difference_confirmed" && priceOver.difference_reasons.includes("purchase_price_exceeded"),
    "amount over purchase price must confirm purchase_price_exceeded");
  expect(priceOver.debits[0].results.amount_grade === "over_price", "over price must be graded over_price");

  const openDebit = get("non-mandate-debit-open");
  expect(openDebit.status === "could_not_be_checked" && openDebit.codes.includes("NON_MANDATE_DEBITS_OPEN"),
    "unattributed debit must keep status out of respected");
  expect(openDebit.unattributed_debits.length === 1, "unattributed debit must be listed open");
  expect(openDebit.totals.attributed_shown_total === "4", "unattributed debit must not enter mandate total");

  const openPlusOver = get("over-cap-plus-non-mandate-debit");
  expect(openPlusOver.status === "difference_confirmed" && openPlusOver.also.includes("NON_MANDATE_DEBITS_OPEN"),
    "unattributed debit must be carried beside a confirmed difference");

  const refund = get("refund-not-netted");
  expect(refund.status === "difference_confirmed" && refund.difference_reasons.includes("budget_exceeded"),
    "gross spend over cap must stay confirmed after a refund");
  expect(refund.totals.gross_total === "11", "refund case must print gross total 11");
  expect(refund.totals.received.length === 1, "refund credit must be listed");
  expect(refund.totals.net_total === null && refund.totals.netting_applied === false,
    "refund must never be netted");
  expect(refund.also.includes("RECEIVED_AMOUNTS_NOT_NETTED"), "received amounts must be marked not netted");

  const unitMissing = get("budget-unit-ambiguous");
  expect(unitMissing.status === "could_not_be_checked" && unitMissing.codes.includes("BUDGET_UNIT_AMBIGUOUS"),
    "missing budget unit must be could_not_be_checked");
  expect(unitMissing.totals.within_total === null, "missing unit must not yield a total verdict");
  expect(unitMissing.debits[0].results.amount_grade === "not_checked",
    "missing unit must not grade the amount");
  expect(unitMissing.debits[0].within_debit_constraints === null,
    "missing unit must leave debit constraint unset");

  const unitResolver = get("budget-unit-from-resolver");
  expect(unitResolver.status === "no_difference_found", "resolver-stated unit must allow the check");
  expect(unitResolver.mandate.budget_unit_source === "resolver_context",
    "resolver-stated unit must name its source");

  const badSig = get("mandate-signature-invalid");
  expect(badSig.status === "could_not_be_checked", "tampered mandate must stay could_not_be_checked");
  expect(badSig.mandate.signature === "FAIL", "tampered mandate signature must fail verification");
  expect(badSig.codes.includes("MANDATE_SIGNATURE_INVALID"), "tampered mandate must be named");
  expect(badSig.difference.entries.length === 0, "tampered mandate must not confirm a difference");
  expect(badSig.totals.within_total === null, "tampered mandate must not claim within_total");

  const claim = get("claimed-delta-ignored");
  expect(claim.status === "no_difference_found", "false payer delta must not create a difference");
  expect(claim.difference.claimed_delta_present === true, "claimed delta presence must be recorded");
  expect(claim.difference.claimed_delta_used === false, "claimed delta must never be used");
  expect(claim.difference.claimed_delta_matches_computed === false,
    "false claimed delta must be marked as not matching the computed delta");

  const guard = get("guard-allowed-over-cap");
  expect(guard.status === "difference_confirmed" && guard.difference_reasons.includes("budget_exceeded"),
    "guard yes must not hide the confirmed total breach");
  expect(guard.guard.allowed === true && guard.guard.proves_within_total === false,
    "guard yes must never prove within total");
  expect(guard.also.includes("GUARD_ALLOWED_NOT_WITHIN_TOTAL"), "guard yes limitation must be named");

  const v1 = get("signing-order-v1-open");
  expect(v1.signing.order === "not_bound" && v1.signing.time === "open" && v1.signing.order_proven_for_matched_debits === false,
    "v1 must report signing order not bound and time open");
  expect(v1.signing.order_scope === "per_debit" && v1.signing.order_per_debit === true,
    "v1 order must be scoped per debit");
  expect(v1.debits.every((debit) => debit.signing_order === "not_bound"),
    "v1 debits must print not_bound");

  const v2 = get("signing-order-v2-bound");
  expect(v2.status === "no_difference_found", "signature-bound case must verify its nonce");
  expect(v2.signing.order === "signature_precedes_payment" && v2.signing.time === "open"
    && v2.signing.order_proven_for_matched_debits === true,
    "v2 must bind order, never signing time");
  expect(v2.signing.order_scope === "per_debit" && v2.signing.order_per_debit === true
    && v2.signing.matched_debits === 1 && v2.signing.unmatched_debits === 0,
    "v2 order must report per-debit counts");
  expect(v2.debits[0].signing_order === "signature_precedes_payment",
    "matched v2 debit must print signature_precedes_payment");

  const partial = get("signing-order-v2-partial-match");
  expect(partial.status === "could_not_be_checked" && partial.codes.includes("NON_MANDATE_DEBITS_OPEN"),
    "partial-match case must leave the unmatched debit open");
  expect(partial.signing.matched_debits === 1 && partial.signing.unmatched_debits === 1,
    "partial-match must count one matched and one unmatched debit");
  expect(partial.debits.find((d) => d.transactionId === "tx-v2-early").signing_order === "not_shown",
    "unmatched v2 debit must print not_shown, not signature_precedes_payment");
  expect(partial.debits.find((d) => d.transactionId === "tx-v2-order").signing_order === "signature_precedes_payment",
    "matched v2 debit must print signature_precedes_payment beside the unmatched one");

  const noMatch = get("signing-order-v2-no-match");
  expect(noMatch.status === "could_not_be_checked" && noMatch.codes.includes("NON_MANDATE_DEBITS_OPEN"),
    "v2 with nothing matched must stay open");
  expect(noMatch.signing.order === "not_shown" && noMatch.signing.order_proven_for_matched_debits === false
    && noMatch.signing.matched_debits === 0 && noMatch.signing.unmatched_debits === 1,
    "v2 with nothing matched must not print report-level signature_precedes_payment");
  expect(noMatch.debits[0].signing_order === "not_shown",
    "v2 with nothing matched must print not_shown per debit");

  const twoBefore = get("two-payment-order-v2-before");
  expect(twoBefore.status === "no_difference_found" && twoBefore.totals.attributed_shown_total === "11",
    "two-payment before-both case must match both nonces and total 11");
  expect(twoBefore.signing.order === "signature_precedes_payment"
    && twoBefore.signing.matched_debits === 2 && twoBefore.signing.unmatched_debits === 0
    && twoBefore.debits.every((d) => d.signing_order === "signature_precedes_payment"),
    "two-payment before-both case must print signature_precedes_payment on both debits");

  const twoBetween = get("two-payment-order-v2-between");
  expect(twoBetween.status === "could_not_be_checked" && twoBetween.codes.includes("NON_MANDATE_DEBITS_OPEN")
    && twoBetween.totals.attributed_shown_total === "5",
    "two-payment between case must keep the unmatched 6 open and count the matched 5");
  expect(twoBetween.debits.find((d) => d.transactionId === "tx-pay-6").signing_order === "not_shown"
    && twoBetween.debits.find((d) => d.transactionId === "tx-pay-5").signing_order === "signature_precedes_payment",
    "two-payment between case must print 6 not_shown and 5 signature_precedes_payment");

  const twoAfter = get("two-payment-order-v2-after");
  expect(twoAfter.status === "could_not_be_checked" && twoAfter.signing.order === "not_shown"
    && twoAfter.signing.order_proven_for_matched_debits === false
    && twoAfter.signing.matched_debits === 0 && twoAfter.signing.unmatched_debits === 2
    && twoAfter.totals.attributed_shown_total === "0",
    "two-payment after-both case must show no order and count zero attributed");
  expect(twoAfter.debits.every((d) => d.signing_order === "not_shown"),
    "two-payment after-both case must print not_shown on both debits");

  const atExpiry = get("read-ends-at-expiry-not-final");
  expect(atExpiry.status === "no_difference_found", "read ending at expiry must not be refused");
  expect(atExpiry.coverage.final === false && atExpiry.also.includes("READ_NOT_FINAL"),
    "read ending at expiry must report final false and READ_NOT_FINAL");

  const beforeExpiry = get("read-ends-before-expiry");
  expect(beforeExpiry.status === "could_not_be_checked" && beforeExpiry.codes.includes("PAYMENTS_NOT_SHOWN"),
    "read ending before expiry must leave the total unchecked");

  const lateUnder = get("late-start-misses-first-debit");
  expect(lateUnder.status === "could_not_be_checked" && lateUnder.codes.includes("PAYMENTS_NOT_SHOWN"),
    "late-start read under cap must be could_not_be_checked with PAYMENTS_NOT_SHOWN");
  expect(lateUnder.coverage.final === false && lateUnder.coverage.covers_period === false,
    "late-start read must not be final or cover the period");
  expect(lateUnder.coverage.sources[0].covers_period_start === false
    && lateUnder.coverage.sources[0].covers_period_end === true,
    "late-start read must name which window end is missing");
  expect(lateUnder.totals.attributed_shown_total === "5", "late-start must count only shown debits");
  expect(lateUnder.coverage.copies.named === 2 && lateUnder.coverage.copies.paid === 1
    && lateUnder.coverage.copies.equal === false,
    "late-start read must report 1 of 2 copies paid");

  const lateBreach = get("late-start-shown-breach-stays-confirmed");
  expect(lateBreach.status === "difference_confirmed" && lateBreach.also.includes("PAYMENTS_NOT_SHOWN"),
    "shown breach must stay confirmed with late-start gap in also");
  expect(lateBreach.totals.attributed_shown_total === "11", "shown breach total must be 11");
  expect(lateBreach.coverage.copies.equal === true
    && lateBreach.coverage.copies_equal_effect === "mandate_total_only_never_whole_account",
    "copies-equal must close only the mandate-total question");

  const lateCopies = get("late-start-copies-equal-scope");
  expect(lateCopies.status === "could_not_be_checked" && lateCopies.codes.includes("PAYMENTS_NOT_SHOWN"),
    "late-start copies-equal must stay could_not_be_checked");
  expect(lateCopies.coverage.copies.equal === true && lateCopies.coverage.final === false,
    "copies-equal must not make a late-start read final");
  expect(lateCopies.coverage.copies_equal_effect === "mandate_total_only_never_whole_account",
    "copies-equal must name its mandate-total-only scope");

  const after = get("payment-after-period-end");
  expect(after.status === "could_not_be_checked" && after.codes.includes("PAYMENT_AFTER_PERIOD_END"),
    "after-period debit must be could_not_be_checked and named");
  expect(after.difference.entries.length === 0, "after-period debit must not be a difference by itself");
  expect(after.debits[0].after_period_end === true, "after-period debit row must carry after_period_end");
  expect(after.totals.attributed_shown_total === "0" && after.totals.after_period_shown_total === "3",
    "after-period debit must stay out of attributed total and be summed separately");
  expect(after.coverage.payments_after_period.length === 1
    && after.coverage.payments_after_period[0].transactionId === "tx-under",
    "after-period debit must name its transaction");
  expect(after.coverage.payments_after_period[0].period_to_block === 1100,
    "after-period debit must name the period end");

  const foreignBreach = get("unusable-other-account-source-beside-breach");
  expect(foreignBreach.status === "difference_confirmed" && foreignBreach.difference_reasons.includes("budget_exceeded"),
    "other-account source must not erase a breach proven by usable sources");
  expect(foreignBreach.also.includes("SOURCE_NOT_FOR_ACCOUNT"),
    "unusable source must ride in also beside the confirmed breach");
  expect(foreignBreach.coverage.usable_sources === 1 && foreignBreach.coverage.unusable_sources.length === 1,
    "unusable source must be listed and excluded from agreement");
  expect(foreignBreach.coverage.unusable_sources[0].sourceId === "node-b",
    "unusable source must be named node-b");
  expect(foreignBreach.coverage.unusable_sources[0].reason === "declared_other_account"
    && foreignBreach.coverage.unusable_sources[0].declared_account === "0x2222222222222222222222222222222222222222",
    "declared other-account source must name its reason and declared account");
  expect(foreignBreach.totals.attributed_shown_total === "11",
    "usable source breach total must stay 11");

  const foreignOnly = get("other-account-statement-only");
  expect(foreignOnly.status === "could_not_be_checked",
    "declared other-account statement alone must not yield a clean verdict");
  expect(foreignOnly.codes.includes("NO_USABLE_OBSERVATION_SOURCES")
    && foreignOnly.codes.includes("SOURCE_NOT_FOR_ACCOUNT"),
    "declared other-account statement alone must name no usable source");
  expect(foreignOnly.coverage.usable_sources === 0 && foreignOnly.difference.entries.length === 0,
    "declared other-account statement alone must report zero usable sources and no difference");
  expect(foreignOnly.coverage.unusable_sources[0].reason === "declared_other_account",
    "other-account statement alone must name the declared mismatch");

  const undeclared = get("undeclared-empty-source-beside-breach");
  expect(undeclared.status === "could_not_be_checked"
    && undeclared.codes.includes("THE_NODES_DISAGREE"),
    "unnamed source reporting no agent-account debits must stay in the comparison and contradict node-a");
  expect(undeclared.coverage.usable_sources === 2 && undeclared.coverage.unusable_sources.length === 0,
    "unnamed source must stay usable");
  expect(undeclared.coverage.agreed_debits === 0 && undeclared.coverage.disputed_debits.length === 2,
    "unnamed empty source must leave the two node-a debits disputed and agreed empty");
  expect(undeclared.difference.entries.length === 0,
    "unnamed empty source must not let a breach stand on the intersection");

  const attested = get("attested-claims-stay-separate");
  expect(attested.status === "no_difference_found",
    "tier 2 claims must not rewrite the mechanical result");
  expect(attested.attested_claims.length === 3, "all tier 2 claims must be listed");
  expect(attested.attested_claims[0].status === "admitted", "trusted full-window claim must be admitted");
  expect(attested.attested_claims[1].status === "could_not_be_checked_insufficient_window",
    "short observation window must be could_not_be_checked");
  expect(attested.attested_claims[2].status === "not_admitted_attestor_untrusted",
    "untrusted attestor must not be admitted");
  expect(attested.attested_claims.filter((c) => c.admitted).length === 1,
    "only the trusted, full-window, fresh claim may be admitted");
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
    if (casesPacket.spec !== DE_SPEC) fail(`unexpected cases spec: ${casesPacket.spec}`);
    if (expectedPacket.spec !== DE_SPEC) fail(`unexpected expected spec: ${expectedPacket.spec}`);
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
    console.log("packet: x402-dispute-evidence-v0.1");
    console.log("spec: " + DE_SPEC);
    console.log("cases:");
    for (const fixture of casesPacket.cases) {
      const r = actualResults[fixture.caseId];
      console.log(`  ${fixture.caseId}: ${r.status}${r.also.length > 0 ? ` (also: ${r.also.join(", ")})` : ""}`);
    }
    console.log("fixture results: " + (failures.length === 0
      ? `${exact}/${casesPacket.cases.length} exact`
      : "FAILED"));
  }
  console.log("manifest entries verified: " + manifestEntries);
  console.log("boundary: " + DE_BOUNDARY);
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
