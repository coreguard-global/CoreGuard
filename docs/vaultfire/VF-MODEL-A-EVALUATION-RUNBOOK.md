# Vaultfire Model A - Ready-to-Run Evaluation Runbook (CoreGuard side)

Status: OPERATIONAL RUNBOOK (offline/synthetic). This runbook describes the CoreGuard-side evaluation path only. It does not claim a completed external evaluation, joint approval, production integration, funding, partnership, or commercial outcome.

## Boundary (read first)

- Model A is a synthetic/offline, non-executing evaluation.
- `REVIEW_ONLY` is not payment authorization, escrow release, settlement, or delivery proof.
- `VERIFIED != SAFE`.
- CoreGuard produces evidence and deterministic verification outputs; it does not consume Vaultfire's expected decisions.
- If an input or case cannot be verified, keep it rejected / `HOLD` / `NOT_EVALUATED` (do not manufacture evidence).

## Current repo state (what exists now)

- **Frozen v0.7 baseline fixture** (synthetic, unchanged): `examples/vaultfire-model-a/`
- **Evaluation v1 (external-input, JS/Python/Go parity) path**: `examples/vaultfire-model-a-eval-v1/`
  - `pipeline.mjs` (intake / evidence / evaluate / verify)
  - `evaluate.mjs`, `evaluate.py`, `evaluate.go` (independent evaluators)
  - `external-input-schema-v1.json`, `case-mapping-v1.json`, `report-schema-v1.json`, `manifest.json`
  - `EVALUATION_REVISION.md`, `REGRESSION.md`
- Receiver intake fixture (Vaultfire-authored, preserved byte-for-byte) and intake record/tests exist in the repo.
- Regression coverage exists in repo tests/CI (including eval-v1 mandatory Go parity workflow).

## Pinned evaluation revision (checked on main)

Checked main HEAD at time of this runbook update: `400eba86149b0a4797d394512d99866d93e803e6` (verify against current main before use).

| Artifact | SHA-256 (raw bytes) |
|---|---|
| Eval v1 revision manifest (`examples/vaultfire-model-a-eval-v1/manifest.json`) | `sha256:b72c2e974bdabea6440a7d76f328a5dc95d0ffd01dcd487667232d46942444ff` |
| Case mapping (`case-mapping-v1.json`) | `sha256:6167cd0913dba378218247a9d48917f5ef967350f97a24c0adc14ceff721cebb` |
| External input schema (`external-input-schema-v1.json`) | `sha256:540a38dbd65851bddca064505b6dd88f54a17d567bc635d6f1b098c482ec4d0c` |
| Report schema (`report-schema-v1.json`) | `sha256:4e8a55137c1090880a576c3ba8cf93955d45baac8657eaa0b4380debe522c9db` |
| Frozen v0.7 baseline manifest (`examples/vaultfire-model-a/manifest.json`) | `sha256:30a9d2dd525dc593f01ade5a300d1f3572990ea8d1dd49b88c38201f8412ffff` |
| Vaultfire receiver fixture (raw bytes, as received) | `sha256:a89353aba4adf0ac1f540e0b0dcf4e542a7f3717152e5c1112498eece95845e6` |

If any pin differs from the independently communicated pin, stop and resolve before evaluation.

## Inputs (freeze before comparison)

1. Vaultfire receiver fixture bytes (raw bytes; already pinned by SHA-256).
2. Vaultfire signed fictional attestation input (awaited) + its raw-byte SHA-256.
3. Frozen receiver trust registry / accepted authority source used for verification.
4. Revision manifest pin and case-mapping/schema pins (out of band).

## Signed attestation contract (eval-v1)

- Schema: `coreguard.vf-model-a.signed-attestations/1`
- Entry fields: `case_id`, `issuer_id`, `kid`, `alg`, `payload`, `signature`
- `alg`: `Ed25519`
- `payload` (exact 9 fields): `artifact_digest`, `handoff_id`, `handoff_mandate_id`, `issued_at`, `preparer_id`, `preparation_mandate_id`, `request_id`, `review_recipient_id`, `revision`
- Signature is over the canonical JSON (RFC 8785 / JCS) bytes of the payload.
- Public key: strict base64 of exactly 32 raw Ed25519 bytes (issuer must exist in receiver trust registry and be `ACTIVE`).
- Signature: strict standard base64 of exactly 64 Ed25519 bytes.
- Expected: 33 attestation entries; `A13` is intentional missing-attestation negative case (not a required signature). `A01` and `A07b` require separate signatures because `handoff_id` differs.

## Step-by-step (when signed attestations are provided)

### 0) Work on a clean snapshot

- Use a clean worktree/commit snapshot.
- Record commit SHA and command outputs.

### 1) Verify raw bytes before parsing

- Compute SHA-256 of received files (receiver fixture / signed attestation input) and compare to independently communicated digests.
- Do not parse or evaluate a file whose raw-byte digest does not match.

Example (PowerShell):

```powershell
Get-FileHash .\signed-attestations.json -Algorithm SHA256
```

### 2) Intake / schema validation (no byte mutation)

Use eval-v1 intake for raw or base64-transported inputs (verifies SHA-256 before parsing and validates schema without editing bytes):

```text
node examples/vaultfire-model-a-eval-v1/pipeline.mjs intake --role signed-attestations --input <file> --encoding raw --sha256 <sha256:...> --out-dir <dir>
```

If schema/signature/provenance checks fail: mark the input/case rejected or `NOT_EVALUATED` per the agreed matrix. Do not substitute synthetic pass results.

### 3) Build evidence package from signed attestations

```text
node examples/vaultfire-model-a-eval-v1/pipeline.mjs evidence --receiver <receiver.json> --receiver-sha256 <sha256:...> --attestations <signed-attestations.json> --attestations-sha256 <sha256:...> --expected-revision-manifest-sha256 <sha256:...> --out-dir <new-dir>
```

This verifies pins before parsing, validates schema, verifies every signature against receiver ACTIVE trusted issuers, checks payload-to-case-plan binding, rejects any expected-decision leakage keys, and writes `evidence-package.json` + `evidence-package.sha256`.

### 4) Evaluate (JS/Python/Go parity) and freeze

```text
node examples/vaultfire-model-a-eval-v1/pipeline.mjs evaluate --receiver <receiver.json> --receiver-sha256 <sha256:...> --evidence <evidence-package.json> --evidence-sha256 <sha256:...> --expected-revision-manifest-sha256 <sha256:...> --out-dir <new-output-dir>
```

The command emits deterministic reports, JS/Python/Go parity check, and freeze manifest (`freeze-manifest.json` + `freeze-manifest.sha256`). Record/freeze the digest before comparison.

### 5) Verify / reproduce frozen package

```text
node examples/vaultfire-model-a-eval-v1/pipeline.mjs verify --freeze-dir <freeze-dir> --expected-freeze-sha256 <sha256:...> --rerun
```

Re-run from frozen package on a clean snapshot. Keep all `MISMATCH` / `NOT_EVALUATED` outcomes visible.

### 6) Baseline fixture verifier (local reference only)

For the frozen synthetic v0.7 baseline fixture (not Vaultfire external signed input), use the pinned verifier commands:

```bash
node examples/vaultfire-model-a/verify.mjs --expected-manifest-sha256 <sha256:...>
```

```bash
python3 examples/vaultfire-model-a/verify.py --expected-manifest-sha256 <sha256:...>
```

Replace `<sha256:...>` with the real manifest digest from outside the evaluated package.

## Evidence to retain

- Input file raw-byte SHA-256(s)
- Commit SHA / worktree snapshot identifier
- Revision manifest / case-mapping / schema SHA-256 pins
- Verifier command outputs (JS/Python/Go parity)
- Generated report artifact(s) and hashes
- Evidence-package hash and freeze-manifest hash (frozen before comparison)
- Reproduction result
- Final case-by-case comparison table (after freeze)

## Explicit non-claims

- No claim of completed Vaultfire external evaluation until signed attestations are evaluated and comparison is reproduced.
- No claim of joint approval.
- No claim of production readiness, payment authority, settlement, delivery, or security audit.
- No claim of funding/partnership/adoption/customer outcome from this runbook.
