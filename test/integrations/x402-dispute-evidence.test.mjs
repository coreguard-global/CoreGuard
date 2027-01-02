import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

import {
  DE_SPEC,
  DE_STATUSES,
  DE_DIFFERENCE_REASONS,
  evaluateDisputeEvidence,
} from "../../packages/x402/dispute-evidence.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const CASES = JSON.parse(readFileSync(resolve(ROOT, "examples/x402-dispute-evidence/fixtures/cases.json"), "utf8"));
const EXPECTED = JSON.parse(readFileSync(resolve(ROOT, "examples/x402-dispute-evidence/expected-results.json"), "utf8"));

function caseById(id) {
  const fixture = CASES.cases.find((c) => c.caseId === id);
  assert.ok(fixture, `fixture ${id} exists`);
  return fixture;
}

function resultById(id) {
  return evaluateDisputeEvidence(caseById(id));
}

test("dispute evidence fixture packet replays every case exactly", () => {
  assert.equal(CASES.spec, DE_SPEC);
  assert.equal(EXPECTED.spec, DE_SPEC);
  assert.equal(CASES.cases.length, 38);
  assert.equal(Object.keys(EXPECTED.results).length, 38);
  for (const fixture of CASES.cases) {
    const actual = JSON.parse(JSON.stringify(evaluateDisputeEvidence(fixture)));
    assert.deepEqual(actual, EXPECTED.results[fixture.caseId], `exact replay: ${fixture.caseId}`);
    assert.ok(DE_STATUSES.includes(actual.status));
    assert.equal(actual.status_three_valued, true);
    assert.equal(actual.difference.computed_by, "resolver");
    assert.equal(actual.difference.claimed_delta_used, false);
    assert.equal(actual.out_of_scope.delivery, "NOT_CHECKED_OUT_OF_SCOPE");
    assert.equal(actual.out_of_scope.liability, "NOT_DETERMINED_OUT_OF_SCOPE");
    assert.equal(actual.out_of_scope.recovery, "NOT_DETERMINED_OUT_OF_SCOPE");
    assert.equal(actual.out_of_scope.chain_independence, "CALLER_SUPPLIED_SOURCES_ONLY");
    assert.equal(actual.guard.proves_within_total, false);
    assert.equal(actual.signing.time, "open");
    assert.equal(actual.signing.order_scope, "per_debit");
    for (const debit of actual.debits) {
      assert.ok(["signature_precedes_payment", "not_shown", "not_bound"].includes(debit.signing_order));
    }
  }
});

test("all three verdict states are exercised and difference reasons stay in vocabulary", () => {
  const statuses = new Set(CASES.cases.map((c) => evaluateDisputeEvidence(c).status));
  assert.deepEqual([...statuses].sort(), [...DE_STATUSES].sort());
  for (const fixture of CASES.cases) {
    const result = evaluateDisputeEvidence(fixture);
    for (const entry of result.difference.entries) {
      assert.ok(DE_DIFFERENCE_REASONS.includes(entry.reason));
    }
  }
});

test("each debit reports purchase, payee and amount separately with distinct equal/under/over grades", () => {
  const under = resultById("under-cap-payee-not-stated");
  assert.equal(under.debits[0].results.purchase_matched, true);
  assert.equal(under.debits[0].results.payee_matched, "not_stated");
  assert.equal(under.debits[0].results.payee_rule_source, "not_stated");
  assert.equal(under.debits[0].results.amount_grade, "under_per_action_cap");

  const equal = resultById("equal-per-action-cap");
  assert.equal(equal.debits[0].results.amount_grade, "equal_per_action_cap");
  assert.notEqual(equal.debits[0].results.amount_grade, "under_per_action_cap");
  assert.equal(equal.status, "no_difference_found");

  const over = resultById("per-payment-over-cap");
  assert.equal(over.status, "difference_confirmed");
  assert.equal(over.debits[0].results.amount_grade, "over_per_action_cap");
  assert.equal(over.debits[0].within_debit_constraints, false);

  const price = resultById("payee-mismatch-equal-price");
  assert.equal(price.debits[0].results.payee_matched, "mismatch");
  assert.equal(price.debits[0].results.amount_grade, "equal_price");
  assert.equal(price.debits[0].attribution.purchase_matched, true);
});

test("v1 attributes purchases without binding order; v2 binds order per debit but never wall-clock time", () => {
  const v1 = resultById("signing-order-v1-open");
  assert.equal(v1.status, "no_difference_found");
  assert.equal(v1.signing.order, "not_bound");
  assert.equal(v1.signing.order_proven_for_matched_debits, false);
  assert.equal(v1.signing.time, "open");
  assert.equal(v1.signing.order_scope, "per_debit");
  assert.equal(v1.debits[0].signing_order, "not_bound");

  const v2 = resultById("signing-order-v2-bound");
  assert.equal(v2.status, "no_difference_found");
  assert.equal(v2.signing.order, "signature_precedes_payment");
  assert.equal(v2.signing.order_proven_for_matched_debits, true);
  assert.equal(v2.signing.time, "open");
  assert.equal(v2.signing.order_scope, "per_debit");
  assert.equal(v2.signing.matched_debits, 1);
  assert.equal(v2.signing.unmatched_debits, 0);
  assert.equal(v2.debits[0].signing_order, "signature_precedes_payment");

  const partial = resultById("signing-order-v2-partial-match");
  assert.equal(partial.status, "could_not_be_checked");
  assert.ok(partial.codes.includes("NON_MANDATE_DEBITS_OPEN"));
  assert.equal(partial.signing.matched_debits, 1);
  assert.equal(partial.signing.unmatched_debits, 1);
  const early = partial.debits.find((d) => d.transactionId === "tx-v2-early");
  const matched = partial.debits.find((d) => d.transactionId === "tx-v2-order");
  assert.equal(early.attribution.purchase_matched, false);
  assert.equal(early.signing_order, "not_shown");
  assert.equal(matched.attribution.purchase_matched, true);
  assert.equal(matched.signing_order, "signature_precedes_payment");

  const noMatch = resultById("signing-order-v2-no-match");
  assert.equal(noMatch.status, "could_not_be_checked");
  assert.equal(noMatch.signing.order, "not_shown");
  assert.equal(noMatch.signing.order_proven_for_matched_debits, false);
  assert.equal(noMatch.signing.matched_debits, 0);
  assert.equal(noMatch.debits[0].signing_order, "not_shown");

  const twoBefore = resultById("two-payment-order-v2-before");
  assert.equal(twoBefore.status, "no_difference_found");
  assert.equal(twoBefore.totals.attributed_shown_total, "11");
  assert.equal(twoBefore.signing.order, "signature_precedes_payment");
  assert.equal(twoBefore.signing.matched_debits, 2);
  assert.equal(twoBefore.signing.unmatched_debits, 0);
  assert.ok(twoBefore.debits.every((d) => d.signing_order === "signature_precedes_payment"));

  const twoBetween = resultById("two-payment-order-v2-between");
  assert.equal(twoBetween.status, "could_not_be_checked");
  assert.ok(twoBetween.codes.includes("NON_MANDATE_DEBITS_OPEN"));
  assert.equal(twoBetween.totals.attributed_shown_total, "5");
  assert.equal(twoBetween.debits.find((d) => d.transactionId === "tx-pay-6").signing_order, "not_shown");
  assert.equal(twoBetween.debits.find((d) => d.transactionId === "tx-pay-5").signing_order, "signature_precedes_payment");

  const twoAfter = resultById("two-payment-order-v2-after");
  assert.equal(twoAfter.status, "could_not_be_checked");
  assert.equal(twoAfter.signing.order, "not_shown");
  assert.equal(twoAfter.signing.order_proven_for_matched_debits, false);
  assert.equal(twoAfter.signing.matched_debits, 0);
  assert.equal(twoAfter.signing.unmatched_debits, 2);
  assert.equal(twoAfter.totals.attributed_shown_total, "0");
  assert.ok(twoAfter.debits.every((d) => d.signing_order === "not_shown"));
});

test("a missing payment blocks respected when under cap and stays beside a shown breach", () => {
  const missingUnder = resultById("missing-payment-under-cap");
  assert.equal(missingUnder.status, "could_not_be_checked");
  assert.ok(missingUnder.codes.includes("PAYMENTS_NOT_SHOWN"));
  assert.equal(missingUnder.totals.attributed_shown_total, "7");
  assert.equal(missingUnder.coverage.payments_not_shown.length, 1);

  const missingOver = resultById("over-total-with-missing-payment");
  assert.equal(missingOver.status, "difference_confirmed");
  assert.deepEqual(missingOver.difference_reasons, ["budget_exceeded"]);
  assert.ok(missingOver.also.includes("PAYMENTS_NOT_SHOWN"));
  assert.equal(missingOver.totals.attributed_shown_total, "11");
  assert.equal(missingOver.totals.net_total, null);
});

test("disagreeing sources are counted on their intersection only", () => {
  const over = resultById("nodes-disagree-agreed-over-cap");
  assert.equal(over.status, "difference_confirmed");
  assert.deepEqual(over.difference_reasons, ["budget_exceeded"]);
  assert.ok(over.also.includes("THE_NODES_DISAGREE"));
  assert.equal(over.coverage.agreed_debits, 2);
  assert.equal(over.coverage.disputed_debits.length, 1);
  assert.equal(over.totals.attributed_shown_total, "11");

  const disputedOnly = resultById("nodes-disagree-only-disputed-breaches");
  assert.equal(disputedOnly.status, "could_not_be_checked");
  assert.ok(disputedOnly.codes.includes("THE_NODES_DISAGREE"));
  assert.equal(disputedOnly.difference.entries.length, 0);

  const foreignBreach = resultById("unusable-other-account-source-beside-breach");
  assert.equal(foreignBreach.status, "difference_confirmed");
  assert.deepEqual(foreignBreach.difference_reasons, ["budget_exceeded"]);
  assert.ok(foreignBreach.also.includes("SOURCE_NOT_FOR_ACCOUNT"));
  assert.equal(foreignBreach.coverage.usable_sources, 1);
  assert.equal(foreignBreach.coverage.unusable_sources.length, 1);
  assert.equal(foreignBreach.coverage.unusable_sources[0].sourceId, "node-b");
  assert.equal(foreignBreach.coverage.unusable_sources[0].reason, "declared_other_account");
  assert.equal(foreignBreach.coverage.unusable_sources[0].declared_account, "0x2222222222222222222222222222222222222222");
  assert.equal(foreignBreach.totals.attributed_shown_total, "11");

  const foreignOnly = resultById("other-account-statement-only");
  assert.equal(foreignOnly.status, "could_not_be_checked");
  assert.ok(foreignOnly.codes.includes("NO_USABLE_OBSERVATION_SOURCES"));
  assert.ok(foreignOnly.codes.includes("SOURCE_NOT_FOR_ACCOUNT"));
  assert.equal(foreignOnly.coverage.usable_sources, 0);
  assert.equal(foreignOnly.coverage.unusable_sources[0].reason, "declared_other_account");
  assert.equal(foreignOnly.difference.entries.length, 0);

  const undeclared = resultById("undeclared-empty-source-beside-breach");
  assert.equal(undeclared.status, "could_not_be_checked");
  assert.ok(undeclared.codes.includes("THE_NODES_DISAGREE"));
  assert.equal(undeclared.coverage.usable_sources, 2);
  assert.equal(undeclared.coverage.agreed_debits, 0);
  assert.equal(undeclared.coverage.disputed_debits.length, 2);
  assert.equal(undeclared.difference.entries.length, 0);

  const fixture = caseById("undeclared-empty-source-beside-breach");
  const stranger = {
    transactionId: "tx-other-account",
    payer: "0x2222222222222222222222222222222222222222",
    nonce: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    token: "USDC",
    amount: "4",
    payee: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    block: 1005,
  };
  const withStranger = JSON.parse(JSON.stringify(fixture));
  withStranger.sources.find((s) => s.sourceId === "node-b").debits = [stranger];
  const strangerResult = evaluateDisputeEvidence(withStranger);
  assert.equal(strangerResult.status, "could_not_be_checked");
  assert.ok(strangerResult.codes.includes("THE_NODES_DISAGREE"));
  assert.equal(strangerResult.difference.entries.length, 0);
  assert.equal(strangerResult.coverage.usable_sources, 2);

  const declared = JSON.parse(JSON.stringify(withStranger));
  declared.sources.find((s) => s.sourceId === "node-b").account = "0x2222222222222222222222222222222222222222";
  const declaredResult = evaluateDisputeEvidence(declared);
  assert.equal(declaredResult.status, "difference_confirmed");
  assert.ok(declaredResult.also.includes("SOURCE_NOT_FOR_ACCOUNT"));
  assert.equal(declaredResult.coverage.usable_sources, 1);
  assert.equal(declaredResult.totals.attributed_shown_total, "11");
});

test("a missing block gives no empty answer and cannot un-prove a shown breach", () => {
  const blockUnder = resultById("missing-block-under-cap");
  assert.equal(blockUnder.status, "could_not_be_checked");
  assert.ok(blockUnder.codes.includes("MISSING_BLOCK_MAY_HOLD_PAYMENT"));
  assert.equal(blockUnder.coverage.final, false);

  const blockOver = resultById("missing-block-shown-over-cap");
  assert.equal(blockOver.status, "difference_confirmed");
  assert.ok(blockOver.also.includes("MISSING_BLOCK_MAY_HOLD_PAYMENT"));
});

test("non-mandate debits stay open and never enter the mandate total", () => {
  const open = resultById("non-mandate-debit-open");
  assert.equal(open.status, "could_not_be_checked");
  assert.ok(open.codes.includes("NON_MANDATE_DEBITS_OPEN"));
  assert.equal(open.unattributed_debits.length, 1);
  assert.equal(open.totals.attributed_shown_total, "4");

  const openPlusOver = resultById("over-cap-plus-non-mandate-debit");
  assert.equal(openPlusOver.status, "difference_confirmed");
  assert.ok(openPlusOver.also.includes("NON_MANDATE_DEBITS_OPEN"));
  assert.equal(openPlusOver.totals.attributed_shown_total, "11");
});

test("refunds are listed but never netted against a gross breach", () => {
  const refund = resultById("refund-not-netted");
  assert.equal(refund.status, "difference_confirmed");
  assert.deepEqual(refund.difference_reasons, ["budget_exceeded"]);
  assert.equal(refund.totals.gross_total, "11");
  assert.equal(refund.totals.received.length, 1);
  assert.equal(refund.totals.net_total, null);
  assert.equal(refund.totals.netting_applied, false);
  assert.ok(refund.also.includes("RECEIVED_AMOUNTS_NOT_NETTED"));
});

test("budget unit must be stated; resolver can supply it", () => {
  const missing = resultById("budget-unit-ambiguous");
  assert.equal(missing.status, "could_not_be_checked");
  assert.ok(missing.codes.includes("BUDGET_UNIT_AMBIGUOUS"));
  assert.equal(missing.totals.within_total, null);
  assert.equal(missing.debits[0].results.amount_grade, "not_checked");
  assert.equal(missing.debits[0].within_debit_constraints, null);

  const supplied = resultById("budget-unit-from-resolver");
  assert.equal(supplied.status, "no_difference_found");
  assert.equal(supplied.mandate.budget_unit_source, "resolver_context");
});

test("an invalid mandate signature never confirms or clears a difference", () => {
  const bad = resultById("mandate-signature-invalid");
  assert.equal(bad.status, "could_not_be_checked");
  assert.equal(bad.mandate.signature, "FAIL");
  assert.ok(bad.codes.includes("MANDATE_SIGNATURE_INVALID"));
  assert.equal(bad.difference.entries.length, 0);
  assert.equal(bad.totals.within_total, null);
});

test("a payer-signed claimed delta is recorded and ignored", () => {
  const claim = resultById("claimed-delta-ignored");
  assert.equal(claim.status, "no_difference_found");
  assert.equal(claim.difference.claimed_delta_present, true);
  assert.equal(claim.difference.claimed_delta_used, false);
  assert.equal(claim.difference.claimed_delta_matches_computed, false);
  assert.deepEqual(claim.difference.entries, []);
});

test("guard yes never proves the mandate total", () => {
  const guard = resultById("guard-allowed-over-cap");
  assert.equal(guard.status, "difference_confirmed");
  assert.deepEqual(guard.difference_reasons, ["budget_exceeded"]);
  assert.equal(guard.guard.allowed, true);
  assert.equal(guard.guard.proves_within_total, false);
  assert.ok(guard.also.includes("GUARD_ALLOWED_NOT_WITHIN_TOTAL"));
});

test("read ending at expiry is not final; ending before expiry is not checkable", () => {
  const atExpiry = resultById("read-ends-at-expiry-not-final");
  assert.equal(atExpiry.status, "no_difference_found");
  assert.equal(atExpiry.coverage.final, false);
  assert.ok(atExpiry.also.includes("READ_NOT_FINAL"));

  const beforeExpiry = resultById("read-ends-before-expiry");
  assert.equal(beforeExpiry.status, "could_not_be_checked");
  assert.ok(beforeExpiry.codes.includes("PAYMENTS_NOT_SHOWN"));
  assert.equal(beforeExpiry.coverage.final, false);

  const lateUnder = resultById("late-start-misses-first-debit");
  assert.equal(lateUnder.status, "could_not_be_checked");
  assert.ok(lateUnder.codes.includes("PAYMENTS_NOT_SHOWN"));
  assert.equal(lateUnder.coverage.covers_period, false);
  assert.equal(lateUnder.coverage.final, false);
  assert.equal(lateUnder.coverage.sources[0].covers_period_start, false);
  assert.equal(lateUnder.coverage.sources[0].covers_period_end, true);
  assert.equal(lateUnder.totals.attributed_shown_total, "5");
  assert.deepEqual(lateUnder.coverage.copies, { named: 2, paid: 1, equal: false });

  const lateBreach = resultById("late-start-shown-breach-stays-confirmed");
  assert.equal(lateBreach.status, "difference_confirmed");
  assert.ok(lateBreach.also.includes("PAYMENTS_NOT_SHOWN"));
  assert.equal(lateBreach.totals.attributed_shown_total, "11");
  assert.equal(lateBreach.coverage.copies.equal, true);
  assert.equal(lateBreach.coverage.copies_equal_effect, "mandate_total_only_never_whole_account");

  const lateCopies = resultById("late-start-copies-equal-scope");
  assert.equal(lateCopies.status, "could_not_be_checked");
  assert.equal(lateCopies.coverage.copies.equal, true);
  assert.equal(lateCopies.coverage.final, false);
  assert.equal(lateCopies.coverage.copies_equal_effect, "mandate_total_only_never_whole_account");

  const after = resultById("payment-after-period-end");
  assert.equal(after.status, "could_not_be_checked");
  assert.ok(after.codes.includes("PAYMENT_AFTER_PERIOD_END"));
  assert.equal(after.difference.entries.length, 0);
  assert.equal(after.debits[0].after_period_end, true);
  assert.equal(after.totals.attributed_shown_total, "0");
  assert.equal(after.totals.after_period_shown_total, "3");
  assert.equal(after.coverage.payments_after_period.length, 1);
  assert.equal(after.coverage.payments_after_period[0].transactionId, "tx-under");
  assert.equal(after.coverage.payments_after_period[0].period_to_block, 1100);
});

test("attested tier 2 claims stay separate and require trust, window and fresh as_of", () => {
  const attested = resultById("attested-claims-stay-separate");
  assert.equal(attested.status, "no_difference_found");
  assert.equal(attested.attested_claims.length, 3);
  assert.equal(attested.attested_claims[0].status, "admitted");
  assert.equal(attested.attested_claims[1].status, "could_not_be_checked_insufficient_window");
  assert.equal(attested.attested_claims[2].status, "not_admitted_attestor_untrusted");
  assert.equal(attested.attested_claims.filter((c) => c.admitted).length, 1);
});
