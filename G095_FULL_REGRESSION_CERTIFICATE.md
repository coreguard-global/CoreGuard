# G095 - Full Regression Certificate

## Candidate
- Baseline main (start): `8abad2db8885bbbf0283262b91974fec3876d12a`
- Work branch: `g095/close-g094-gaps`

## Commands (required)
- `npm ci`
- `node scripts/run-tests.mjs` (full suite)
- `node --test test/ci/docs-node-contract.test.js`
- `npm run state:check`
- `node scripts/current-state.mjs --check`

## Focused evidence (completed in-session)
- `node --test test-g070.mjs test-g070-crash.mjs test-g070-extra.mjs test-g071-concurrency.mjs test-g073.mjs test-g073-race.mjs test-g073-migration.mjs test-g075.mjs test/integrations/control-plane-multiprocess-adversarial.test.mjs test/integrations/control-plane-lock-adversarial.test.mjs test/integrations/control-plane-crash-consistency.test.mjs test/integrations/g095-coreguard-20-fixtures.test.mjs test/integrations/aer1-corpus-run.test.mjs` => **67 pass / 0 fail**
- `node scripts/aer1-corpus.mjs --dir test/fixtures/aer1-corpus-v1.6.2 --json` => exit 0, ok=true, notEvaluatedVectors=0
- `node scripts/aer1-corpus.mjs --dir test/fixtures/aer1-corpus-v1.5.7 --json` => exit 0, ok=true, notEvaluatedVectors=0

## Full suite run
- Started: 2026-12-28T16:28:05Z (local, isolated worktree)
- Output capture: `C:\Users\dell\AppData\Local\Temp\opencode\g083-test-outputs\full-g095b.out.txt`
- Status at report time: **PENDING/INCOMPLETE** (run was still executing). Final counts must be read from output before claiming VERIFIED.

## Certificate rule
`FULL_REGRESSION: VERIFIED` only when full run completes with fail=0 and required checks exit 0 on the exact candidate SHA.
Current status: **NOT_VERIFIED (incomplete at report time)**.
