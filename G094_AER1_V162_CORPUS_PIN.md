# G094 - AER-1 v1.6.2 Corpus Pin

## Source
- Corpus JSON: https://zambo.dev/aer1/corpus.json
- Base URL: https://zambo.dev/aer1/corpus/v1.6.2/
- Retrieved at (UTC): 2026-12-28T15:44:10.209Z
- Draft: draft-zambo-aer1-26
- Kit version: 1.6.2 (base 1.6.1)

## Pinned manifest
- vector_count: 144
- check_count: 147
- evaluated_set_digest: `sha256:90adb2fa49d6c5552c3884b18b34f66d1a00ec31414e551c5b7357276903b05d`
- digest_algorithm: SHA-256 of UTF-8 concatenation of path + NUL + lowercase SHA-256 of exact file bytes + LF, for evaluated vector files sorted by ASCII relative path. Excludes index, runners and license.
- files: 73

## Verification
- Per-file SHA-256 verified for all 73 files: PASS (bad=0)
- Recomputed evaluated-set digest: `sha256:90adb2fa49d6c5552c3884b18b34f66d1a00ec31414e551c5b7357276903b05d`
- Expected digest: `sha256:90adb2fa49d6c5552c3884b18b34f66d1a00ec31414e551c5b7357276903b05d`
- Match: **True**

## Local pinned copy
- `test/fixtures/aer1-corpus-v1.6.2/` (corpus-index.json + FETCH_META.json + all referenced files)
- Old `test/fixtures/aer1-corpus-v1.5.7/` preserved unchanged.

## Note
Corpus integrity verified. Semantic/conformance execution is separate (see coverage ledger / runner report).
