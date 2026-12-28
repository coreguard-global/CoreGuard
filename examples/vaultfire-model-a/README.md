# Vaultfire Model A — Synthetic Acceptance Fixture (CoreGuard proposal, hardened)

**Status:** CoreGuard-side synthetic/offline evaluation package. **PROPOSED — NOT JOINTLY APPROVED.** Not a Vaultfire integration, not a joint specification, not production.

Scoping document: `docs/vaultfire/CG-VF-MODEL-A-SCOPE-v0.1.md` (see §11 hardening addendum).

## Files and trust boundaries

| File | Role |
|---|---|
| `bundle.json` | Submitted evidence cases (27 synthetic cases, A01–A11b incl. variants) |
| `receiver-expectations.json` | **Receiver-held** expectations (including the expected prepared-artifact digest and authorized preparer identity), accepted authority sources, expected authority sequences, consumed replay digests — separate fixture, simulated independence (see Limitations) |
| `jcs-vectors.json` | Hand-specified canonicalization conformance vectors (restricted profile) |
| `verify.mjs` / `verify.py` | Independent JS/Python verifiers (strict parser + restricted canonicalizer) |
| `downstream-consumer.mjs` / `downstream_consumer.py` | Synthetic downstream consumer proving a `REVIEW_ONLY` receipt can never authorize payment/escrow/settlement/delivery |

## Canonicalization profile (precise, enforced)

`CG-VF-MA-JCS-PROFILE/1` — a **restricted** profile, **not** a claim of full RFC 8785 conformance:

- Values: `null`, booleans, strings, safe integers, arrays, objects only.
- Fractions, exponents, `-0`, and integers outside ±9007199254740991 are **rejected** (`UNSUPPORTED_NUMBER` / `UNSAFE_INTEGER`).
- Object keys sorted by UTF-16 code units (RFC 8785 rule); string escaping follows ECMAScript JSON semantics; lone surrogates rejected.
- Strict JSON parsing rejects duplicate keys, invalid UTF-8, invalid Unicode escapes, and trailing data — in both verifiers.

## Run (JavaScript)

```bash
node examples/vaultfire-model-a/verify.mjs
```

## Run (Python)

```bash
python examples/vaultfire-model-a/verify.py
```

## Rebuild fixture + manifest

```bash
node examples/vaultfire-model-a/build.mjs
```

With an **external** manifest pin (recommended for independent comparison): compute the SHA-256 of `manifest.json` in this directory and pass it via `--require-manifest-pin --expected-manifest-sha256 <sha256:value>`. The `--evaluation-mode` flag requires that external pin. A pin computed from this same directory is self-referential and is **not** independent verification — the trust anchor must come from outside the package (e.g. the evaluated commit). Both verifiers also accept `--report <path>` and write a deterministic machine-readable report (byte-identical across JS/Python).

## Cases

27 cases: A01 (`REVIEW_ONLY`) plus HOLD variants — A02, A03a, A03b, A04, A05, A05b (self-consistent altered artifact differs from the receiver-held expected digest), A06a–A06k (incl. source substitution, sequence rollback, positive-but-wrong sequence), A07 (structured replay digest), A07b (delimiter-stuffed id is a distinct key, `REVIEW_ONLY`), A08, A08b (stale authority), A09/A09b (financial-authority claims, incl. relabeled receipt — both `NO_FINANCIAL_AUTHORITY`), A10 (missing handoff id), A11 (evidence preparer differs from receiver-held expected preparer), A11b (preparation authority record names a different preparer).

The evaluation clock is synthetic and fixed (`publicContext.evaluationClock = SYNTHETIC_FIXED`, `evaluationTime = 1766188805`). It is not a wall clock or a distributed freshness guarantee.

## Limitations (explicit statuses)

- **TEST_EXECUTED:** restricted-profile canonicalization vectors (7) pass in JS and Python; strict-parser rejections tested.
- **NOT_VERIFIED:** full RFC 8785 conformance (fractions/exponents intentionally rejected by profile).
- **TEST_EXECUTED:** receiver-held expected artifact digest and authorized preparer identity bind the prepared artifact and preparer; mismatches fail closed with `EXPECTED_ARTIFACT_DIGEST_MISMATCH` / `PREPARER_MISMATCH` (A05b, A11, A11b).
- **NOT_PROVEN:** genuine external independence of receiver expectations — `bundle.json` and `receiver-expectations.json` ship in one synthetic package; separation proves binding to receiver-held values, not that a real external party held them.
- **NOT_BUILT:** live authority sources, Vaultfire/Ghostkey approval or integration, Go verifier for Model A, production deployment.
- **Receipt integrity precision:** receipt digests in this package are unkeyed SHA-256 checksums proving content consistency only — they are **not** digital signatures and prove neither issuer identity nor authenticity. Trusted issuer authentication requires a separately designed key/trust boundary (NOT_BUILT).
- **NOT_PERFORMED:** independent security audit/certification.
- `REVIEW_ONLY` is not payment authorization, escrow release, settlement, or delivery proof. `VERIFIED != SAFE`.
