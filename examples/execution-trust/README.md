# Execution Trust examples

Offline examples for **Independent Execution Trust Infrastructure**.

- `demo.mjs` — end-to-end demonstration: authorization, execution request, UNKNOWN observation, explicit quorum resolution, replay refused, bundle tamper rejected and crash recovery.
- `verify-bundle.mjs` — standalone zero-import offline verifier for a `CG-ET/1:BUNDLE` JSON file.
- `pilot-case.json` — sample payment-assurance case used by the offline pilot runner.

## Run

```text
$ node examples/execution-trust/demo.mjs
$ node examples/execution-trust/verify-bundle.mjs --bundle <bundle.json>
$ node scripts/execution-trust-pilot.mjs --case examples/execution-trust/pilot-case.json
```

No command in this directory calls a network endpoint, broadcasts a transaction or deploys a contract. `VERIFIED != SAFE`; results are evidence-chain checks, not safety or settlement claims.
