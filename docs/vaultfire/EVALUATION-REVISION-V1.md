# Model A evaluation revision v1 — external-input contract (pointer)

The separately pinned evaluation revision for Vaultfire Model A lives in
[`examples/vaultfire-model-a-eval-v1/`](../../examples/vaultfire-model-a-eval-v1/README.md).
This page points to the deliverables; it does not restate them.

- `external-input-schema-v1.json` — versioned external-input contract
  (artifact roles, required fields, types, canonical encoding/hash rules,
  binding rules, and the separately held expected-outcome table shape).
- `case-mapping-v1.json` — one-to-one mapping of the frozen 34-case suite to
  evidence case IDs.
- `report-schema-v1.json` — actual-decision report schema; example in
  `report-example-v1.json`.
- `EVALUATION_REVISION.md` — baseline pin, separate revision pin and
  boundaries.
- `REGRESSION.md` — reproducible commands and required regressions.

The frozen baseline `examples/vaultfire-model-a/` (manifest pin
`sha256:30a9d2dd525dc593f01ade5a300d1f3572990ea8d1dd49b88c38201f8412ffff`)
is unchanged. The evaluation revision never reads baseline `bundle.json`,
baseline `receiver-expectations.json`, or any expected-outcome table. Missing
or invalid receiver input fails closed; unexecuted cases stay `NOT_EVALUATED`;
mismatches and unevaluated cases are preserved by comparison. All three
evaluators enforce the same strict Ed25519 raw-key/signature format, share one
replay state across the 34 cases (with optional `--replay-store` persistence),
verify the explicitly pinned evaluation revision manifest, and are validated
against the report schema; Go is mandatory in the dedicated CI job.

Status: synthetic/offline, PROPOSED, NOT JOINTLY APPROVED. No partnership,
investment, approval, payment or publication is claimed or agreed.
