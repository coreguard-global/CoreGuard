# x402 two-authorities record comparison — v0.1 (frozen)

**Status:** `DRAFT_FROZEN_FOR_REVIEW` · **Date:** 2026-12-20
**Packet id:** `x402-two-authorities-v0.1` · **Spec id:** `CG-X402-TWO-AUTHORITIES/1`
**Frozen bytes:** [`x402-two-authorities-v0.1.json`](x402-two-authorities-v0.1.json) — 17,709 bytes
**Digest:** `553b5e64a0832dfc75a0b187ed124eaa50e9fd16f777137fb494a20f5bc4619b`

This is a frozen record comparison for one purchase with two separate records: a
reservation-gate row and a rail observation. Neither record upgrades the other. A
store-level winner with no bound rail observation stays `settlement_pending`, not settled.
A well-formed rail `SUCCESS` cannot promote a store row that is not `SETTLED`.

The rail observation is modelled on a Hedera mirror-node shape — transaction ID consumed,
result, fee, consensus timestamp — but it is supplied by a caller. This packet calls no
mirror node, facilitator, signer or settlement network and is not a finality oracle.
`settlement_observed` means the two supplied records agree, nothing more.

## Pinned precedence

`no_store` → `rail_absent` → `rail_malformed` → `rail_unbound` → `store_receipt_missing`
→ `rail_transaction_mismatch` → `store_not_settled` / `rail_failed` → `records_agree`.

## Vectors (11)

1. `store-settled-rail-observed` — SETTLED row and matching bound rail SUCCESS → `settlement_observed`.
2. `store-settled-rail-absent` — local SETTLED row, no rail observation → `settlement_pending`.
3. `rail-malformed-fee-missing` — fee absent is malformed, never zero → `settlement_pending`.
4. `rail-unbound-other-purchase` — observation for another purchase → `settlement_conflict`.
5. `rail-transaction-mismatch` — bound observation names another transaction → `settlement_conflict`.
6. `rail-failed-store-settled` — rail FAILED against local SETTLED → `settlement_conflict`.
7. `rail-success-store-signed` — rail SUCCESS cannot upgrade a SIGNED row → `settlement_conflict`.
8. `store-settled-receipt-missing` — local SETTLED row without a transaction reference → `settlement_pending`.
9. `multi-fault-malformed-beats-unbound-and-mismatch` — malformed wins.
10. `multi-fault-transaction-mismatch-beats-rail-failed` — transaction mismatch wins.
11. `rail-success-without-store-row` — a rail record never creates a purchase → `no_purchase`.

## Commands

```text
node packages/x402/two-authorities.mjs
python3 implementations/python/x402_two_authorities.py
node scripts/x402-two-authorities-sync.mjs
```

Both legs print one canonical JSON line with sorted keys and must be byte-identical for the
same packet. The sync guard checks the packet digest, the 11 vector ids and both outputs.

## Claim boundary

A record comparison and its vectors only. No mirror-node, facilitator, signer or settlement
implementation; no finality, legal settlement, safety or production-readiness claim; no
change to `x402-settlement-outcome-v0.6`, Argus 0040 or the pilot results.
`VERIFIED != SAFE` and `PASS != SAFE`.
