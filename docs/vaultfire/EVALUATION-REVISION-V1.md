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
- `pipeline.mjs` — intake, schema validation, signed-attestation evidence
  builder, deterministic evaluation, evidence freeze manifest and freeze
  verify/reproduce commands. It checks raw-byte SHA-256 pins before parsing
  (including strict base64 transport), validates against the published input
  schema, freezes exact bytes and the report, and preserves `NOT_EVALUATED`
  accounting. The `evidence` mode accepts Vaultfire signed fictional
  attestations, verifies them against the receiver trust registry, and builds
  the 34-case evidence package bound to the receiver digest without reading
  any expected decisions. `pipeline.mjs worksheet` derives the unsigned
  33-entry payload worksheet from the same case plan for Vaultfire to sign;
  `A07`/`A07b` await Vaultfire's consumed handoff preimage
  (`--a07-handoff-id`). Vaultfire's real signed attestation bytes have not
  yet been supplied; fail-closed tests use an ephemeral test-only key.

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

The receiver fixture received from Vaultfire as base64 transport is stored
byte-for-byte at `examples/vaultfire-model-a-receiver-fixture/receiver-expectations.json`
with its intake record at
`examples/vaultfire-model-a-receiver-fixture/receiver-expectations.intake.json`.
It is 1,996 bytes and its computed SHA-256 matches Vaultfire's stated pin:
`sha256:a89353aba4adf0ac1f540e0b0dcf4e542a7f3717152e5c1112498eece95845e6`.
The pipeline `intake` stage accepted the strict base64 transport, verified the
decoded-byte SHA-256 before parsing, validated it against the published
`coreguard.vf-model-a.receiver-expectations/4` schema (`schema_valid: true`),
and preserved the exact bytes. Regression coverage lives in
`test/integrations/vaultfire-receiver-fixture.test.mjs`.

This is intake and schema validation only. CoreGuard has not executed the
evaluators on this receiver fixture, produced a 34-case evidence package,
frozen evidence, or compared decisions against Vaultfire's expected table.
Those steps require the signed fictional attestation bytes from Vaultfire's
locally held synthetic signer, including separate signatures for the two
positive controls `A01` and `A07b` (the signature binds `handoff_id`, so one
signature does not cover both); expected decisions remain outside the
evaluator. The old CoreGuard synthetic evidence package is not reused or
re-pinned: a new package will be built from the Vaultfire receiver fixture
and Vaultfire's signed bytes.

Result layers stay separate: input acceptance, per-case decisions, JS/Python/
Go parity, comparison with Vaultfire's hidden expected-outcome table,
independent reproduction from frozen inputs, and review-only receipt status.
The canonical freeze path refuses `--replay-store`
(`REPLAY_STORE_NOT_ALLOWED_IN_FREEZE`); cross-restart replay is tested with
the evaluators directly.

Status: synthetic/offline, PROPOSED, NOT JOINTLY APPROVED. No partnership,
investment, approval, payment or publication is claimed or agreed.

## Separate VF-CG-02-R2 fixture/sidecar layer

The separate `VF-CG-02-R2` experiment is supported without changing the `/4`
receiver schema, the 34-case mapping or the evaluators. `pipeline.mjs` accepts
optional R2 sidecar flags on `worksheet`, `evidence` and `evaluate`
(`--r2-manifest`, `--a07-supplement`, `--original-receiver` and their SHA-256
pins); `verify` revalidates them from the frozen inputs. The layer checks a
distinct R2 receiver identity and issuer, a fresh consumed replay digest,
the A07 supplement preimage and its distinct A07b identity, and unchanged
baseline and mapping pins. The original evaluation stays `NOT_EVALUATED`.
The contract and the synthetic reference fixture are in
`examples/vaultfire-model-a-eval-v1/r2/`. Vaultfire's four-file R2 freeze set
was received and validated at
`examples/vaultfire-model-a-eval-v1/r2/intake/vaultfire-2027-01-01/`; signed
attestations and expected outcomes have not been supplied, and no paid pilot,
funding, partnership or investment is implied. See
`docs/vaultfire/VF-CG-02-R2-INTAKE-VALIDATION.md`.
