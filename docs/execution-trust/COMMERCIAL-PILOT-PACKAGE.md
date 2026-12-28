# Commercial Pilot Package

A bounded paid pilot turns one real payment or agent-execution flow into a small set of verifiable questions. It is designed to produce a report a customer can check, not a marketing claim.

**Status:** package definition, offline runner and a complete prepared reference evidence package are IMPLEMENTED. No customer pilot has been executed or sold yet. `networkCall: NOT_PERFORMED`, `deployment: NOT_DEPLOYED`, external audit `NOT_PERFORMED`.

## Recommended first pilot

**Payment Assurance or AI Agent Execution Assurance** — one flow, one policy boundary, one offline evidence bundle.

Suggested duration: 10 working days of joint work over a 2-week calendar window, with a read-out on day 10.

### Scope

1. Pick one flow (for example an agent paying an invoice, or a payout above a threshold).
2. Capture the authorization fields, expiry window and execution call description.
3. Run the flow through the Execution Trust reference workflow behind a feature flag in a staging copy.
4. Inject the adversarial cases: replay, conflicting replay, stale authorization, missing outcome (UNKNOWN), conflicting evidence, tampered bundle and interrupted write.
5. Produce one bundle and one acceptance report; run the standalone verifier on a machine without CoreGuard services.

Out of scope: custody, key management, mainnet deployment, smart-contract audit, changing the customer's product UX, claims that a valid bundle means a payment is safe.

## Deliverables

| Deliverable | Format | Check |
|---|---|---|
| Pilot report | JSON and Markdown from `scripts/execution-trust-pilot.mjs` plus customer-specific notes | Every acceptance check is PASS or carries a written finding |
| Evidence bundle | `CG-ET/1:BUNDLE` JSON | Valid with package verifier and standalone verifier |
| Independent verification transcript | CLI output from the standalone verifier on the customer's machine | Same verdict as CoreGuard's verifier |
| Technical proof package | `manifest.json`, `benchmark.json`, `pilot-report.json` from `scripts/execution-trust-proof.mjs` | Artifact and source digests match |
| Read-out | 45–60 minute session with the report and open findings | Written go/no-go decision |

## Prepared reference case

The repository includes a complete prepared pilot package at [pilot-evidence/README.md](pilot-evidence/README.md). It covers an accounts-payable invoice settlement flow with two payments: one clean settlement and one timeout that stays UNKNOWN until distinct-source quorum resolution. The package contains 14/14 passing acceptance criteria, an 8-record signed bundle, package and standalone verification transcripts, a report in JSON and Markdown, and a SHA-256 manifest. It is explicitly labeled `reference_case_synthetic`; a customer pilot replaces the bundled case fields with the customer's flow before the first run.

The package can be checked offline without CoreGuard services:

```text
$ node examples/execution-trust/verify-pilot-evidence.mjs --dir <pilot-dir>
```

## Acceptance criteria

| # | Criterion | Threshold | Evidence source |
|---|---|---|---|
| 1 | UNKNOWN never becomes success without explicit evidence | 100% of tested UNKNOWN cases remain `STILL_UNKNOWN` until quorum | pilot report `unknownNeverSuccess`; benchmark `unknown_outcome` |
| 2 | Evidence quorum resolves explicitly | distinct-source quorum yields `CONFIRMED_SUCCESS` or `CONFIRMED_FAILURE` | pilot report `evidenceQuorumResolves` |
| 3 | Replay and conflicting replay are blocked | identical replay ignored; same key with different signed payload rejected | pilot report `replayIgnored`, `conflictRejected`; benchmark `replay_and_conflict` |
| 4 | Stale authorization is rejected | request after expiry refused by name | pilot report `staleAuthorizationRejected`; benchmark `stale_authorization` |
| 5 | Tamper is detected | modified bundle invalid in package and standalone verifier | pilot report `tamperDetected` |
| 6 | Independent verifier parity | package verifier and standalone verifier return the same verdict | pilot report `independentVerifierMatches`; Node test |
| 7 | Crash recovery | orphan temp file cleaned and intact chain recovered | benchmark `crash_recovery` |
| 8 | No secret material in the bundle | zero signing material or credentials in bundle/report | manual review and boundary audit |

A pilot that misses criterion 1, 3, 5 or 6 is not a pass. A pilot that misses a supporting criterion is a pass with a written finding, published in the report.

## Metrics reported to the customer

- number of UNKNOWN cases and how many were explicitly resolved;
- replay attempts and replay blocked count;
- stale authorization attempts and blocked count;
- tamper attempts and detected count;
- number of records in the evidence bundle;
- explicit reconciliation steps;
- list of criteria that failed, if any.

The offline runner reports `reconciliationSteps` and `reconcileSteps` as deterministic step counts, not wall-clock time. A customer-specific pilot may add measured detection and reconciliation time in its report, with the measurement method written next to the number.

## Commercial shape (template, not an offer)

- **Pilot fee:** set per engagement after the flow is scoped. A planning band for one flow and one read-out is in the range of a fixed-fee professional services engagement; this document does not quote a price.
- **Expansion:** CoreGuard Verify (developer API/SDK), CoreGuard Evidence (enterprise evidence retention and audit export), CoreGuard Recovery (operational reconciliation) and CoreGuard Independent Verifier (auditor tooling).
- **Payment terms:** milestone-based: kickoff, acceptance report, read-out. No success fee tied to a safety outcome.
- **Data handling:** customer decides where the log and bundle live. The pilot can run entirely offline in the customer's environment. CoreGuard does not need custody of signing material.
- **Exit:** if the customer chooses no-go, the pilot branch and case data are deleted by the customer; the report records the reason without retaining customer payloads.

## How to run the offline pilot scenario now

```text
$ node scripts/execution-trust-pilot.mjs --case examples/execution-trust/pilot-case.json --out <report-dir>
$ node scripts/execution-trust-proof.mjs --out var/execution-trust-proof
$ node examples/execution-trust/verify-bundle.mjs --bundle <bundle.json>
```

The current runner uses the bundled `examples/execution-trust/pilot-case.json` case. A customer pilot replaces that case with the customer's fields and runs the same checks.

## Honest limitations

- No customer pilot has been performed yet, so there is no customer outcome data in this repository.
- The runner proves the reference workflow and control properties. It does not measure a customer's production latency or integration cost.
- No external audit or certification is claimed.
