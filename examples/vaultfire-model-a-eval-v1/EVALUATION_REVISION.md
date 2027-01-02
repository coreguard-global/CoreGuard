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
  is read from inside the evidence being evaluated. The evaluator verifies
  that pin (`--expected-revision-manifest-sha256`) and every listed file
  digest before any input is evaluated, and records the pin and manifest
  digest in the report.
- **Independent trust inputs:**
  1. frozen v0.7 baseline, checked against the baseline manifest pin;
  2. evaluation revision manifest, checked against its out-of-band SHA-256
     pin (`--expected-revision-manifest-sha256`);
  3. external receiver-expectations file authored by Vaultfire, checked
     against the receiver fixture SHA-256 Vaultfire communicates separately;
  4. external evidence package authored/supplied for the evaluation, checked
     against its own SHA-256 pin and bound to the receiver fixture through
     its digest and each case's `case_binding`;
  5. pinned `case-mapping-v1.json` (one-to-one mapping of the 34 cases).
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
| `pipeline.mjs` | Evaluation evidence pipeline: raw/base64 intake, hash-before-parse, schema validation, signed-attestation evidence builder, deterministic evaluator parity, evidence freeze manifest and verify/reproduce; optional R2 sidecar flags bind a separate VF-CG-02-R2 fixture. |
| `r2/r2-schemas-v1.json` | Schemas for the R2 A07 supplement and run manifest; the R2 receiver keeps the existing `/4` schema. |
| `r2/build-reference-fixture.mjs`, `r2/reference/` | Deterministic synthetic R2 reference receiver, A07 supplement and run manifest (not Vaultfire data). `r2/reference/` is excluded from `manifest.json` because the R2 manifest pins the upstream revision manifest. |
| `r2/README.md` | R2 fixture/sidecar contract, flags, fail-closed codes and boundaries. |
| `schema-validate.mjs` | Offline JSON Schema (draft 2020-12 subset) validator used to check fixtures, the report example and every generated report against the contract schemas. It fails closed on unknown or malformed schema keywords (including `$ref`, `$defs`, `prefixItems` and typos) so an unsupported keyword can never be silently ignored. |

`manifest.json` lists the revision code, contracts and fixtures. Generated
caches (`__pycache__`, `*.pyc`, `*.pyo`, `*.tmp`) are excluded. The derived
example outputs `report-example-v1.json` and `comparison-example-v1.json` are
also excluded to avoid a self-referential manifest pin; they are illustrative
outputs, not evaluated inputs.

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
- **Ed25519 key and signature format (single official format):**
  `trustedIssuers[].public_key_raw_base64` is strict standard base64 of
  exactly the 32 raw Ed25519 public-key bytes (`^[A-Za-z0-9+/]{43}=$`).
  DER/SPKI, PEM, URL-safe base64, whitespace, non-canonical padding and any
  other length are rejected in JS, Python and Go with the same code
  (`RECEIVER_INVALID` during receiver validation, or
  `ISSUER_TRUST_REGISTRY_INVALID` if encountered at attestation time). The
  pipeline's `decodeStrictBase64` enforces shape regex, exact decoded length
  and decode/re-encode round-trip equality, and tests cover non-canonical
  padding for both issuer keys and signatures even when regex and decoded
  bytes match. The
  eight known small-order Ed25519 public-key encodings are rejected before
  verification. `issuer_attestation.signature` is strict standard base64 of
  exactly 64 raw Ed25519 signature bytes (`^[A-Za-z0-9+/]{86}==$`); malformed
  or wrong-length signatures return `HOLD` / `ISSUER_SIGNATURE_INVALID` in
  all three implementations.
- **Replay state:** one in-memory replay state is shared across all 34 cases.
  An accepted case commits its replay digest before the next case runs; a
  duplicate replay digest inside the run returns `HOLD` / `REPLAY_CONSUMED`.
  `--replay-store <path>` persists consumed digests across restarts; an
  unreadable store fails closed with `REPLAY_STORE_INVALID`, a write failure
  with `REPLAY_STORE_WRITE_FAILED`. Replay is checked after amount, artifact,
  authority and binding checks, and before receipt and issuer attestation
  checks. Replay persistence across restarts is tested with the evaluators
  directly (`evaluate.mjs` / `evaluate.py` / `evaluate.go`), outside the
  canonical freeze: `pipeline.mjs evaluate` rejects `--replay-store` with
  `REPLAY_STORE_NOT_ALLOWED_IN_FREEZE` so the frozen report and
  `verify --rerun` always evaluate with identical replay state (in-run only).
- **Revision manifest:** `--expected-revision-manifest-sha256` is required.
  Missing/invalid pin: `REVISION_MANIFEST_PIN_REQUIRED`; pin mismatch:
  `REVISION_MANIFEST_PIN_MISMATCH`; invalid manifest:
  `REVISION_MANIFEST_INVALID`; listed-file mismatch:
  `REVISION_MANIFEST_INTEGRITY_FAILED`. `--revision-manifest <path>`
  overrides the manifest location for copied mirrors. Rejection priority is:
  arguments, required pins (baseline, receiver, evidence, mapping, revision),
  revision manifest integrity, baseline, receiver, evidence, mapping,
  replay store.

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
- Shared replay: a later case whose replay identity matches an earlier
  accepted case returns `HOLD` / `REPLAY_CONSUMED` (when it reaches the replay
  gate). With `--replay-store`, a second run on the same store consumes all
  previously accepted replay digests.
- `NOT_EVALUATED` is preserved by the comparison tool and is never counted as
  a pass.

## Separate result layers

Keep these results distinct; one does not prove another:

1. input intake and pin/schema acceptance;
2. per-case decision and reason code;
3. byte-identical JS / Python / Go reports (implementation parity);
4. comparison against Vaultfire's hidden expected-outcome table (separate
   `compare.mjs` / `compare.py`, never read by the evaluator);
5. independent reproduction from the frozen inputs (`verify --rerun`);
6. that a `REVIEW_ONLY` receipt is presentation-for-review only, with no
   payment, approval or settlement authority.

## Report structure

Schema: `report-schema-v1.json`. Example: `report-example-v1.json`
(synthetic fixture; 2 `REVIEW_ONLY`, 32 `HOLD`, 0 `NOT_EVALUATED`). The report
contains `baseline_manifest_pin`, `revision_manifest_pin`, actual input
SHA-256 values (including `inputs.revision_manifest_sha256`),
`input_status`, `input_error`, JCS conformance vectors, and 34 case rows with
`case_id`, `evidence_case_id`, `execution_status`, `decision`, `reason_code`
and `evidence_digest`. It never contains expected outcomes or `MATCH` values.
The report schema requires exactly 34 unique pinned case IDs, consistent
`input_status` / `input_error` (and non-null input digests plus 12 conformance
vectors when ACCEPTED; `INPUT_REJECTED` rows and empty vectors when REJECTED),
non-empty reason codes, and non-null evidence fields on EXECUTED rows.

## Evaluation evidence pipeline

`pipeline.mjs` closes the intake, schema, freeze and reproduction gaps without
altering the frozen v0.7 baseline or the evaluator semantics:

- **Intake:** `pipeline.mjs intake --role <receiver-expectations|evidence-package|case-mapping|expected-outcomes> --input <path> --sha256 <pin> --out-dir <dir> [--encoding raw|base64]`.
  For base64 transport, ASCII whitespace (wrapped lines) is tolerated; standard
  canonical base64 is required and the SHA-256 pin is checked over the decoded
  raw bytes **before** JSON parsing or schema validation. Exact bytes are
  stored unchanged; an existing frozen file with different bytes fails with
  `INTAKE_CONFLICT`.
- **Evidence builder:** `pipeline.mjs evidence --receiver ... --receiver-sha256 ... --attestations ... --attestations-sha256 ... --expected-revision-manifest-sha256 ... --out-dir <new dir>`.
  It verifies the revision manifest pin first, checks raw-byte receiver and
  attestation pins before parsing, validates the receiver against the published
  schema, and validates the `coreguard.vf-model-a.signed-attestations/1` input
  (exactly one entry per mapped case except `A13`; Ed25519 over canonical JSON
  of the nine-field issuer payload; ACTIVE trusted issuer; strict raw key and
  signature encoding). It derives the 34 evidence cases from the receiver
  fixture and deterministic case plan, requires each signed payload to match
  the planned issuer payload, requires `A07`'s `handoff_id` to hit a receiver
  `consumed_replay_digests` entry, builds `A13` with a null attestation and
  derives `A13b`/`A13c`/`A13d` as untrusted-issuer, tampered-signature and
  mismatched-payload variants, binds every case to the receiver digest and
  receiver expected values, and validates the output against the published
  evidence schema. Any `expected` / `expected_decision` / `expected_reason` key
  fails with `EXPECTED_OUTCOME_IN_INPUT`; no expected-outcome table is read or
  accepted (`--expected-outcomes` is an unknown flag). On success it writes
  `evidence-package.json` and `evidence-package.sha256`; on failure it writes
  nothing. The payload plan is: common issuer payload fields come from
  `receiver.expected` with `issued_at = evaluationTime - 1` and
  `handoff_id = vf-handoff-<request_id>-<case_id>`; `A03b` uses
  `review_recipient_id + "-other"`; `A04` uses `revision - 1` (or `+ 1` when
  zero); `A05` uses an all-zero digest (all-one if the receiver digest is
  all-zero); `A05b` and `A14` use the JCS object digest of the mutated artifact
  (amount + 1 and currency exponent + 1, or - 1 at `MAX_SAFE_INTEGER`); `A07`
  uses the Vaultfire-supplied consumed handoff preimage; `A07b` uses
  `<review_recipient_id>|<request_id>|<revision>|<A07 handoff_id>`; `A10` uses
  an empty `handoff_id`; `A11` uses `preparer_id + "-other"`; `A12` uses
  `issued_at = evaluationTime - maxEvidenceAgeSeconds - 1`. Vaultfire's real
  signed fictional attestation bytes are not present in this repository; the
  fail-closed tests use an ephemeral test-only key.
- **Unsigned payload worksheet:** `pipeline.mjs worksheet --receiver ... --receiver-sha256 ... --expected-revision-manifest-sha256 ... --out <new file> [--a07-handoff-id <preimage>]`.
  It verifies the revision manifest pin, receiver pin and mapping pin before
  parsing, validates the receiver and mapping schemas (`case mapping` must
  cover all 34 evidence IDs once), and derives the 33 signable issuer payloads
  (all mapped cases except `A13`) from the same deterministic case plan as the
  evidence builder. The output has schema
  `coreguard.vf-model-a.unsigned-payload-worksheet/1`, receiver and mapping
  pins, `signing_instructions` (Ed25519, JCS canonical UTF-8, strict base64
  signature, trusted `issuer_id`/`kid`, `a07_consumed_replay_digests`, entry
  keys) and 33 ordered `entries`. `A07` and `A07b` depend on the consumed
  handoff preimage that only Vaultfire holds: without `--a07-handoff-id` those
  two entries are `NEEDS_A07_HANDOFF_ID` with `payload: null` and the file
  says `complete: false`; with the preimage (checked against the receiver's
  `consumed_replay_digests`, `A07_CONSUMED_HANDOFF_INVALID` otherwise) all 33
  are `READY` and `complete: true`. The worksheet carries no signatures and
  no expected decisions, and refuses to overwrite an existing `--out` file
  (`OUT_FILE_EXISTS`).
- **Evaluate and freeze:** `pipeline.mjs evaluate --receiver ... --receiver-sha256 ... --evidence ... --evidence-sha256 ... --expected-revision-manifest-sha256 ... --out-dir <new dir>`.
  It rejects `--replay-store` (`REPLAY_STORE_NOT_ALLOWED_IN_FREEZE`): the
  canonical freeze uses in-run replay state only, and cross-restart replay is
  an independent evaluator-level test, so `verify --rerun` reproduces the same
  report bytes. It verifies the revision manifest pin and listed-file integrity first. It
  then decodes the external inputs, checks their raw-byte SHA-256 pins, strict
  parses, and validates each against `external-input-schema-v1.json`. On
  success it writes the exact input bytes under `inputs/`, runs JavaScript,
  Python and (when available) Go evaluators, requires byte-identical reports,
  validates the report against `report-schema-v1.json`, writes
  `outputs/report.json`, and freezes `freeze-manifest.json` with SHA-256 and
  byte length for every listed file. The freeze pin is the SHA-256 of
  `freeze-manifest.json` and is printed as `FREEZE: sha256:...`; a sidecar
  `freeze-manifest.sha256` carries the same pin. Same inputs produce the same
  freeze pin in every environment.
- **Verify and reproduce:** `pipeline.mjs verify --freeze-dir <dir> --expected-freeze-sha256 <pin> [--rerun]`.
  It verifies the freeze pin, sidecar, exact file set, every digest and byte
  length, input/report bindings, schemas, and the 34-case accounting. With
  `--rerun`, it re-runs the evaluators on the frozen input bytes and requires
  the report to be byte-identical. Any missing, extra, altered or mismatched
  file fails closed (`FREEZE_PIN_MISMATCH`, `FREEZE_FILE_DIGEST_MISMATCH`,
  `FREEZE_FILE_SET_MISMATCH`, `FREEZE_SIDECAR_MISMATCH`, `REPRODUCTION_MISMATCH`).
- **NOT_EVALUATED accounting:** a missing evidence case stays
  `NOT_EVALUATED` with `decision: null`; the freeze manifest records the
  `review_only`, `hold` and `not_evaluated` counts, and verify recomputes them
  from the frozen report.
- **Schema conformance:** external inputs are validated against the published
  `external-input-schema-v1.json` before evaluation; schema-invalid files fail
  closed even if they carry a matching pin. Original bytes are never
  rewritten, reformatted or normalized.

Vaultfire's received receiver fixture is committed byte-for-byte at
`examples/vaultfire-model-a-receiver-fixture/receiver-expectations.json`
(1996 bytes, pin
`sha256:a89353aba4adf0ac1f540e0b0dcf4e542a7f3717152e5c1112498eece95845e6`).
Vaultfire's signed fictional attestation bytes have not been supplied yet, so
no built evidence package or evaluation against that receiver pin is claimed
here. Use `pipeline.mjs evidence` with the receiver fixture and the supplied
signed attestations, then evaluate and freeze the resulting package.

The pipeline remains synthetic/offline and proposed; it does not prove that
supplied inputs are truthful, does not read expected outcomes, and grants no
payment, approval, escrow, settlement or delivery authority.

## Run the revision offline

From the repository root:

```text
node examples/vaultfire-model-a-eval-v1/run.mjs
```

This runs the synthetic external fixture and the regression matrix across
JavaScript, Python and Go, validates every report against
`report-schema-v1.json`, checks byte-identical reports, and preserves
mismatches and `NOT_EVALUATED` cases. Go is mandatory in the dedicated CI
jobs (`REQUIRE_GO=1`); locally, a missing Go toolchain prints `SKIP` unless
`REQUIRE_GO=1` is set. See `REGRESSION.md` for explicit commands and the
regression requirements.

## VF-CG-02-R2 fixture/sidecar layer

The separate `VF-CG-02-R2` evaluation keeps the `/4` receiver schema, the
34-case mapping and all three evaluators unchanged. The original receiver,
pins and expected outcomes are untouched and the original evaluation stays
`NOT_EVALUATED`. The narrow R2 layer adds:

- a distinct synthetic R2 receiver identity, distinct issuer/key set and a
  fresh consumed replay digest that is disjoint from the original receiver;
- an A07 supplement (`coreguard.vf-model-a.a07-supplement/1`) carrying the
  fictional handoff preimage, R2 receiver pin, structured replay digest, and
  the separate A07b handoff id and digest; the pipeline requires the computed
  digest to equal the supplement and the receiver's consumed entry exactly,
  and requires A07b to be distinct and outside the consumed set;
- a run manifest (`coreguard.vf-model-a.r2-run-manifest/1`) pinning the R2
  receiver, supplement, upstream revision manifest, frozen baseline and case
  mapping, marking the original evaluation `NOT_EVALUATED` and naming the
  original fixture for lineage only;
- optional `--r2-manifest`, `--a07-supplement` and `--original-receiver`
  flags (with their SHA-256 pins) on `worksheet`, `evidence` and `evaluate`;
  `verify` revalidates the frozen R2 inputs when the freeze manifest carries
  an `r2` block. `worksheet` takes the A07 preimage from the pinned
  supplement and must yield all 33 `READY` entries.

Details, flags, fail-closed codes and boundaries are in
[`r2/README.md`](r2/README.md). The reference files under `r2/reference/`
are synthetic CoreGuard fixtures, not Vaultfire's final R2 bytes; the exact
artifacts still need to be agreed and frozen by both sides. R2 adds no paid
pilot or funding commitment.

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
