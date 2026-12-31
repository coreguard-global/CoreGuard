# Contract Snapshot Payment-to-Fulfillment Assurance — CG-CS/1 (reference)

**Status:** synthetic, offline, read-only reference implementation. Not a live integration, not BeyondGlobal's controls, not a production deployment, not an independent audit, and not a commitment of any commercial relationship.

## Question this reference answers

For a Contract Snapshot payment-to-fulfillment workflow, can we establish that a report was generated or released only when the required payment evidence, settlement evidence, and fulfillment authorization were valid — and can we preserve `UNKNOWN` when the outcome cannot be established?

## What is implemented

`assurance.mjs` implements a reference decision and execution boundary around one contract (`contractId`, `reportId`, `amountMinor`, `currency`, `payee`):

- **Separated evidence classes.** Payment confirmation, authenticity, source authority, settlement confirmation, fulfillment authorization, execution evidence, and reconciliation are assessed separately. A valid payment confirmation never satisfies settlement by itself (`HOLD_SETTLEMENT_EVIDENCE_MISSING`). Malformed, missing, conflicting, unconfirmed, stale, unauthentic, and unauthorized evidence each produce distinct fail-closed codes.
- **Authenticity and authority.** Evidence envelopes are Ed25519-signed and verified against a pinned registry. Each evidence kind has one permitted signer role. A payment provider cannot sign settlement evidence; a reconciliation claim cannot be signed by a payment key.
- **Independent settlement source.** Settlement confirmation must be signed by a different key and must come from a different `sourceId` than the payment confirmation, with the same payment reference. Otherwise the result is `HOLD_SETTLEMENT_NOT_INDEPENDENT`. Real settlement truth remains the responsibility of BeyondGlobal's designated source.
- **Authorization binding and timing.** Fulfillment authorization is bound to contract, report, amount, currency, payee, and validity window. It is checked at decision time and again at the execution boundary. Expired or revoked authorization and changed context stop before any executor call.
- **Single-use / replay gate.** One operation digest is derived from the contract/report/amount/currency/payee. A durable file-backed store plus an exclusive directory lock claims the operation before execution. Same-key replay, different-key replay of the same operation, and idempotency-key reuse for a different operation are handled separately. This is a same-host filesystem boundary, not distributed consensus or production HA.
- **Negative side-effect evidence.** On every `HOLD` or `DENY`, `executed` is `false`, `executorCalls` is `0`, and the harness confirms the executor was not invoked.
- **Execution receipts and UNKNOWN.** The executor must return a signed execution receipt bound to the operation digest and contract. Timeout, exception, missing receipt, or a tampered receipt produce `UNKNOWN` with `reconciliationRequired: true`, never success. A retry against the durable store does not call the executor again while the outcome is unresolved.
- **Reconciliation.** Only an authorized reconciliation source can resolve `UNKNOWN`. `INCONCLUSIVE` keeps `UNKNOWN`; `FULFILLED` yields `RECONCILED_FULFILLED`; `NOT_FULFILLED` closes the attempt and allows a fresh attempt only with a fresh idempotency key and fresh authorization.
- **Signed decision receipts.** Every result carries an Ed25519 receipt bound to the observed status, code, execution flags, and digests.

## Files

- `assurance.mjs` — reference engine (`runCase`, `reconcileCase`, evidence and authorization checks, receipt verification).
- `run.mjs` — synthetic scenario harness across payment evidence, authorization, fulfillment integrity, uncertain recovery, and adversarial boundary cases. Optional `--baseline <file>` compares externally authored expected outcomes against observed results without substituting expected for observed.
- `verify.mjs` — independent verifier that reads only a result JSON and uses `node:crypto`; it imports no CoreGuard module.
- `fixtures/independent-baseline.sample.json` — format sample for an externally authored baseline. **It is a placeholder placed by CoreGuard, not BeyondGlobal's baseline and not an independent contribution.**
- `fixtures/beyondglobal-baseline.template.json` — empty, clearly marked template for BeyondGlobal to author, fill, and freeze. The harness rejects it until `template` is set to `false` and at least one externally authored case exists.

Crash recovery is covered in `test/integrations/contract-snapshot-assurance.test.mjs`: an `IN_PROGRESS` claim left by a crash returns `UNKNOWN_RECONCILIATION_REQUIRED` with zero executor calls, reconciliation closes it as fulfilled or not fulfilled, a corrupt store fails closed, and a stale crash lock is reclaimed safely. Key custody limits are described in `docs/payment-assurance/ALLIANCE-002-KMS-BOUNDARY.md`: the reference uses synthetic Ed25519 keys, not a KMS/HSM.

Commands (run manually; output path is yours):

```text
node examples/contract-snapshot-assurance/run.mjs --out /tmp/cs-result.json --baseline examples/contract-snapshot-assurance/fixtures/independent-baseline.sample.json
node examples/contract-snapshot-assurance/verify.mjs /tmp/cs-result.json
```

## Observed reference run

The harness reports expected versus observed outcomes and invariant checks. In the checked-in reference configuration it covers 33 built-in synthetic cases plus the 3-case external-format sample. Expected outcomes are never copied into observed results; every mismatch fails the harness and the independent verifier. Headline counts are deliberately not presented as assurance against BeyondGlobal's controls.

## Explicit limits

- All keys, evidence, contracts, and results are synthetic. No production credentials, customer data, live payments, or deployed systems are used.
- Not tested here: real payment-provider webhooks, real settlement data, a BeyondGlobal-authored baseline, a live BeyondGlobal integration, production KMS/HSM, distributed storage or HA, external penetration testing, or exactly-once execution across systems without their own atomicity/idempotency guarantees.
- The store lock is local filesystem based. A crash can leave an `IN_PROGRESS` record; recovery reports `UNKNOWN_RECONCILIATION_REQUIRED` and requires reconciliation before any new execution.
- `VERIFIED != SAFE`, and `UNKNOWN` is never success.
