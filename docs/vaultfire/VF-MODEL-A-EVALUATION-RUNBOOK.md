# Vaultfire Model A - Evaluation Runbook (CoreGuard side)

Status: OPERATIONAL RUNBOOK (offline/synthetic). This runbook covers the
CoreGuard-side evaluation path only. It does not claim a completed external
evaluation, joint approval, production integration, funding, partnership, or
commercial outcome.

## Boundary (read first)

- Model A is a synthetic/offline, non-executing evaluation.
- `REVIEW_ONLY` is not payment authorization, escrow release, settlement, or
  delivery proof.
- `VERIFIED != SAFE`.
- CoreGuard produces evidence and deterministic verification outputs; it does
  not consume Vaultfire's expected decisions.
- If an input or case cannot be verified, keep it rejected / `HOLD` /
  `NOT_EVALUATED` (do not manufacture evidence).

## Authoritative revision for the three-implementation path

The frozen v0.7 baseline (`examples/vaultfire-model-a/`) is unchanged and is
evaluated by its own baseline verifiers. The separate external-input revision
with JavaScript, Python and Go parity lives in
`examples/vaultfire-model-a-eval-v1/`. That directory is the authoritative
specification for the 34-case external-input evaluation; this runbook does
not replace it.

| Reference | Path |
|---|---|
| Revision specification | `examples/vaultfire-model-a-eval-v1/EVALUATION_REVISION.md` |
| Revision README and commands | `examples/vaultfire-model-a-eval-v1/README.md` |
| Regression instructions | `examples/vaultfire-model-a-eval-v1/REGRESSION.md` |
| External-input schema | `examples/vaultfire-model-a-eval-v1/external-input-schema-v1.json` |
| 34-case mapping | `examples/vaultfire-model-a-eval-v1/case-mapping-v1.json` |
| Actual-decision report schema | `examples/vaultfire-model-a-eval-v1/report-schema-v1.json` |
| Evidence pipeline | `examples/vaultfire-model-a-eval-v1/pipeline.mjs` |
| Independent evaluators | `examples/vaultfire-model-a-eval-v1/evaluate.mjs`, `evaluate.py`, `evaluate.go` |
| Baseline v0.7 package | `examples/vaultfire-model-a/` (frozen, untouched) |
| Receiver fixture (Vaultfire-authored) | `examples/vaultfire-model-a-receiver-fixture/receiver-expectations.json` |
| Receiver intake record | `examples/vaultfire-model-a-receiver-fixture/receiver-expectations.intake.json` |
| R2 frozen input set (Vaultfire-authored) | `examples/vaultfire-model-a-r2-fixture/` |
| R2 freeze record and verifier | `examples/vaultfire-model-a-r2-fixture/freeze-set.json`, `verify-r2-set.mjs` |

## Pinned values

The evaluation revision manifest is pinned out of band by the SHA-256 of its
`manifest.json` bytes. The manifest pins every revision file, the case mapping
and the report schema; the baseline manifest pins the frozen v0.7 package.

| Item | Value |
|---|---|
| Evaluation revision | `coreguard-vf-model-a-eval-v1` |
| Revision manifest SHA-256 | `sha256:681e8f483b316ad5b36fd2e8ce89fa5899b97ae6f116f9e22ce15d4f2a623e61` |
| Case mapping SHA-256 | `sha256:6167cd0913dba378218247a9d48917f5ef967350f97a24c0adc14ceff721cebb` |
| External-input schema SHA-256 | `sha256:540a38dbd65851bddca064505b6dd88f54a17d567bc635d6f1b098c482ec4d0c` |
| Report schema SHA-256 | `sha256:4e8a55137c1090880a576c3ba8cf93955d45baac8657eaa0b4380debe522c9db` |
| Frozen v0.7 baseline manifest SHA-256 | `sha256:30a9d2dd525dc593f01ade5a300d1f3572990ea8d1dd49b88c38201f8412ffff` |
| Receiver fixture SHA-256 | `sha256:a89353aba4adf0ac1f540e0b0dcf4e542a7f3717152e5c1112498eece95845e6` |
| Receiver fixture size | 1,996 bytes |

Earlier revision-manifest pins (for example
`sha256:5011ca859f9a619c823db6db26019af427cec678cd8ab62c594169f09097ed7f`,
`sha256:b72c2e974bdabea6440a7d76f328a5dc95d0ffd01dcd487667232d46942444ff` and
`sha256:f9f582e9e2fb255c4278de5e0743ff7db0cf44494bb50f5ff398d7e9759fd4e6`)
are superseded by the current revision manifest pin above. The case-mapping
pin and receiver fixture pin are unchanged. Confirm the pins from the evaluated commit:

```text
sha256sum examples/vaultfire-model-a-eval-v1/manifest.json
sha256sum examples/vaultfire-model-a-eval-v1/case-mapping-v1.json
sha256sum examples/vaultfire-model-a-eval-v1/external-input-schema-v1.json
sha256sum examples/vaultfire-model-a-eval-v1/report-schema-v1.json
sha256sum examples/vaultfire-model-a/manifest.json
sha256sum examples/vaultfire-model-a-receiver-fixture/receiver-expectations.json
```

The receiver fixture is intake only so far. CoreGuard has not executed the
evaluators on it, built the 34-case external evidence package, frozen
evidence, or compared decisions against Vaultfire's separately held
expected-outcome table.

## Inputs (freeze before comparison)

1. Vaultfire receiver fixture bytes: already frozen and preserved byte-for-byte
   at the path above. Do not reserialize it; use the exact raw bytes.
2. Unsigned payload worksheet generated from the pinned pipeline and sent to
   Vaultfire, then the Vaultfire signed fictional attestation input file plus
   its raw-byte SHA-256 (awaited from Vaultfire).
3. The frozen revision manifest pin and the pinned case mapping above.
4. Vaultfire's separately held expected-outcome table, supplied only after the
   evidence package and its digest are frozen.

## Signed-attestation input contract

The evidence builder accepts a strict JSON document with schema
`coreguard.vf-model-a.signed-attestations/1`. Allowed top-level keys are
`schema`, `receiver_fixture_sha256`, `attestations`, and optional `note`.
`receiver_fixture_sha256` must equal the receiver fixture pin above. Any
`expected`, `expected_decision`, `expected_reason`, `expected_outcome`, or
`expected_outcomes` key anywhere in the input is rejected
(`EXPECTED_OUTCOME_IN_INPUT`).

Each entry in `attestations` has exactly these keys:

```json
{
  "alg": "Ed25519",
  "case_id": "A01",
  "issuer_id": "vf-rx-synthetic-issuer-1",
  "kid": "vf-rx-test-k2",
  "payload": {
    "artifact_digest": "sha256:6bf2ad8d53d235da16c30e54a6ac936740e27bf70d2f81b04ea1c630c4bdc976",
    "handoff_id": "vf-handoff-VF-CG-RX-4817-A01",
    "handoff_mandate_id": "vf-synthetic-handoff-40",
    "issued_at": 1799999999,
    "preparer_id": "vf-synthetic-preparer-23",
    "preparation_mandate_id": "vf-synthetic-prep-39",
    "request_id": "VF-CG-RX-4817",
    "review_recipient_id": "vf-synthetic-reviewer-12",
    "revision": 4
  },
  "signature": "<standard base64 of 64 raw Ed25519 bytes>"
}
```

- `alg` must be `Ed25519`.
- `issuer_id`, `kid` and `alg` must match an `ACTIVE` entry in the receiver's
  frozen `trustedIssuers` registry.
- The signature is over the RFC 8785 (JCS) canonical JSON UTF-8 bytes of the
  nine-field `payload` shown above, in that exact field set: `artifact_digest`,
  `handoff_id`, `handoff_mandate_id`, `issued_at`, `preparer_id`,
  `preparation_mandate_id`, `request_id`, `review_recipient_id`, `revision`.
  It is not a signature over the outer file, the `payload_digest`, or a
  reserialized document.
- The issuer public key is strict standard base64 of exactly 32 raw Ed25519
  bytes (`^[A-Za-z0-9+/]{43}=$`). The signature is strict standard base64 of
  exactly 64 raw Ed25519 bytes (`^[A-Za-z0-9+/]{86}==$`). The check is the
  shape regex plus exact decoded byte length plus decode/re-encode round-trip
  equality (`decodeStrictBase64`). Non-canonical padding bits are rejected
  even when the regex and decoded bytes match; tests cover this for both keys
  and signatures. URL-safe base64, PEM/DER, whitespace inside the value,
  wrong lengths and small-order public keys are rejected.
- `attestations` has exactly one entry for each of the 34 mapped case IDs
  except `A13`, which is the intentional missing-attestation negative case
  (33 entries total). `A01` and `A07b` need separate signatures because their
  `handoff_id` values differ. `A13b`, `A13c` and `A13d` are derived by the
  builder from valid signed payloads as untrusted-issuer, tampered-signature
  and mismatched-payload negative cases.
- Each `payload` must equal the deterministic case plan the evidence builder
  derives from the frozen receiver fixture and case mapping. The plan uses
  `issued_at = receiverClock.evaluationTime - 1` and, unless a case changes it,
  `handoff_id = "vf-handoff-" + request_id + "-" + case_id`. Exceptions:
  `A07` must use a `handoff_id` whose structured replay digest is in the
  receiver's `consumed_replay_digests`; `A07b` uses
  `review_recipient_id + "|" + request_id + "|" + revision + "|" + <A07 handoff_id>`;
  `A10` uses the empty string `""`; `A13` has no attestation entry. Only
  Vaultfire holds the A07 consumed handoff preimage, so it supplies that value
  for the worksheet (`--a07-handoff-id`); the builder rejects a payload that
  does not match the plan (`ATTESTATION_PAYLOAD_MISMATCH`).

The raw attestation-file SHA-256 is checked before parsing
(`ATTESTATIONS_PIN_MISMATCH`), and strict JSON parsing rejects duplicate keys,
invalid encodings and trailing data. For R2, the one-command driver in
`examples/vaultfire-model-a-r2-fixture/run-r2-evaluation.mjs` passes the R2
sidecar flags to all steps and records the freeze digest before compare.

## Unsigned payload worksheet (generate from code, do not hand-write)

The worksheet is derived by the pinned pipeline from the same case plan as the
evidence builder, using the receiver fixture and case mapping. Send it to
Vaultfire so they sign exact values instead of reconstructing the plan by
hand. It contains no signatures and no expected decisions.

```text
node examples/vaultfire-model-a-eval-v1/pipeline.mjs worksheet \
  --receiver examples/vaultfire-model-a-receiver-fixture/receiver-expectations.json \
  --receiver-sha256 sha256:a89353aba4adf0ac1f540e0b0dcf4e542a7f3717152e5c1112498eece95845e6 \
  --expected-revision-manifest-sha256 sha256:681e8f483b316ad5b36fd2e8ce89fa5899b97ae6f116f9e22ce15d4f2a623e61 \
  [--a07-handoff-id <A07 consumed handoff preimage>] \
  --out <new worksheet file>
```

Output: strict JSON with schema
`coreguard.vf-model-a.unsigned-payload-worksheet/1`, receiver and mapping
pins, `signing_instructions` (Ed25519, RFC 8785 JCS canonical UTF-8 of the
payload, strict signature base64, trusted `issuer_id`/`kid`, entry keys and
the receiver's `consumed_replay_digests`), and 33 `entries` in mapping order
(all mapped case IDs except `A13`).

- Without `--a07-handoff-id`, 31 entries are `READY` with their final
  nine-field `payload`. `A07` and `A07b` are `NEEDS_A07_HANDOFF_ID` with
  `payload: null` and the file says `complete: false`. The receiver fixture
  contains only the SHA-256 of the consumed replay identity, not its preimage.
- Vaultfire supplies the A07 `handoff_id` (a non-empty string whose structured
  replay digest is in `consumed_replay_digests`). Re-run the same command with
  `--a07-handoff-id <preimage>`: the pipeline validates the digest, derives the
  A07b delimiter-stuffed `handoff_id`, and writes all 33 payloads as `READY`
  with `complete: true`. A wrong preimage fails with
  `A07_CONSUMED_HANDOFF_INVALID` and writes nothing.
- Vaultfire signs the 33 READY payloads exactly as given, without editing any
  field, and returns the signed-attestations JSON described in the contract
  above plus its raw-byte SHA-256. The tool refuses to overwrite an existing
  `--out` file (`OUT_FILE_EXISTS`).

## Separate VF-CG-02-R2 fixture/sidecar experiment

`VF-CG-02-R2` is a separate synthetic experiment; it never substitutes for the
original evaluation, which stays `NOT_EVALUATED`. The `/4` receiver schema, the
34-case mapping and all three evaluators stay unchanged. The narrow R2 layer
in `examples/vaultfire-model-a-eval-v1/r2/` binds the R2 receiver, the A07
supplement and the run manifest:

- distinct R2 fixture identity and issuer/key set, disjoint from the original;
- fresh consumed replay digest, disjoint from the original receiver;
- A07 supplement pinning the fictional preimage, R2 receiver pin, structured
  replay digest, and a distinct A07b handoff id/digest that is not consumed;
- run manifest pinning the R2 receiver, supplement, upstream revision
  manifest, frozen baseline and mapping, with original fixture lineage only.

The same six flags are optional and must be supplied together on `worksheet`,
`evidence` and `evaluate`:

```text
node examples/vaultfire-model-a-eval-v1/pipeline.mjs worksheet \
  --receiver <r2 receiver> --receiver-sha256 <r2 receiver pin> \
  --case-mapping examples/vaultfire-model-a-eval-v1/case-mapping-v1.json \
  --case-mapping-sha256 sha256:6167cd0913dba378218247a9d48917f5ef967350f97a24c0adc14ceff721cebb \
  --expected-baseline-manifest-sha256 sha256:30a9d2dd525dc593f01ade5a300d1f3572990ea8d1dd49b88c38201f8412ffff \
  --expected-revision-manifest-sha256 sha256:681e8f483b316ad5b36fd2e8ce89fa5899b97ae6f116f9e22ce15d4f2a623e61 \
  --r2-manifest <r2 run manifest> --r2-manifest-sha256 <its pin> \
  --a07-supplement <A07 supplement> --a07-supplement-sha256 <its pin> \
  --original-receiver examples/vaultfire-model-a-receiver-fixture/receiver-expectations.json \
  --original-receiver-sha256 sha256:a89353aba4adf0ac1f540e0b0dcf4e542a7f3717152e5c1112498eece95845e6 \
  --out <new worksheet file>
```

With R2 flags, `worksheet` takes the A07 preimage from the pinned supplement and
must produce all 33 entries `READY`. A13 is unsigned by design: it has no
attestation entry and no commitment entry, and it stays in the 34-case report
and comparison as the missing-attestation negative case (evaluated `HOLD` /
`ISSUER_ATTESTATION_MISSING`), never dropped. The supplement preimage and its
A07b derived id must stay distinct. `evaluate`
froze the supplement, run manifest and original receiver (lineage) into the
freeze manifest and records an `r2` block; `verify --rerun` checks them again.

Vaultfire's actual four-file R2 freeze set is stored byte-for-byte at
`examples/vaultfire-model-a-r2-fixture/`:

| Item | Bytes | SHA-256 |
|---|---:|---|
| `receiver-expectations.json` | 2,035 | `sha256:881ef97ce8f63fe8a796b3ef2479ea740c08e214d8bc66c72abac7c555cb4527` |
| `a07-supplement.json` | 605 | `sha256:b2b453b5e130fa36adc693ac54bd94e7b738b9cce37d8639a383fba307a9b966` |
| `r2-run-manifest.json` | 1,083 | `sha256:d28756346c00533ec904f4e02b8ea1a8116c428050851d00cb2a91f502809ea1` |
| `signer-contract.json` | 1,213 | `sha256:d276be31947b7b6bb36f4eb3aff6b7af28e02a07ade0a8d04bd85d6e6d8e090d` |

The run manifest pins the upstream revision manifest
`sha256:681e8f483b316ad5b36fd2e8ce89fa5899b97ae6f116f9e22ce15d4f2a623e61`
at commit `670c5c9a1eacb851ee0b2377360e47f69fb1ca65` (23 listed files), the
baseline, the mapping and the original receiver lineage. Do not edit the
manifest-listed eval-v1 files: keeping them frozen preserves that upstream pin.
The separate R2 verifier lives outside that manifest:

```text
node examples/vaultfire-model-a-r2-fixture/verify-r2-set.mjs
```

It checks all four raw-byte pins before parsing, all 23 upstream manifest
files, the unchanged baseline/mapping/original receiver, R2 identity, issuer
and replay separation, A07/A07b digests, signer-contract issuer/key/hash
bindings, the worksheet bytes, the canonical payload commitment, and it
regenerates the worksheet from the pinned `pipeline.mjs` and requires
byte-identical output. The code-derived 33-entry worksheet is
`examples/vaultfire-model-a-r2-fixture/unsigned-payload-worksheet.json`
(21,982 bytes, pin
`sha256:a377780b85e4065a2b6d56f317dc68f8be445954879b0fb2945732fa99739ecc`),
with all 33 entries `READY`; `A13` has no attestation entry and no commitment
entry and stays in the 34-case report and comparison as the missing-attestation
negative case (evaluated `HOLD` / `ISSUER_ATTESTATION_MISSING`), never dropped.
The payload
commitment is `payload-commitment.json` (6,092 bytes, pin
`sha256:fcc6ec2fd9786c51235258ce3792572f74e6bdc4f409616279bf117b0f046755`;
set digest
`sha256:07ff5c57379b5de3ab5f2be391781a8c00ebbf9f96abfe5f4c2155d401c5b330`),
derived with the strict RFC 8785 (JCS) module as documented in
`examples/vaultfire-model-a-r2-fixture/COMMITMENT.md`. The freeze record is
`freeze-set.json` (3,808 bytes, pin
`sha256:9b3dae9211fdc4017395b7856532577b45168bf24c3b3db2809ed56e04afa30c`).
`examples/vaultfire-model-a-r2-fixture/STATUS.md` tracks the separate
Ready / Signed / Evaluated / Compared / Frozen layers and the commit lineage.

`A13` has no attestation entry and no payload commitment entry, but it stays
visible in the 34-case report and comparison as the missing-attestation
negative case (`HOLD` / `ISSUER_ATTESTATION_MISSING`).
Vaultfire's signed fictional attestation bytes have not been supplied yet; the
files under `r2/reference/` remain CoreGuard synthetic contract examples, not
Vaultfire data. See `examples/vaultfire-model-a-r2-fixture/README.md` and
`r2/README.md` for the full fail-closed code list and boundaries.

## Step-by-step (when signed attestations are provided)

For the R2 path only, `examples/vaultfire-model-a-r2-fixture/run-r2-evaluation.mjs`
runs verify set → `evidence` → `evaluate` → `verify --rerun` → `compare` in one
fail-closed command and writes a run record. Required incoming pins and checks
are in `examples/vaultfire-model-a-r2-fixture/CHECKLIST.md`.
The expected-outcome file is hashed at intake without parsing or logging, its
pin is re-checked immediately before compare, the verified bytes are locked to
`expected-outcomes.locked.json` in the run directory, and compare reads only
that locked copy. Changing the file before compare fails with
`R2R_EXPECTED_CHANGED`. The runner path is tested end-to-end on an ephemeral
synthetic R2 fixture; the frozen R2 run itself still waits for Vaultfire's
signed attestations and expected-outcome table.

### 0) Work on a clean snapshot

- Use a clean worktree at a pinned commit.
- Record the commit SHA and command outputs.
- Confirm every pin in the table above matches the files in that snapshot.

### 1) Intake the raw receiver fixture (no reserialization)

Verify the incoming file bytes directly and compare the digest to the pin
Vaultfire communicated:

```powershell
Get-FileHash .\examples\vaultfire-model-a-receiver-fixture\receiver-expectations.json -Algorithm SHA256
```

If the file travelled as base64, use the pipeline intake mode (strict
canonical base64 after removing ASCII whitespace, checked by decode/re-encode
round-trip equality; the SHA-256 is checked over the decoded bytes before
parsing and the exact bytes are stored):

```text
node examples/vaultfire-model-a-eval-v1/pipeline.mjs intake \
  --role receiver-expectations \
  --input <path/to/receiver-fixture-transport> --encoding base64 \
  --sha256 sha256:a89353aba4adf0ac1f540e0b0dcf4e542a7f3717152e5c1112498eece95845e6 \
  --out-dir <new intake directory>
```

### 2) Build the 34-case external evidence package

Use the signed-attestation file Vaultfire supplies, its raw-byte pin, and the
receiver fixture raw bytes (do not edit or reserialize either file):

```text
node examples/vaultfire-model-a-eval-v1/pipeline.mjs evidence \
  --receiver examples/vaultfire-model-a-receiver-fixture/receiver-expectations.json \
  --receiver-sha256 sha256:a89353aba4adf0ac1f540e0b0dcf4e542a7f3717152e5c1112498eece95845e6 \
  --attestations <path/to/signed-attestations.json> \
  --attestations-sha256 <sha256 from Vaultfire> \
  --expected-revision-manifest-sha256 sha256:681e8f483b316ad5b36fd2e8ce89fa5899b97ae6f116f9e22ce15d4f2a623e61 \
  --out-dir <new evidence directory>
```

The builder checks pins before parsing, verifies every signature and receiver
binding, checks each planned payload, rejects expected-outcome keys, and prints
`EVIDENCE PACKAGE: OK` and `EVIDENCE: sha256:...`. No expected decisions are
read. If any check fails, stop and keep the input rejected or the case
`NOT_EVALUATED`; do not substitute synthetic results.

### 3) Run the three implementations and freeze the evidence

Run the deterministic evaluators through the pipeline. JavaScript, Python and
Go must produce byte-identical reports; Go is mandatory in the dedicated CI
jobs (`REQUIRE_GO=1`).

```text
node examples/vaultfire-model-a-eval-v1/pipeline.mjs evaluate \
  --receiver examples/vaultfire-model-a-receiver-fixture/receiver-expectations.json \
  --receiver-sha256 sha256:a89353aba4adf0ac1f540e0b0dcf4e542a7f3717152e5c1112498eece95845e6 \
  --evidence <evidence directory>/evidence-package.json \
  --evidence-sha256 <sha256 printed by the evidence step> \
  --expected-revision-manifest-sha256 sha256:681e8f483b316ad5b36fd2e8ce89fa5899b97ae6f116f9e22ce15d4f2a623e61 \
  --out-dir <new freeze directory>
```

The command prints `FREEZE: sha256:...` and writes `freeze-manifest.json`
plus `freeze-manifest.sha256`. Record and share the freeze digest before any
comparison with Vaultfire's expected-outcome table. Keep the frozen directory
immutable.

### 4) Verify and reproduce the frozen package

```text
node examples/vaultfire-model-a-eval-v1/pipeline.mjs verify \
  --freeze-dir <freeze directory> \
  --expected-freeze-sha256 <freeze pin from step 3> --rerun
```

Expected lines: `REPRODUCED: report bytes identical (parity
javascript+python+go)` and `FREEZE VERIFIED`. The canonical freeze path
refuses `--replay-store` (`REPLAY_STORE_NOT_ALLOWED_IN_FREEZE`); cross-restart
replay is tested with the evaluators directly.

### 5) Compare only after freeze

Compare the frozen actual-decision report against Vaultfire's separately held
expected-outcome table only after the evidence/freeze digest is shared:

```text
node examples/vaultfire-model-a-eval-v1/compare.mjs \
  --report <freeze directory>/outputs/report.json \
  --expected-outcomes <Vaultfire expected-outcomes.json> \
  --out <comparison report path>
```

Comparison keeps every `MISMATCH`, `MISSING_*`, `BINDING_MISMATCH` and
`NOT_EVALUATED` row visible. Exit `0` only when all mapped cases match; exit
`1` when any row does not match; exit `2` for an invalid report/table or a
receiver-digest binding mismatch. Python comparison takes the same flags.

### 6) Baseline v0.7 verifier path (unchanged)

The frozen baseline package keeps its own pinned verifiers; they are not
mixed with the external-input revision. Compute the manifest SHA-256 from the
evaluated commit first (external pin):

```powershell
Get-FileHash .\examples\vaultfire-model-a\manifest.json -Algorithm SHA256
```

JS verifier (external manifest pin required by default):

```bash
node examples/vaultfire-model-a/verify.mjs --expected-manifest-sha256 <sha256:...>
```

Python verifier:

```bash
python3 examples/vaultfire-model-a/verify.py --expected-manifest-sha256 <sha256:...>
```

Replace `<sha256:...>` with the real baseline manifest digest
`sha256:30a9d2dd525dc593f01ade5a300d1f3572990ea8d1dd49b88c38201f8412ffff`
(the pin must come from outside the package being evaluated).

### 7) Regression checks

From the repository root:

```text
REQUIRE_GO=1 GO=go node examples/vaultfire-model-a-eval-v1/run.mjs
node --test test/integrations/vaultfire-model-a.test.mjs
```

`run.mjs` must end with `EVAL-V1-REGRESSION: OK (0 failure(s))`. It covers
JS/Python/Go parity, evidence freeze, freeze verification and reproduction.

## Result layers (keep separate)

1. Input acceptance (raw-byte pins and schemas checked before parsing).
2. Per-case actual decisions and reason codes (`REVIEW_ONLY`, `HOLD`,
   `NOT_EVALUATED`).
3. JS / Python / Go report parity (byte-identical reports).
4. Comparison against Vaultfire's separately held expected-outcome table.
5. Independent reproduction from the frozen inputs (`verify --rerun`).
6. `REVIEW_ONLY` presentation-for-review status only — never payment,
   approval, escrow, settlement or delivery authority.

One layer does not prove another. Do not collapse these layers into a single
pass/fail number that hides `HOLD` or `NOT_EVALUATED` rows.

## Evidence to retain

- Raw input file SHA-256 values (receiver fixture and signed attestations)
- Commit SHA / worktree snapshot identifier
- Revision manifest pin, case-mapping pin, schema pins and baseline pin
- Evidence package digest (`EVIDENCE: sha256:...`)
- Freeze manifest digest and sidecar (`freeze-manifest.sha256`)
- Generated report artifact and its hash
- JS / Python / Go parity result and independent reproduction output
- Case-by-case comparison table (created only after the freeze)

## Explicit non-claims

- No claim of completed Vaultfire external evaluation until Vaultfire's signed
  fictional attestations are evaluated and the comparison is reproduced.
- No claim of joint approval, partnership, funding, adoption or a customer
  outcome.
- No claim of production readiness, payment authority, settlement, delivery,
  trusted time, production key custody or security audit.
- No claim that CoreGuard authored Vaultfire's expected-outcome table.
