# Model A evaluation revision v1 — external receiver inputs

Status: **SYNTHETIC / OFFLINE EVALUATION REVISION — PROPOSED, NOT JOINTLY
APPROVED.** It is not a Vaultfire statement, integration, approval, audit or
production deployment. It grants no payment, approval, escrow, settlement or
delivery authority. `REVIEW_ONLY` is presentation-for-review only.

## Pin and separation

- **Frozen baseline:** `examples/vaultfire-model-a/` (Model A v0.7) is kept
  byte-for-byte unchanged. Its manifest pin is
  `sha256:30a9d2dd525dc593f01ade5a300d1f3572990ea8d1dd49b88c38201f8412ffff`.
  The baseline reference revision recorded in the v0.7 reply is
  `6c06f94a624554734a940d329177882f4e532a92`.
- **Separate evaluation revision:** this directory,
  `examples/vaultfire-model-a-eval-v1/` (`coreguard-vf-model-a-eval-v1`), on a
  commit after the frozen baseline. The evaluation revision is pinned by its
  commit and by the external SHA-256 pin of its `manifest.json`; neither pin
  is read from inside the evidence being evaluated.
- **Independent trust inputs:**
  1. frozen v0.7 baseline, checked against the baseline manifest pin;
  2. external receiver-expectations file authored by Vaultfire, checked
     against the receiver fixture SHA-256 Vaultfire communicates separately;
  3. external evidence package authored/supplied for the evaluation, checked
     against its own SHA-256 pin and bound to the receiver fixture through
     its digest and each case's `case_binding`;
  4. pinned `case-mapping-v1.json` (one-to-one mapping of the 34 cases).
- **Expected outcomes stay outside.** The evaluator never reads baseline
  `bundle.json`, baseline `receiver-expectations.json`, or any
  expected-outcome table. It reports only actual per-case decision,
  reason code and execution status. Comparison happens beside the verifier
  against Vaultfire's separately held table, and preserves every mismatch
  and `NOT_EVALUATED` case.

## Files in this revision

| File | Role |
|---|---|
| `external-input-schema-v1.json` | Versioned contract: artifact roles, required fields, types, canonical encoding/hash rules, binding rules and the separate expected-outcome table shape. |
| `case-mapping-v1.json` | One-to-one mapping for the 34 frozen case IDs to evidence case IDs. |
| `report-schema-v1.json` | JSON Schema for the actual-decision report (`coreguard.vf-model-a.evaluation-report/1`). |
| `EVALUATION_REVISION.md` | This pin, scope and boundary statement. |
| `REGRESSION.md` | Reproducible commands and the required negative/parity regressions. |
| `report-example-v1.json` | Example actual-decision report from the synthetic fixture (explicitly synthetic, not Vaultfire data). |
| `evaluate.mjs`, `evaluate.py`, `evaluate.go` | Independent JS, Python and Go evaluators with identical CLI and byte-identical canonical report output. |
| `compare.mjs`, `compare.py` | Optional comparison tools that consume the actual report plus Vaultfire's separately held expected-outcome table. |
| `build-synthetic-fixture.mjs` | Builds the CoreGuard-side synthetic fixture for regression (derived from frozen baseline data; not Vaultfire's fictional invoice). |
| `synthetic-fixture/` | CoreGuard regression fixture and its pins, clearly marked synthetic. |
| `run.mjs` | Offline regression driver for the whole matrix. |

## Input contract summary

Full field names, types, required fields and JSON Schemas are in
`external-input-schema-v1.json`. Key rules:

- **Encoding/hash:** UTF-8 without BOM, strict JSON parse, no duplicate keys,
  no `__proto__`/`constructor`/`prototype` keys; file pins are
  `sha256:<64 lowercase hex>` over exact raw bytes; canonical JSON is
  RFC 8785 (JCS) with the unsafe-integer guard; object digests are SHA-256 of
  canonical UTF-8 bytes.
- **External receiver file:** schema
  `coreguard.vf-model-a.receiver-expectations/4`; required fields include
  `receiverClock` (`source`, `evaluationTime`, `maxEvidenceAgeSeconds`),
  `currencyMetadata`, `expected` (invoice values, NOT decision outcomes),
  `acceptedAuthoritySources`, `expectedAuthorities`,
  `consumed_replay_digests`, `trustedIssuers`, `requireIssuerSignature`.
- **External evidence package:** schema
  `coreguard.vf-model-a.external-evidence/1`; top-level
  `baseline_manifest_pin`, `receiver_fixture_sha256`, and `cases[]` entries
  with `case_id`, `evidence` (frozen `CG-VF-MA-EVIDENCE` / `0.1` shape) and
  `case_binding` (`receiver_fixture_sha256`, `request_id`, `revision`,
  `artifact_digest`). Any `expected` key is rejected. Missing evidence fields
  are allowed because the 34-case suite includes negative cases; the
  evaluator turns them into `HOLD` reasons.
- **Case mapping:** schema `coreguard.vf-model-a.case-mapping/1`, exactly 34
  unique case IDs mapped one-to-one to unique evidence case IDs.

## Evaluation semantics

- Missing, unreadable, digest-mismatched, malformed or invalid receiver,
  evidence, mapping or baseline input: **fail closed**, exit 2,
  `input_status: "REJECTED"`, `input_error` names the code, and all 34 mapped
  cases are `NOT_EVALUATED` with `decision: null`. Baseline bundled files are
  never used as fallback.
- Valid inputs, one mapped case missing from evidence: that case is
  `NOT_EVALUATED` with `reason_code: "MISSING_EVIDENCE"`; other cases still
  evaluate.
- Case binding mismatch against the external receiver expectation:
  `NOT_EVALUATED` with `reason_code: "BINDING_MISMATCH"`; the case is not
  evaluated against the wrong expectation.
- Evaluated case: `execution_status: "EXECUTED"` with actual `decision`
  (`REVIEW_ONLY` or `HOLD`) and `reason_code`.
- `NOT_EVALUATED` is preserved by the comparison tool and is never counted as
  a pass.

## Report structure

Schema: `report-schema-v1.json`. Example: `report-example-v1.json`
(synthetic fixture; 2 `REVIEW_ONLY`, 32 `HOLD`, 0 `NOT_EVALUATED`). The report
contains `baseline_manifest_pin`, actual input SHA-256 values,
`input_status`, `input_error`, JCS conformance vectors, and 34 case rows with
`case_id`, `evidence_case_id`, `execution_status`, `decision`, `reason_code`
and `evidence_digest`. It never contains expected outcomes or `MATCH` values.

## Run the revision offline

From the repository root:

```text
node examples/vaultfire-model-a-eval-v1/run.mjs
```

This runs the synthetic external fixture and the regression matrix across
JavaScript, Python and Go (Go is skipped only when not installed), checks
byte-identical reports, and preserves mismatches and `NOT_EVALUATED` cases.
See `REGRESSION.md` for explicit commands and the regression requirements.

## Honest boundaries

- All fixture data here is synthetic; the synthetic external fixture is
  derived from frozen baseline data and is **not** Vaultfire's fictional
  invoice or receiver fixture. Vaultfire supplies its own fixture and
  communicates its digest separately.
- The evaluator computes decisions deterministically from supplied inputs;
  passing it does not prove the outside inputs are truthful or that the
  policy is fair.
- No production key custody, HSM/KMS, live authority sources, distributed
  replay store, production deployment or external security audit is claimed
  or built here.
- The baseline v0.7 package and manifest are untouched.
