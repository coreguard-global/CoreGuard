# G092 - Full Regression Specification (Reproducible Certificate Procedure)

## Purpose
Define one repeatable procedure to certify a clean candidate SHA. No hidden skips/environment exclusions.

## Candidate identification
- Required baseline: `80f47bd7bcd8fce82d345f8894058b73bcf950df` (`origin/main` at G-092 start)
- Candidate SHA: record `git rev-parse HEAD`
- Worktree: record `git status --short` (must be clean for certificate, or list exact deltas)
- OS/runtime: record `node -v`, `npm -v`, OS version

## Install
```powershell
npm ci
```

## Primary command (full suite)
```powershell
node scripts/run-tests.mjs
```
Equivalent package script: `npm test`.

## Required companion checks (state/docs/contracts)
```powershell
node --test test/ci/docs-node-contract.test.js
npm run state:check
node scripts/current-state.mjs --check
```

## Focused trust-core checks (minimum)
```powershell
node --test test/integrations/control-plane-prod-v2-lifecycle.test.mjs test/integrations/control-plane-prod-v2-lifecycle-tx.test.mjs test/integrations/control-plane-prod-v2-evidence.test.mjs test/integrations/control-plane-prod-v2-store.test.mjs test/integrations/control-plane-prod-schema-v2.test.mjs
node --test test/integrations/agent-commerce-control-plane.test.mjs test/integrations/control-plane-multiprocess-adversarial.test.mjs
node --test test/recovery/recovery.test.js
```

## Suite boundaries / counts
- Runner: `scripts/run-tests.mjs` (Node built-in test runner). It compares pass+skipped to `docs/state-snapshot.json` testsTotal and fails on drift.
- Record: tests/pass/fail/skipped/cancelled/todo/duration from TAP summary.
- Record skipped test names/causes (node test skip reasons).
- Record any environment-gated suites (Python/Rust/Foundry/network) as executed/skipped with reason.

## CI references
- `.github/workflows/ci.yml` (full CI)
- `.github/workflows/ci-fast.yml` (PR fast gate)
- `.github/workflows/docs-contract.yml`, `codeql.yml`, `dependency-review.yml`, etc.

## Machine-readable artifact
Capture stdout/stderr and summary JSON:
```powershell
node scripts/run-tests.mjs *> artifacts/full-regression.txt
```
Also store: `git rev-parse HEAD`, `git status --short`, `node -v`, `npm -v`, command exit codes.

## Certificate rule
`FULL_REGRESSION: VERIFIED` only when:
- clean candidate SHA is identified,
- install completed,
- required commands all exit 0,
- fail=0,
- skips are listed and justified (or zero),
- artifacts are retained.

## Actual run status (this session)
- Baseline SHA: `80f47bd7bcd8fce82d345f8894058b73bcf950df`
- G-092 candidate: `g092/trust-core-hardening` (added `test/integrations/control-plane-multiprocess-adversarial.test.mjs`; no product code changes)
- Prior completed evidence on same base SHA (G-090 local full suite): **3430 tests / 3005 pass / 0 fail / 67 skipped**; PR #302 CI green.
- This session: full regression command started in isolated clean worktree (`npm ci` completed) but completion was not captured before report finalization. **Status: NOT_VERIFIED (run incomplete in-session).**
