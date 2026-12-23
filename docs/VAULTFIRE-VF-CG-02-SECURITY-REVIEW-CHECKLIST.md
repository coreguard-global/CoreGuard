# VF-CG-02 security review checklist and reviewer package

**Status:** prepared and self-reviewed; **external independent cryptographic
review: NOT PERFORMED**. This document is the package a reviewer can use. It
does not claim that a review has happened.

**Fixture:** VF-CG-02 private invoice equality and approver authority.
**Scope:** the files under `examples/vaultfire-vf-cg-02-private-equality/` and
`test/integrations/vaultfire-vf-cg-02.test.mjs`.
**Date:** 2026-12-23.

## 1. Files in scope and pinned hashes

| File | Role | SHA-256 |
|---|---|---|
| `run.mjs` | CSPRNG generator; writes public artifact and anchor | `ecc042a86ff7b7d62068c63ca87e9bfb7070f80510cdc095d94abb76cee2d2d2` |
| `verify_independent.py` | independent Python stdlib verifier | `db0ef87ba288f2e5fe6031640a2b48de9d775f91be4b3eadd9cc1879e2914c7e` |
| `verify_independent_openssl.mjs` | independent Node/OpenSSL verifier | `f2be9bfdde5b8b8c60e534394dff41293f885de34a0af33d7574b21e5d46accf` |
| `gate.mjs` | local execution gate (`ALLOW` only on clean verified + unused id) | `531f0c0b6c4bf8c1398f87b14e100215b06c42eb22522b1a595d2905c0526b9f` |
| `artifacts.json` | committed public evidence | `28248e82efb909272c63b88c408cfb8711d563e3601678ad4ad8e894dc28c4e0` |
| `trust-anchor.json` | public root key anchor | `7cb22704692c0a68c856fa6bbe5b94e76df880a1d3b1b045668a2fa1868e1aee` |

Hashes change when the generator is re-run; the committed sample hash is the
one above.

## 2. Assets and adversary model

Assets the sample claims to protect:

- hidden invoice fields (id, revision, treasury, asset, amount, payee) and the
  invoice digest;
- Pedersen blindings and Fiat-Shamir proof nonces;
- Ed25519 private keys for root, approver and executor;
- single-use status of an approval id (local reference only).

Adversary considered:

- a third party holding the complete public repository, artifact and trust
  anchor;
- a party who can modify any published artifact field, statement, grant,
  proof scalar, signature, trust section or trust anchor and submit the result;
- a malicious executor or approver trying to substitute an invoice, swap keys,
  use a wrong scope, time-order events incorrectly, reuse a proof response or
  forge a signature;
- a caller that receives an `UNKNOWN`, missing, malformed or failed verification
  result and tries to execute.

Out of scope for this fixture: real funds, real customer invoices, network
attacks, side channels, key custody/HSM, display integrity, global replay
registry, range proofs for hidden amounts.

## 3. Claims, assumptions and mapping

| Claim | Assumption | Where it is checked |
|---|---|---|
| Commitments are perfectly hiding | uniform CSPRNG blindings in `[1, q-1]` | `run.mjs` `randomScalar`; reviewer to confirm CSPRNG use |
| Commitments are binding | discrete log unknown in RFC 3526 group 14, `log_g(h)` unknown | `H` derivation; group parameters in artifact |
| Equality proof is sound and zero knowledge in ROM | Fiat-Shamir over SHA-256; 256-bit challenge; transcript binds domain, group, `g`, `h`, commitments, both statement digests, both first messages | `challengeFor` in both verifiers; recomputation test; mismatch control |
| Statements are authentic | Ed25519 EUF-CMA; canonical JSON unambiguous | Python pure Ed25519 + OpenSSL verifier; RFC 8032 vector 1; signature tamper controls |
| Root authority is anchored | verifier trusts `trust-anchor.json` hash published out of band; anchor key id matches key material | anchor comparison in both verifiers; anchor mismatch controls |
| Roles, keys, principals, scope bind | declared grant fields match statement signer and operation | `AUTHORITY_KEY_MISMATCH`, `AUTHORITY_IDENTITY_MISMATCH`, `AUTHORITY_SCOPE_MISMATCH`, `EXECUTOR_NOT_APPROVED` controls |
| Events are ordered inside the window | supplied epochs are honest timestamps; no wall-clock trust | expired, not-yet-valid and time-order-inverted controls |
| Secrets are absent from public files | CSPRNG at runtime; no deterministic label derivation | generator source check, leak check, artifact/anchor scan |
| `UNKNOWN` cannot execute | gate fails closed on missing/unknown/malformed result | `UNKNOWN never permits execution` test |

## 4. Self-review findings fixed in this revision

1. **Deterministic secret derivation in the first sample.** Fixed: removed
   `seededKey`, `keyFromSeed`, `scalar(label, seed)`, fixed seeds and fixed
   invoice values. Keys use `generateKeyPairSync("ed25519")`; invoice values,
   blindings and nonces use `randomBytes`.
2. **Trust root declared only inside the artifact.** Fixed: public
   `trust-anchor.json` is loaded and cross-checked by both verifiers; mismatch
   fails with `TRUST_ROOT_MISMATCH`.
3. **Only one verifier (pure-Python Ed25519).** Fixed: second independent
   verifier uses OpenSSL Ed25519 via `node:crypto`; both agree on bundle and all
   controls.
4. **Thin negative coverage.** Fixed: added executor substitution, scope
   mismatch, not-yet-valid, time-order inversion, malformed-input mutations and
   invalid JSON.
5. **No stated UNKNOWN/reuse behavior.** Fixed: `gate.mjs` returns `HOLD` for
   `UNKNOWN`, failed, malformed and reused approvals; local scope is named.
6. **Type confusion in verifiers.** Fixed: epochs must be strict integers, hex
   and base64 are validated, malformed structures produce managed failures.

## 5. Evidence a reviewer should reproduce

- Regenerate a fresh sample and verify it with both verifiers.
- Verify the committed sample with both verifiers and compare outputs.
- Inspect `run.mjs` for any deterministic secret path (none should exist).
- Inspect `artifacts.json` and `trust-anchor.json` for withheld values.
- Run the focused test file and confirm all cases pass, including malformed
  inputs and UNKNOWN gate behavior.
- Attempt independent mutations not in the committed control list (for example
  swap the two commitments, alter an unrelated public field, forge an anchor
  key id) and report any case that does not fail closed.

## 6. Known limitations a reviewer must record

- Group 14 gives about 110-bit classical security per RFC 3526 guidance; a
  production deployment should use a larger group or prime-order curve.
- No external cryptographic review has been performed.
- No range proof for hidden amounts; no selective disclosure.
- No global single-use registry; only a local in-process gate is demonstrated.
- No display-integrity binding between what a human saw and what they signed.
- No real identity authority binds `human:vf-operator-7` to a person.
- The earlier synthetic deterministic vectors remain in immutable git history;
  they are not real secrets and were never used with funds.

## 7. Reviewer sign-off template

A reviewer who completes the review should fill this record and sign it with
their own key or organisation channel:

| Field | Value |
|---|---|
| Reviewer name / organisation | |
| Review date | |
| Commit / artifact hashes reviewed | |
| Scope reviewed | |
| Findings (severity, file, line, description) | |
| Reproduced tests and independent mutations | |
| Residual risks accepted | |
| Verdict (no finding / findings to fix / not recommended) | |
| Signature or verification link | |

Until such a record exists, the honest status is: **self-review and automated
tests only; external cryptographic review not performed.**
