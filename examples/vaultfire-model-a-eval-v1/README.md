# Model A evaluation revision v1 — external inputs

This folder is the separately pinned evaluation revision for the Vaultfire
Model A evaluation. It consumes Vaultfire's external receiver fixture and
external evidence package, checks them against out-of-band pins, and emits an
actual-decision report with `NOT_EVALUATED` preserved. The expected-outcome
table stays with Vaultfire and is never read by the evaluator.

Status: synthetic/offline reference, proposed and not jointly approved. No
payment, approval, escrow, settlement, delivery or production authority. The
frozen v0.7 baseline in `examples/vaultfire-model-a/` is untouched.

Start here:

- `EVALUATION_REVISION.md` — revision pin, scope and boundaries.
- `external-input-schema-v1.json` — input contract with types, required
  fields, canonicalization/hash rules and binding rules.
- `case-mapping-v1.json` — 34-case one-to-one mapping.
- `report-schema-v1.json` and `report-example-v1.json` — actual report shape
  and synthetic example.
- `REGRESSION.md` — reproducible commands and required regressions.
- `pipeline.mjs` — evaluation evidence pipeline: raw/base64 intake with
  SHA-256 checked before parsing, published-schema validation without
  editing bytes, signed-attestation evidence builder, deterministic
  JS/Python/Go parity evaluation, evidence freeze manifest, and freeze
  verify/reproduce.

The evaluator CLI also takes `--expected-revision-manifest-sha256 <pin>`
(required; verifies the pinned evaluation manifest) and optional
`--replay-store <path>` (persists accepted replay digests across runs).
`pipeline.mjs evaluate` rejects `--replay-store`
(`REPLAY_STORE_NOT_ALLOWED_IN_FREEZE`): cross-restart replay stays an
independent evaluator-level test, and canonical freezes reproduce with the
same in-run replay state under `verify --rerun`.
Ed25519 issuer keys use one strict format in all three implementations: base64
of exactly 32 raw public-key bytes. Invalid keys, small-order points and
malformed signatures are rejected with the same codes in JS, Python and Go.

Run the evaluation evidence pipeline on the committed synthetic fixture:

```text
node examples/vaultfire-model-a-eval-v1/pipeline.mjs evaluate \
  --receiver examples/vaultfire-model-a-eval-v1/synthetic-fixture/receiver-expectations.json \
  --receiver-sha256 <receiver fixture pin> \
  --evidence examples/vaultfire-model-a-eval-v1/synthetic-fixture/evidence-package.json \
  --evidence-sha256 <evidence package pin> \
  --expected-revision-manifest-sha256 <evaluation manifest pin> \
  --out-dir <new output directory>
```

It prints `FREEZE: sha256:...` and writes `freeze-manifest.json` plus
`freeze-manifest.sha256`. Verify and reproduce a frozen package with:

```text
node examples/vaultfire-model-a-eval-v1/pipeline.mjs verify \
  --freeze-dir <freeze directory> \
  --expected-freeze-sha256 <freeze pin> --rerun
```

`pipeline.mjs intake --role receiver-expectations --input <file> --encoding base64 --sha256 <pin> --out-dir <dir>`
decodes strict base64, verifies the SHA-256 of the decoded bytes before JSON
parsing, validates the published schema without modifying the bytes, and
stores the exact original bytes. See `EVALUATION_REVISION.md` and
`REGRESSION.md` for all modes and failure rules.

`pipeline.mjs evidence --receiver <file> --receiver-sha256 <pin> --attestations <file> --attestations-sha256 <pin> --expected-revision-manifest-sha256 <pin> --out-dir <new dir>`
builds the 34-case external evidence package from Vaultfire signed fictional
attestations. The attestations input is strict JSON with schema
`coreguard.vf-model-a.signed-attestations/1`, `receiver_fixture_sha256`, and an
`attestations` array containing exactly one entry for each mapped case except
`A13`. Each entry has `case_id`, `issuer_id`, `kid`, `alg` (`Ed25519`), the
nine-field issuer `payload`, and a strict standard-base64 Ed25519 `signature`
over the canonical JSON (RFC 8785) bytes of that payload. The tool verifies
pins before parsing, validates schemas, verifies every signature against the
receiver's ACTIVE `trustedIssuers`, checks that each payload matches the
deterministic case plan, verifies that `A07`'s `handoff_id` hashes to a
receiver `consumed_replay_digests` entry, rejects any `expected` /
`expected_decision` / `expected_reason` key, and only then writes
`evidence-package.json` plus `evidence-package.sha256`. `A13` is written with
`issuer_attestation: null`; `A13b`, `A13c` and `A13d` are derived from valid
signed payloads as untrusted-issuer, tampered-signature and mismatched-payload
negative cases. Vaultfire's actual signed attestation bytes have not been
supplied yet; tests use an ephemeral test-only key and never claim to be
Vaultfire signatures. Strict key and signature Base64 is enforced by shape
regex, exact decoded length and decode/re-encode round-trip equality, so
non-canonical padding bits are rejected even when the decoded bytes match.

`pipeline.mjs worksheet --receiver <file> --receiver-sha256 <pin> --expected-revision-manifest-sha256 <pin> --out <new file> [--a07-handoff-id <preimage>]`
derives the unsigned payload worksheet (`coreguard.vf-model-a.unsigned-payload-worksheet/1`)
from the same case plan as the evidence builder, using the pinned receiver
fixture and case mapping. It emits 33 entries in mapping order (all cases
except `A13`) with the nine-field `payload` for each `READY` entry. `A07` and
`A07b` depend on the consumed handoff preimage held by Vaultfire: without
`--a07-handoff-id` they are listed as `NEEDS_A07_HANDOFF_ID` with `payload:
null` and `complete: false`; with the preimage (validated against the
receiver's `consumed_replay_digests`) all 33 payloads are `READY` and
`complete: true`. The worksheet contains no signatures and no expected
decisions; Vaultfire signs the READY payloads without editing any field.

For the separate VF-CG-02-R2 experiment, `worksheet`, `evidence` and
`evaluate` also accept optional R2 sidecar flags (`--r2-manifest`,
`--a07-supplement`, `--original-receiver` and their SHA-256 pins). They
validate the distinct R2 receiver identity and issuer, the fresh consumed
replay digest, the A07 supplement preimage and the unchanged baseline and
mapping pins; the original evaluation stays `NOT_EVALUATED`. See
[`r2/README.md`](r2/README.md).

Keep the result layers separate: input acceptance, per-case decisions, JS /
Python / Go report parity, comparison with Vaultfire's hidden expected-outcome
table, independent reproduction from frozen inputs, and that `REVIEW_ONLY` is
review presentation only. One layer does not prove another.

Run the offline regression:

```text
REQUIRE_GO=1 GO=go node examples/vaultfire-model-a-eval-v1/run.mjs
```

Expected final line: `EVAL-V1-REGRESSION: OK (0 failure(s))`. Omit
`REQUIRE_GO=1` only for a local run without Go; the dedicated CI jobs require
Go and fail instead of skipping it. `run.mjs` also runs `pipeline.mjs evaluate`
and `verify --rerun` under the same Go requirement, so Go parity is mandatory
for the pipeline itself in CI, not only for direct evaluator calls.
