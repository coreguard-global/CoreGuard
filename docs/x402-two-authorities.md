# Two authorities: store row and rail observation

This page records the frozen record comparison added on 2026-12-20 after the x402 #4253
exchange about pending settlement. Store atomicity decides who may sign. The rail decides
what happened. Neither upgrades the other.

## Files

- Packet: `spec/x402-two-authorities-v0.1.json` — 17,709 bytes, digest
  `553b5e64a0832dfc75a0b187ed124eaa50e9fd16f777137fb494a20f5bc4619b`.
- Node leg: `packages/x402/two-authorities.mjs`.
- Python leg: `implementations/python/x402_two_authorities.py` (stdlib only).
- Sync guard: `scripts/x402-two-authorities-sync.mjs`.
- Test: `test/integrations/x402-two-authorities.test.mjs`.
- Pointer doc: `spec/x402-two-authorities-v0.1.md`.

## What is compared

The caller supplies two records: the reservation-gate row (`RESERVED`, `SIGNED` or
`SETTLED`, with a receipt when `SETTLED`) and an optional rail observation shaped like a
Hedera mirror-node answer (`transactionId`, `consumed`, `result`, `feeCharged`,
`consensusTimestamp`, plus the `owner`, `intentDigest` and `purchaseId` binding).

The derived view has one verdict and one pinned reason:

- `settlement_observed` only when the store is `SETTLED`, its receipt transaction ID equals
  the rail transaction ID, the observation is well formed and bound, and the rail result is
  `SUCCESS`.
- `settlement_pending` for a local `SETTLED` row with no rail observation, a malformed
  observation, or a local settled row without a transaction reference. A store-level
  winner whose transaction was never observed is not settled.
- `settlement_conflict` for an unbound observation, a transaction mismatch, a rail failure
  against a settled row, or a rail `SUCCESS` against a row that is not `SETTLED`.
- `no_purchase` when no store row exists, even if a rail observation does.

## Checks run

Both legs run the same frozen packet and print one canonical JSON line with sorted keys.
The sync guard checks the packet digest, the 11 vector IDs, and byte-identical output across
Node and Python. A mutated expectation makes both legs exit 1 with the same failing vector.

## Boundary

This is a record comparison over caller-supplied records. It does not call a mirror node,
facilitator, signer or settlement network, and `settlement_observed` is not a finality
oracle. It does not change `x402-settlement-outcome-v0.6`, Argus 0040, the fence-release
boundary packet or the pilot results. `VERIFIED != SAFE`, `PASS != SAFE`.
