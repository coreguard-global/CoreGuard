# G094 - Interoperability Runner Report (v1.6.2)

## Corpus integrity
- v1.6.2 corpus pinned and verified (digest match true, 73 files, 144 vectors, 147 checks). See `G094_AER1_V162_CORPUS_PIN.md`.

## Semantic execution (actual)
Command:
```bash
node scripts/aer1-corpus.mjs --dir test/fixtures/aer1-corpus-v1.6.2 --json
```
Result (this session):
- exit 0
- integrity.ok = true
- evaluated families ok: merkle, unicode, anchor, anchored, schema-0.4 (22 rows)
- notEvaluatedVectors = 84 (NOT_CHECKED, family not replayed by this runner) — enumerated, not green

Regression check v1.5.7:
```bash
node scripts/aer1-corpus.mjs --dir test/fixtures/aer1-corpus-v1.5.7 --json
```
- exit 0, ok=true, notEvaluatedVectors=84

## Code change enabling v1.6.2 semantic pass
- `packages/agent-commerce/aer1.mjs`: schema-0.4 provenance binding accepts draft-26/v1.6.2 optional inner provenance when `allowOptionalInnerProvenance` is enabled (committed inner provenance absent is allowed; committed+different still fails).
- `scripts/aer1-corpus.mjs`: passes `allowOptionalInnerProvenance` for kit v1.6.2+; schema-0.4 count guard made non-hardcoded (`>=21`).
- Existing aer1 corpus tests: PASS (6/0).

## Remaining gaps
- 84 NOT_CHECKED vectors (by aer1-corpus.mjs design) still require family-specific adapters/coverage expansion for full 144/147 claim.
- 20 CoreGuard-side fixtures: NOT_BUILT.
- Full regression certificate: NOT_VERIFIED.

## Machine-readable
- `G094_INTEROPERABILITY_RESULTS.json`
