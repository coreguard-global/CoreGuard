# CORE-SHIELD-002 Pilot Summary (One Page)

**Status:** SYNTHETIC, OFFLINE, TIME-BOXED REFERENCE PILOT. No live funds, customer data, or production systems were used.
**Production status:** HOLD. This summary is not production approval, certification, or a payment-safety claim.
**External sending / publication:** NOT PERFORMED. No package was sent to BeyondGlobal/0XCON or anyone else.
**Funding / partnership / investment:** NOT CLAIMED.

## Purpose

Measure whether CoreGuard's evidence layer adds measurable assurance to a BeyondGlobal-style payment and release control set, on the same synthetic history.

## Scope

- Workflows: accounts-payable-release, x402-delivery-recovery, unknown-outcome-resolution, replay-state-loss-recovery.
- Arms: Baseline (synthetic stand-in for BeyondGlobal-style controls: merchant assertion + current approval checklist) vs CoreGuard-augmented (real reference modules plus standalone verifier).
- Frozen inputs: 76 scenarios, authored by CoreGuard as a synthetic reference table. Not BeyondGlobal/0XCON's own expected verdicts.

## Pinned revision

- Run commit: `81a018f24be61df67ad38b3f082f067c9a5c2952`
- Run tree: `cbc26d05ff9a29d6eb1ed6c982b06a0bc6dbd397`
- Node version: `v24.22.1`
- Frozen input SHA-256: scenarios `a5aaaa93...33be8`, baseline-config `127210ec...7f74`, coreguard-config `61e7a5c7...edcfe`

## Results

| Measure | CoreGuard | Baseline |
|---|---|---|
| Scenarios matched (of 76) | 76 | 16 |
| False-allow | 0 | 60 |
| False-hold | 0 | 0 |
| Match rate | 100% | 21% |

- Fail-closed required scenarios: 41/41 (100%).
- Timing (environment-dependent, not compared for reproducibility): CoreGuard mean 45.977 ms; baseline mean 0.005 ms.
- Pilot assumptions check: PASS.
- Reference tests TAP: pass 50, fail 0.

Challenges:
- Challenge A (verification anchors and checkpoints): 10/10 match, false-allow 0.
- Challenge B (replay state loss and anchor integrity): 8/8 match, false-allow 0.
- Challenge C (settlement evidence, observers, role authority, retained controls): 58/58 match, false-allow 0.

## Verification

Independent package verification passed: 25/25 checks. Archive checksum check (`sha256sum -c`) OK. No network calls, no private key material in the package. Production status remains HOLD.

## Conclusion

Go applies only to an offline synthetic pilot rerun on this pinned revision. It is not production approval or payment-safety certification. A real integration decision requires BeyondGlobal/0XCON to author its own expected verdicts, run its real baseline arm, and independently reproduce the package.

## Re-run

```text
node examples/execution-trust-comparative-pilot/run-pilot.mjs
node examples/execution-trust-comparative-pilot/verify-package.mjs CORE-SHIELD-002-Pilot --write-transcript
sha256sum -c CORE-SHIELD-002-Pilot/SHA256SUMS.txt
```
