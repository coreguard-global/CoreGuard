# CG-X402-RECON/0 — Draft Reconciliation Contract

**Status:** DRAFT_FOR_DISCUSSION. Reference implementation in `packages/x402/reconciliation.mjs`. **`VERIFIED != SAFE`.** Not a signer, facilitator, chain client, payment processor, ledger, settlement finality mechanism, prover, verifier, or production security control. No claim to solve the full x402 settlement/reconciliation problem.

## Scope
Narrow contract for the gap between *payment/settlement attempted* and *outcome known*: named outcomes, canonical keys, idempotent replay, fail-closed reconciliation, retention/expiry, and checkable record digests. Evidence is caller-supplied; verdict is local; record bytes are stable; disclosure/settlement safety is separate.

## Core invariants
1. `unknown != failure`.
2. In-flight / unknown / unresolved => reconcile before re-sign; `resignPermitted=false`.
3. Duplicate-while-in-flight => `PENDING`, don’t re-sign.
4. Duplicate-after-settled => replay recorded result; no second effect.
5. Same operation scope + same `intentDigest` = same op; same scope + different intent => `INTENT_MISMATCH` / `RECORD_CONFLICT`, no silent rewrite.
6. Missing/unresolvable evidence => `unknown`/`not checked`/`absent` as applicable, never silent pass.
7. Terminal records are not silently overwritten; terminal conflict => `RECORD_CONFLICT`.
8. After reservation expiry, no submission from lapsed reservation; after retention, fail closed `EXPIRED`, no replay/re-sign.
9. Cross-process/cross-worker safety requires durable atomic store + `UNIQUE`/transaction semantics; in-memory reference is not sufficient.

## Operation identity
Canonical digest-first key. Scope fields reference: `network`, `asset`, `payer`, `scheme`, `purchaseId`, `authorizationNonce`, `intentDigest`. `scopeDigest`, `intentDigest`, `keyDigest`. Locator-only not binding: `submissionRef`, `txHash`, `requestId`, `receipt_id`, `anchored_digest`. Canonical bytes should travel with evidence where practical; hash canonical bytes, not `str(dict)`.

## Named outcomes (reference)
- `RESERVED`, `PENDING`, `REPLAY_SETTLED`, `REPLAY_NOT_SETTLED`, `UNKNOWN_RECONCILE_REQUIRED`, `INTENT_MISMATCH`, `RESERVATION_LAPSED`, `EXPIRED`, `RECORD_CONFLICT`, `INVALID_INPUT`, `UNAUTHENTICATED`, `NOT_RESERVED`, `OUTCOME_RECORDED`.
- Core settlement names in interop packet: `settled`, `not_settled`, `unknown`.
- AER-1 vocabulary kept separate when interop requires: `verified`, `verification failed`, `rejected: unresolvable record`, `not checked`, `absent`.

## State transitions
- `RESERVED -> SUBMITTED -> SETTLED | NOT_SETTLED | UNKNOWN`.
- `UNKNOWN` requires reconciliation; can transition with checkable evidence for same op to `SETTLED`, `NOT_SETTLED`, remain `UNKNOWN`, or `EXPIRED`; never silently to `RESERVED`/re-sign; never `UNKNOWN->SETTLED` just because duplicate arrived; never `UNKNOWN->NOT_SETTLED` merely because timed out.
- `markSubmitted` requires live reservation; `recordOutcome` after retention does not silently terminalize.

## Record digest
`recordDigest = sha256(canonical({keyDigest,outcome,observedRefs,record}))`. Replays preserve `recordDigest`; terminal conflicts don’t overwrite it. `observedRefs` are checkable facts/locators; sender-presented disclosure vs locally re-derived mismatch is recorded, not smoothed.

## Durability
Reference store contract: `insertIfAbsent`, `get`, `save`. `createMemoryReconStore` process-local. `createSqliteReconStore` experimental Node `node:sqlite` reference: WAL, synchronous FULL, `UNIQUE` key, save terminal state; still verify deployment-specific concurrency/atomicity. Restart lookup happens before any new sign/submit step.

## Interop fixtures
- `test/fixtures/x402/reconciliation-matrix.json`
- `test/fixtures/x402/interoperability-packet.json`
- `test/integrations/x402-reconciliation.test.mjs`
- `test/integrations/x402-idempotency.test.mjs`

Boundary: `VERIFIED != SAFE`.
