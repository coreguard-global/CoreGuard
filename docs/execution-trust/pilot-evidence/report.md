# CoreGuard Execution Trust — Prepared Pilot Report

**Case:** Accounts-payable invoice settlement through a payment orchestration agent (`cg-pilot-ap-payment-assurance-2026-01`)  
**Status:** `PILOT_REPORT_READY`  
**Case kind:** `reference_case_synthetic` — synthetic reference case, no customer data, no customer pilot performed.  
**Product:** Payment Assurance / AI Agent Execution Assurance

## Executive readout

- Acceptance criteria: **14/14 PASS**.
- Evidence bundle: **8 signed records**, verified by the package verifier and the standalone zero-import verifier.
- UNKNOWN control: **1 execution stayed explicit UNKNOWN** until a distinct-source quorum resolved it; 4 deterministic reconciliation checks were recorded.
- Replay and stale authorization controls: **4 replay attempts blocked**, **1 stale request blocked**, **1 signed binding forgery rejected**.
- Integrity controls: **2 tampering attempts rejected**; crash recovery cleaned residue and accepted a later append.
- Boundaries: `networkCall: NOT_PERFORMED`, `deployment: NOT_DEPLOYED`, `externalAudit: NOT_PERFORMED`, `paidPilot: NOT_PERFORMED`, `VERIFIED != SAFE`.

## Case definition

- Flow: Accounts-payable invoice settlement through a payment orchestration agent.
- Policy: `ap-dual-control-2026.1`, quorum 2 of distinct decisive sources (settlement-rpc-primary, settlement-rpc-reconciliation, treasury-ledger-feed).
- Clock: logical start `2026-01-15T10:00:00Z` (1768471200); timeout 60s. Logical timestamps make the report deterministic; production wall-clock latency was not measured.
- Data origin: Synthetic reference case authored for repeatable offline evaluation; no customer data is included.

## Acceptance criteria

| ID | Criterion | Result |
|---|---|---|
| C1 | UNKNOWN and pre-quorum attempts never become success without explicit decisive quorum. | PASS |
| C2 | A distinct-source quorum resolves UNKNOWN explicitly with quorum metadata. | PASS |
| C3 | Disagreeing evidence produces CONTRADICTED instead of a guessed outcome. | PASS |
| C4 | An identical replay of an accepted record is ignored without a second write. | PASS |
| C5 | Same idempotency key with a different signed payload is rejected. | PASS |
| C6 | Duplicate and conflicting distributed replay claims are blocked on every shard. | PASS |
| C7 | A request issued after authorization expiry is rejected by name. | PASS |
| C8 | The exported evidence bundle passes the package and standalone verifiers. | PASS |
| C9 | Package, standalone function and standalone CLI verifiers return the same verdict. | PASS |
| C10 | Altered and truncated bundles are rejected by both verifiers. | PASS |
| C11 | A validly signed request with a mismatched authorization field is rejected as a binding failure. | PASS |
| C12 | Orphan temp residue is cleaned, the intact chain recovers and a later append succeeds. | PASS |
| C13 | The evidence bundle contains no private key material. | PASS |
| C14 | Every record is signed and hash-linked, with no unresolved UNKNOWN left in the final bundle. | PASS |

## UNKNOWN reconciliation

| Step | Expected | Observed | Distinct sources | Reason |
|---|---|---|---|---|
| no_decisive_evidence | STILL_UNKNOWN | STILL_UNKNOWN | 0 | INSUFFICIENT_EVIDENCE |
| one_decisive_source | STILL_UNKNOWN | STILL_UNKNOWN | 1 | INSUFFICIENT_EVIDENCE |
| conflicting_evidence | CONTRADICTED | CONTRADICTED | 2 | CONFLICTING_EVIDENCE |
| quorum_confirmed | CONFIRMED_SUCCESS | CONFIRMED_SUCCESS | 2 | QUORUM_AGREED_SUCCESS |

Final status: `CONFIRMED_SUCCESS` (QUORUM_AGREED_SUCCESS); distinct sources: 2; never defaulted to success: true.

## Measured logical timings

| Measure | Logical seconds |
|---|---|
| Clean payment confirmation after request | 8 |
| UNKNOWN detection after request | 60 |
| Reconciliation after UNKNOWN detection | 380 |
| Request to explicit resolution | 440 |

These are deterministic offsets from the case clock, not production wall-clock measurements.

## Evidence quality

| Record kind | Count |
|---|---|
| AUTHORIZATION | 3 |
| EXECUTION_OBSERVATION | 2 |
| EXECUTION_REQUEST | 2 |
| RESOLUTION | 1 |

- Signed records: 8/8; hash-linked: 8/8.
- Unresolved UNKNOWN records remaining in the final bundle: 0.

## Independent verification

| Verifier | Result | Verdict | Records |
|---|---|---|---|
| Package verifier | PASS | `VALID_EVIDENCE_CHAIN` | 8 |
| Standalone verifier | PASS | `VALID_EVIDENCE_CHAIN` | 8 |
| Standalone CLI | PASS | `VALID_EVIDENCE_CHAIN` | 8 |

## Negative controls

| Control | Detection | Package error codes |
|---|---|---|
| Tampered payee | rejected in package verifier: YES; standalone: YES | ENTRY_HASH_MISMATCH, MISSING_REFERENCE, SIGNATURE_INVALID |
| Truncated rollback | rejected in package verifier: YES; standalone: YES | ROLLBACK_OR_TRUNCATION |
| Signed binding forgery | rejected in package verifier: YES; standalone: YES | REQUEST_BINDING_MISMATCH |

## Crash recovery

- Recovery status: `RECOVERED`; orphan temp files cleaned: 1; records recovered: 3.
- Post-recovery append: `APPENDED`; recovered bundle verifies: package PASS, standalone PASS.

## Reproduce and verify offline

```text
$ node scripts/execution-trust-pilot.mjs --case examples/execution-trust/pilot-case.json --out <pilot-dir>
$ node examples/execution-trust/verify-bundle.mjs --bundle <pilot-dir>/bundle.json
$ node examples/execution-trust/verify-pilot-evidence.mjs --dir <pilot-dir>
```

The evidence directory contains `bundle.json`, package and standalone verification transcripts, this report (JSON and Markdown), and `pilot-manifest.json` with SHA-256 digests of every artifact.

## Boundaries and limits

- Reference case uses synthetic data and logical timestamps; no customer data, customer integration or production wall-clock measurement is included.
- Offline workflow only: no network call, no payment instruction, no transaction broadcast and no contract deployment was performed.
- No independent third-party security audit has been performed; internal adversarial tests are not a substitute.
- VERIFIED != SAFE: a valid evidence chain proves record integrity and bindings, not payment safety, settlement finality or absence of fraud.
- The fixture signing key is a public deterministic test key; a customer pilot must use customer-controlled key custody outside this repository.
