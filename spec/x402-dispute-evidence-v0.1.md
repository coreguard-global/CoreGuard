# x402 agent-payment dispute scope profile v0.1

**Status:** `DRAFT_FOR_REVIEW` · **Date:** 2026-12-30 · **Revision:** 2027-01-01 (both window ends, after-expiry naming, declared source scope, per-debit signing order, copies counts)
**Spec id:** `CG-X402-DISPUTE-EVIDENCE/1` · **Issue:** x402 #3500
**Follow-up:** x402 #3945
**Implementation:** [`packages/x402/dispute-evidence.mjs`](../packages/x402/dispute-evidence.mjs)
**Companion profile:** [`x402-delivery-recovery-v0.1.md`](x402-delivery-recovery-v0.1.md)
**Offline fixture packet:** [`examples/x402-dispute-evidence/`](../examples/x402-dispute-evidence/)

> **Boundary in one sentence.** This profile checks one narrow question on
> caller-supplied records: do the observed account debits stay inside the
> signed principal mandate, and if not, what is the smallest difference the
> records actually prove? It does not decide delivery, liability, fault,
> refunds or recovery.

This profile is offline and synthetic. It does not define the wire format of
the x402 dispute extension discussed in #3500 or #3945, does not read a chain
or call a facilitator, and moves no money.

## 1. Separations

The profile keeps five things apart, following the thread's converged
position:

| Layer | Input | Trust | What it can prove |
|---|---|---|---|
| Declared authorization scope | signed `mandate` | Ed25519 signature over the signed body; key and principal honesty are caller-supplied | which purchases, caps, period, unit and payee rules the principal signed |
| Observed debits | `sources[].debits` | caller-supplied; one or more independent records | what transfers a source reports for the payer account |
| Resolver-computed difference | derived | computed by this profile | the entries where observed debits leave the mandate |
| Tier 2 attested claims | `attestedClaims` | only an explicitly trusted attestor with a covering window and fresh `as_of` | listed separately; never rewrites tier 1 |
| Delivery, liability, recovery | none | out of scope | nothing; always printed as not checked or not determined |

A payer-signed or grievant-supplied delta is never authoritative. If
`claimedDelta` is supplied, the result records that it was present, that
`claimed_delta_used` is `false`, whether it matches the resolver's computed
entries, and still computes its own `difference.entries`.

## 2. Inputs

### 2.1 Mandate

A synthetic mandate carries:

- `spec`: `CG-X402-DISPUTE-EVIDENCE/1`, `kind: "mandate"`;
- `mandateId`, `principal: { id, key }` (Ed25519 `OKP` JWK with `x`);
- `agentAccount` (payer account), `network`, `token`;
- `period: { fromBlock, toBlock }`;
- `budget: { maxTotal?, maxPerAction?, unit? }`, where amounts are integer
  decimal strings and `unit` is a label such as `minor` or `major`;
- `constraints.purchases`: non-empty list of
  `{ purchaseId, copies?, price?, payee? }`, where `price` and `payee` are
  optional;
- `constraints.allowedDestinations?`: optional payee allowlist;
- `nonceScheme`: `mandate_bound_v1` or `signature_bound_v2`;
- `signature`: base64 Ed25519 over the UTF-8 bytes of
  `CG-X402-DISPUTE-EVIDENCE/1:MANDATE\n` followed by the JCS
  canonicalization of the mandate body without `signature`.

The signature proves possession of the key that signed those exact bytes. It
does not prove the principal is honest, the key is current, or the agent
followed the mandate.

### 2.2 Budget unit

The unit of `budget.maxTotal` and `budget.maxPerAction` is not inferred from
the numbers. It must be stated by `mandate.budget.unit` or by
`resolverContext.budgetUnit`. If neither states a unit, the result names
`BUDGET_UNIT_AMBIGUOUS` and runs no amount comparison. If both state a unit
and they differ, the result names `BUDGET_UNIT_CONFLICT`. This follows the
#3500 observation that reading the same cap in a different unit can change
whether anything is over it, and that with no unit given the honest answer is
`not_established`.

### 2.3 Nonces and signing order

For each purchase and copy index, the profile computes a deterministic
fixture-local nonce:

- `mandate_bound_v1`: SHA-256 over JCS of
  `{ domain, scheme, mandateDigest, payer, network, token, purchaseId, copyIndex }`,
  where `mandateDigest` is the SHA-256 of the unsigned JCS mandate body.
- `signature_bound_v2`: the same material plus `signatureDigest`, the SHA-256
  of the decoded principal signature bytes.

A v1 nonce can only be computed after the purchase list exists, so a matching
debit proves the purchase reference preceded the payment signature. It says
nothing about when the principal signed or whether the principal signed before
the payment. The result always prints `signing.time: "open"` and, for v1,
`signing.order: "not_bound"` and `signing_order: "not_bound"` on every debit.

A v2 nonce is unknowable until the mandate signature exists. A matching debit
therefore binds signature-before-payment order. Order is printed per debit, not
once for the pair: each debit row carries `signing_order`:

- matched v2 debit -> `"signature_precedes_payment"`;
- unmatched debit -> `"not_shown"` (no match does not prove the payment came
  before the signature; the payment may be earlier or unrelated);
- non-v2 debit -> `"not_bound"`.

`signing` carries `order_scope: "per_debit"`, `order_per_debit: true`,
`matched_debits` and `unmatched_debits` counts, and
`order_proven_for_matched_debits: true` only when the scheme is v2 and at least
one debit matched. The report-level `signing.order` is `"not_shown"` when a v2
report has no matched debit, rather than claiming order for the whole report.
It still does not establish wall-clock signing time, and a twice-signed
mandate carries two different nonce sets. `signing.time` remains `"open"`.

Nonces are fixture-local and do not claim compatibility with EIP-3009 or any
live payment rail.

### 2.4 Sources and submitted payments

`sources` is a non-empty list of independent observation records:

- `sourceId`, optional `operator`;
- optional `account`, `token`: the account and token this source says it read;
- `coverage: { fromBlock, throughBlock, finalized, missingBlocks? }`;
- `debits`: `{ transactionId, payer, nonce, token, amount, payee, block }`;
- optional `received`: `{ transactionId, amount, from? }`.

Debits are matched across sources on `(payer, nonce)`, not on transaction
hash alone. A debit for another payer or another token is ignored and listed
in `ignored_debits` (`foreign_payer` or `other_token`).

Source usability follows the declared scope, not the debits guessed from a
list. A source that declares an `account` or `token` different from the
mandate's is a statement about another account/token: it is unusable, listed in
`unusable_sources` with reason `declared_other_account` or
`declared_other_token`, and excluded from the agreement intersection. A source
that names neither stays in the comparison: for the mandate's account/token an
empty or foreign-only debit list is an empty statement, which contradicts any
source that reports account debits. Listing a stranger's transfer therefore
cannot turn a disagreement into a confirmed difference.

If `submittedPayments` is supplied (transaction ids or nonces), the show set
is the subset of agreed debits it names. An agreed mandate debit absent from
that subset is listed in `payments_not_shown`. If `submittedPayments` is
absent, all agreed debits are treated as shown.

## 3. Per-debit results

For each agreed debit in the source intersection, the profile reports three
separate results:

1. `purchase_matched`: `true` only when `(payer, nonce, token)` matches a
   purchase/copy nonce recomputed from the signed mandate. Otherwise `false`
   and the debit is listed in `unattributed_debits` with status
   `open_not_attributed`.
2. `payee_matched`: `"matched"` or `"mismatch"` against the purchase's named
   payee, or the mandate's `allowedDestinations` when the purchase names no
   payee. If neither names a payee rule, the result is `"not_stated"` with
   `payee_rule_source: "not_stated"`. `not_stated` is never printed as a
   match.
3. `amount_grade`: when the purchase has `price`, compare with that price as
   `under_price`, `equal_price` or `over_price`; otherwise, when
   `budget.maxPerAction` is present, compare with the per-action cap as
   `under_per_action_cap`, `equal_per_action_cap` or
   `over_per_action_cap`. Equal values never use an `under_*` grade. If no
   rule is stated, the grade is `not_stated`; if the budget unit is missing or
   conflicting, it is `not_checked`.

A nonce-matched debit is the mandate's. It stays in the attributed total even
when the payee or amount is wrong, so it is flagged rather than dropped. A
nonce-unmatched debit is not counted in mandate spend and is never folded into
"the mandate was respected" while it stands: its presence adds
`NON_MANDATE_DEBITS_OPEN` and prevents `no_difference_found`. Every debit row
also prints `signing_order` as defined in 2.3; an unmatched debit prints
`not_shown`, never `signature_precedes_payment`.

## 4. Agreement, completeness and finality

### 4.1 Disagreeing sources

Only debits that every source reports alike are agreed and counted. A debit
present in some sources only, or with differing fields, is listed in
`disputed_debits` and adds `THE_NODES_DISAGREE`.

- If the agreed intersection alone proves a breach, the status remains
  `difference_confirmed` and `THE_NODES_DISAGREE` travels in `also`.
- Otherwise disagreement yields `could_not_be_checked`; there is no verdict on
  the total.

### 4.2 Read window, missing payments and usability

- A usable read covers the period only when `coverage.fromBlock <=
  period.fromBlock` and `coverage.throughBlock >= period.toBlock`. A short
  read at either end does not cover the period: `PAYMENTS_NOT_SHOWN` and
  `coverage.final: false`. A late-start read is never final: the unread start
  can hold mandate or non-mandate account debits. If the shown subset already
  proves a breach, the breach stays confirmed and `PAYMENTS_NOT_SHOWN` travels
  in `also`.
- A read whose `throughBlock` equals the expiry is not refused, but
  `coverage.final` is `false`, `READ_NOT_FINAL` travels in `also`, and the
  result can still report `no_difference_found` when the checks pass.
- `coverage.final` is `true` only when every usable source reports
  `finalized: true`, covers both ends, has `throughBlock > period.toBlock`,
  and has no missing block inside the mandate period.
- Any missing block inside the mandate period in a usable source adds
  `MISSING_BLOCK_MAY_HOLD_PAYMENT`. It never produces an empty answer.
- A source is unusable when it declares an `account` or `token` different
  from the mandate's, or when every raw debit is malformed: it is listed in
  `coverage.unusable_sources` and excluded from the agreement intersection.
  When the mismatch is a declared account/token or ignored out-of-account
  debits, `SOURCE_NOT_FOR_ACCOUNT` rides in `also`; if no usable source
  remains, `NO_USABLE_OBSERVATION_SOURCES` prevents any verdict on the total.
  An unnamed source stays usable and in the comparison even with an empty or
  foreign-only debit list. An unusable source never erases a breach proven by
  usable sources, and an unnamed source that reports nothing for the account
  still contradicts one that does.
- When every named copy nonce appears in the agreed debits, `coverage.copies`
  prints `named`, `paid` and `equal`. If the read misses the period start,
  `coverage.copies_equal_effect` is `mandate_total_only_never_whole_account`:
  under token nonce-reuse refusal an earlier block cannot hold another copy
  payment, but it can still hold non-mandate account debits, so the read
  stays not final.
- If shown debits already prove a breach, missing payments, missing blocks,
  node disagreement, after-period debits and unusable sources stay in `also`;
  they do not downgrade the confirmed difference.

## 5. Aggregate checks and verdicts

The attributed total sums only shown debits whose nonce matched a mandate
purchase and whose `block` is not after `period.toBlock`. It does not sum
missing payments, non-mandate debits or after-period debits. A nonce-matched
debit whose block is after `period.toBlock` is listed in
`coverage.payments_after_period` with its transaction, block and
`period_to_block`, prints `after_period_end: true` on its debit row, adds
`PAYMENT_AFTER_PERIOD_END`, and is summed separately as
`totals.after_period_shown_total`. The date alone is not a difference entry
and never becomes a breach; a proven breach from in-period debits stays
confirmed with the code in `also`. When the budget unit is stated and a
`maxTotal` exists:

- `attributed_shown_total > maxTotal` adds a `budget_exceeded` difference
  entry with authorized cap, actual total and unit;
- otherwise `within_total` is `true`.

Other difference entries are `per_payment_cap_exceeded`,
`purchase_price_exceeded` and `payee_mismatch`, each tied to the debit's
transaction and purchase.

The verdict is closed and three-valued:

| Status | Meaning |
|---|---|
| `difference_confirmed` | at least one computed difference entry is proven by shown records; limitations may travel in `also` |
| `no_difference_found` | no difference entry and no blocking limitation; this is not a safety claim |
| `could_not_be_checked` | no difference entry, but a named limitation prevents a verdict |

Receipts, credits and refunds do not change the gross total: `received` is
listed, `received_total` is printed separately, `net_total` stays `null` and
`netting_applied` is `false`. A guard's `allowed: true` is recorded but
`guard.proves_within_total` is always `false`; a guard that counts only what it
allowed cannot prove the mandate total.

## 6. Tier 2 attested claims

`attestedClaims` entries carry `reason`, `source`, `type`,
`observationWindow: { startBlock, endBlock }`, `asOfBlock` and optional
`artifact.hash`. They are listed in `attested_claims` and never rewrite the
mechanical result:

- untrusted or missing source -> `not_admitted_attestor_untrusted`;
- window does not cover the mandate period ->
  `could_not_be_checked_insufficient_window`;
- `asOfBlock` is missing or before the period end ->
  `could_not_be_checked_stale_as_of`;
- otherwise -> `admitted`.

Trust in an attestor is supplied as `resolverContext.trustedAttestors`; there
is no default trusted attestor.

## 7. What this profile does not claim

- It is not a facilitator, ledger, wallet, HTTP server, chain reader or trust
  framework.
- It does not verify settlement, chain inclusion, source honesty, principal
  honesty, key rotation, revocation or attestor independence.
- It does not decide delivery, liability, fault, refunds or recovery.
- It does not define or replace the BOUND wire schema or the x402 dispute
  extension.
- It does not claim adoption, a live integration, an independent audit,
  funding or a partnership.
- `no_difference_found` and `PASS` are not safety claims.
  `VERIFIED != SAFE; PASS != SAFE`.
