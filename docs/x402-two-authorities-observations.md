# Two-authorities observations v0.1: disagreeing observations and shared transaction ids

This page records the pre-registered `x402-two-authorities-observations-v0.1`
packet for the x402 #4253 two-authorities thread. It turns the earlier proposal
into a sealed, additive packet: two bound rail observations that disagree, and
one rail transaction claimed by two purchase ids. It does not change
`x402-two-authorities-v0.1` or `x402-two-authorities-v0.2`.

## Files

- Packet: `spec/x402-two-authorities-observations-v0.1.json` — 53,737 bytes,
  sha256 `45d8e7a3c963e7c3c76dac9c236352c9670b412af38e9dbda6b5cb7b17066a73`.
- Pointer doc: `spec/x402-two-authorities-observations-v0.1.md`.
- Node leg: `packages/x402/two-authorities-observations.mjs`.
- Python leg: `implementations/python/x402_two_authorities_observations.py` (stdlib only).
- Sync guard: `scripts/x402-two-authorities-observations-sync.mjs`.
- Test: `test/integrations/x402-two-authorities-observations.test.mjs`.

## What is compared

Each row supplies a store row and a list of caller-supplied rail observations.
All well-formed bound observations for a row must agree on every modeled field.
`SUCCESS` versus `FAILED`, or two `SUCCESS` observations with different
`feeCharged`, give `settlement_conflict` with reason
`rail_observations_disagree`. Identical observations agree and can reach
`settlement_observed`. There is no averaging and no first-one-wins, and
swapping observation order gives the same view.

Across the batch, two or more `SETTLED` store rows under the same `owner` and
`intentDigest` that share a receipt `transactionId` with different `purchaseId`
values each get `settlement_conflict` with reason
`rail_transaction_claimed_by_multiple_purchases`. Rows are not merged or
rewritten. Swapping row order gives the same per-row views. One row alone keeps
the existing single-row result.

The pinned precedence keeps existing faults ahead of the new reasons:
malformed, unbound, receipt missing and transaction mismatch beat observation
disagreement, and disagreement beats the multiple-purchase conflict.

Every view prints `railObservationCount`, `railDistinctObservations`, common
`railTransactionId` / `railResult` / `railFeeCharged`, sorted
`railTransactionIds`, `railResults`, `railFeesCharged`,
`railTransactionClaimants` and `railBinding: "caller_asserted_not_observed"`.
A stranger can re-derive the mismatch from the row without trusting a first
entry.

## Checks run

Both legs run the same frozen 17-vector packet and print one canonical JSON
line with sorted keys: 17/17, 11,715 bytes, report sha256
`5aae1e7cff00fa87482ede4c3468532c458599e48aa7d56265d397721520d748`. The Node
and Python outputs are byte-identical. The sync guard also confirms the frozen
v0.1 packet (17,709 bytes, `553b5e64…`) and v0.2 packet (58,967 bytes,
`26d445e2…`) are unchanged.

## Boundary

A record comparison over caller-supplied records only. Binding fields are
asserted, not observed. No mirror node, facilitator, signer or settlement call;
`settlement_observed` is not a finality oracle. This packet does not change
`x402-two-authorities-v0.1`, `x402-two-authorities-v0.2`,
`x402-settlement-outcome-v0.6`, Argus 0040 or the pilot results.
`VERIFIED != SAFE`, `PASS != SAFE`.
