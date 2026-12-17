# x402 settlement outcome — packet v0.3 (frozen)

**Status:** `DRAFT_FROZEN_FOR_REVIEW` · **Date:** 2026-12-17
**Packet id:** `x402-settlement-outcome-v0.3` · **Supersedes:** `x402-settlement-outcome-v0.2`
**Frozen bytes:** [`x402-settlement-outcome-v0.3.json`](x402-settlement-outcome-v0.3.json) — 14,475 bytes
**Digest:** `40517c45504c33b468b552d649b31d3037d517ad99bda2cdfc731c8a60568c36`

This file is a pointer, not a second copy: the packet is the JSON beside it, and the digest
is over those bytes. The v0.1 and v0.2 packets and their digests are untouched; v0.3 is a new
packet id because the frozen earlier bytes do not change in place.

## The question v0.3 answers

v0.2 named `indexer_lag` as its own evidence kind but left it boolean: it said the lookup
answered from behind consensus, not how far behind. v0.3 keeps that default and adds optional
distance metadata, so a client can branch on "two seconds behind" versus "unknown distance
behind" without turning lag into a terminal answer.

- **Boolean by default.** `indexer_lag` with no metadata stays `settlement_pending`, carries
  `lag: { known: false }`, and gets `nextCheckHint: "recheck_after_next_consensus_observation"`.
  Unknown distance is never treated as zero.
- **Optional fields.** `lagKnown`, `consensusPosition`, `indexedPosition`, `lagSeconds`,
  `lagBoundSeconds`. `lagKnown: true` counts only when at least one measurement is present;
  a bare `lagKnown: true` still yields `{ known: false }`. Positions are rail-native strings
  and are comparable only within the same rail.
- **The hint, not the outcome.** Known `lagBoundSeconds` gives
  `recheck_after_lag_bound`; known `lagSeconds` gives `recheck_after_observed_lag`; unknown
  distance gives `recheck_after_next_consensus_observation`. The outcome is always
  `settlement_pending`; lag metadata never flips it to `refused` or `no_record`, and the hint
  is not a promise that the next lookup is current.

## What changed from v0.2

v0.3 keeps the three client-facing outcomes, the aliases, the forbidden pending name, the
four reconcile rules, the retention floor, the authoritative-negative gate and the
seller-restart replay. It adds:

- `lagMetadata` as a named contract with five optional fields, three `nextCheckHint` values
  and three `never` rules.
- `lag` in the pending outcome's `carries` list.
- One terminal-resolution row for lag with known or unknown distance.
- One new vector, `indexer-lag-distance-metadata`, with four cases: unknown, known with
  positions and both measurements, known with `lagSeconds` only, and `lagKnown: true` with
  no measurement (fail-closed to unknown).
- The v0.2 `authoritative-negative-mirror-lag` vector's bare `indexer_lag` case now pins the
  unknown-distance shape and hint.

`node scripts/x402-outcome-v0.3-sync.mjs` is 10/10. The negative controls in
`test/canonicalization/x402-outcome-v0.3-sync.test.mjs` prove that a lag-metadata edit, a
lag case that flips to `refused` or `no_record`, a known-distance case that invents zero lag,
and a `lagKnown: true` case with no measurement each turn the check red.

## Claim boundary

Outcome names, evidence kinds, lag metadata and the vectors that test them only. No
implementation in this packet, no conformance claim, no interop result, no statement about
safety, correctness under adversarial load, or production readiness. Passing a vector is
agreement with this packet, not a safety claim: `VERIFIED != SAFE` and `PASS != SAFE`.

## Reproducing the digest

Parse the JSON, re-serialize it as `JSON.stringify(parsed, null, 2)` with a single trailing
newline, and SHA-256 the UTF-8 bytes. The published value was re-derived from this file before
it was committed: 14,475 bytes and
`40517c45504c33b468b552d649b31d3037d517ad99bda2cdfc731c8a60568c36` on node v24.22.1.

## One source for the rules

The executable form of the same rules is
[`x402-settlement-outcome-v0.3.mjs`](x402-settlement-outcome-v0.3.mjs). The packet's
vocabulary, evidence kinds, lag metadata, reconcile rules, retention floor,
terminal-resolution rows and vectors are compared against that module by
`node scripts/x402-outcome-v0.3-sync.mjs`, which exits 1 on any disagreement. The outcome
names are also checked against the reconciliation contract (`packages/x402/reconciliation.mjs`)
and the frozen interop packet (`x402-interop-observability-v0.1.json`), so the three
vocabularies cannot drift apart silently.

What that establishes: the packet and the module cannot disagree without a red run. What it
does not establish: that any implementation conforms to either. `VERIFIED != SAFE`,
`PASS != SAFE`.
