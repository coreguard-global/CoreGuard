# Model A v0.7 — Executive Summary for Ghostkey

**Prepared by CoreGuard Global. Scope-review input only; it is not a Vaultfire statement, approval, integration, or commitment.**

## Purpose

Model A is a narrow verification boundary for **preparation-to-review handoff**. A preparation system hands one prepared invoice to a specifically authorized reviewer. Verification ends there. A passing result is `REVIEW_ONLY`. It is not payment approval, escrow release, settlement, delivery proof, or permission for any financial action.

The fixture uses one fictional invoice. It involves no real funds, wallets, customer data, credentials, live authority sources, or production systems.

## Scope of v0.7

- **34 synthetic cases:** 2 positive cases (`A01` and `A07b`) return `REVIEW_ONLY`; 32 negative/control cases return `HOLD`.
- **Receiver-held expectations:** expected artifact digest, authorized preparer identity, receiver clock (`evaluationTime = 1766188805`, `maxEvidenceAgeSeconds = 120`), currency metadata, accepted authority sources, expected authority sequences, consumed replay digests, and trusted issuer registry.
- **Schemas:** bundle `coreguard.vf-model-a.bundle/5`; expectations `coreguard.vf-model-a.receiver-expectations/4`.
- **v0.6 controls retained:** `A09c` rejects a receipt with an unexpected field as `HOLD / RECEIPT_INVALID` under the same rule set as the downstream consumer. `A14` rejects a currency exponent that disagrees with receiver-held metadata as `HOLD / CURRENCY_METADATA_MISMATCH`.
- **New v0.7 Go verifier:** standalone Go program using only the standard library, with no CoreGuard imports. It requires the external manifest pin by default, verifies raw file hashes and the exact file set, computes all 34 outcomes independently, passes all 12 JCS vectors, verifies Ed25519 issuer attestations against receiver-held trusted issuers, and supports the local replay store.
- **Separated authority:** preparation and handoff mandates are distinct. Handoff binds one request ID/revision, exact amount/currency/beneficiary, review recipient, result digest, and a recipient-scoped replay identifier.

## Verifiable evidence

- **Pinned package commit:** `6c06f94a624554734a940d329177882f4e532a92`
- **Manifest SHA-256 (raw bytes):** `sha256:30a9d2dd525dc593f01ade5a300d1f3572990ea8d1dd49b88c38201f8412ffff`
- **Repository paths:** `examples/vaultfire-model-a/` and `docs/vaultfire/CG-VF-MODEL-A-SCOPE-v0.1.md`
- **Independent computation:** JavaScript, Python, and Go verifiers compute all outcomes from the pinned inputs and emit byte-identical reports. All three report 34 cases and 12 conformance vectors.
- **Canonicalization:** RFC 8785 (JCS) with the unsafe-integer guard, checked against the 12 bundled vectors in all three verifiers.
- **Issuer attestation:** Ed25519 evidence signatures are checked against the receiver-held `trustedIssuers` registry. Missing, unknown, or invalid signatures fail closed (`A13`–`A13d`).
- **External pin:** the manifest pin is required by default. `--unpinned-synthetic` is an explicit local-demo opt-in and states that verification is not enforced.
- **Local checks observed:** targeted Model A tests 22/22 passed, including Go parity, byte-identical reports, and focused Go tests for manifest pins, duplicate keys, unsafe integers, tampered receiver expectations, and local replay-store consumption; `state-repin --check` passed at 3270 tests and 3007 files.
- **GitHub main checks:** all eight required main workflows plus the Go Verifier workflow are the authoritative check status for the package commit and its follow-up documentation commit.

## Declared limits

- This is a synthetic, offline fixture. It is not a production system or a deployed integration.
- Real third-party custody of receiver expectations is **not proven**. Both fixtures ship in one synthetic package, so receiver independence is simulated.
- Live authority sources and a distributed freshness guarantee are **not built**. The fixed clock is a synthetic test parameter.
- Production key custody, HSM/KMS, external PKI, and key rotation/revocation infrastructure are **not built**.
- Replay protection is a **local file-backed store**. It is not a distributed single-use guarantee.
- The Go verifier is **built at synthetic/local scope**. Production deployment, production/distributed guarantees, and an independent security audit are **not built or performed**.
- Vaultfire approval, integration, joint execution, publication, and commercial commitment are **not present**.
- `REVIEW_ONLY` never grants financial authority. The downstream consumer denies payment, escrow release, settlement, delivery, and invoice approval.

## Proposed next step for Ghostkey

If the scope is acceptable, agree a short written evaluation note: confirm the pinned manifest and 34-case decision table, compare named outcomes from an independent reviewer, and record any mismatch as a failure or not evaluated. The evaluation is zero-cost to both parties. Each party retains its existing IP. Results stay private for the agreed review only. No public announcement, redistribution, production access, financial action, or additional work occurs without separate written approval.
