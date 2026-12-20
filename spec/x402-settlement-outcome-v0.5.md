# x402 settlement outcome — packet v0.5 (frozen)

**Status:** `DRAFT_FROZEN_FOR_REVIEW` · **Date:** 2026-12-18
**Packet id:** `x402-settlement-outcome-v0.5` · **Supersedes:** `x402-settlement-outcome-v0.4`
**Frozen bytes:** [`x402-settlement-outcome-v0.5.json`](x402-settlement-outcome-v0.5.json) — 22,877 bytes
**Digest:** `5bb7f054a55a62d324c0538d81774acf27c71bc474e5b597ed4319182eeef90c`

This file is a pointer, not a second copy: the packet is the JSON beside it, and the digest is
over those bytes. The v0.1–v0.4 packets and their digests are untouched; v0.5 is a new packet
id because the frozen earlier bytes do not change in place.

## The question v0.5 answers

v0.4 added `lagBoundProvenance` and said only `observed_by_client` earns
`recheck_after_lag_bound`. It accepted the label on trust: a sender could write
`observed_by_client` with no positions behind it and earn the bound hint anyway. That is the
same trust-the-claim hole v0.4 closed for `claimed_by_indexer`, one grade up.

v0.5 keeps the v0.4 default — missing or unrecognized provenance resolves to
`claimed_by_indexer`, so v0.3-shaped senders stay valid and no claim is silently upgraded to
a measurement — and makes the observed label **earned by positions**:

- `observed_by_client` is honored only when `consensusPosition` and `indexedPosition` are
  both present (non-empty strings) and comparable on the same rail.
- Optional rail labels (`consensusRail`, `indexedRail`) make "same rail" checkable: when both
  labels are supplied they must be equal. Positions on different rails are not comparable.
- A bound labelled observed without both positions, or with positions on different rails, is
  **downgraded**, not rejected and not an error: it is carried with
  `claimed_by_indexer`, and the downgrade is printed as `lagBoundProvenanceDowngrade`
  (`positions_missing` or `rail_mismatch`).
- Only an earned observed bound earns `recheck_after_lag_bound`. A claimed or downgraded
  bound falls back to `recheck_after_next_consensus_observation` unless an observed
  `lagSeconds` is present. The outcome is always `settlement_pending`; metadata never
  changes it and unknown distance is still never treated as zero.

## What changed from v0.4

- `lagMetadata.provenanceRule` records the earned rule, the downgrade-not-reject rule, the
  printed reason values and the unchanged default.
- Two optional input fields (`consensusRail`, `indexedRail`) and one resolver-set output
  field (`lagBoundProvenanceDowngrade`) join the lag metadata contract.
- Two rules in `lagMetadata.never`: an observed label without both positions is never
  accepted as observed, and an unearned observed label is never rejected or errored — it is
  downgraded and the downgrade is named.
- One new terminal-resolution row for a bound whose observed label is not earned.
- The `indexer-lag-bound-provenance` vector now has **six** cases: the v0.4 five, with the
  observed case carrying `consensusPosition` and `indexedPosition`, plus the sixth —
  observed-labelled with no positions resolves to `claimed_by_indexer` with
  `lagBoundProvenanceDowngrade: "positions_missing"` and the next-consensus hint.

`node scripts/x402-outcome-v0.5-sync.mjs` is 12/12 with report sha256
`ac2f4c7935ef036e145e3e17c4d6a7f72de45bbb9971c5c701ca30f3d1572ae6`. The negative controls in
`test/canonicalization/x402-outcome-v0.5-sync.test.mjs` prove that turning the downgrade into
a rejection, removing the printed downgrade field, accepting an observed label with no
positions, dropping the sixth case, treating a claimed bound as observed, and treating
unknown distance as zero each turn the check red.

## Claim boundary

Outcome names, evidence kinds, lag metadata, earned bound provenance and the vectors that
test them only. No implementation in this packet, no conformance claim, no interop result, no
statement about safety, correctness under adversarial load, or production readiness. Passing
a vector is agreement with this packet, not a safety claim: `VERIFIED != SAFE` and
`PASS != SAFE`.

## Reproducing the digest

Parse the JSON, re-serialize it as `JSON.stringify(parsed, null, 2)` with a single trailing
newline, and SHA-256 the UTF-8 bytes. The published value was re-derived from this file before
it was committed: 22,877 bytes and
`5bb7f054a55a62d324c0538d81774acf27c71bc474e5b597ed4319182eeef90c` on node v24.22.1.

## One source for the rules

The executable form of the same rules is
[`x402-settlement-outcome-v0.5.mjs`](x402-settlement-outcome-v0.5.mjs). The packet's
vocabulary, evidence kinds, lag metadata, earned bound provenance, reconcile rules, retention
floor, terminal-resolution rows and vectors are compared against that module by
`node scripts/x402-outcome-v0.5-sync.mjs`, which exits 1 on any disagreement. The outcome
names are also checked against the reconciliation contract
(`packages/x402/reconciliation.mjs`) and the frozen interop packet
(`x402-interop-observability-v0.1.json`), so the three vocabularies cannot drift apart
silently.

What that establishes: the packet and the module cannot disagree without a red run. What it
does not establish: that any implementation conforms to either. `VERIFIED != SAFE`,
`PASS != SAFE`.
