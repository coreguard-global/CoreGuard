# VF-CG-02 v3 - Pinned Synthetic Authority-Lifecycle Fixture (synthetic, offline)

**Independent Evaluation of a Pinned Synthetic Authority-Lifecycle Fixture.**

This folder is a **synthetic, offline, format-only** bundle for a small Vaultfire x CoreGuard review exercise.
It does **not** claim a joint execution, a security audit, production verification, or any real-world authorization.

## What this fixture demonstrates

- A fixed synthetic `evaluationTime` (preparation reference) - not a local device clock.
- Separate pinned fictional **authority-status snapshots** (`authority-status-active.json`, `authority-status-revoked.json`) identified by synthetic `mandateId`, `mandateRevision`, and `statusSequence`. The fixture declares the authoritative store files; the verifier loads and resolves each case by recordId from the pinned store.
- **Runtime artifact integrity**: the verifier checks `manifest.json` SHA-256 hashes over raw file bytes before using any authority record. A tampered/missing/mismatched file fails closed as `HOLD / UNVERIFIABLE_STATUS` (the decision itself, not just an expected-label comparison).
- A verifier that **computes the decision independently from inputs** (it does not read `expected` to decide). The computed result is then compared to the expected label.
- An independent Python evaluator (`verify.py`) that recomputes the same cases without importing the JS verifier (differential check).

## Authority-history model (explicit)

To avoid contradictory same-time history, the active baseline and the isolated revocation are represented as **separate pinned snapshots** (separate store files), each authoritative only for its declared scenario within this fixture:
- `authority-status-active.json` (`scenario: active-baseline`, seq7 ACTIVE) — used by match/mismatch/stale/boundary/future/expiry/unknown cases.
- `authority-status-revoked.json` (`scenario: isolated-revocation`, seq8 REVOKED, same observedAt window as the active baseline; expiry still future) — used by the isolated revocation case.

This makes the revocation scenario explicit rather than inferring "latest record" from two same-timestamp records inside one ambiguous history.

## How the verifier uses the pinned store

- Verifies `manifest.json` and file SHA-256 hashes at runtime (raw bytes). If integrity fails: no case can produce MATCH; integrity failure is reported.
- Loads the declared authority store file (must be in the verified manifest).
- Rejects if the store is missing, not authoritative, or does not bind to the fixture identity (instance/mandateId/mandateRevision/source/schema).
- Resolves each case by `authorityStatusRecordId` **from the pinned store** (not from embedded case copies).
- Computes the decision from the pinned record + evaluation inputs, then compares to the expected label.
- Negative/tamper tests prove: tampered store file => manifest/integrity failure => `HOLD / UNVERIFIABLE_STATUS`; missing record => `HOLD / UNVERIFIABLE_STATUS`.

## Decision rules (illustrative, fixture-only)

- `HOLD / UNVERIFIABLE_STATUS`: missing reference, inconsistent identity/revision, unknown status, unrecognized source, observation later than `evaluationTime`, non-authoritative/missing record, or manifest/file integrity failure.
- `HOLD / REVOKED_OR_EXPIRED`: verified fixture status shows effective revocation at or before `evaluationTime`, or `evaluationTime >= expiry`.
- `HOLD / STALE_STATUS`: otherwise valid observation is older than `maxStatusAgeSeconds` (10 synthetic seconds). Exactly 10 seconds is within the illustrative window.
- `HOLD / MISMATCH`: fresh and otherwise eligible authority, but prepared intent differs from approved commitment.
- `MATCH / MATCH_POLICY_INPUT_ONLY`: fresh, eligible, matching authority+intent. **Policy input only - not execution authorization, not settlement, not delivery evidence.**

The 10-second max status age is an illustrative test parameter, not a Vaultfire production setting or a distributed freshness guarantee.

## Cases (8)

1. `case-1-exact-match` - fresh ACTIVE baseline snapshot, same observation window as case 3, intent matches -> `MATCH / MATCH_POLICY_INPUT_ONLY`
2. `case-2-intent-mismatch` - fresh ACTIVE, intent differs -> `HOLD / MISMATCH`
3. `case-3-isolated-revocation` - separate revoked snapshot (seq8), revocation effective before evaluation, expiry still future, same fresh observation window -> `HOLD / REVOKED_OR_EXPIRED`
4. `case-4-stale-active` - ACTIVE but observation older than 10s -> `HOLD / STALE_STATUS`
5. `case-5-boundary-freshness` - ACTIVE observed exactly 10s ago -> `MATCH / MATCH_POLICY_INPUT_ONLY`
6. `case-6-future-observation` - observation after evaluationTime -> `HOLD / UNVERIFIABLE_STATUS`
7. `case-7-unknown-authority` - missing authority record/reference in pinned store -> `HOLD / UNVERIFIABLE_STATUS`
8. `case-8-expiry-boundary` - evaluationTime == expiry -> `HOLD / REVOKED_OR_EXPIRED`

## Verify

```bash
node examples/vaultfire-vf-cg-02-v3/verify.mjs
python examples/vaultfire-vf-cg-02-v3/verify.py
```

## Canonicalization / hashes

- Object canonicalization for signed/hashed objects: RFC 8785 JCS (canonicalize JSON object, then UTF-8 bytes, then SHA-256 where a digest is required).
- Signing payload: RFC 8785 JCS of the statement body with the signature field excluded.
- Published file hash (`manifest.json`): SHA-256 over raw published file bytes as stored (no reformatting). The verifier enforces these hashes at runtime.

## Boundary

Synthetic/offline/format-only. No real signer, wallet, customer data, funding, integration, or public result. `VERIFIED != SAFE`. A match is a review input only; missing/unknown/invalid/stale/revoked/expired/contradictory/tampered evidence holds (fail closed).
