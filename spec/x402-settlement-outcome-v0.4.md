# x402 settlement outcome — packet v0.4 (frozen)

**Status:** `DRAFT_FROZEN_FOR_REVIEW` · **Date:** 2026-12-17
**Packet id:** `x402-settlement-outcome-v0.4` · **Supersedes:** `x402-settlement-outcome-v0.3`
**Frozen bytes:** [`x402-settlement-outcome-v0.4.json`](x402-settlement-outcome-v0.4.json) — 18,935 bytes
**Digest:** `63b485a101cb07ec3abdaf15357ab3442a3041b0dfc130aba55a7654ce7cc27a`

This file is a pointer, not a second copy: the packet is the JSON beside it, and the digest
is over those bytes. The v0.1, v0.2 and v0.3 packets and their digests are untouched; v0.4 is
a new packet id because the frozen earlier bytes do not change in place.

## The question v0.4 answers

v0.3 allowed a lag bound (`lagBoundSeconds`) but did not say who asserted it. A bound
asserted by the lagging indexer is a claim by the source that is behind; a bound observed by
the client comparing consensus and indexed positions is a measurement. Scheduling the next
check on an unverified bound from the very index that is behind trusts the thing the client
is waiting on.

v0.4 adds `lagBoundProvenance` with two values:

- `claimed_by_indexer` — the lagging index or mirror asserted the bound. It is carried as
  evidence with that label, and it never earns `recheck_after_lag_bound`.
- `observed_by_client` — the client derived the bound by comparing `consensusPosition` and
  `indexedPosition`. Only this provenance earns `recheck_after_lag_bound`.

Absent or unrecognized provenance defaults to `claimed_by_indexer`, never to
`observed_by_client`. A claimed bound alone gets
`nextCheckHint: "recheck_after_next_consensus_observation"`; if an observed `lagSeconds` is
also present, that measurement earns `recheck_after_observed_lag`. The outcome is always
`settlement_pending`; provenance never changes it and never turns lag into `refused` or
`no_record`. Unknown distance is still never treated as zero.

## What changed from v0.3

v0.4 keeps the three client-facing outcomes, the aliases, the forbidden pending name, the
four reconcile rules, the retention floor, the authoritative-negative gate and the
seller-restart replay. It adds:

- `lagBoundProvenance` as a sixth optional lag field with two named values.
- A provenance rule in `lagMetadata.never`: a bound claimed by the lagging indexer is never
  observed or verified, and never earns `recheck_after_lag_bound`.
- A terminal-resolution row for a lag bound with provenance.
- One new vector, `indexer-lag-bound-provenance`, with five cases: claimed bound, observed
  bound, missing provenance (defaults to claimed), unrecognized provenance (defaults to
  claimed), and claimed bound plus observed `lagSeconds` (uses the observed-lag hint).
- The v0.3 `indexer-lag-distance-metadata` vector's known-distance case now names
  `lagBoundProvenance: "observed_by_client"` so the observed-bound hint is explicit.

`node scripts/x402-outcome-v0.4-sync.mjs` is 11/11 with report sha256
`2f767bc720dd74558448a90d9cdc9c863532e18bc0b061afd1c92fc0b43ffe5f`. The negative controls in
`test/canonicalization/x402-outcome-v0.4-sync.test.mjs` prove that a lag-metadata edit, a
removed provenance contract, a lag case that flips to `refused` or `no_record`, a
known-distance case that invents zero lag, and a claimed bound treated as observed each turn
the check red.

## Claim boundary

Outcome names, evidence kinds, lag metadata, bound provenance and the vectors that test them
only. No implementation in this packet, no conformance claim, no interop result, no statement
about safety, correctness under adversarial load, or production readiness. Passing a vector
is agreement with this packet, not a safety claim: `VERIFIED != SAFE` and `PASS != SAFE`.

## Reproducing the digest

Parse the JSON, re-serialize it as `JSON.stringify(parsed, null, 2)` with a single trailing
newline, and SHA-256 the UTF-8 bytes. The published value was re-derived from this file before
it was committed: 18,935 bytes and
`63b485a101cb07ec3abdaf15357ab3442a3041b0dfc130aba55a7654ce7cc27a` on node v24.22.1.

## One source for the rules

The executable form of the same rules is
[`x402-settlement-outcome-v0.4.mjs`](x402-settlement-outcome-v0.4.mjs). The packet's
vocabulary, evidence kinds, lag metadata, bound provenance, reconcile rules, retention floor,
terminal-resolution rows and vectors are compared against that module by
`node scripts/x402-outcome-v0.4-sync.mjs`, which exits 1 on any disagreement. The outcome
names are also checked against the reconciliation contract (`packages/x402/reconciliation.mjs`)
and the frozen interop packet (`x402-interop-observability-v0.1.json`), so the three
vocabularies cannot drift apart silently.

What that establishes: the packet and the module cannot disagree without a red run. What it
does not establish: that any implementation conforms to either. `VERIFIED != SAFE`,
`PASS != SAFE`.
