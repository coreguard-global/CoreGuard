# VF-CG-02 v2 — format-only joint-test bundle (synthetic, offline)

This folder is a **synthetic, offline, format-only** bundle prepared for a small Vaultfire x CoreGuard interoperability discussion.

It does **not** claim a joint execution with Vaultfire, no live funds, no wallets, no customer data, no credentials, and no integration access.

## What it covers (the 3 cases)

1. **Exact match** — approved preparation matches the committed context -> `PASS / MATCH` (a policy input, not authorization by itself).
2. **Changed payee** — prepared record differs from the approved commitment (V-7 -> V-8) -> `HOLD / MISMATCH_OR_INVALID_EVIDENCE` (fail closed).
3. **Revoked or expired mandate before preparation** — mandate revoked/expired before the preparation step -> `HOLD / MANDATE_REVOKED_OR_EXPIRED` (fail closed).

## Public context fields (binds what Vaultfire asked to make explicit)

The bundle binds: `protocolVersion`, `syntheticInstance`, `chainDomain`, `mandateRevision`, `operation`, `approvedExecutor`, and `evaluationEpoch` (see `bundle.json` / `wire-format-v2.schema.json`).

## Canonicalization / hashes

- Object canonicalization for signed/hashed objects: **RFC 8785 JCS** (canonicalize the JSON object, then UTF-8 bytes, then SHA-256 where a digest is required).
- Signing payload: **RFC 8785 JCS** of the statement body with the signature field excluded.
- Published file hash (`manifest.json`): **SHA-256 over the raw published file bytes as stored** (no reformatting).



## Trust anchor note

This v2 bundle is **format-only** (no cryptographic proof artifact, no new trust anchor). It references the published v1 sample's trust anchor/file hashes for context only; do not treat the v1 trust anchor as a v2 trust anchor. A cryptographic v2 proof bundle would require its own trust anchor and canonical signed artifacts.
## Verify

```bash
node examples/vaultfire-vf-cg-02-v2/verify.mjs
```

## Boundary

Synthetic/offline/format-only. `VERIFIED != SAFE`. Missing/unknown/invalid evidence and reused/expired/revoked authorization must hold the mock handoff. A grant-scope check does not establish a hidden amount is within a treasury budget; a local replay check is not cross-system single-use protection.
