# G101 — Brennan Reciprocal Feedback (Real Paths) + Boundary Hardening

## Brennan #8166439822 (acknowledged)
- Independent reproduction confirmed by Brennan: report/script SHA-256 matched, 20/20 coreguard fixtures, corpus 0 NOT_CHECKED.
- Preserved original verified artifacts: `interop/aer1-reciprocal/latest-run/report.json` + `report.md` (unchanged).

## Code changes (this PR)
- `scripts/aer1-reciprocal.mjs` upgraded F03/F04/F05/F19/F20 from model-level assertions to real-path checks:
  - F03: real `control-plane.authorize` returns `allowed:false` with `APPROVAL_REQUIRED`; no execution recorded.
  - F04: real `control-plane.authorize` denies merchant (`MERCHANT_DENIED`); no execution recorded.
  - F05: real `decision.decidePayment({ outcome:"UNRESOLVABLE_RECORD", policy:"strict" })` => `HOLD`, `captureAllowed:false`.
  - F19: structurally valid AER-1 receipt parsed + real strict gate refuses authorization/capture (`HOLD`) and storage shows no confirmation.
  - F20: real control-plane authorization ALLOW + storage confirms no execution proof / no evidence replay row / not `EXTERNAL_SUCCESS_CONFIRMED`.
- New real-path run saved as `interop/aer1-reciprocal/g101-realpath-run/report.json|md` (original latest-run preserved).

## Boundary artifacts (honest)
- Key lifecycle CLI/runbook: `scripts/key-lifecycle.mjs`, `docs/ops/KEY-LIFECYCLE-RUNBOOK.md` (local JSON trust store; public keys only). **Production KMS/HSM: NOT_BUILT/PARTIAL**.
- Distributed replay simulation: 2-process + N=6 stress tests pass locally. **Production multi-region consensus/HA: NOT_BUILT**. Limits: `docs/ops/DISTRIBUTED-REPLAY-LIMITS.md`.
- Pilot dry-run: `scripts/pilot-dry-run.mjs`, `docs/pilot/PILOT-DRY-RUN.md` (machine-checked internal dry-run). **Paid customer/commercial validation: NOT_PROVEN**.
- External security audit: **NOT_PERFORMED** (pack exists).

## Evidence (local)
- `node scripts/aer1-reciprocal.mjs --out interop/aer1-reciprocal/g101-realpath-run` => ok=true, 20/20, corpus ok, 0 NOT_CHECKED.
- `node --test test/integrations/key-lifecycle-cli.test.mjs test/integrations/distributed-replay-stress.test.mjs test/integrations/key-lifecycle.test.mjs test/integrations/distributed-replay-simulation.test.mjs` => PASS.
- `node scripts/pilot-dry-run.mjs --out artifacts/pilot-dry-run` => PASS (internal dry-run; NOT customer validation).

## Non-claims
No external audit performed. No paid customer/commercial validation. No production multi-region HA/consensus. No production KMS/HSM.
