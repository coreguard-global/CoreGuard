# Commercial model — CoreGuard Execution Assurance

Status: draft commercial shape. **No customer, paid pilot, contract, partner,
investor, referral or revenue exists.** This page states what we would sell
and what evidence would justify each step, without claiming any of it has
happened.

## The single product: CoreGuard Execution Assurance

One narrow product, not a platform pitch: a verifiable authorization decision
bound to an execution receipt and a replayable evidence bundle, checked by a
third party offline with its own trust anchor.

What a buyer receives:

- an emitted CoreGuard authorization decision with a signed attestation;
- a bound execution chain (offer, acceptance, execution, handover) under the
  AER-1 approval-binding profile;
- a cold verifier and packaged evidence bundle the buyer can re-run;
- a written boundary note stating what verification does and does not prove.

What it is not today: no hosted service, no managed KMS/HSM, no payment rail,
no external audit, no SLA.

## Paths to revenue, in order of evidence required

| Path | What must be proven first | Evidence in repo today | Missing evidence |
| --- | --- | --- | --- |
| Paid bounded evaluation | A buyer has one authorization-to-execution workflow and accepts the offline scope | Reference bundle, 28 adversarial cases, scoped review request | A real buyer workflow, signed scope, price, delivery date |
| Technical partnership | Integration adds value without duplicating partner functions | AER-1 approval-binding + decision-binding work, external anchor shape | Partner-written integration and mutual technical sign-off |
| SDK licence | Installable, runnable, supported package with clear liability limits | Offline pack and tests | Packaging, versioning, support terms, licence text, managed keys |
| Referral | A reviewer can confidently recommend one specific suitable team | Review package | Reviewer's independent assessment and a named referral |
| Investment or grant funding | Market demand evidence, unit economics, use-of-funds | Technical reference and honest gap map | Paying demand, pricing validation, financial plan |

## Commercial sequence (after technical review only)

1. Fix the findings from the scoped review and publish a new pinned revision.
2. Run one bounded paid evaluation with a named workflow and explicit
   acceptance criteria: decision emitted, execution bound, independent
   verification passes, tamper/replay/expiry cases fail closed.
3. If the evaluation shows value, convert to an SDK licence or technical
   partnership with written scope and liability limits.
4. Only with paying demand evidence, prepare a funding request with
   economics and use of funds.

No step is skipped and no step is claimed before its evidence exists.

## Pricing shape (placeholder, not an offer)

A fixed-fee evaluation milestone, then a licence or per-integration fee.
Numbers stay out of this repository until validated with a real buyer.

## Boundaries we will not cross

- We will not say BeyondGlobal, 0XCON or Brennan Zambo is a partner,
  investor, advisor or customer without written agreement from both sides.
- We will not describe the reference pack or CORE-SHIELD-001 as a security
  certificate, production approval or audit.
- We will not present test results as proof of zero defects.
- We will not publish confidential review material or private assessment
  content.
- We will not change the assessed baseline revision without keeping it
  visible and showing the diff.
