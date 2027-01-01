# Commercial Capability Map (CoreGuard Payment Assurance)

**Status:** evidence-led, source-grounded.  
**Baseline inspected:** PR #295 head `2218c1006cf694e42f1c122d13a0dac4c3aec630` (local disposable worktree inspection).  
**Scope:** reference implementation + synthetic/reference tests only. No live Stripe/Base production claim.

> **Rule:** `VERIFIED != SAFE`. A passing test proves behavior in the tested reference/synthetic context only. BeyondGlobal capabilities are **NOT_ASSESSED** unless BeyondGlobal supplies evidence.

## Evidence sources inspected (primary)

| Area | Source |
|---|---|
| Core package/API surface | `packages/payment-assurance/index.mjs`, `packages/payment-assurance/evidence-contract.mjs`, `packages/payment-assurance/assurance-controls.mjs`, `packages/payment-assurance/replay-cas.mjs`, `packages/payment-assurance/cli.mjs`, `packages/payment-assurance/README.md` |
| 0XCON Stripe Contract Snapshot reference PoC | `examples/x402-0xcon-contract-snapshot/run.mjs`, `examples/x402-0xcon-contract-snapshot/README.md`, `examples/x402-0xcon-contract-snapshot/verify-poc.mjs` |
| Tests (selected) | `test/integrations/x402-0xcon-contract-snapshot-poc.test.mjs`, `test/integrations/payment-assurance-evidence-contract.test.mjs`, `test/integrations/payment-assurance-golden-regression.test.mjs`, other payment-assurance tests under `test/` |
| Commercial/gap docs | `docs/payment-assurance/BUYER-VALUE-AND-COMMERCIAL-VALIDATION.md`, `docs/payment-assurance/COMMERCIAL-PILOT-TECHNICAL-GAPS.md`, `docs/payment-assurance/0XCON-COMPATIBILITY-MAPPING.md`, `docs/payment-assurance/0XCON-STRIPE-POC-SCOPE.md`, `docs/payment-assurance/SECURITY-THREAT-MODEL.md` |
| Current-state/evidence scripts | `scripts/state-repin.mjs`, `scripts/current-state.mjs`, `scripts/ladder/claim-registry.mjs`, `scripts/zk-known-gaps.mjs`, `scripts/build-trust-center.mjs` |

## Capability map (comparison)

| Area | CoreGuard (evidence-based) | BeyondGlobal | Evidence needed from BeyondGlobal / customer | Status |
|---|---|---|---|---|
| Payment evidence authenticity | Reference verification for structured evidence signatures (HMAC/Ed25519 paths in code), digest binding, fail-closed on invalid/missing signature when required. Synthetic/reference tests pass. | NOT_ASSESSED | Live evidence model, trust anchors, signing/verification flow, key custody/rotation, sample sandbox artifacts | PARTIALLY_VERIFIED (reference/synthetic) |
| Payment-to-order binding | Binding checks for intent/authorization amount/payee/asset/intentId (`evidence-contract.mjs` `checkIntentAuthorizationBinding`); PoC denies/holds on mismatch. | NOT_ASSESSED | Real order/payment schema, Stripe object field mapping, mismatch-handling behavior | PARTIALLY_VERIFIED (reference/synthetic) |
| Duplicate fulfillment | Separate webhook/event dedupe vs delivery dedupe in 0XCON PoC (`gateDelivery`); duplicate delivery denied. | NOT_ASSESSED | Real fulfillment idempotency design, delivery ledger semantics, concurrency tests in target system | PARTIALLY_VERIFIED (reference/single-host) |
| Retry and recovery | Retry/expiry/fresh-auth controls exist in reference model; PoC includes unjustified retry/expired auth hold and settled-no-second-charge deny. Full PREPARED->EXECUTING->COMPLETED crash recovery lifecycle not built. | NOT_ASSESSED | Retry policy, interruption/crash recovery behavior, state machine, runbooks | PARTIALLY_VERIFIED (retry/reference); NOT_BUILT (full recovery lifecycle) |
| Independently reproducible receipt verification (reference) | Signed decision receipts (Ed25519) and deterministic digest/id verification; any party with the receipt and required trusted verification material can verify using published reference scripts. PoC verifies receipts. | NOT_ASSESSED | Independent verifier deployment, key trust distribution, audit procedure, operational control separation | PARTIALLY_VERIFIED (reference) |
| Operational audit trail | Deterministic decision reasons + receipt digest/id; reference decision log utility exists. | NOT_ASSESSED | Production logs/retention/access controls/alerting/SIEM integration | PARTIALLY_VERIFIED (reference) |

## Source-grounded capability inventory

| Capability | What it actually does | Relevant source/test evidence | What is reference-only / not built / not proven | Demo without customer infra? | Customer-ready requires |
|---|---|---|---|---|---|
| Manifest pin verification | Verifies manifest bytes/file hashes; optional expected manifest SHA-256 pin. | `verifyPinnedManifest` in `index.mjs`; used by package flows. | Reference file-based model; customer artifact pipeline integration not built. | Yes (local files). | Customer artifact manifest process, pin distribution. |
| Decision receipt issuance/verification | Creates deterministic receipt digest/id; verifies digest/id integrity. Ed25519 signing/verification supported; digest/id verification is independently reproducible by any party with the receipt and required trusted verification material using published reference scripts. This does not claim an independently deployed verifier service, independent operational control, or certification. | `issueDecisionReceipt`, `verifyDecisionReceipt`, sign/verify Ed25519 in `index.mjs`; PoC test checks `receiptVerified===true` (reference/synthetic). | Key custody/rotation/revocation and operational SOP not production-proven. | Yes. | KMS/HSM-backed keys, retention, verification runbook. |
| Structured evidence authenticity checks | Validates evidence shape/time/digest binding; optional signature verification against trust registry. Code paths include HMAC-SHA256 and Ed25519 (distinct paths). | `verifyEvidenceAuthenticity` in `index.mjs` (code-path evidence; PoC primarily exercises Ed25519 receipt flow; no HMAC-specific test cited here). | Real upstream attestation/trust anchors and live key management NOT_PROVEN. | Yes (synthetic). | Trusted key registry, upstream evidence signing/attestation. |
| Evidence contract / binding | Validates money-evidence shape by rail kind and checks intent/authorization binding (amount/payee/asset/intent). | `evidence-contract.mjs`; `test/integrations/payment-assurance-evidence-contract.test.mjs`. | Real Stripe/Base field mapping and authoritative semantics NOT_VERIFIED. | Yes. | Customer schema mapping, authoritative field definitions. |
| Replay/idempotency guard (in-memory) | Same key + same digest => replay/no-exec; same key + different digest => conflict/fail-closed. | `createReplayGuard` in `index.mjs`; PoC duplicate cases. | Single-process memory only. | Yes. | Durable/distributed store for production. |
| File replay guard | File-backed idempotency store with lock/corrupt-store fail-closed behavior. | `createFileReplayGuard` in `index.mjs`. | Single-host reference; not distributed HA. | Yes. | Distributed atomic claim/store, HA/backup. |
| Temporal consistency policy | Checks skew, future evidence, stale evidence, coverage/auth expiry. | `evaluateTemporalConsistency` in `assurance-controls.mjs`. | Trusted time source/clock-skew policy for production NOT_VERIFIED. | Yes. | Time source policy, SLOs, monitoring. |
| Provenance verification wrapper | Verifies provenance envelope and delegates authenticity verification. | `verifyEvidenceProvenance` in `assurance-controls.mjs`. | Depends on real verifier/trust anchors. | Yes. | Production verifier and trust model. |
| Lifecycle/state transition helper | Reference state transition validation/classification. | `transitionPaymentState`, `classifyOutcomeState` in `assurance-controls.mjs`. | Full crash-recovery operation lifecycle NOT_BUILT. | Yes. | Durable state machine + recovery worker semantics. |
| 0XCON Stripe Contract Snapshot PoC | Deterministic reference gate: allow once, deny duplicate webhook, deny duplicate delivery, hold on missing/ambiguous/stale, deny mismatch, hold expired auth, deny settled-no-second-charge. | `examples/x402-0xcon-contract-snapshot/run.mjs`, `test/integrations/x402-0xcon-contract-snapshot-poc.test.mjs` (passes). | Synthetic Stripe-shaped evidence only; no live Stripe webhook/signature/settlement integration. | Yes. | Real sandbox adapter, webhook signature verification, field mapping, ops runbook. |

## Overlap / complement / no-demonstrated-advantage

**Potential complement (evidence-backed):**
- A fail-closed decision layer for ambiguous/stale/conflicting evidence before fulfillment/retry (reference proven).
- Idempotency split between event dedupe and delivery dedupe (reference proven).
- Verifiable decision receipts/reason codes for audit/review (reference proven).

**Potential overlap (depends on BeyondGlobal; NOT_ASSESSED):**
- Webhook dedupe, retry handling, payment-status checks, fulfillment idempotency may already exist in BeyondGlobal/platform controls.

**No demonstrated advantage (today):**
- No live Stripe integration advantage.
- No production KMS/HSM/HA/ops advantage.
- No real-money settlement/finality advantage.
- No independent certification or production-security claim.

## How to use this map

- Treat every BeyondGlobal cell as `NOT_ASSESSED` until Matthew/BeyondGlobal provides evidence.
- Use this map to select one narrow workflow for a sandbox evaluation where incremental value can be measured.
- Do not use this map as a claim of superiority or replacement.

## Related documents
- [First-Customer Discovery Kit](./FIRST-CUSTOMER-DISCOVERY-KIT.md)
- [Incremental Value Evaluation](./INCREMENTAL-VALUE-EVALUATION.md)
- [BeyondGlobal Collaboration Framework](./BEYONDGLOBAL-COLLABORATION-FRAMEWORK.md)
- [Contract Snapshot Assurance Offer](./CONTRACT-SNAPSHOT-ASSURANCE-OFFER.md)
- [BeyondGlobal Partner Brief](./BEYONDGLOBAL-PARTNER-BRIEF.md)
- [Independent Commercial Audit (G-031.1)](./G0311-INDEPENDENT-COMMERCIAL-AUDIT.md)
