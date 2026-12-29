# Vaultfire Model A — Synthetic Acceptance Fixture (CoreGuard proposal, hardened)

**Status:** CoreGuard-side synthetic/offline evaluation package. **PROPOSED — NOT JOINTLY APPROVED.** Not a Vaultfire integration, not a joint specification, not production.

Scoping document: `docs/vaultfire/CG-VF-MODEL-A-SCOPE-v0.1.md` (see §11–§13 hardening addenda).

## Files and trust boundaries

| File | Role |
|---|---|
| `bundle.json` | Submitted evidence cases (32 synthetic cases, A01–A12 incl. variants) |
| `receiver-expectations.json` | **Receiver-held** expectations: expected request values, expected prepared-artifact digest and authorized preparer identity, accepted authority sources, expected authority sequences, consumed replay digests, and the receiver clock (`receiverClock`: `evaluationTime`, `maxEvidenceAgeSeconds`) — separate fixture, simulated independence (see Limitations) |
| `jcs-vectors.json` | Hand-specified canonicalization conformance vectors (restricted profile) |
| `verify.mjs` / `verify.py` | Independent JS/Python verifiers (strict parser + restricted canonicalizer) |
| `downstream-consumer.mjs` / `downstream_consumer.py` | Synthetic downstream consumer proving a `REVIEW_ONLY` receipt can never authorize payment/escrow/settlement/delivery |

## Canonicalization profile (precise, enforced)

`RFC 8785 (JCS) + unsafe-integer guard` — RFC 8785 JSON Canonicalization Scheme, with one explicit precision guard:

- Values: `null`, booleans, strings, numbers (IEEE 754 binary64, finite), arrays, objects.
- Number canonicalization follows ECMAScript `Number::toString` (RFC 8785): decimals and exponents are accepted and serialized canonically; `-0` normalizes to `0`.
- Integer tokens outside ±9007199254740991 are **rejected** (`UNSAFE_INTEGER`) to prevent silent precision loss (parser guard). Finite non-integer numbers / exponent-form numbers are accepted.
- NaN/Infinity are rejected (`UNSUPPORTED_NUMBER`).
- Object keys sorted by UTF-16 code units (RFC 8785 rule); string escaping follows ECMAScript JSON semantics; lone surrogates rejected.
- Strict JSON parsing rejects duplicate keys, invalid UTF-8, invalid Unicode escapes, and trailing data — in both verifiers.
- Object keys `__proto__`, `constructor`, and `prototype` are rejected anywhere in JSON input (`FORBIDDEN_KEY`) in both verifiers.

## Run (JavaScript and Python)

An **external manifest pin is required by default**. Both verifiers fail closed with `MANIFEST_PIN_REQUIRED` unless `--expected-manifest-sha256 <sha256:value>` is supplied. Compute the SHA-256 of `manifest.json` in this directory and pass it. **The pinned command below is the primary way to run either verifier; a run without the pin is not a verification run.**

```bash
node examples/vaultfire-model-a/verify.mjs --expected-manifest-sha256 <sha256:value>
python3 examples/vaultfire-model-a/verify.py --expected-manifest-sha256 <sha256:value>
```

The pin's trust anchor must come from **outside** the package (for example the evaluated commit or the review brief that carries the value). A pin computed from the same directory by the same reviewer is self-referential and is not independent verification.

`--unpinned-synthetic` is the only unpinned path. It is an explicit local-demo opt-in, prints that the external pin is NOT enforced, and must never be described as verification. `--evaluation-mode` keeps the pin mandatory. Both verifiers accept `--report <path>` and write a deterministic machine-readable report (byte-identical across JS/Python).

## Replay state

`consumed_replay_digests` in `receiver-expectations.json` is a static list supplied to the verifier. The verifier checks "is this digest in the list?" — it never mutates the receiver-held list.

For durable cross-run recording, pass `--replay-store <path>` to `verify.mjs`: accepted `REVIEW_ONLY` decisions are recorded to a local JSON store and rejected as `REPLAY_CONSUMED` on subsequent runs. **This is BUILT (local file-backed store)** — not distributed/HA/consensus.

Within a single bundle run (no store), the same fresh evidence evaluated twice still returns `REVIEW_ONLY` twice unless the digest is already in the static list (A07/A07b demonstrate this). The store provides cross-run consumption recording.

## Rebuild fixture + manifest

```bash
node examples/vaultfire-model-a/build.mjs
```

## Cases

32 cases: A01 (`REVIEW_ONLY`) plus HOLD variants — A02, A03a, A03b, A04, A05, A05b (self-consistent altered artifact differs from the receiver-held expected digest), A06a–A06k (incl. source substitution, sequence rollback, positive-but-wrong sequence), A07 (structured replay digest), A07b (delimiter-stuffed id is a distinct key, `REVIEW_ONLY`), A08, A08b (stale authority), A09/A09b (financial-authority claims, incl. relabeled receipt — both `NO_FINANCIAL_AUTHORITY`), A10 (missing handoff id), A11 (evidence preparer differs from receiver-held expected preparer), A11b (preparation authority record names a different preparer), A12 (evidence older than the receiver-held maximum evidence age → `HOLD/EVIDENCE_STALE`).

## Receiver-held clock and freshness

`evaluationTime` and `maxEvidenceAgeSeconds` are **receiver-held**: they live in `receiverClock` in `receiver-expectations.json` (schema `coreguard.vf-model-a.receiver-expectations/3`; bundle schema `coreguard.vf-model-a.bundle/4`). The verifier never reads them from `bundle.json`; values placed in the bundle have no effect. A missing, non-integer, or non-positive receiver clock fails closed with `RECEIVER_CLOCK_INVALID`.

The fixture receiver clock is fixed synthetic time (`source: receiver:configured-clock:synthetic-fixed`, `evaluationTime = 1766188805`, `maxEvidenceAgeSeconds = 120`). It is not a wall clock or a distributed freshness guarantee.

## Limitations (explicit statuses)

- **TEST_EXECUTED / VERIFIED (bundled vectors, JS+Python):** RFC 8785 (JCS) canonicalization is implemented and verified against 12 bundled conformance vectors (`jcs-vectors.json`) covering UTF-16 key ordering, string escaping, Unicode, literals, and RFC 8785 number formatting (decimals, exponents, `-0` normalization) per ECMAScript Number::toString. Both `verify.mjs` and `verify.py` produce identical canonical output. Integer tokens outside IEEE 754 safe-integer range are rejected (`UNSAFE_INTEGER`) as a precision-loss guard. This is implementation evidence, not third-party certification.
- **TEST_EXECUTED:** strict-parser rejections tested (duplicate keys, invalid UTF-8/BOM, bad escapes, trailing data, unsafe integers, non-ASCII digits, prototype-related keys).
- **TEST_EXECUTED:** receiver-held expected artifact digest, authorized preparer identity, and receiver clock (`receiverClock`) bind the evaluation; mismatches fail closed with `EXPECTED_ARTIFACT_DIGEST_MISMATCH` / `PREPARER_MISMATCH` / `EVIDENCE_STALE` (A05b, A11, A11b, A12), and missing or invalid receiver clock gives `RECEIVER_CLOCK_INVALID`.
- **TEST_EXECUTED:** external manifest pin is required by default (`MANIFEST_PIN_REQUIRED`); `--unpinned-synthetic` is the explicit local-demo opt-in and prints that the pin is not enforced.
- **NOT_PROVEN:** genuine external independence of receiver expectations by a real third party — `bundle.json` and `receiver-expectations.json` are separate files and the verifier binds to receiver-held values (and can be run as a separate process with a separately held expectations file/store), but both fixtures ship in one synthetic package; real external custody is NOT_PROVEN.
- **BUILT (local):** durable replay-consumption recording via `--replay-store <path>` (file-backed; cross-run). Same-bundle static list remains for case semantics. **NOT_BUILT:** distributed/HA/consensus replay ledger.
- **BUILT (synthetic/local, TEST_EXECUTED):** trusted issuer authentication / key trust boundary for Model A evidence. Receiver-held `trustedIssuers` registry + `requireIssuerSignature` are in `receiver-expectations.json` (trust boundary). Evidence carries `issuer_attestation` (Ed25519, signed over canonical payload binding request/revision/handoff/artifact/preparer/authority ids/issued_at). JS and Python verifiers fail closed on missing/unknown/untrusted/invalid/tampered issuer signature (A13-A13d). **NOT_BUILT:** production key custody/rotation/revocation infrastructure, HSM/KMS, external PKI/CA.
- **NOT_BUILT:** live authority sources, Vaultfire/Ghostkey approval or integration, Go verifier for Model A, production deployment.
- **NOT_CHANGED in this step:** currency metadata (`currencies`) still ships in `bundle.json`; receipt-rule parity between the verifier and the downstream consumer is still open.
- **Receipt integrity precision:** receipt digests remain unkeyed SHA-256 content checksums (not signatures). Issuer authentication is provided separately by `issuer_attestation` Ed25519 signatures verified against receiver-held trusted issuer keys (synthetic/local trust boundary).
- **NOT_PERFORMED:** independent security audit/certification.
- `REVIEW_ONLY` is not payment authorization, escrow release, settlement, or delivery proof. `VERIFIED != SAFE`.
