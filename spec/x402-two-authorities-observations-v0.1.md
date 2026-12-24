# x402 two-authorities observations — v0.1 (frozen)

**Status:** `DRAFT_FROZEN_FOR_REVIEW` · **Date:** 2026-12-23 · **Pre-registered:** yes
**Packet id:** `x402-two-authorities-observations-v0.1` · **Spec id:** `CG-X402-TWO-AUTHORITIES-OBSERVATIONS/1`
**Frozen bytes:** [`x402-two-authorities-observations-v0.1.json`](x402-two-authorities-observations-v0.1.json) — 53,737 bytes
**Digest:** `45d8e7a3c963e7c3c76dac9c236352c9670b412af38e9dbda6b5cb7b17066a73`

This is a new, additive packet for the x402 #4253 two-authorities record
comparison. It extends the frozen v0.1 check to more than one caller-supplied
rail observation per purchase row and to a batch of rows. It does not edit
`spec/x402-two-authorities-v0.1.json` (17,709 bytes, sha256
`553b5e64a0832dfc75a0b187ed124eaa50e9fd16f777137fb494a20f5bc4619b`) or
`spec/x402-two-authorities-v0.2.json` (58,967 bytes, sha256
`26d445e23c37e7ba6019015dc4c5330b3534ec5fce53249ff1649fe0825ce1fe`).

## What it adds

Each input row is `{ store, railObservations }`. The store row is the same
reservation-gate record as v0.1 (`owner`, `intentDigest`, `purchaseId`,
`state`, optional `receipt.transactionId`). `railObservations` is a list of
caller-supplied rail observations with the v0.1 shape (`transactionId`,
`consumed`, `result`, `feeCharged`, `consensusTimestamp`, binding `owner`,
`intentDigest`, `purchaseId`).

Two conflict reasons are added after `rail_transaction_mismatch`:

1. **`rail_observations_disagree`** — all well-formed bound observations for a
   row must agree on every modeled field (`transactionId`, `consumed`,
   `result`, `feeCharged`, `consensusTimestamp`, binding). `SUCCESS` vs `FAILED`
   and two `SUCCESS` observations with different `feeCharged` both give
   `settlement_conflict`, `rail_observations_disagree`. Identical observations
   agree. There is no averaging and no first-one-wins. Swapping observation
   order gives the same view.
2. **`rail_transaction_claimed_by_multiple_purchases`** — within the supplied
   batch, two or more `SETTLED` store rows under the same non-empty `owner` and
   `intentDigest` that share the same receipt `transactionId` with different
   `purchaseId` values each get `settlement_conflict`,
   `rail_transaction_claimed_by_multiple_purchases`. Rows are not merged or
   rewritten. Swapping row order gives the same per-row views. A single row
   alone keeps the existing result, including `settlement_observed`.

The pinned precedence is first-match:

`no_store` → `rail_absent` → `rail_malformed` → `rail_unbound` →
`store_receipt_missing` → `rail_transaction_mismatch` →
`rail_observations_disagree` → `rail_transaction_claimed_by_multiple_purchases` →
`store_not_settled` / `rail_failed` → `records_agree`.

Every view prints the counts and sorted lists needed to re-derive the
decision: `railObservationCount`, `railDistinctObservations`, common
`railTransactionId` / `railResult` / `railFeeCharged` (or `null`),
`railTransactionIds`, `railResults`, `railFeesCharged`,
`railTransactionClaimants` and `railBinding: "caller_asserted_not_observed"`.

## Pre-registered vectors (17)

1. `two-bound-observations-disagree-success-vs-failed`
2. `two-bound-observations-disagree-fee`
3. `two-bound-observations-agree-control`
4. `two-bound-observations-disagree-order-swapped`
5. `one-transaction-two-purchase-ids`
6. `one-transaction-two-purchase-ids-order-swapped`
7. `one-transaction-single-purchase-control`
8. `multi-fault-malformed-beats-unbound-and-failed`
9. `multi-fault-unbound-beats-disagree`
10. `multi-fault-receipt-missing-beats-disagree`
11. `multi-fault-transaction-mismatch-beats-disagree`
12. `multi-fault-disagree-beats-multiple-purchases`
13. `rail-absent-empty-observation-list`
14. `rail-observations-not-list-malformed`
15. `store-signed-two-agreeing-success-observations`
16. `identical-success-observations-different-consensus-timestamp-disagree`
17. `no-store-with-bound-observation`

## Commands

```text
node packages/x402/two-authorities-observations.mjs
python3 implementations/python/x402_two_authorities_observations.py
node scripts/x402-two-authorities-observations-sync.mjs
```

Both legs print one canonical JSON line with sorted keys and must be
byte-identical: 17/17 vectors, 11,715 bytes, report sha256
`5aae1e7cff00fa87482ede4c3468532c458599e48aa7d56265d397721520d748`.
The sync guard checks the new packet digest and shape, confirms v0.1 and v0.2
are untouched, and compares both runtimes.

## Claim boundary

A record comparison and its vectors only. Every store row and observation is
supplied by the caller; binding fields are asserted, not observed. No mirror
node, facilitator, signer or settlement call; no finality, legal settlement,
safety or production-readiness claim. No change to `x402-two-authorities-v0.1`,
`x402-two-authorities-v0.2`, `x402-settlement-outcome-v0.6`, Argus 0040 or the
pilot results. `VERIFIED != SAFE` and `PASS != SAFE`.
