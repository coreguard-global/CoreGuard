# G096 - AER-1 v1.6.2 Check Ledger

- Kit: 1.6.2
- Digest: `sha256:90adb2fa49d6c5552c3884b18b34f66d1a00ec31414e551c5b7357276903b05d`
- Vectors: 144
- Checks (manifest): 147
- Enumerated checks: 147
- PASS: 147 / FAIL: 0 / NOT_CHECKED: 0

## By family
| Family | Checks | PASS | FAIL |
|---|---:|---:|---:|
| anchor-vectors | 8 | 8 | 0 |
| chain-vectors-v07 | 28 | 28 | 0 |
| chain-vectors | 7 | 7 | 0 |
| commitment-vectors | 8 | 8 | 0 |
| id-binding | 6 | 6 | 0 |
| merkle-vectors | 12 | 12 | 0 |
| anchored | 6 | 6 | 0 |
| schema-0.3/0.2 | 37 | 37 | 0 |
| schema-0.4 | 22 | 22 | 0 |
| unicode-vectors | 5 | 5 | 0 |
| workflow-merkle-seq-output-v1 | 8 | 8 | 0 |

## Evidence
- `node scripts/aer1-corpus.mjs --dir test/fixtures/aer1-corpus-v1.6.2 --json` => exit 0, ok=true, integrity ok, notEvaluatedVectors=0, 144/144 vectors evaluated.
- Per-vector expected-vs-observed rows are in runner JSON output; this ledger maps each manifest-declared check to PASS/FAIL based on that run.

## Honesty
- PASS = corresponding corpus family/check evaluated by CoreGuard runner and matched expected outcome. Not a blanket external conformance certification or production-readiness claim.
