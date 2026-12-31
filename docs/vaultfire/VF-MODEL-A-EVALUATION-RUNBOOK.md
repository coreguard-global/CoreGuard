# Vaultfire Model A - Ready-to-Run Evaluation Runbook (CoreGuard side)

Status: OPERATIONAL RUNBOOK (offline/synthetic). This runbook describes the CoreGuard-side evaluation path only. It does not claim a completed external evaluation, joint approval, production integration, funding, partnership, or commercial outcome.

## Boundary (read first)

- Model A is a synthetic/offline, non-executing evaluation.
- `REVIEW_ONLY` is not payment authorization, escrow release, settlement, or delivery proof.
- `VERIFIED != SAFE`.
- CoreGuard produces evidence and deterministic verification outputs; it does not consume Vaultfire's expected decisions.
- If an input or case cannot be verified, keep it rejected / `HOLD` / `NOT_EVALUATED` (do not manufacture evidence).

## Current repo state (what exists now)

- Receiver intake fixture (Vaultfire-authored, preserved byte-for-byte) and intake record/tests exist in the repo.
- Model A fixture + independent JS/Python verifiers exist:
  - `examples/vaultfire-model-a/verify.mjs`
  - `examples/vaultfire-model-a/verify.py`
  - `examples/vaultfire-model-a/build.mjs`
- Regression coverage: `test/integrations/vaultfire-model-a.test.mjs`

## Inputs (freeze before comparison)

1. Vaultfire receiver fixture bytes (already pinned by SHA-256 in intake record).
2. Vaultfire signed fictional attestation input (awaited from Vaultfire) + its raw-byte SHA-256.
3. Frozen receiver trust registry / accepted authority source used for verification.
4. Any manifest pin used for the evaluated package (external pin preferred).

## Step-by-step (when signed attestations are provided)

### 0) Work on a clean snapshot

- Use a clean worktree/commit snapshot.
- Record commit SHA and command outputs.

### 1) Verify raw bytes before parsing

- Compute SHA-256 of the received attestation file bytes and compare to the digest Vaultfire communicated.
- Do not parse or evaluate a file whose raw-byte digest does not match.

Example (PowerShell):

```powershell
Get-FileHash .\signed-attestations.json -Algorithm SHA256
```

### 2) Validate structure and verify signatures offline

- Validate against the agreed schema (`coreguard.vf-model-a.signed-attestations/1` when supplied by Vaultfire).
- Verify each signature against the frozen receiver trust registry.
- Confirm case mapping is one-to-one (34 cases). `A13` is the intentional missing-attestation negative case.
- Confirm `A01` and `A07b` have separate signatures because their `handoff_id` values are distinct.

If schema/signature/provenance checks fail: mark the input/case rejected or `NOT_EVALUATED` per the agreed matrix. Do not substitute synthetic pass results.

### 3) Run deterministic verifiers (CoreGuard side)

Compute the manifest SHA-256 from the evaluated package first (external pin):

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

Replace `<sha256:...>` with the real manifest digest (the pin must come from outside the package being evaluated).

### 4) Produce/freeze evidence package digest before comparison

- Build/freeze the evaluation evidence package from the verified inputs.
- Record the evidence-package SHA-256 digest and share/freeze it before seeing Vaultfire expected decisions.
- Keep the package immutable after digest freeze.

### 5) Parity and reproduction

- Confirm JS/Python reports are deterministic and byte-identical where the tooling emits reports.
- Re-run verification from the frozen package on a clean machine/snapshot.
- Keep all `MISMATCH` / `NOT_EVALUATED` outcomes visible.

Repo regression check (local):

    node --test test/integrations/vaultfire-model-a.test.mjs

### 6) Compare only after freeze

- Compare CoreGuard actual results against Vaultfire's separately held expected-outcome table only after the evidence-package digest is frozen.
- Record agreement and disagreement case-by-case.

## Evidence to retain

- Input file raw-byte SHA-256(s)
- Commit SHA / worktree snapshot identifier
- Verifier command outputs (JS/Python)
- Generated report artifact(s) and hashes
- Evidence-package hash (frozen before comparison)
- Parity result (JS/Python)
- Reproduction result
- Final case-by-case comparison table (after freeze)

## Explicit non-claims

- No claim of completed Vaultfire external evaluation until signed attestations are evaluated and comparison is reproduced.
- No claim of joint approval.
- No claim of production readiness, payment authority, settlement, delivery, or security audit.
- No claim of funding/partnership/adoption/customer outcome from this runbook.
