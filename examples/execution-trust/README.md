# Execution Trust examples

Offline examples for **Independent Execution Trust Infrastructure**.

- `demo.mjs` — end-to-end demonstration: authorization, execution request, UNKNOWN observation, explicit quorum resolution, replay refused, bundle tamper rejected and crash recovery.
- `verify-bundle.mjs` — standalone zero-import offline verifier for a `CG-ET/1:BUNDLE` JSON file.
- `verify-pilot-evidence.mjs` — read-only offline verifier for a complete pilot evidence package (digests, bundle, report, boundaries, transcripts and case digest).
- `pilot-case.json` — prepared accounts-payable payment-assurance reference case used by the offline pilot runner. The generated evidence package is checked in at `docs/execution-trust/pilot-evidence/`.
- `../execution-trust-comparative-pilot/` — CORE-SHIELD-002 synthetic comparative pilot runner, frozen inputs and independent package verifier. Generated package: `CORE-SHIELD-002-Pilot/`.

## Run

```text
$ node examples/execution-trust/demo.mjs
$ node examples/execution-trust/verify-bundle.mjs --bundle <bundle.json>
$ node examples/execution-trust/verify-pilot-evidence.mjs --dir <pilot-dir>
$ node scripts/execution-trust-pilot.mjs --case examples/execution-trust/pilot-case.json
```

No command in this directory calls a network endpoint, broadcasts a transaction or deploys a contract. `VERIFIED != SAFE`; results are evidence-chain checks, not safety or settlement claims.
