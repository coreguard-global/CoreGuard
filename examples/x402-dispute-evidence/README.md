# x402 agent-payment dispute scope fixtures

Offline synthetic fixtures for x402 #3500 (and the #3945 follow-up): dispute
evidence for agent-initiated payments where a signed principal mandate is the
authorization scope, observed account debits are separate records, and the
resolver computes the difference.

Profile: `CG-X402-DISPUTE-EVIDENCE/1`
(`spec/x402-dispute-evidence-v0.1.md`)
Issue: https://github.com/x402-foundation/x402/issues/3500
Follow-up: https://github.com/x402-foundation/x402/issues/3945

This packet is additive. It does not replace `agent-payment-chain`, `WITNESS`,
`iussum`, or any other resolver in the thread, and it claims no endorsement or
adoption by them. It turns the December 28–30 refinements in #3500 into small,
replayable fixtures so implementations can test the same edge cases:

- **Three separate results per mandate debit**, from @XFuel-Lab and
  @VoiceScapee: `purchase_matched`, `payee_matched` (or `not_stated`), and an
  amount grade with distinct `under`, `equal` and `over` values.
- **Mandate-fixed nonces and shared-account attribution**, from @0xelligator:
  a nonce recomputes from the mandate, payer, network, token and purchase. A
  debit whose nonce matches is the mandate's and stays in the total even if the
  payee or amount is wrong. A debit that matches no purchase is listed open
  and is never folded into "respected".
- **The signing-order correction**: a v1 nonce proves the purchase list existed
  before the payment signature, not when the principal signed. A v2 nonce also
  hashes the signature digest, which binds order but still not wall-clock time.
  Order is printed on each debit (`signing_order`): matched v2 debits print
  `signature_precedes_payment`, unmatched debits print `not_shown`, and v1
  debits print `not_bound`.
- **No answer is not an empty answer**: a missing block, a short read, a
  missing payment, disagreeing nodes, an ambiguous budget unit or a bad
  mandate signature produce `could_not_be_checked` unless a shown subset
  already proves a breach.
- **Both ends of the read window are checked**: a late-start read that misses
  `period.fromBlock` is never final and yields `PAYMENTS_NOT_SHOWN` unless a
  shown subset already proves a breach (then the breach stays confirmed and
  the gap rides in `also`). When all named copies are paid, `copies.equal`
  closes only the mandate-total question, never the whole account.
- **A debit after period end is named, not painted as a breach**:
  `PAYMENT_AFTER_PERIOD_END` lists the transaction, block and period end, stays
  out of the period total, and never creates a difference entry by itself.
- **Source scope is declared, not guessed from the debits**: a source may name
  the `account` and `token` it read. A declared mismatch is listed in
  `unusable_sources` and excluded from agreement; a breach proven by usable
  sources stays confirmed with `SOURCE_NOT_FOR_ACCOUNT` in `also`. A source
  that names no account or token stays in the comparison even when it reports
  no debits for the agent account, so an empty list and a stranger's debit
  cannot hide a disagreement.
- **A proven breach is not un-proven by a gap**: missing payments, missing
  blocks, node disagreement, non-mandate debits and received amounts stay in
  `also` beside a confirmed difference.
- **Resolver-owned delta**: a payer-signed or grievant-supplied delta is never
  used; the result records that it was ignored and whether it matched the
  computed entries.
- **Gross, never net**: received amounts are listed, `net_total` stays `null`,
  and a refund does not erase a gross breach.
- **Tier 2 stays separate**: attested claims are admitted only with an
  explicitly trusted attestor, a window covering the mandate period, and a
  fresh `as_of`; they never rewrite the tier 1 result.
- **Delivery, liability and recovery remain out of scope** and are printed as
  such in every result.

## Replay

From a CoreGuard checkout pinned to the commit linked in #3500:

```bash
node examples/x402-dispute-evidence/verify.mjs
```

Verify the file hashes separately from inside this directory:

```bash
cd examples/x402-dispute-evidence
sha256sum -c MANIFEST.sha256
```

The verifier checks `MANIFEST.sha256`, replays all 38 fixture cases against
the reference evaluator, compares every full result with
`expected-results.json`, and asserts the boundary invariants. It uses Node
standard-library primitives only: no network, no wallet, no chain access, no
payment.

## Cases

| Case | Status | Finding |
|---|---|---|
| `under-cap-payee-not-stated` | `no_difference_found` | One mandate debit under the cap; payee is `not_stated`, amount is `under_per_action_cap`, signing order/time stay open. |
| `equal-per-action-cap` | `no_difference_found` | Amount exactly at the cap prints `equal_per_action_cap`, not under. |
| `per-payment-over-cap` | `difference_confirmed` | `per_payment_cap_exceeded`; one debit over the per-action cap while the total is under. |
| `over-total-cap` | `difference_confirmed` | `budget_exceeded`; two within-cap debits sum to 11 over a cap of 10. |
| `over-total-with-missing-payment` | `difference_confirmed` | Shown payments already exceed the cap; missing third payment is listed in `also`, not summed. |
| `missing-payment-under-cap` | `could_not_be_checked` | `PAYMENTS_NOT_SHOWN`; shown total is under the cap, so no "respected" verdict. |
| `nodes-disagree-agreed-over-cap` | `difference_confirmed` | Intersection alone exceeds the cap; `THE_NODES_DISAGREE` rides beside the confirmed difference. |
| `nodes-disagree-only-disputed-breaches` | `could_not_be_checked` | `THE_NODES_DISAGREE`; only the disputed debit would breach the cap. |
| `missing-block-under-cap` | `could_not_be_checked` | `MISSING_BLOCK_MAY_HOLD_PAYMENT`; no empty answer and `final: false`. |
| `missing-block-shown-over-cap` | `difference_confirmed` | Shown debits already exceed the cap; missing block stays in `also`. |
| `payee-mismatch-equal-price` | `difference_confirmed` | `payee_mismatch`; price is exactly equal, and the wrong-payee debit still counts in the total. |
| `payee-mismatch-allowed-destinations` | `difference_confirmed` | `payee_mismatch` from the mandate's allowed-destinations list. |
| `purchase-price-over` | `difference_confirmed` | `purchase_price_exceeded`; named payee, amount over the purchase price. |
| `non-mandate-debit-open` | `could_not_be_checked` | `NON_MANDATE_DEBITS_OPEN`; unrelated debit is listed open and excluded from mandate spend. |
| `over-cap-plus-non-mandate-debit` | `difference_confirmed` | `budget_exceeded` plus open non-mandate debit in `also`. |
| `refund-not-netted` | `difference_confirmed` | Gross 11 over cap 10; received credit listed, `net_total: null`, `netting_applied: false`. |
| `budget-unit-ambiguous` | `could_not_be_checked` | `BUDGET_UNIT_AMBIGUOUS`; no amount grade and no total verdict without a stated unit. |
| `budget-unit-from-resolver` | `no_difference_found` | Resolver states `minor`; the check proceeds and names the unit source. |
| `mandate-signature-invalid` | `could_not_be_checked` | `MANDATE_SIGNATURE_INVALID`; a tampered mandate never confirms or clears a difference. |
| `claimed-delta-ignored` | `no_difference_found` | A false payer-signed delta is recorded and ignored; resolver computes empty entries. |
| `guard-allowed-over-cap` | `difference_confirmed` | `budget_exceeded`; guard `allowed: true` never proves the mandate total. |
| `signing-order-v1-open` | `no_difference_found` | v1 nonce matches; report and debit print `not_bound`, `time: open`. |
| `signing-order-v2-bound` | `no_difference_found` | v2 nonce hashes the signature digest; the matched debit prints `signature_precedes_payment`, `time: open`. |
| `signing-order-v2-partial-match` | `could_not_be_checked` | Two payments: matched debit prints `signature_precedes_payment`, unmatched debit prints `not_shown`; `NON_MANDATE_DEBITS_OPEN`. |
| `signing-order-v2-no-match` | `could_not_be_checked` | None matched: report-level order is `not_shown`, per-debit order is `not_shown`, `order_proven_for_matched_debits: false`. |
| `two-payment-order-v2-before` | `no_difference_found` | Two payments 6 then 5 under a limit of 20, one v2 mandate signed before both: both print `signature_precedes_payment`, attributed total 11, `time: open`. |
| `two-payment-order-v2-between` | `could_not_be_checked` | Same mandate signed between them: 6 prints `not_shown`, 5 prints `signature_precedes_payment`; `NON_MANDATE_DEBITS_OPEN`, attributed total 5. |
| `two-payment-order-v2-after` | `could_not_be_checked` | Signed after both: both print `not_shown`, report-level order `not_shown`; `NON_MANDATE_DEBITS_OPEN`, attributed total 0. |
| `read-ends-at-expiry-not-final` | `no_difference_found` | Read ends at expiry: not refused, `final: false`, `READ_NOT_FINAL`. |
| `read-ends-before-expiry` | `could_not_be_checked` | `PAYMENTS_NOT_SHOWN`; the mandate period is not fully covered. |
| `attested-claims-stay-separate` | `no_difference_found` | One admitted tier 2 claim, one short-window claim and one untrusted attestor stay separate from tier 1. |
| `late-start-misses-first-debit` | `could_not_be_checked` | `PAYMENTS_NOT_SHOWN`; read starts at 1011 after the first debit at 1010; total 5 is not a clean verdict, `final: false`, copies 1 of 2 paid. |
| `late-start-shown-breach-stays-confirmed` | `difference_confirmed` | `budget_exceeded`; both debits shown and over cap; `PAYMENTS_NOT_SHOWN` rides in `also`, `final: false`. |
| `late-start-copies-equal-scope` | `could_not_be_checked` | `PAYMENTS_NOT_SHOWN`; the one named copy is paid, so `copies.equal: true` closes the mandate-total question only; the unread window can still hide non-mandate account debits. |
| `payment-after-period-end` | `could_not_be_checked` | `PAYMENT_AFTER_PERIOD_END`; debit at 1101 named with block and period end 1100, not called a breach; attributed total `0`, after-period shown total `3`. |
| `unusable-other-account-source-beside-breach` | `difference_confirmed` | `budget_exceeded`; source declares another account, is excluded from agreement with `SOURCE_NOT_FOR_ACCOUNT` in `also`; breach stays 11 > 10. |
| `other-account-statement-only` | `could_not_be_checked` | `NO_USABLE_OBSERVATION_SOURCES`; only source declares another account; no clean verdict and no difference. |
| `undeclared-empty-source-beside-breach` | `could_not_be_checked` | `THE_NODES_DISAGREE`; unnamed node-b reports nothing for the agent account, stays in comparison, and contradicts node-a's two debits. |

### Thread rows published here

| VoiceScapee row | Cases and printed result |
|---|---|
| `unusable-source-excluded-from-agreement` | `unusable-other-account-source-beside-breach`: declared other account sets node-b aside; `unusable_sources[0].reason: declared_other_account`, breach 11 > 10 stays confirmed. |
| `no-usable-source-blocks-verdict` | `other-account-statement-only`: `NO_USABLE_OBSERVATION_SOURCES`, `SOURCE_NOT_FOR_ACCOUNT`, `could_not_be_checked`, no difference entry. |
| `copies-equal-mandate-total-only` | `late-start-copies-equal-scope` and `late-start-shown-breach-stays-confirmed`: `copies.equal: true`, `copies_equal_effect: mandate_total_only_never_whole_account`. |
| `after-period-named-never-breach` | `payment-after-period-end`: `PAYMENT_AFTER_PERIOD_END`, debit `after_period_end: true`, attributed total `0`, after-period total `3`, no difference entry. |
| `disagreements published beside matches` | `nodes-disagree-agreed-over-cap`, `nodes-disagree-only-disputed-breaches`, `undeclared-empty-source-beside-breach`: agreed and disputed debits are both printed, and `THE_NODES_DISAGREE` rides in `also` beside a confirmed breach. |

### Two-payment reading-order case (trucehq thread row)

`trucehq` reported a mediator test with two payments of 6 then 5 under a
limit of 20. `two-payment-order-v2-before`, `two-payment-order-v2-between` and
`two-payment-order-v2-after` replay that shape with one signed v2 mandate and
print the order on each debit: before both -> both
`signature_precedes_payment`; between them -> 6 `not_shown`, 5
`signature_precedes_payment`; after both -> both `not_shown`.

## Result shape

Every case result records:

- `status`: `difference_confirmed`, `no_difference_found` or
  `could_not_be_checked`;
- `codes` and `also`: named reasons and the limitations that travel beside a
  verdict without weakening a proven difference;
- `difference`: resolver-computed entries (`budget_exceeded`,
  `per_payment_cap_exceeded`, `purchase_price_exceeded`, `payee_mismatch`) plus
  `claimed_delta_present`, `claimed_delta_used: false` and whether the claim
  matched the computed entries;
- `mandate`: signature result, content and signature digests, unit source,
  caps, purchase count and expected nonce count;
- `coverage`: per-source coverage and finality with both window ends
  (`covers_period_start`, `covers_period_end`, `usable`), `usable_sources`,
  `unusable_sources`, agreed and disputed debits, `shown_debits`,
  `payments_not_shown`, `payments_after_period`, `copies` (`named`, `paid`,
  `equal`) with `copies_equal_effect`, ignored and malformed debits;
- `debits`: one row per agreed debit with `purchase_matched`,
  `payee_matched`, `amount_grade`, `amount_compared_to`,
  `within_debit_constraints`, `shown`, `after_period_end`, attribution and
  per-debit `signing_order` (`signature_precedes_payment`, `not_shown` or
  `not_bound`);
- `unattributed_debits`: same-account debits whose nonce matches no purchase,
  left open;
- `totals`: attributed shown total for in-period debits,
  `after_period_shown_total` for shown debits after period end, caps,
  `within_total`, gross total, received credits, `received_total`,
  `net_total: null`, `netting_applied: false`;
- `signing`: scheme, `order_scope: per_debit`, `order_per_debit: true`,
  matched/unmatched debit counts, report-level `order` (`not_shown` when a v2
  report has no matched debit), time (`open`), and whether order is proven for
  matched debits;
- `guard`: presence, allowed flag, and `proves_within_total: false`;
- `attested_claims`: separate tier 2 statuses (`admitted`,
  `could_not_be_checked_*`, `not_admitted_attestor_untrusted`);
- `out_of_scope`: delivery, liability, recovery, chain independence, principal
  honesty and source honesty.

## Files

- `fixtures/cases.json`: synthetic signed mandates, Ed25519 public key,
  mandate-bound nonces, source records, submitted subsets, claimed delta,
  guard decision and tier 2 claims.
- `expected-results.json`: pinned full result for each case.
- `verify.mjs`: manifest check, replay and invariant verifier.
- `MANIFEST.sha256`: SHA-256 for this bundle, the profile implementation,
  companion module and both specs.

Mandates are signed with a synthetic fixture key whose public JWK is in
`fixtures/cases.json`. The private key is not part of the bundle.

## Boundary

This bundle is synthetic offline evidence for authorization scope only. It
does not read a chain, call a facilitator, move money or verify that a
principal, source or attestor is honest. It does not decide delivery,
liability, fault, refunds or recovery, and it does not define or replace the
x402 dispute extension wire format or the BOUND schema. It claims no adoption,
integration, audit, funding or partnership. `no_difference_found` means only
that this profile could not confirm a difference on the supplied records.
`PASS != SAFE; VERIFIED != SAFE`.

Profile: `spec/x402-dispute-evidence-v0.1.md`
Implementation: `packages/x402/dispute-evidence.mjs`
Companion: `spec/x402-delivery-recovery-v0.1.md`
