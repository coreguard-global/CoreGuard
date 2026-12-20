# x402 settlement-outcome v0.6 — second runtime and the comparability ladder

This document records the stdlib-only Python port of the
`x402-settlement-outcome-v0.6` rules and the cross-runtime matrix that runs
the frozen packet plus an additive precedence ladder through both runtimes.
It answers the point raised in the
[x402 #4253 reply](https://github.com/x402-foundation/x402/issues/4253#issuecomment-7872639251):
two verifiers given the same bad packet should print the same reason, not
whichever check happened to run first.

What this is: a second implementation of the same rules and a parity guard
over the same bytes. It does not edit the frozen packet or add a new packet
id. `spec/x402-settlement-outcome-v0.6.json` stays at 28,699 bytes and digest
`4949685664439df79c5311104010bb34353e86fd711dba6124465aab71581b0e`.

What this is not: a settlement implementation, a gateway, a conformance
claim, an independent audit (the same author wrote both legs), or a safety
claim. `VERIFIED != SAFE` and `PASS != SAFE`. Agreement with the packet is
the only thing a green run establishes.

## Files

- `scripts/x402-outcome-v0.6-matrix.mjs` — Node leg. Reads the frozen packet
  and the precedence fixture, runs every case through
  `spec/x402-settlement-outcome-v0.6.mjs`, and prints a deterministic report.
- `implementations/python/x402_settlement_outcome_v06.py` — stdlib-only
  Python port of the v0.6 rules (`normalize_lag_metadata`,
  `next_check_hint_for_lag`, `resolve_pending`, `classify_lookup`,
  `retention_floor_seconds`) and the same matrix runner.
- `test/fixtures/x402/outcome-v0.6-precedence.json` — additive evidence
  ladder: 20 multi-fault `indexer_lag` cases, each with more than one
  candidate fault and the full expected normalized result.
- `test/integrations/x402-outcome-v0.6-parity.test.mjs` — runs both legs,
  compares their stdout bytes for JSON and text output, checks the counts and
  invariants, and runs a negative control on a mutated packet.

## What the matrix checks

- **22 vector cases** from the five vectors in the frozen packet
  (`settlement-pending-timeout-lookup-failure` 2,
  `authoritative-negative-mirror-lag` 3, `pending-across-seller-restart` 3,
  `indexer-lag-distance-metadata` 4, `indexer-lag-bound-provenance` 10). Each
  observed result must carry every key the packet's `expected` names with the
  same value.
- **20 precedence cases** from the additive ladder. Each case carries more
  than one candidate fault so the first applicable rule in the fixed order
  `positions_missing -> position_malformed -> position_unit_mismatch ->
  rail_missing -> rail_mismatch` must decide the printed downgrade:

  | case | multiple faults present | printed reason |
  |---|---|---|
  | `missing-beats-malformed-unit-and-rail-mismatch` | consensus position absent, indexed position malformed, rails differ | `positions_missing` |
  | `malformed-beats-unit-and-rail-mismatch` | one position malformed, units differ, rails differ | `position_malformed` |
  | `trailing-newline-position-is-malformed` | trailing newline in a position token | `position_malformed` |
  | `unit-mismatch-beats-one-sided-rail-missing` | units differ, indexed rail absent | `position_unit_mismatch` |
  | `one-sided-unit-is-unit-mismatch` | one bare position, one suffixed position | `position_unit_mismatch` |
  | `rail-missing-beats-other-side-rail-label` | consensus rail absent, indexed rail present | `rail_missing` |
  | `both-rails-present-different-is-rail-mismatch` | both rails present and different | `rail_mismatch` |
  | `leading-zero-position-is-malformed` | `0123` is not canonical | `position_malformed` |
  | `decimal-position-is-malformed` | `123.0` is not canonical | `position_malformed` |
  | `uppercase-unit-is-malformed` | unit token is not lowercase | `position_malformed` |
  | `empty-string-position-is-missing` | empty consensus position, malformed indexed position | `positions_missing` |
  | `both-rails-absent-is-rail-missing` | asserted observed, positions comparable, no rail labels | `rail_missing` |
  | `comparable-positions-equal-rails-earns-observed` | none (positive control) | earned `observed_by_client` |
  | `claimed-with-comparable-positions-stays-claimed` | comparable positions but provenance is claimed | no downgrade, stays claimed |
  | `claimed-with-lagseconds-gets-observed-lag-hint` | claimed bound plus observed `lagSeconds` | `recheck_after_observed_lag` |
  | `unknown-distance-with-no-measurement-stays-unknown` | `lagKnown: true` without any measurement | `lag: { known: false }` |
  | `unknown-distance-rejects-negative-and-string-measurements` | negative number and string measurement | `lag: { known: false }` |
  | `observed-bound-with-lagseconds-keeps-bound-hint` | earned bound plus `lagSeconds` | `recheck_after_lag_bound` |
  | `both-absent-never-asserted-claimed-no-downgrade` | never asserted observed, no rails or positions | claimed, no downgrade field |
  | `unrecognized-provenance-is-claimed-default` | unrecognized provenance token | claimed, no downgrade field |

- **7 invariants** over every `indexer_lag` case (vector and precedence):
  every such case stays `settlement_pending`; a downgraded bound never earns
  `recheck_after_lag_bound`; a downgrade is never a rejection or an error
  (the result still has only `outcome`, `lag`, `nextCheckHint`); a claimed
  bound never earns the observed bound hint; unknown distance is never zero
  and carries no measurement fields; `observed_by_client` is earned only when
  a second implementation of the canonical position/equal-rail test agrees;
  and a case that never asserted observed carries no downgrade field.

Node and Python must print byte-identical stdout for both `--json`
(sorted-key compact JSON) and text output. The negative control mutates one
expected reason in the frozen packet (`position_malformed` ->
`rail_mismatch` on case `indexer-lag-bound-provenance#6`) and requires both
runtimes to exit 1 with the same bytes, `packetDigestOk: false`,
`vectorSummary.mismatches: ["indexer-lag-bound-provenance#6"]` and no
precedence failure.

## One edge found while porting: trailing newline

JavaScript's `$` matches just before a trailing newline, so the v0.6 module's
original `/^(0|[1-9][0-9]*)( [a-z][a-z0-9-]*)?$/` treated `"123456\n"` as a
well-formed position while a strict Python `fullmatch` rejected it. That is
the exact class of drift the matrix exists to catch. The module now anchors
the end with `(?![\s\S])` instead of `$`, so `"123456\n"` is
`position_malformed` in both runtimes. The frozen packet bytes did not
change; the sync guard stays 12/12 and the existing v0.6 tests stay green.

## Implicit unit tokens

The ladder does not guess an implicit unit into the comparability rule. If a
January row brings a pair from a rail where the unit token is implicit (not
written), it is added as its own case with that pair, as agreed in the thread.

## Commands

```text
node scripts/x402-outcome-v0.6-matrix.mjs
python3 implementations/python/x402_settlement_outcome_v06.py
node scripts/x402-outcome-v0.6-matrix.mjs --json
python3 implementations/python/x402_settlement_outcome_v06.py --json
node --test test/integrations/x402-outcome-v0.6-parity.test.mjs
```

At the pinned packet both legs print the same line:

```text
X402-OUTCOME-V0.6-MATRIX 22/22 vector cases · 20/20 precedence cases · 7/7 invariants · packet sha256 4949685664439df79c5311104010bb34353e86fd711dba6124465aab71581b0e
```

`--packet <path>` points both legs at another packet file; that is how the
negative control proves each runtime reports the same failing case instead
of trusting the committed file because it printed OK.
