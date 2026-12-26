# AER-1 Phase 1 Final Evidence (G-001 Closure)

## Baseline
- Worktree: C:\Users\dell\AppData\Local\Temp\opencode\coreguard-aer1-work
- Branch: aer1/v162-interop-hardening
- HEAD (base): ebf4b8767dd675ffbb5d5254a547206d9e82750b
- Working tree (before commit): modified M packages/agent-commerce/aer1.mjs, M scripts/aer1-corpus.mjs, M test/integrations/aer1-corpus-run.test.mjs, M test/integrations/aer1-record-checks.test.mjs, M scripts/aer1-interop.mjs? (see git status), M test/integrations/aer1-interop.test.mjs, M test/integrations/aer1-observation-join.test.mjs, regenerated docs (AER1-OBSERVATION-JOIN.md, AER1-OBSERVATION-LEDGER.md, AER1-INTEROP-TABLE.md, aer1-observation-rows.json), added test/fixtures/aer1-corpus-v1.6.2/, added phase docs.

## Initial failing baseline (this closure pass)
- Command: node --test --test-concurrency=1 (9 AER-1 test files)
- Exit: 1
- Failures: 5 (all same version-semantic delta)
  1. aer1-interop.test.mjs: false accepts must stay at zero (actual 1, expected 0)
  2. aer1-observation-join.test.mjs: totals moved verified+1/failed-1 due to payload-omits-issuer-claims.json
  3. aer1-observation-join.test.mjs: divergence list contains payload-omits-issuer-claims.json
  4. aer1-observation-join.test.mjs: docs/AER1-OBSERVATION-JOIN.md stale
  5. aer1-observations.test.mjs: docs/AER1-OBSERVATION-LEDGER.md stale
- Root cause: CG-AER1/1 updated to v1.6.2 optional-inner-provenance semantics; v1.5.7-pinned interop/observation expectations still treated payload-omits-issuer-claims.json as invalid.

## Fixes applied
- Parser: v1.6.2 draft-26 optional inner-member behavior (accept absent inner issuer_claims.provenance_class; reject present-but-mismatched).
- Corpus runner: bounded schema-0.4 count check (discovered manifest count) + missing-file problem reporting.
- Added v1.6.2 corpus fixture (73 manifest files, hashes verified).
- Updated tests/docs to make v1.5.7->v1.6.2 delta explicit and named (no silent weakening).

## Verification

### Corpus executions
- v1.6.2 default: \
ode scripts/aer1-corpus.mjs --json\ => EXIT 0, integrity PASS (73 files/144 vectors/147 checks, digest match), schema-0.4 22/22 PASS, 84 not-evaluated reported.
- v1.5.7 explicit: \
ode scripts/aer1-corpus.mjs --dir test/fixtures/aer1-corpus-v1.5.7 --json\ => EXIT 1, integrity PASS, 1 known delta only: schema-0.4 payload-omits-issuer-claims.json expected invalid -> observed verified (v1.6.2 semantics). No other failures.

### AER-1 test suite (all 9 files)
Command:
node --test --test-concurrency=1 test/integrations/aer1-corpus-run.test.mjs test/integrations/aer1-id-binding-fixtures.test.mjs test/integrations/aer1-interop.test.mjs test/integrations/aer1-observation-join.test.mjs test/integrations/aer1-observations.test.mjs test/integrations/aer1-profile.test.mjs test/integrations/aer1-record-checks.test.mjs test/integrations/aer1-resolution-adversarial.test.mjs test/integrations/aer1-timeline-checks.test.mjs
Result: EXIT 0, tests 85, pass 85, fail 0, skipped 0.

## Independent review (self-review)
- No changes to main worktree.
- No PR #228 touched.
- No unrelated files modified intentionally beyond AER-1 scope + required docs/regeneration.
- Security negative preserved: tampered/mismatched inner provenance still fails.
- No tests skipped. No assertions removed. Known delta is named explicitly.
- v1.5.7 remains runnable with explicit delta.

## Remaining unresolved
- v1.5.7 corpus run exits non-zero due to intentional v1.6.2 semantic delta (1 named case). This is documented, not hidden.
- 84 not-evaluated corpus vectors remain (pre-existing gap).
- Full repo regression not run.

## Proposed commit scope (NOT committed)
- packages/agent-commerce/aer1.mjs
- scripts/aer1-corpus.mjs
- scripts/aer1-interop.mjs? (if changed; verify)
- test/integrations/aer1-corpus-run.test.mjs
- test/integrations/aer1-record-checks.test.mjs
- test/integrations/aer1-interop.test.mjs
- test/integrations/aer1-observation-join.test.mjs
- docs/AER1-INTEROP-TABLE.md
- docs/AER1-OBSERVATION-JOIN.md
- docs/AER1-OBSERVATION-LEDGER.md
- docs/aer1-observation-rows.json
- test/fixtures/aer1-corpus-v1.6.2/** (new fixture)
- AER1_V157_V162_COMPATIBILITY_MATRIX.md
- AER1_V162_DIVERGENCE_RESOLUTION.md
- AER1_TEST_FAILURE_RECONCILIATION.csv
- AER1_CORPUS_INTEGRITY_REVIEW.md
- AER1_PHASE1_FINAL_EVIDENCE.md
