# CORE-SHIELD-002 synthetic comparative pilot

Offline, synthetic, time-boxed comparison of two control arms on the same history:

- **Baseline arm** — transparent synthetic stand-in for BeyondGlobal-style controls (merchant assertion + current approval checklist). It is **not** BeyondGlobal's real code or policy.
- **CoreGuard arm** — the real reference modules in `packages/execution-trust`, `packages/hold-lifecycle/policy-authority.mjs`, `packages/x402/delivery-recovery.mjs`, plus the standalone verifier.

The runner covers 76 frozen scenarios across CS-008 (settlement evidence / DR5), CS-001 (observer identity), CS-002 (replay state, anchor loss/rollback/corruption, concurrent claims, anchor-unseen repair), CS-003/CS-004 (checkpoint and pinned trust anchors), CS-005 (role authority), and retained controls CS-006/CS-007/CS-009.

## Files

- `frozen-inputs/scenarios.json` — frozen inputs and expected verdicts (authored by CoreGuard as a **synthetic reference table**; BeyondGlobal/0XCON must author its own expected table before a real joint run).
- `frozen-inputs/baseline-config.json` — frozen baseline rules (transparent checklist model).
- `frozen-inputs/coreguard-config.json` — anchor, observer, role, verification and settlement policies.
- `author-frozen-inputs.mjs` — regenerates the frozen reference inputs before a freeze (do not run after a run without re-freezing and recording new hashes).
- `baseline-arm.mjs` — synthetic baseline evaluator.
- `coreguard-arm.mjs` — CoreGuard evaluator using the real modules and per-run synthetic keys.
- `run-pilot.mjs` — runs both arms, writes `CORE-SHIELD-002-Pilot/`, calls the verifier and writes `SHA256SUMS.txt`.
- `verify-package.mjs` — independent offline package verifier (Node built-ins only, no network).

## Run

From the repository root:

```text
node examples/execution-trust-comparative-pilot/run-pilot.mjs
node examples/execution-trust-comparative-pilot/verify-package.mjs CORE-SHIELD-002-Pilot
node --test test/integrations/execution-trust-comparative-pilot.test.mjs
```

The generated package is committed at [`CORE-SHIELD-002-Pilot/`](../../CORE-SHIELD-002-Pilot/README.md).

## Boundaries

- Synthetic only: no live funds, customer data, network call or production system.
- Compare semantic outcomes only; never signature bytes. Synthetic keys are generated per run and are never written to the package.
- No production approval, certification, payment-safety, funding, partnership or investment claim. Production remains **HOLD**.
- No package was sent or published externally by the runner.
- A go result applies only to an offline synthetic pilot rerun on the pinned revision; it is not an integration, production or commercial approval.
