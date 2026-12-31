# ALLIANCE-002 — CoreGuard CG-CS/1 Reference: Evidence and Open Gaps

Status: reference verification record. Synthetic and offline only. Nothing here is BeyondGlobal's baseline, a BeyondGlobal integration, an independent audit, or a production claim.

## Reference implementation

`examples/contract-snapshot-assurance/assurance.mjs` implements the reference payment-to-fulfillment boundary described in `docs/payment-assurance/ALLIANCE-002-CONTRACT-SNAPSHOT-SCOPE-PROPOSAL.md`.

The reference separates:

- `PAYMENT_CONFIRMATION` signed by a `PAYMENT_PROVIDER` key.
- `SETTLEMENT_CONFIRMATION` signed by a different `SETTLEMENT_SOURCE` key and source identity.
- `FULFILLMENT_AUTHORIZATION` signed by a `FULFILLMENT_AUTHORITY` key and bound to contract/report/amount/currency/payee and a validity window.
- `EXECUTION_RECEIPT` signed by an `EXECUTOR` key and bound to the operation digest and contract.
- `RECONCILIATION_EVIDENCE` signed by a `RECONCILIATION_SOURCE` key.

Each case produces a signed decision receipt. `examples/contract-snapshot-assurance/verify.mjs` re-verifies receipts from the result file alone with `node:crypto`, without importing any CoreGuard module.

## Checks exercised by the synthetic harness

- Payment confirmation alone is held (`HOLD_SETTLEMENT_EVIDENCE_MISSING`); it never becomes settlement proof.
- Missing, malformed, conflicting, unconfirmed, stale, unauthentic, unauthorized, binding-mismatched, and non-independent evidence each fail closed with distinct codes.
- Expired, revoked, wrong-report, and wrong-amount authorizations are denied before execution.
- A decision-time-valid authorization that expires, is revoked, or has a swapped contract context at the execution boundary is refused with zero executor calls.
- First fulfillment executes once with a verified execution receipt. Same-key replay, different-key same-operation replay, overlapping concurrent claimers, and idempotency-key reuse for a different operation are refused without invoking the executor.
- Executor timeout, exception, missing receipt, and tampered receipt all remain `UNKNOWN` with reconciliation required; a retry on the durable store does not call the executor again.
- Authorized reconciliation resolves or keeps `UNKNOWN`; unauthorized reconciliation is refused; `INCONCLUSIVE` keeps `UNKNOWN`; `NOT_FULFILLED` closes the attempt and allows a retry only with a fresh idempotency key and fresh authorization.
- The external-baseline format sample is clearly marked as a CoreGuard placeholder, not BeyondGlobal's baseline. In the checked-in sample it matches 3/3 observed outcomes, and any mismatch fails both the harness and the independent verifier.
- `fixtures/beyondglobal-baseline.template.json` is an empty, clearly marked template for BeyondGlobal to author and freeze. The harness rejects it while `template` is `true` or `cases` is empty.
- Crash recovery tests cover an `IN_PROGRESS` claim left by a crash: retry returns `UNKNOWN` with `reconciliationRequired: true` and zero executor calls; authorized reconciliation resolves it; a corrupt store fails closed; a stale crash lock is reclaimed safely.
- Key custody boundaries are documented in `docs/payment-assurance/ALLIANCE-002-KMS-BOUNDARY.md`: synthetic Ed25519 role keys and a pinned registry, not KMS/HSM custody or a remote signing service.

## Open gaps that remain before any real integration promise

1. Real payment-provider evidence format, signature verification, and key lifecycle for BeyondGlobal's rail/provider.
2. A BeyondGlobal-designated settlement source and mapping from its records to settlement confirmation evidence.
3. Mapping BeyondGlobal's role/authority policy to signing keys and revocation operations.
4. The real report-generation/release interface, idempotency behavior, and how the executor produces signed execution receipts.
5. Proof of zero executor side effects in the real workflow, not only the synthetic executor spy.
6. Reconciliation against actual settlement and fulfillment records.
7. Crash/restart recovery with production storage; the current store is local filesystem and not distributed HA or consensus.
8. BeyondGlobal-authored, frozen baseline and expected outcomes, plus any independently authored adversarial scenarios.
9. Production KMS/HSM custody and operational controls. See `docs/payment-assurance/ALLIANCE-002-KMS-BOUNDARY.md` for the exact reference boundary and the items BeyondGlobal must define.
10. External penetration testing or independent security assessment.
11. Exactly-once execution guarantees across systems that do not supply the necessary atomicity/idempotency. CoreGuard does not claim this.

## What this reference does not claim

It does not claim live 0XCON/BeyondGlobal access, a production integration, payment processing or custody, settlement truth, production readiness, managed KMS/HSM, high availability, external audit, funding, partnership, customer adoption, or exactly-once execution. `VERIFIED != SAFE`, and `UNKNOWN` is never success.
