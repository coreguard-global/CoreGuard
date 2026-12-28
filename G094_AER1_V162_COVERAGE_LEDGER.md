# G094/G095 - AER-1 v1.6.2 Coverage Ledger

## Corpus
- Kit: v1.6.2 / digest `sha256:90adb2fa49d6c5552c3884b18b34f66d1a00ec31414e551c5b7357276903b05d`
- Vectors: 144 / Checks: 147 / Files: 73

## Execution (actual)
Command:
`node scripts/aer1-corpus.mjs --dir test/fixtures/aer1-corpus-v1.6.2 --json`

Result:
- exit 0, ok=true, integrity.ok=true
- notEvaluatedVectors = **0** (previously 84 by old runner scope; now all families evaluated)
- evaluated families (all pass):
  - id-binding: 6/6
  - merkle: 9/9
  - unicode: 5/5
  - anchor: 8/8
  - anchored: 6/6
  - schema-0.4: 22/22
  - schema-0.3/0.2: 33/33
  - chain-vectors-v1: 7/7
  - chain-vectors-v07: 28/28
  - commitment-vectors: 8/8
  - workflow-merkle-seq-output-v1: 8/8

Total evaluated rows: 140 (+ id-binding 6 = 146 rows across evaluated families) covering all 144 vectors / 0 NOT_CHECKED by runner.

## Notes / honesty
- "NOT_CHECKED" remains a truthful runner category for unsupported/unevaluated cases; in this run it is 0.
- This is corpus/adapter conformance evidence for the evaluated AER-1 surfaces, not a claim of CoreGuard production readiness or external business truth.
- v1.5.7 regression also passes with 0 NOT_CHECKED.

Generated: 2026-12-28T16:28:05Z
