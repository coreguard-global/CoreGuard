# Regression instructions — Model A evaluation revision v1

Status: synthetic/offline regression instructions. They verify the evaluation
revision and its fail-closed behavior; they are not a security audit or a
Vaultfire approval.

## One-command regression

From the repository root:

```text
node examples/vaultfire-model-a-eval-v1/run.mjs
```

Expected final line:
`EVAL-V1-REGRESSION: OK (0 failure(s))`.

`run.mjs` builds the evaluator binaries it can use, runs every scenario on
JavaScript, Python and Go, validates every generated report and the example
report against `report-schema-v1.json`, and checks that the reports are
byte-identical. Go is mandatory in the dedicated CI jobs (`REQUIRE_GO=1`):
a missing Go toolchain then fails the run instead of printing `SKIP`. Locally,
Go is skipped only when `REQUIRE_GO` is not set and `go` is absent. For a
local Go toolchain at a custom path, set `GO=/path/to/go`.

```text
REQUIRE_GO=1 GO=/path/to/go node examples/vaultfire-model-a-eval-v1/run.mjs
```

The evaluation revision manifest pin is the SHA-256 of
`examples/vaultfire-model-a-eval-v1/manifest.json` (compute it from the pinned
commit, for example `sha256sum examples/vaultfire-model-a-eval-v1/manifest.json`).

## Run one evaluator explicitly

Pins come from the pinned revision / reviewer message, never from inside the
pack being evaluated. For the committed synthetic fixture the pins are in
`examples/vaultfire-model-a-eval-v1/synthetic-fixture/expectations.json`:

```text
node examples/vaultfire-model-a-eval-v1/evaluate.mjs \
  --baseline-dir examples/vaultfire-model-a \
  --expected-baseline-manifest-sha256 <baseline manifest pin> \
  --receiver <path to Vaultfire receiver-expectations.json> \
  --receiver-sha256 <receiver fixture pin from Vaultfire> \
  --evidence <path to external evidence package> \
  --evidence-sha256 <evidence package pin> \
  --case-mapping examples/vaultfire-model-a-eval-v1/case-mapping-v1.json \
  --case-mapping-sha256 <case mapping pin> \
  --expected-revision-manifest-sha256 <evaluation manifest pin> \
  [--revision-manifest <optional manifest path>] \
  [--replay-store <optional replay store path>] \
  --report <output report path>
```

`--expected-revision-manifest-sha256` is required. The evaluator verifies the
manifest pin, parses the manifest strictly and verifies every listed file
digest before evaluating any input. `--replay-store` is optional; when given,
accepted replay digests are persisted after each accepted case and read at
startup, so a second run on the same store returns `HOLD` /
`REPLAY_CONSUMED` for previously accepted replay identities.

Python and Go take the same flags:

```text
python3 examples/vaultfire-model-a-eval-v1/evaluate.py <same flags>
go run examples/vaultfire-model-a-eval-v1/evaluate.go <same flags>
```

Exit codes: `0` = inputs accepted and report written (individual cases may be
`HOLD` or `NOT_EVALUATED`); `2` = input rejected (fail closed, report has 34
`NOT_EVALUATED` rows). The evaluator never returns success for missing or
invalid receiver input.

Compare an actual report with Vaultfire's separately held expected table
(never read by the evaluator):

```text
node examples/vaultfire-model-a-eval-v1/compare.mjs \
  --report <actual report path> \
  --expected-outcomes <Vaultfire expected-outcomes.json> \
  --out <comparison report path>
python3 examples/vaultfire-model-a-eval-v1/compare.py <same flags>
```

Comparison exit codes: `0` = all mapped cases `MATCH`; `1` = at least one
mismatch, missing case or `NOT_EVALUATED`; `2` = invalid schema or expected
table bound to a different receiver fixture digest.

Replay persistence across restarts is tested with the evaluators directly
(`--replay-store`). `pipeline.mjs evaluate` deliberately rejects that flag
(`REPLAY_STORE_NOT_ALLOWED_IN_FREEZE`), so canonical freezes always replay with
the same in-run state as `verify --rerun`.

Run the evidence pipeline and its independent verification:

```text
node examples/vaultfire-model-a-eval-v1/pipeline.mjs evaluate \
  --receiver <receiver-expectations.json> --receiver-sha256 <pin> \
  --evidence <evidence-package.json> --evidence-sha256 <pin> \
  --expected-revision-manifest-sha256 <evaluation manifest pin> \
  --out-dir <new freeze directory>
node examples/vaultfire-model-a-eval-v1/pipeline.mjs verify \
  --freeze-dir <freeze directory> \
  --expected-freeze-sha256 <printed freeze pin> --rerun
```

Intake a raw or base64-transported receiver fixture before parsing:

```text
node examples/vaultfire-model-a-eval-v1/pipeline.mjs intake \
  --role receiver-expectations --input <file> [--encoding base64] \
  --sha256 <out-of-band receiver pin> --out-dir <intake directory>
```

Generate the unsigned payload worksheet for Vaultfire to sign (add
`--a07-handoff-id <consumed handoff preimage>` once Vaultfire provides the
preimage whose structured replay digest is in the receiver fixture):

```text
node examples/vaultfire-model-a-eval-v1/pipeline.mjs worksheet \
  --receiver examples/vaultfire-model-a-receiver-fixture/receiver-expectations.json \
  --receiver-sha256 sha256:a89353aba4adf0ac1f540e0b0dcf4e542a7f3717152e5c1112498eece95845e6 \
  --expected-revision-manifest-sha256 <evaluation manifest pin> \
  [--a07-handoff-id <consumed handoff preimage>] \
  --out <new worksheet file>
```

## Required regression matrix (covered by `run.mjs`)

| Regression | Requirement | Expected |
|---|---|---|
| Valid synthetic external fixture | Both positive controls `A01` and `A07b` evaluate as `REVIEW_ONLY`; 32 controls `HOLD`; 34 rows; JS/Python/Go reports byte-identical | exit 0, `input_status: ACCEPTED` |
| Pipeline Go parity under `REQUIRE_GO=1` | `pipeline.mjs evaluate` records Go in `parity.required` and `parity.executed`; `verify --rerun` reproduces the report with `javascript+python+go` parity | exit 0, `FREEZE`+`REPRODUCED` |
| Missing receiver file | Fail closed; never fall back to baseline `receiver-expectations.json` | exit 2, `RECEIVER_UNREADABLE`, 34 `NOT_EVALUATED` |
| Receiver pin mismatch | Fail closed | exit 2, `RECEIVER_PIN_MISMATCH` |
| Evidence pin mismatch | Fail closed | exit 2, `EVIDENCE_PIN_MISMATCH` |
| Baseline pin mismatch | Fail closed | exit 2, `BASELINE_PIN_MISMATCH` |
| Missing evidence case | Preserve unevaluated case; keep evaluating the rest | exit 0, case `NOT_EVALUATED` / `MISSING_EVIDENCE`, `decision: null` |
| Evidence receiver binding mismatch | Do not evaluate a case against a different receiver expectation | exit 0, case `NOT_EVALUATED` / `BINDING_MISMATCH` |
| Expected outcome key inside evidence | Expected outcomes must not enter verifier inputs | exit 2, `EXPECTED_OUTCOME_IN_INPUT` |
| Changed external evidence | Actual decision follows external evidence, not baseline bundle | A01 `HOLD` / `AMOUNT_MISMATCH` |
| Changed external receiver expectation | Actual decision follows external receiver, not baseline receiver | A01 `HOLD` / `AMOUNT_MISMATCH` |
| Mapping with a case omitted | 34-case mapping must be complete and one-to-one | exit 2, `MAPPING_INVALID` |
| Unmapped evidence case | Extra evidence case fails closed | exit 2, `EVIDENCE_UNMAPPED_CASE` |
| Compare tools | Preserve `MISMATCH` and `NOT_EVALUATED`; JS and Python output identical; reject expected table bound to another receiver digest | exit 1 / 1 / 2 as applicable |
| Revision manifest pin mismatch | Pin must match the revision manifest | exit 2, `REVISION_MANIFEST_PIN_MISMATCH` |
| Missing revision manifest pin | Revision pin is required | exit 2, `REVISION_MANIFEST_PIN_REQUIRED` |
| Tampered revision manifest | Listed file digest must match the manifest | exit 2, `REVISION_MANIFEST_INTEGRITY_FAILED` |
| Invalid Ed25519 issuer keys | Reject DER/SPKI 44-byte, non-canonical or URL-safe base64, 31/33-byte keys and small-order points consistently | exit 2, `RECEIVER_INVALID` |
| Invalid Ed25519 signatures | Reject bad base64, wrong length (63/65 bytes), all-zero signature, non-canonical padding and a valid key that does not match the signature | `HOLD` / `ISSUER_SIGNATURE_INVALID` |
| Non-canonical Base64 in evidence input | Regex and decoded bytes match, but decode/re-encode differs for key or signature | exit 2, `ATTESTATION_KEY_INVALID` / `ATTESTATION_SIGNATURE_INVALID` |
| Non-canonical Base64 transport | Wrapped canonical base64 accepted; non-canonical padding with matching decoded bytes rejected | exit 0 / exit 2, `BASE64_INVALID` |
| Unsigned payload worksheet | Derives 31 ready payloads, lists `A07`/`A07b` as needing the consumed handoff preimage, then finalizes 33 payloads with `--a07-handoff-id`; signing the unmodified worksheet builds a valid evidence package | 31 READY + 2 pending, then 33 READY; `EVIDENCE PACKAGE: OK` |
| Duplicate replay inside one run | Shared replay state across all 34 cases; accepted case commits before the next case | first case `REVIEW_ONLY`, later duplicate `HOLD` / `REPLAY_CONSUMED` |
| Replay store restart | `--replay-store` persists accepted digests; second run on same store | 34 `HOLD`, accepted cases `REPLAY_CONSUMED`, parity |
| Schema validation | Validate synthetic fixtures, expected table, case mapping and example report against the external/report JSON Schemas; reject DER key and malformed report constraints | pass / rejected as expected |
| Cross-language parity | JS, Python and Go produce byte-identical reports for every scenario | byte equality |
| Pipeline deterministic freeze | Same inputs produce the same freeze manifest and freeze pin across runs | identical freeze pin |
| Pipeline base64 intake | Wrapped canonical base64 decodes to exact bytes; pin checked before JSON parse; bad base64 rejected | exit 0 / `INTAKE_PIN_MISMATCH` / `BASE64_INVALID` |
| Pipeline schema rejection | Schema-invalid receiver with matching raw-byte pin rejected before evaluation and before creating output | exit 2, `RECEIVER_SCHEMA_INVALID` |
| Pipeline NOT_EVALUATED freeze | Missing evidence case frozen as `NOT_EVALUATED`, `decision: null`; counts recorded | 1 `NOT_EVALUATED`, verify passes |
| Pipeline freeze tamper | Wrong freeze pin, altered report, extra file or wrong sidecar fails closed | exit 2, matching `FREEZE_*` code |
| Pipeline replay store in freeze | `pipeline.mjs evaluate --replay-store` rejected; no output and no store created; `verify --rerun` reproduces | exit 2, `REPLAY_STORE_NOT_ALLOWED_IN_FREEZE` |
| Pipeline evidence builder controls | Ephemeral test key signs the planned payloads; builder emits 34 receiver-bound cases, evaluates 2 `REVIEW_ONLY` + 32 `HOLD` + 0 `NOT_EVALUATED`, and writes a matching SHA-256 sidecar | exit 0, `EVIDENCE PACKAGE: OK` + `EVIDENCE: sha256:...` |
| Pipeline evidence builder fail-closed input | Missing/duplicate/unmapped/unexpected attestation, default-case `A13`, malformed signature/key/alg, unknown issuer, schema mismatch, or any expected-decision key | exit 2, matching `ATTESTATION_*` or `EXPECTED_OUTCOME_IN_INPUT`; no output |
| Pipeline evidence builder fail-closed binding | Wrong receiver/attestation pin, attestation receiver-binding mismatch, planned-payload mismatch, `A07` consumed-handoff mismatch, non-empty output directory, or `--expected-outcomes` flag | exit 2, matching `*_PIN_MISMATCH`, `ATTESTATIONS_RECEIVER_BINDING_MISMATCH`, `ATTESTATION_PAYLOAD_MISMATCH`, `A07_CONSUMED_HANDOFF_INVALID`, `OUT_DIR_NOT_EMPTY` or `ARGS_INVALID`; no output |

## What is not covered here

- No live Vaultfire fixture is present in this repository; the fixture under
  `synthetic-fixture/` is CoreGuard's synthetic regression fixture derived
  from frozen baseline data and is labelled synthetic.
- No production replay store, KMS/HSM, live authority source, payment,
  approval, escrow, settlement or delivery is exercised.
- No independent security audit or certification has been performed.
