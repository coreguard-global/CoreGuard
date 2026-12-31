# CORE-SHIELD-002 Pilot — Synthetic comparative pilot package

**Status:** SYNTHETIC, OFFLINE, TIME-BOXED REFERENCE PILOT. No live funds, customer data, or production systems were used.
**Production status:** HOLD. This package makes no claim of production approval, certification, payment safety, funding, partnership or investment.
**External sending/publication:** NOT PERFORMED. No package was sent to BeyondGlobal/0XCON or anyone else.

## Scope

Measure whether CoreGuard's evidence layer adds measurable assurance to a BeyondGlobal-style payment and release control set on the same synthetic history.

| Arm | What it runs |
| --- | --- |
| Baseline | Synthetic stand-in for BeyondGlobal-style controls: merchant assertion + current approval checklist (`baseline-config.json`). Not BeyondGlobal's real code or policy. |
| CoreGuard-augmented | Real reference modules in `packages/execution-trust`, `packages/hold-lifecycle/policy-authority.mjs`, and `packages/x402/delivery-recovery.mjs`, plus the standalone verifier. |

Frozen inputs are authored by CoreGuard as a **synthetic reference table**. A real joint pilot requires BeyondGlobal/0XCON to author and freeze its own expected verdicts before any run. Replacement procedure: `docs/execution-trust/BEYONDGLOBAL-0XCON-REPLACEMENT-PROCEDURE.md` (replace `FROZEN-INPUTS/scenarios.json` expected fields and `baseline-config.json`, flip authorship, re-freeze hashes, re-run, verify).

## Pinned revision and runtime

- Run commit: `81a018f24be61df67ad38b3f082f067c9a5c2952`
- Run tree: `cbc26d05ff9a29d6eb1ed6c982b06a0bc6dbd397`
- Plan reference revision: `81a018f24be61df67ad38b3f082f067c9a5c2952` (tree `cbc26d05ff9a29d6eb1ed6c982b06a0bc6dbd397`)
- Node version: `v24.22.1`
- Frozen input SHA-256:
  - `scenarios.json`: `a5aaaa932c993c24bba8a32418675c1853221e1b6a60e5766f6b447893f33be8`
  - `baseline-config.json`: `127210ecd673f72df83ed953504806eec2424b20faaa8b5425c9538ec02c7f74`
  - `coreguard-config.json`: `61e7a5c7d2d0ddb3c3b61ecb61f24b5228e8bb90a3a4633c0d8eb8b5755edcfe`
- Control file digests are recorded in `RUNS/run-manifest.json` and in every run transcript.

## Workflows

- accounts-payable-release
- x402-delivery-recovery
- unknown-outcome-resolution
- replay-state-loss-recovery

## Results summary

- Scenarios: **76** (frozen before execution)
- CoreGuard matched expected: **76/76**; false-allow: **0**; false-hold: **0**
- Baseline matched expected decision: **16/76**; false-allow: **60**; false-hold: **0** (baseline uses its own checklist codes)
- Fail-closed required scenarios: **41/41** (**100%**)
- Timing (environment-dependent, not compared for reproducibility): CoreGuard mean **45.977 ms**, baseline mean **0.005 ms**
- Pilot assumptions check: **PASS**
- Reference tests TAP exit status: **0**

Challenges:

- challenge-a: Verification anchors and checkpoints — 10/10 match, false-allow 0
- challenge-b: Replay state loss and anchor integrity — 8/8 match, false-allow 0
- challenge-c: Settlement evidence, observers, role authority and retained controls — 58/58 match, false-allow 0

## Package layout

- `FROZEN-INPUTS/` — frozen scenarios, baseline config, CoreGuard config
- `RUNS/baseline/`, `RUNS/coreguard/` — per-scenario transcripts (JSON)
- `RUNS/challenge-a-results.json`, `challenge-b-results.json`, `challenge-c-results.json`
- `RUNS/assumptions-check.json`, `RUNS/reference-tests.tap`, `RUNS/run-manifest.json`
- `COMPARISON/matrix.csv` (plus `matrix.json`), `metrics.json`, `anomalies.json`
- `VERIFICATION/verify-package.mjs`, `verification-transcript.json`
- `SHA256SUMS.txt` — archive manifest (covers every file except itself)

## Re-run and independent verification

Run offline from the repository root on the pinned commit:

```text
node examples/execution-trust-comparative-pilot/run-pilot.mjs
node examples/execution-trust-comparative-pilot/verify-package.mjs CORE-SHIELD-002-Pilot --write-transcript
sha256sum -c CORE-SHIELD-002-Pilot/SHA256SUMS.txt
```

On Windows, use `certutil -hashfile <file> SHA256` or any SHA-256 tool to check `SHA256SUMS.txt`.
The package verifier uses Node built-ins only, makes no network call, and fails if frozen hashes, scenario semantics, metrics, anomalies, boundaries or archive checksums disagree.

## Rules satisfied

- Every run records the pinned commit, tree, Node version, and frozen input digests.
- Expected verdicts are frozen in `FROZEN-INPUTS/` before execution.
- Comparison uses semantic statuses and codes; never signature bytes. Keys are synthetic per run and never stored.
- Each anomaly has an owner and a disposition (`confirmed`, `limitation`, `not run`).
- No production approval, certification or payment-safety claim is made.

## Metrics, gaps and go/no-go

The baseline accepts incomplete settlement evidence, untrusted observer labels, state loss or anchor damage, missing checkpoints, unpinned/revoked keys, shared role actors/keys, expired/revoked approvals, and unsigned policy snapshots because it only observes a merchant assertion and an approval checklist. The baseline arm also cannot detect anchor corruption or anchor-unseen repair. CoreGuard catches each of these by failing closed with a named code. The costs are listed in `COMPARISON/metrics.json` under `operating_burden` (added steps, decision time, artifact size, reconciliation).

Go condition: all required scenarios match expected, zero false-allow, independent reproduction succeeds, no open high finding. Current synthetic result: **GO for an offline synthetic pilot rerun only**; production remains **HOLD**. A real integration decision requires BeyondGlobal/0XCON to author its own expected verdicts, run its real baseline arm, and independently reproduce the package.

## Out of scope

Chain finality and reorganization, trusted clocks, HSM/KMS custody, multi-host availability, Byzantine fault tolerance, human acknowledgement, live funds, and certification.
