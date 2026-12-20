# x402 settlement outcome — packet v0.6 (frozen)

**Status:** `DRAFT_FROZEN_FOR_REVIEW` · **Date:** 2026-12-19
**Packet id:** `x402-settlement-outcome-v0.6` · **Supersedes:** `x402-settlement-outcome-v0.5`
**Frozen bytes:** [`x402-settlement-outcome-v0.6.json`](x402-settlement-outcome-v0.6.json) — 28,699 bytes
**Digest:** `4949685664439df79c5311104010bb34353e86fd711dba6124465aab71581b0e`

This file is a pointer, not a second copy: the packet is the JSON beside it, and the digest
is over those bytes. The v0.1–v0.5 packets and their digests are untouched; v0.6 is a new
packet id because the frozen earlier bytes do not change in place.

## The question v0.6 answers

v0.5 made `observed_by_client` earned by positions, but presence was still doing too much
work: two positions with the same rail label were accepted on presence alone, and an
unlabelled side was assumed to match a labelled one. Presence is necessary; comparability
is the actual test. v0.6 pins the two edges where v0.5 was too generous, both fail-closed
in the same direction:

1. **Positions present but incomparable.** Both positions are present, but one is malformed
   (not a canonical non-negative decimal integer with an optional lowercase unit token:
   `0x1e240`, `-1`, `0123`, `123.0`, `1,234`, `123456blocks`, …) or the two carry a
   different unit/scale (`123456 seconds` vs `123456000 milliseconds`, or one suffixed and
   one bare). This downgrades to `claimed_by_indexer` and prints the reason — it does not
   earn the bound hint on presence alone.
2. **Rail labels absent on one side only.** If `consensusRail` is supplied and `indexedRail`
   is not (or the reverse), "same rail" is unchecked, not established. This downgrades as
   `rail_missing` rather than assuming the unlabelled side matches. Both rail labels absent
   is the v0.3-shaped case and stays claimed as well (`rail_missing`); only both labels
   present and equal earns `observed_by_client`.

The outcome row does not move: every `indexer_lag` case stays `settlement_pending`.
Provenance only moves the recheck hint.

## Exact earning rule and printed reasons

`observed_by_client` is earned only when all of these hold:

- `consensusPosition` and `indexedPosition` are both present;
- each is a canonical non-negative decimal integer string (`0` or `[1-9][0-9]*`),
  optionally followed by one space and a lowercase unit/scale token (`[a-z][a-z0-9-]*`);
- both carry the same unit/scale token (including both carrying none);
- `consensusRail` and `indexedRail` are both present and equal.

Otherwise the bound is **downgraded**, never rejected and never an error, carried with
`lagBoundProvenance: "claimed_by_indexer"` and one printed reason in
`lagBoundProvenanceDowngrade`, by this precedence:

| reason | when |
|---|---|
| `positions_missing` | one or both positions are absent (or not a non-empty string) |
| `position_malformed` | a present position is not a canonical non-negative decimal integer with an optional lowercase unit token |
| `position_unit_mismatch` | both positions are well-formed but their unit/scale tokens differ (including one-sided) |
| `rail_missing` | one or both rail labels are absent |
| `rail_mismatch` | both rail labels are present and different |

Missing or unrecognized provenance still defaults to `claimed_by_indexer` with no downgrade
field. Only an earned observed bound earns `recheck_after_lag_bound`; every claimed or
downgraded bound falls back to the next consensus observation unless an observed
`lagSeconds` is present.

## What changed from v0.5

- `lagMetadata.provenanceRule` records the comparability rule, the five printed reasons and
  their precedence; `lagMetadata.never` gains three rules (presence is not comparability, a
  malformed position or different unit/scale is not comparable, an unlabelled side does not
  match a labelled one).
- Field meanings for `consensusPosition`, `indexedPosition`, `consensusRail`, `indexedRail`,
  `lagBoundProvenance` and `lagBoundProvenanceDowngrade` are tightened to match.
- One terminal-resolution row is updated to name comparability and every fail-closed reason.
- The `indexer-lag-bound-provenance` vector now has **ten** cases: the v0.5 six (with the
  observed case carrying both equal rail labels), plus `position_malformed`,
  `position_unit_mismatch`, `rail_missing` one-sided, and `rail_missing` both-absent. The
  `indexer-lag-distance-metadata` observed case also carries both equal rail labels.

`node scripts/x402-outcome-v0.6-sync.mjs` is 12/12 with report sha256
`45ff9e1630c9c730d8fad2ba43fb5cd5a36612d79016c0012132804dad0ea84a`. The negative controls in
`test/canonicalization/x402-outcome-v0.6-sync.test.mjs` (14 tests) prove that accepting a
malformed position, a unit/scale mismatch, a one-sided rail label or both-absent rail
labels as observed, dropping any new edge case, turning the downgrade into a rejection,
removing the printed downgrade field, accepting an observed label with no positions,
treating a claimed bound as observed, or treating unknown distance as zero each turn the
check red.

## Claim boundary

Outcome names, evidence kinds, lag metadata, earned bound provenance, the comparability
rules and the vectors that test them only. No implementation in this packet, no
conformance claim, no interop result, no statement about safety, correctness under
adversarial load, or production readiness. Passing a vector is agreement with this packet,
not a safety claim: `VERIFIED != SAFE` and `PASS != SAFE`.

## Reproducing the digest

Parse the JSON, re-serialize it as `JSON.stringify(parsed, null, 2)` with a single trailing
newline, and SHA-256 the UTF-8 bytes. The published value was re-derived from this file before
it was committed: 28,699 bytes and
`4949685664439df79c5311104010bb34353e86fd711dba6124465aab71581b0e` on node v24.22.1.

## One source for the rules

The executable form of the same rules is
[`x402-settlement-outcome-v0.6.mjs`](x402-settlement-outcome-v0.6.mjs). The packet's
vocabulary, evidence kinds, lag metadata, earned bound provenance, reconcile rules, retention
floor, terminal-resolution rows and vectors are compared against that module by
`node scripts/x402-outcome-v0.6-sync.mjs`, which exits 1 on any disagreement. The outcome
names are also checked against the reconciliation contract
(`packages/x402/reconciliation.mjs`) and the frozen interop packet
(`x402-interop-observability-v0.1.json`), so the three vocabularies cannot drift apart
silently.

What that establishes: the packet and the module cannot disagree without a red run. What it
does not establish: that any implementation conforms to either. `VERIFIED != SAFE`,
`PASS != SAFE`.
