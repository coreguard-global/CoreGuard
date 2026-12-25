# VF-CG-03 — Independent Cross-Verification Conformance (synthetic, offline)

**Purpose:** a small, reviewable conformance fixture for Vaultfire/CoreGuard-style independent cross-verification. Two parties can run independent verifiers over the same pinned inputs and compare named decisions.

**Status:** synthetic/offline/format-only. No Vaultfire integration, no live wallets, no real funds, no customer data, no credentials, no network calls, no production claim.

## Gaps this fixture closes (explicit)
1. **External manifest pin:** verifier requires `--expected-manifest-sha256 <sha256:...>` (fail-closed on missing/mismatch). Manifest SHA-256 is verified before loading authority stores.
2. **Context-bound evaluation clock:** `publicContext.agreedEvaluationTime` is fixed by agreement; cases must use it. Mismatch => `HOLD/INVALID_CONTEXT`.
3. **Authority source + status sequence:** store must declare expected authority source (`vaultfire:authority:synthetic:v1`) and a valid integer `statusSequence >= 1`; record binding (recordId/mandateId/revision) is checked. Source/sequence/binding failure => `HOLD/UNVERIFIABLE_STATUS`.

## Decision table (10 cases)
| Case | Expected |
|---|---|
| invoice preparation match (fresh active authority) | `MATCH / ALL_FIELDS_MATCH_WITH_FRESH_ACTIVE_AUTHORITY` (review input only) |
| recipient/payee mismatch | `HOLD / MISMATCH` |
| amount mismatch | `HOLD / MISMATCH` |
| intent mismatch | `HOLD / MISMATCH` |
| revoked authority (fresh window) | `HOLD / REVOKED_OR_EXPIRED` |
| stale authority status (>10s) | `HOLD / STALE_STATUS` |
| missing authority record | `HOLD / UNVERIFIABLE_STATUS` |
| expired before evaluation | `HOLD / REVOKED_OR_EXPIRED` |
| expiry boundary (`evaluationTime == expiresAt`) | `HOLD / REVOKED_OR_EXPIRED` (fail-closed) |
| authority source mismatch | `HOLD / UNVERIFIABLE_STATUS` |

## Run
```bash
node examples/vaultfire-vf-cg-03/verify.mjs
```

For independent cross-verification, pin the manifest hash from a trusted source:
`node examples/vaultfire-vf-cg-03/verify.mjs --require-manifest-pin --expected-manifest-sha256 <sha256:...>` (same for `verify.py`).

The verifier computes decisions from inputs (it does not read `expected` to decide). Manifest/file hashes are checked at runtime.

## Boundaries
- `MATCH` is a review input only. **MATCH != execution authorization != payment guarantee != settlement != delivery.**
- Unknown/ambiguous/stale/missing/invalid/source-mismatch/sequence-mismatch => `HOLD/UNVERIFIABLE` (fail closed).
- Synthetic/offline only. No real funds/wallets/credentials/data/network calls.
