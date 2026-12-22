# x402 two-authorities record comparison — v0.2 (frozen)

**Status:** `DRAFT_FROZEN_FOR_REVIEW` · **Date:** 2026-12-22
**Packet id:** `x402-two-authorities-v0.2` · **Spec id:** `CG-X402-TWO-AUTHORITIES/2`
**Frozen bytes:** [`x402-two-authorities-v0.2.json`](x402-two-authorities-v0.2.json) — 58,967 bytes
**Digest:** `26d445e23c37e7ba6019015dc4c5330b3534ec5fce53249ff1649fe0825ce1fe`

This is an additive revision of `x402-two-authorities-v0.1`. It leaves the frozen
v0.1 packet untouched (17,709 bytes, sha256
`553b5e64a0832dfc75a0b187ed124eaa50e9fd16f777137fb494a20f5bc4619b`) and models a
caller-supplied observation shaped like a Hedera mirror-node transaction response
list. It calls no mirror node, facilitator, signer or settlement network and is not
a finality oracle. `settlement_observed` means the two supplied records agree,
nothing more.

## What v0.2 adds

- **Response is a list, and the graded entry is explicit.** The observation is
  `{ source, response: { transactions: [...] }, asserted: { owner, intentDigest,
  purchaseId, grade: { nonce, scheduled } }, lookup? }`. The graded entry is the
  single list entry whose `nonce` and `scheduled` equal `asserted.grade`. Zero
  matches is `rail_entry_missing`; more than one match is `rail_ambiguous`; both
  stay `settlement_pending` rather than silently picking the first entry. A parent
  entry at nonce 0 and a child entry at nonce 1 can both be present: the parent
  success and the child split are separate facts.
- **Result is a status code string.** `result` is any non-empty code; `SUCCESS` is
  success and every other code is a landed failure (`rail_failed`: conflict against
  `SETTLED`, pending against an unsettled row). A failed transaction that reached
  consensus still consumed its transaction ID and charged fees, so the fee is
  printed, never defaulted to zero.
- **Fee and amounts are decimal integer strings in tinybars.** No floating point is
  used. `charged_tx_fee` and each signed `transfers[].amount` are parsed and summed
  with exact integer arithmetic (BigInt in Node, int in Python), including amounts
  above 2^53. A missing or malformed fee prints as `null`, never `0`.
- **Result code and split are two checks.** An optional caller-asserted
  `expectedSplit` (`totalTinybars`, `sellerAccount`, `sellerShareBps`,
  `platformAccount`, `platformShareBps`) is recomputed from the graded entry's
  `transfers`. Pinned rounding: `sellerExpected = floor(total * sellerBps / 10000)`,
  `platformExpected = total - sellerExpected` (the remainder stays in the split, so
  no tinybar vanishes). A mismatch with a `SUCCESS` result is
  `settlement_conflict`, reason `rail_payee_mismatch`, with both observed amounts
  and `railSplitCheck: "mismatch"` printed. If no expectation is supplied, the view
  prints `railSplitCheck: "not_supplied"` instead of claiming a check ran.
- **Absence carries its coverage bound.** A landed entry must carry
  `consensus_timestamp`, `valid_start_timestamp` and `valid_duration_seconds`. An
  empty response list is `rail_absent` (`settlement_pending`) while lookup coverage
  is within `valid_start + valid_duration`. Once a caller-supplied lookup overlay
  shows coverage at or past that bound, the view is `rail_absent_after_coverage`:
  `settlement_conflict` against a `SETTLED` row, `settlement_pending` otherwise.
  `railAbsentCoveragePassed`, `railAbsentValidUntil` and
  `railAbsentCoveredThrough` are printed beside both.
- **Binding is asserted, not observed.** `owner`, `intentDigest` and `purchaseId`
  are caller-asserted fields joining the store row to the rail entry; they are not
  on the mirror record. Every view prints
  `railBinding: "caller_asserted_not_observed"`, and a mismatch is
  `settlement_conflict`, reason `rail_unbound`.

## Pinned precedence

`no_store` → `expected_split_malformed` → `rail_absent` →
`rail_absent_after_coverage` → `rail_malformed` → `rail_unbound` →
`rail_ambiguous` → `rail_entry_missing` → `store_receipt_missing` →
`rail_transaction_mismatch` → `store_not_settled` / `rail_failed` →
`rail_payee_mismatch` → `records_agree`.

For a `SETTLED` store row with a selected entry: receipt check, transaction match,
result code, split check, then `records_agree`. For a non-`SETTLED` row, rail
`SUCCESS` is `store_not_settled` and any non-`SUCCESS` result is pending
`rail_failed`.

## Vectors (18)

1. `store-settled-top-level-split-observed`
2. `store-settled-child-entry-split-observed`
3. `store-settled-duplicate-entries-ambiguous`
4. `store-settled-rail-absent-within-window`
5. `store-settled-rail-absent-after-coverage`
6. `store-signed-rail-absent-after-coverage`
7. `store-settled-payee-mismatch-floor-edge`
8. `store-settled-payee-wrong-account`
9. `store-settled-rail-failed-consensus-fee`
10. `store-signed-rail-failed-pending`
11. `store-settled-large-amount-exact-split`
12. `rail-unbound-other-intent`
13. `rail-malformed-fee-missing`
14. `multi-fault-malformed-beats-unbound-and-failed`
15. `multi-fault-ambiguous-beats-receipt-missing`
16. `rail-entry-missing-selector`
17. `store-signed-rail-success-observed`
18. `rail-success-without-store-row`

## Commands

```text
node packages/x402/two-authorities-v0.2.mjs
python3 implementations/python/x402_two_authorities_v02.py
node scripts/x402-two-authorities-v02-sync.mjs
```

Both legs print one canonical JSON line with sorted keys and must be byte-identical:
18/18 vectors, 10,829 bytes, report sha256
`445168a4ceebbaaa83fe13a8789414fc77c0a0c0c6722dec26cb8fb3aedf2b7f`. The sync guard
checks the v0.1 packet is still untouched, the v0.2 packet digest, the 18 vector ids
and the two runtimes.

## Claim boundary

A record comparison and its vectors only. No mirror-node, facilitator, signer or
settlement implementation; no finality, legal settlement, safety or
production-readiness claim; no change to `x402-settlement-outcome-v0.6`,
`x402-two-authorities-v0.1`, Argus 0040 or the pilot results. The rounding direction
(seller floor, platform remainder) is pinned for this packet, not claimed as a
universal split rule. `VERIFIED != SAFE` and `PASS != SAFE`.
