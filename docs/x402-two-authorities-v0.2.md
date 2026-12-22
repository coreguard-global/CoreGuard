# Two authorities v0.2: mirror-node list shape and split checks

This page records the additive v0.2 packet for the x402 #4253 two-authorities
comparison, written after Brandon (Voicescape) described the real Hedera
mirror-node transaction shape on 2026-12-20. The frozen v0.1 packet is not
changed.

## Files

- Packet: `spec/x402-two-authorities-v0.2.json` — 58,967 bytes, sha256
  `26d445e23c37e7ba6019015dc4c5330b3534ec5fce53249ff1649fe0825ce1fe`.
- Pointer doc: `spec/x402-two-authorities-v0.2.md`.
- Node leg: `packages/x402/two-authorities-v0.2.mjs`.
- Python leg: `implementations/python/x402_two_authorities_v02.py` (stdlib only).
- Sync guard: `scripts/x402-two-authorities-v02-sync.mjs`.
- Test: `test/integrations/x402-two-authorities-v02.test.mjs`.
- Frozen v0.1 (untouched): `spec/x402-two-authorities-v0.1.json` — 17,709 bytes,
  sha256 `553b5e64a0832dfc75a0b187ed124eaa50e9fd16f777137fb494a20f5bc4619b`.

## What is compared

The caller supplies a store row and a mirror-shaped rail observation:
`response.transactions` is a list, and `asserted` carries the binding
(`owner`, `intentDigest`, `purchaseId`) plus the entry selector
`grade = { nonce, scheduled }`. The selector must match exactly one entry. Zero
matches is `rail_entry_missing`; two or more matches (for example an original
and a duplicate submission entry at the same nonce) is `rail_ambiguous`. Both
stay `settlement_pending`; the packet never picks the first entry.

The graded entry's `result` is a status code string. Only `SUCCESS` is success;
any other code is a landed failure (`rail_failed`, conflict against `SETTLED`,
pending otherwise), with the fee printed as an exact decimal string.

Amounts are decimal integer strings in tinybars, so exact integer arithmetic
holds above 2^53. An optional caller-asserted `expectedSplit` is recomputed
from `transfers`: seller gets `floor(total * sellerBps / 10000)` and platform
gets the remaining tinybars. A mismatch with a `SUCCESS` result prints
`rail_payee_mismatch`, not `records_agree` and not `rail_failed`. If no
expectation is supplied, `railSplitCheck` prints `not_supplied`.

An empty `transactions` list is absence. `rail_absent` is pending while lookup
coverage is inside `valid_start + valid_duration`; once the lookup overlay
covers that bound, `rail_absent_after_coverage` is a conflict against `SETTLED`
and pending otherwise. The coverage bounds are printed beside the view.

Binding fields are asserted by the caller, not observed on the mirror record.
Every view prints `railBinding: "caller_asserted_not_observed"`, so
`records_agree` cannot be read as the rail attesting the intent.

## Checks run

Both legs run the same frozen 18-vector packet and print one canonical JSON
line with sorted keys: 18/18, 10,829 bytes, report sha256
`445168a4ceebbaaa83fe13a8789414fc77c0a0c0c6722dec26cb8fb3aedf2b7f`. The sync
guard also confirms v0.1 is still 17,709 bytes at its original digest. Tests
cover a mutated expectation, malformed shapes, exact large-amount splits and
differential edge inputs.

## Boundary

This is a record comparison over caller-supplied records. It calls no mirror
node, facilitator, signer or settlement network, and `settlement_observed` is
not a finality oracle. The split rounding (seller floor, platform remainder) is
pinned for this packet, not claimed as a universal rule. It does not change
`x402-settlement-outcome-v0.6`, `x402-two-authorities-v0.1`, Argus 0040, the
fence-release boundary packet or the pilot results. `VERIFIED != SAFE`,
`PASS != SAFE`.
