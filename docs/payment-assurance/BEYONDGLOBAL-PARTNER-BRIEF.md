# BeyondGlobal / 0XCON Partner Brief (2-page)

**Purpose:** practical, evidence-led discussion aid. Non-binding. No endorsement implied.

## 1) What CoreGuard does
CoreGuard Payment Assurance is a reference **fail-closed decision/verification layer** for consequential payment-triggered actions. It evaluates structured evidence, enforces binding/idempotency/temporal checks, and emits deterministic reason codes + verifiable decision receipts. It does **not** move funds or replace Stripe/payment processors.

## 2) Why it may be complementary (not a replacement)
BeyondGlobal/0XCON may already have payment and workflow controls (NOT_ASSESSED). CoreGuard's potential complement is an independent decision gate + receipt evidence layer for ambiguous/duplicate/retry cases. It should be evaluated against existing controls, not assumed superior.

## 3) What is already verified (reference/synthetic)
- Evidence-contract validation and intent/authorization binding checks (`packages/payment-assurance/evidence-contract.mjs`, tests; reference/synthetic).
- Replay/idempotency guards and fail-closed conflict handling (`index.mjs` / `replay-cas.mjs`; single-host/reference).
- Signed decision receipts and independently reproducible verification by any party with the receipt and required trusted verification material using published reference scripts (`index.mjs`, verifier scripts). This does not claim an independently deployed verifier service, independent operational control, or certification.
- 0XCON Stripe Contract Snapshot PoC (reference/synthetic; not live Stripe/production): allow-once, duplicate webhook deny, duplicate delivery deny, missing/ambiguous/stale hold, amount mismatch deny, expired-auth/unjustified retry hold, settled-no-second-charge deny; receipts verified in that PoC (`examples/x402-0xcon-contract-snapshot/run.mjs`, `test/integrations/x402-0xcon-contract-snapshot-poc.test.mjs`).

## 4) What remains unverified / not built
- Live Stripe webhook signature verification and live event/object mapping (NOT_BUILT/NOT_VERIFIED for live rail).
- Authoritative settlement/finality evidence (NOT_VERIFIED).
- Distributed idempotency/HA, durable operation state, crash recovery lifecycle (NOT_BUILT).
- Production KMS/HSM key ops, observability/SRE/DR, independent security certification (NOT_BUILT/NOT_PROVEN).

## 5) Where incremental value could exist
- Preventing duplicate fulfillment after duplicate webhook redelivery.
- Failing closed on ambiguous/stale/conflicting evidence.
- Blocking unjustified retries/expired authorization.
- Producing independently verifiable decision receipts for audits/disputes.
- Reducing manual reconciliation through reason-coded outcomes.

## 6) How to evaluate fairly
Run A/B evaluation: Arm A = existing controls; Arm B = existing controls + CoreGuard reference layer. Same case set, same inputs. Measure false allows/false holds/correct holds/denials, duplicate fulfillment, mismatch detection, recovery outcomes, and review effort. Include no-benefit cases.

## 7) How a qualified customer could fund the next step
After a narrow workflow mapping and baseline (customer-provided), customer funds a scoped sandbox PoC with written acceptance criteria. Production-readiness is a separate, separately authorized phase.

## 8) Commercial path (non-binding)
- Nonexclusive discovery -> qualified introduction -> funded pilot -> commercial continuation (referral/co-sell/license/OEM) only if evidence and written terms justify it.
- CoreGuard retains background IP; no exclusivity/IP transfer by implication.
- CoreGuard must not present its own work as independent certification.

**Evidence labels:** VERIFIED / PARTIALLY_VERIFIED / NOT_VERIFIED / NOT_BUILT / NOT_PROVEN / BLOCKED.

## Related documents
- [Commercial Capability Map](./COMMERCIAL-CAPABILITY-MAP.md)
- [First-Customer Discovery Kit](./FIRST-CUSTOMER-DISCOVERY-KIT.md)
- [Incremental Value Evaluation](./INCREMENTAL-VALUE-EVALUATION.md)
- [BeyondGlobal Collaboration Framework](./BEYONDGLOBAL-COLLABORATION-FRAMEWORK.md)
- [Contract Snapshot Assurance Offer](./CONTRACT-SNAPSHOT-ASSURANCE-OFFER.md)
- [Independent Commercial Audit (G-031.1)](./G0311-INDEPENDENT-COMMERCIAL-AUDIT.md)
