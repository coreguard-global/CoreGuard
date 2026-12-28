# G094 - Final Report

## Decision
`G094_PARTIAL_COMPATIBILITY_WITH_EXPLICIT_GAPS`

## Baseline
- origin/main: `2d8f2238499591d2ebf2bd69c3f47e7419fa1ef6`
- branch: `g094/aer1-v162-interoperability` (PR #305)

## What was actually implemented
- Pinned/verifed AER-1 v1.6.2 corpus (73 files, 144 vectors, 147 checks, digest match).
- Enumerated all 144 vectors (`G094_INTEROPERABILITY_RESULTS.json`).
- Fixed real v1.6.2 compatibility issue: draft-26 optional inner provenance (schema-0.4) handled with version-aware parser option; v1.5.7 behavior preserved.
- Updated corpus runner to support v1.6.2 kit mode and non-hardcoded schema-0.4 count.

## What was tested
- Corpus integrity v1.6.2: PASS (73/73 digests, evaluated-set digest match).
- `node scripts/aer1-corpus.mjs --dir test/fixtures/aer1-corpus-v1.6.2 --json` => exit 0, ok=true, integrity ok, evaluated families ok, notEvaluatedVectors=84.
- `node scripts/aer1-corpus.mjs --dir test/fixtures/aer1-corpus-v1.5.7 --json` => exit 0, ok=true (regression preserved).
- `node --test test/integrations/aer1-corpus-run.test.mjs` => 6 pass / 0 fail.

## What passed
- v1.6.2 corpus integrity and evaluated-family semantic checks (for families covered by existing runner).
- v1.5.7 regression.

## What remains NOT_CHECKED / unsupported
- 84 vectors remain NOT_CHECKED by aer1-corpus.mjs (family not replayed by this runner). Enumerated, not green.
- 20 CoreGuard-side fixtures NOT_BUILT.
- Full 147-check semantic coverage NOT_VERIFIED.
- Full regression certificate NOT_VERIFIED.

## Safety
- No unrelated PRs modified. No merge without approval. No conformance claim.

## Next steps
1. Add family adapters for remaining 84 NOT_CHECKED vectors (or explicitly classify unsupported with reasons per vector).
2. Build 20 CoreGuard fixtures + deterministic interop command.
3. Run full regression and attach certificate.
