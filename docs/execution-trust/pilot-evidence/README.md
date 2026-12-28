# Prepared Pilot Evidence Package

**Case:** Accounts-payable invoice settlement through a payment orchestration agent (`cg-pilot-ap-payment-assurance-2026-01`)  
**Status:** `PILOT_REPORT_READY`  
**Data:** synthetic_reference_case; no customer data and no customer pilot.

## Files

| File | Role |
|---|---|
| `bundle.json` | Signed, hash-linked evidence bundle with continuity checkpoint |
| `report.json` | Machine-readable pilot report and acceptance criteria |
| `report.md` | Human-readable pilot readout |
| `verification-package.json` | Package verifier transcript |
| `verification-standalone.json` | Standalone zero-import verifier transcript |
| `pilot-manifest.json` | SHA-256 digests of every artifact above and the case digest |

## Verify offline

```text
$ node examples/execution-trust/verify-pilot-evidence.mjs --dir <pilot-dir>
$ node examples/execution-trust/verify-bundle.mjs --bundle <pilot-dir>/bundle.json
```

The verifier uses only Node built-ins and the standalone verifier. It checks artifact digests, the bundle verdict, report readiness, declared boundaries, transcript parity and the absence of private key material.

## Boundaries

No network call, payment, transaction broadcast, contract deployment or external audit was performed. `VERIFIED != SAFE`: a valid evidence chain does not prove payment safety or settlement finality. The bundle uses a public deterministic fixture signing key and must not be used as production key material.
