# G094 - Full Regression Certificate

## Candidate
- Baseline SHA: `2d8f2238499591d2ebf2bd69c3f47e7419fa1ef6`
- Working branch: `g094/aer1-v162-interoperability` (adds corpus pin + reports + no code behavior change yet)

## Required commands
- `npm ci`
- `npm test`
- `node --test test/ci/docs-node-contract.test.js`
- `npm run state:check`
- `node scripts/current-state.mjs --check`

## Result
**FULL_REGRESSION: NOT_VERIFIED** (not fully executed/captured in this session).

## Prior evidence (context only)
- PR #304 merged to main after green CI path; local G-090/G-092 evidence on recent main lineage: 3072-3075 test range with 0 fail / 67 skipped in completed local runs. This is context, not a certificate for this candidate.
