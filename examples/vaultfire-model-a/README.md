# Vaultfire Model A — Synthetic Acceptance Fixture (CoreGuard proposal, hardened)

**Status:** CoreGuard-side synthetic/offline evaluation package. **PROPOSED — NOT JOINTLY APPROVED.** Not a Vaultfire integration, not a joint specification, not production.

Scoping document: `docs/vaultfire/CG-VF-MODEL-A-SCOPE-v0.1.md` (see §11–§13 hardening addenda).

## Files and trust boundaries

| File | Role |
|---|---|
| `bundle.json` | Submitted evidence cases (28 synthetic cases, A01–A12 incl. variants) |
| `receiver-expectations.json` | **Receiver-held** expectations: expected request values, expected prepared-artifact digest and authorized preparer identity, accepted authority sources, expected authority sequences, consumed replay digests, and the receiver clock (`receiverClock`: `evaluationTime`, `maxEvidenceAgeSeconds`) — separate fixture, simulated independence (see Limitations) |
| `jcs-vectors.json` | Hand-specified canonicalization conformance vectors (restricted profile) |
| `verify.mjs` / `verify.py` | Independent JS/Python verifiers (strict parser + restricted canonicalizer) |
| `downstream-consumer.mjs` / `downstream_consumer.py` | Synthetic downstream consumer proving a `REVIEW_ONLY` receipt can never authorize payment/escrow/settlement/delivery |

## Canonicalization profile (precise, enforced)

`CG-VF-MA-JCS-PROFILE/1` — a **restricted** profile, **not** a claim of full RFC 8785 conformance:

- Values: `null`, booleans, strings, safe integers, arrays, objects only.
- Fractions, exponents, `-0`, and integers outside ±9007199254740991 are **rejected** (`UNSUPPORTED_NUMBER` / `UNSAFE_INTEGER`).
- Object keys sorted by UTF-16 code units (RFC 8785 rule); string escaping follows ECMAScript JSON semantics; lone surrogates rejected.
- Strict JSON parsing rejects duplicate keys, invalid UTF-8, invalid Unicode escapes, and trailing data — in both verifiers.
- Object keys `__proto__`, `constructor`, and `prototype` are rejected anywhere in JSON input (`FORBIDDEN_KEY`) in both verifiers.

## Run (JavaScript and Python)

An **external manifest pin is required by default**. Both verifiers fail closed with `MANIFEST_PIN_REQUIRED` unless `--expected-manifest-sha256 <sha256:value>` is supplied. **The pinned command below is the primary way to run either verifier; a run without the pin is not a verification run.**

```bash
export EXPECTED_MODEL_A_MANIFEST_SHA256='sha256:<pin-supplied-from-outside-this-directory>'
node examples/vaultfire-model-a/verify.mjs --expected-manifest-sha256 "$EXPECTED_MODEL_A_MANIFEST_SHA256"
python3 examples/vaultfire-model-a/verify.py --expected-manifest-sha256 "$EXPECTED_MODEL_A_MANIFEST_SHA256"
```

The pin's trust anchor must come from **outside** the package (the SHA-256 of `manifest.json` at the evaluated commit, as published in the review brief or commit record). A pin computed from the same directory by the same reviewer is self-referential and is not independent verification. This is also why this file does not carry a literal current pin: `manifest.json` hashes `README.md`, so any pin embedded in `README.md` cannot be the trust anchor for its own manifest — it is necessarily a stale reference from an earlier build.

`--unpinned-synthetic` is the only unpinned path. It is an explicit local-demo opt-in, prints that the external pin is NOT enforced, and must never be described as verification. `--evaluation-mode` keeps the pin mandatory. Both verifiers accept `--report <path>` and write a deterministic machine-readable report (byte-identical across JS/Python), including `manifestSha256` and `receiverExpectationsSha256`.

### Externally held receiver expectations

To evaluate against a receiver-held expectations file stored **outside** this package, pass `--external-receiver-expectations <path>` alongside the external manifest pin:

```bash
export EXPECTED_MODEL_A_MANIFEST_SHA256='sha256:<pin-supplied-from-outside-this-directory>'
node examples/vaultfire-model-a/verify.mjs --expected-manifest-sha256 "$EXPECTED_MODEL_A_MANIFEST_SHA256" --external-receiver-expectations /path/to/receiver-expectations.json --report /path/to/report.json
python3 examples/vaultfire-model-a/verify.py --expected-manifest-sha256 "$EXPECTED_MODEL_A_MANIFEST_SHA256" --external-receiver-expectations /path/to/receiver-expectations.json --report /path/to/report.json
```

The external file is read with the same strict parser, must be outside the package directory (otherwise `EXTERNAL_EXPECTATIONS_INSIDE_PACKAGE` fails closed), and its raw-byte SHA-256 is bound into the report as `receiverExpectationsSha256`. The in-package `receiver-expectations.json` is ignored in this mode while the package itself remains pinned and manifest-checked. This is **file/process separation**, not proof of genuine third-party custody.

## Replay state: static receiver-held list + optional local durable consumption store

Replay is a **static receiver-held list**, not a consumption store. `receiver-expectations.json` contains `consumed_replay_digests`; the verifier computes the digest of `(review_recipient_id, request_id, revision, handoff_id)` and checks whether it appears in that list. The verifier never records consumption and never adds to the list.

So the same fresh evidence evaluated twice returns `REVIEW_ONLY` twice against the static list alone; only identifiers already present in the list are rejected (A07). Any new `handoff_id` string that is not in the list is a new key (A07b). **Durable replay-consumption recording is BUILT (local file-backed):** pass `--replay-store <path>` to `verify.mjs` to persist consumed replay digests across runs (a recorded REVIEW_ONLY is rejected as `REPLAY_CONSUMED` on the next run). This is a local store, not distributed consensus/HA.

## Rebuild fixture + manifest

```bash
node examples/vaultfire-model-a/build.mjs
```

## Cases

28 cases: A01 (`REVIEW_ONLY`) plus HOLD variants — A02, A03a, A03b, A04, A05, A05b (self-consistent altered artifact differs from the receiver-held expected digest), A06a–A06k (incl. source substitution, sequence rollback, positive-but-wrong sequence), A07 (structured replay digest), A07b (delimiter-stuffed id is a distinct key, `REVIEW_ONLY`), A08, A08b (stale authority), A09/A09b (financial-authority claims, incl. relabeled receipt — both `NO_FINANCIAL_AUTHORITY`), A10 (missing handoff id), A11 (evidence preparer differs from receiver-held expected preparer), A11b (preparation authority record names a different preparer), A12 (evidence older than the receiver-held maximum evidence age → `HOLD/EVIDENCE_STALE`).

## Receiver-held clock and freshness

`evaluationTime` and `maxEvidenceAgeSeconds` are **receiver-held**: they live in `receiverClock` in `receiver-expectations.json` (schema `coreguard.vf-model-a.receiver-expectations/3`; bundle schema `coreguard.vf-model-a.bundle/4`). The verifier never reads them from `bundle.json`; values placed in the bundle have no effect. A missing, non-integer, or non-positive receiver clock fails closed with `RECEIVER_CLOCK_INVALID`.

The fixture receiver clock is fixed synthetic time (`source: receiver:configured-clock:synthetic-fixed`, `evaluationTime = 1766188805`, `maxEvidenceAgeSeconds = 120`). It is not a wall clock or a distributed freshness guarantee.

## Limitations (explicit statuses)

- **TEST_EXECUTED:** restricted-profile canonicalization vectors (7) pass in JS and Python; strict-parser rejections tested (duplicate keys, invalid UTF-8/BOM, bad escapes, trailing data, unsafe integers, non-ASCII digits, prototype-related keys).
- **NOT_VERIFIED:** full RFC 8785 conformance (fractions/exponents intentionally rejected by profile).
- **TEST_EXECUTED:** receiver-held expected artifact digest, authorized preparer identity, and receiver clock (`receiverClock`) bind the evaluation; mismatches fail closed with `EXPECTED_ARTIFACT_DIGEST_MISMATCH` / `PREPARER_MISMATCH` / `EVIDENCE_STALE` (A05b, A11, A11b, A12), and missing or invalid receiver clock gives `RECEIVER_CLOCK_INVALID`.
- **TEST_EXECUTED:** external manifest pin is required by default (`MANIFEST_PIN_REQUIRED`); `--unpinned-synthetic` is the explicit local-demo opt-in and prints that the pin is not enforced.
- **TEST_EXECUTED:** externally held receiver expectations via `--external-receiver-expectations <path>`, strict-parsed outside the package, with `receiverExpectationsSha256` bound into the report and in-package paths rejected.
- **NOT_PROVEN:** genuine third-party custody / external independence — file/process separation proves binding to externally supplied values, not that a real external party independently held them; by default `bundle.json` and `receiver-expectations.json` ship in one synthetic package.
- **NOT_BUILT:** live authority sources, replay-consumption recording (replay is a static receiver-held list — see Replay state), issuer signatures and key trust boundary, Vaultfire/Ghostkey approval or integration, Go verifier for Model A, production deployment.
- **NOT_CHANGED in this step:** currency metadata (`currencies`) still ships in `bundle.json`; receipt-rule parity between the verifier and the downstream consumer is still open.
- **Receipt integrity precision:** receipt digests in this package are unkeyed SHA-256 checksums proving content consistency only — they are **not** digital signatures and prove neither issuer identity nor authenticity. Trusted issuer authentication requires a separately designed key/trust boundary (NOT_BUILT).
- **NOT_PERFORMED:** independent security audit/certification.
- `REVIEW_ONLY` is not payment authorization, escrow release, settlement, or delivery proof. `VERIFIED != SAFE`.
