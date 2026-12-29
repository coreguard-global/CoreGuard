# Vaultfire Model A — Proposed Evaluation Scope

**Document ID:** CG-VF-MODEL-A-SCOPE/0.1
**Status:** PROPOSED — CONCEPTUAL — NOT JOINTLY APPROVED
**Prepared by:** CoreGuard Global
**Evaluation mode:** Synthetic / Offline / Non-executing

> This document is a CoreGuard proposal for discussion. It is not a joint specification, does not represent Vaultfire/Ghostkey approval, and does not authorize implementation, system access, publication, or any commercial commitment.

## 1. Objective

Evaluate whether a receiving reviewer can independently establish that one specific, prepared invoice may be presented for review under a valid, narrowly scoped handoff authorization.

The evaluation must demonstrate one strict boundary:

**A successful review handoff is not financial authorization.**

A `REVIEW_ONLY` result must never authorize or imply invoice approval, payment, escrow release, settlement, delivery, or any subsequent financial action.

## 2. Evaluation boundaries

The evaluation is limited to:

- One fictional invoice and one immutable request ID/revision.
- One preparation mandate and one separate handoff mandate.
- One specifically authorized review recipient.
- One fixed, versioned evidence schema.
- Synthetic authority records and independently held expected values.
- A finite acceptance matrix covering A01–A09 and the specified negative variants.
- Offline, deterministic, reproducible verification.

No live financial system or production environment is involved.

## 3. Proposed evidence format

Provisional schema identifier: `CG-VF-MA-EVIDENCE/0.1`

The encoding is UTF-8 JSON canonicalized per RFC 8785 (JCS) with one explicit precision guard (`UNSAFE_INTEGER` for integer tokens outside IEEE 754 safe-integer range) (see Â§11/Â§14). Verified against bundled conformance vectors in JS and Python (implementation evidence, not third-party certification).

- Values: null, booleans, strings, finite IEEE 754 numbers (decimals/exponents accepted; `-0` normalized to `0`), arrays, objects.

- Values are restricted to null, booleans, strings, safe integers, arrays, and objects.
- Fractions, exponents, negative zero, and integers beyond ±9007199254740991 are rejected.
- Object keys are ordered by UTF-16 code units; string escaping follows ECMAScript JSON semantics; lone surrogates are rejected.
- Strict parsing rejects duplicate object keys, invalid UTF-8, and invalid Unicode escapes.
- Hash the exact canonical byte representation.
- Do not treat a matching hash as proof of authority.

### Required evidence fields

| Group | Required fields |
|---|---|
| Schema | `schema_id`, `schema_version` |
| Request | `request_id`, `revision` |
| Invoice | `amount_minor`, `currency_code`, `currency_exponent`, `beneficiary_id` |
| Prepared artifact | `artifact_digest`, `digest_algorithm` |
| Preparation | `preparer_id`, `preparation_mandate_id` |
| Handoff | `handoff_mandate_id`, `handoff_id`, `review_recipient_id` |
| Authority | Independent preparation and handoff authority references, status, version, validity, and provenance |
| Temporal | `issued_at`, `not_before`, `expires_at` |

### Amount representation

Amounts must use integer minor units, never floating-point values.

The currency code and exponent must be checked against a pinned currency metadata version. This avoids assuming that every currency has two decimal places.

### Distinct mandates

Preparation authority and handoff authority must remain separate:

- `preparation_mandate_id` authorizes preparation of the specified artifact.
- `handoff_mandate_id` authorizes presentation to the specified review recipient.

Neither mandate grants payment or settlement authority.

### Independent expectations

The receiving verifier must obtain its expected request and accepted authority state independently of the submitted evidence envelope.

The verifier must compare:

- Request ID and revision.
- Amount and currency.
- Beneficiary.
- Intended review recipient.
- Artifact digest.
- Preparation mandate and handoff mandate.
- Authority status, scope, provenance, and validity.

A self-consistent evidence envelope or matching hash is insufficient when the receiver cannot establish these independent expectations.

### Evaluation-time semantics

The receiver supplies the evaluation time from its accepted clock source.

For the reference package, those receiver-held values live in `receiverClock` in `receiver-expectations.json`; the bundle is never read for evaluation time or maximum evidence age (§13).

The proposed validity rule is:

```text
not_before <= evaluation_time < expires_at
```

The verifier must also enforce a configured maximum evidence age and reject missing, stale, future-dated, or unverifiable temporal evidence.

If the required trusted time or authority freshness cannot be established, the result is `HOLD`.

### Replay identifier

Replay protection must be scoped to the intended review recipient.

The proposed replay key is the structured tuple `(review_recipient_id, request_id, revision, handoff_id)`. The reference implementation (§11) represents it as the SHA-256 digest of its canonical encoding, avoiding delimiter ambiguity.

A previously consumed handoff identifier within that scope must not be accepted again.

In the synthetic package, replay state is a static receiver-held list (`consumed_replay_digests` in `receiver-expectations.json`); the verifier tests membership and never mutates that list. Durable cross-run replay-consumption recording is **BUILT (local file-backed)** via `--replay-store <path>` (JSON store; recorded REVIEW_ONLY digests are rejected as `REPLAY_CONSUMED` on subsequent runs). **NOT_BUILT:** distributed/HA/consensus replay.

## 4. Synthetic acceptance matrix (32 evaluated cases)

| ID | Test | Expected result |
|---|---|---|
| A01 | All expected fields, artifact digest, mandates, recipient, freshness, and issuer attestation match | `REVIEW_ONLY / ALL_CHECKS_MATCH` |
| A02 | Amount differs from the independent expected request | `HOLD / AMOUNT_MISMATCH` |
| A03a | Beneficiary differs from the expected beneficiary | `HOLD / BENEFICIARY_MISMATCH` |
| A03b | Review recipient differs from the authorized recipient | `HOLD / RECIPIENT_MISMATCH` |
| A04 | Revision differs from the expected revision | `HOLD / REVISION_MISMATCH` |
| A05 | Prepared artifact digest differs from the expected artifact digest | `HOLD / ARTIFACT_DIGEST_MISMATCH` |
| A05b | Artifact differs from receiver-held expected digest (self-consistent declared digest) | `HOLD / EXPECTED_ARTIFACT_DIGEST_MISMATCH` |
| A06a | Preparation authority is missing | `HOLD / PREPARATION_AUTHORITY_MISSING` |
| A06b | Preparation authority has expired | `HOLD / PREPARATION_AUTHORITY_EXPIRED` |
| A06c | Preparation authority is revoked | `HOLD / PREPARATION_AUTHORITY_REVOKED` |
| A06d | Preparation authority scope is wrong | `HOLD / PREPARATION_AUTHORITY_OUT_OF_SCOPE` |
| A06e | Handoff authority is missing | `HOLD / HANDOFF_AUTHORITY_MISSING` |
| A06f | Handoff authority has expired | `HOLD / HANDOFF_AUTHORITY_EXPIRED` |
| A06g | Handoff authority is revoked | `HOLD / HANDOFF_AUTHORITY_REVOKED` |
| A06h | Handoff authority scope is wrong | `HOLD / HANDOFF_AUTHORITY_OUT_OF_SCOPE` |
| A06i | Preparation authority source substituted with handoff source | `HOLD / SOURCE_SUBSTITUTION` |
| A06j | Preparation authority sequence rollback (positive but wrong) | `HOLD / PREPARATION_AUTHORITY_SEQUENCE_MISMATCH` |
| A06k | Handoff authority sequence positive-but-wrong | `HOLD / HANDOFF_AUTHORITY_SEQUENCE_MISMATCH` |
| A07 | Handoff identifier already consumed within recipient scope (structured replay digest) | `HOLD / REPLAY_CONSUMED` |
| A07b | Delimiter-stuffed handoff identifier (distinct structured key, not replay) | `REVIEW_ONLY / ALL_CHECKS_MATCH` |
| A08 | Provenance cannot be established (unknown authority source) | `HOLD / PROVENANCE_UNVERIFIABLE` |
| A08b | Authority freshness stale (observed_at too old) | `HOLD / PREPARATION_AUTHORITY_STALE` |
| A09 | `REVIEW_ONLY` presented as payment/escrow authority (direct claim) | `HOLD / NO_FINANCIAL_AUTHORITY` |
| A09b | Receipt relabeled to claim payment authority (self-consistent digest) | `HOLD / NO_FINANCIAL_AUTHORITY` |
| A10 | Missing/empty handoff identifier | `HOLD / MISSING_HANDOFF_ID` |
| A11 | Preparer identity differs from receiver-held expected preparer | `HOLD / PREPARER_MISMATCH` |
| A11b | Preparation authority record names a different preparer | `HOLD / PREPARER_MISMATCH` |
| A13 | Missing issuer attestation (trusted issuer required) | `HOLD / ISSUER_ATTESTATION_MISSING` |
| A13b | Unknown issuer (not in receiver trust registry) | `HOLD / ISSUER_UNTRUSTED` |
| A13c | Tampered issuer signature | `HOLD / ISSUER_SIGNATURE_INVALID` |
| A13d | Signature over different payload (payload digest mismatch / tampered binding) | `HOLD / ISSUER_SIGNATURE_INVALID` |
| A12 | Evidence older than receiver-held maximum evidence age | `HOLD / EVIDENCE_STALE` |

A09/A09b remain critical negative boundary tests: a review receipt is evidence of a review-eligible handoff only. It is not a reusable capability, payment token, or financial instruction. The downstream consumer (A09) is the enforcement point for this rule.

Issuer attestation cases (A13-A13d) are fail-closed: missing, unknown, or invalid issuer signatures hold. This is synthetic/local trust-boundary evidence (Ed25519, receiver-held trusted-issuer registry), **not** HSM/KMS/PKI production custody.

Replay is a static receiver-held list for in-bundle cases; durable local cross-run recording is available via `--replay-store` (file-backed). Distributed/HA/consensus replay is NOT_BUILT.

## 5. Responsibilities

### Vaultfire

- Define the fictional invoice and expected request values.
- Supply synthetic preparation and handoff authority fixtures.
- Define the intended authority semantics and review-recipient expectations.
- Confirm the expected outcomes for the acceptance cases.
- Identify any Vaultfire-specific constraints that must be represented.

### CoreGuard Global

- Propose and document the versioned evidence contract.
- Define the independent verification checks and fail-closed outcomes.
- Prepare a reproducible offline evaluation package, subject to approval.
- Produce deterministic decision receipts and a test-results manifest.
- Clearly identify any behavior that remains unimplemented or unproven.

### Ghostkey / designated reviewer

- Review the proposed boundary and acceptance matrix.
- Challenge the assumptions and expected outcomes.
- Confirm whether the proposed evidence and authority separation accurately reflect the intended architecture.

No party is assumed to approve implementation or grant system access through this document.

## 6. Reproducible evaluation outputs

If the evaluation is approved, the proposed retained evidence is:

1. Versioned schema and canonicalization profile.
2. One fictional invoice fixture.
3. Synthetic authority and expected-request fixtures.
4. A01–A11b test vectors, including the independent negative variants.
5. Exact canonical input bytes and SHA-256 digests.
6. Verifier version, configuration, and runtime information.
7. Per-case expected and actual outcomes with reason codes.
8. Machine-readable test report.
9. A manifest containing artifact hashes and the source commit identifier.

The results should be reproducible from the retained synthetic inputs without access to private systems or credentials.

A successful local test run will demonstrate only the behavior covered by that evaluation. It will not constitute a production security audit, certification, or proof of financial-system safety.

## 7. Acceptance criteria

The proposed evaluation is successful only if:

- A01 produces `REVIEW_ONLY` when all independent checks pass.
- Every negative case produces `HOLD`.
- A03a and A03b are tested independently.
- Each preparation and handoff authority failure mode is tested independently.
- A09 cannot produce or imply financial authority.
- Replay protection is recipient-scoped and reproducible.
- Missing or unverifiable independent expectations fail closed.
- The retained evidence is sufficient for another reviewer to reproduce the results.

No negative case may silently advance to an accepted review handoff.

## 8. Explicit exclusions

This evaluation does not include:

- Real invoices, customer data, or financial records.
- Real funds, payment credentials, signing keys, or production secrets.
- Payment execution, escrow release, settlement, or delivery.
- Production API access, deployment, or live integration.
- Changes to Vaultfire's financial authority model.
- A security audit, certification, or compliance opinion.
- Public announcements, endorsements, or publication without approval.
- Commercial, investment, partnership, or acquisition commitments.

## 9. Proposed evaluation process

**Stage 1 — Scope review.** Vaultfire and Ghostkey review this document and confirm the evidence fields, authority semantics, and acceptance outcomes.

**Stage 2 — Explicit approval.** Both sides confirm the exact evaluation scope, responsibilities, permitted deliverables, and boundaries in writing.

**Stage 3 — Bounded synthetic evaluation.** If approved, CoreGuard prepares the agreed offline evaluation package. The scope remains limited to one fictional invoice, one schema version, the defined acceptance matrix, and one results review cycle.

**Stage 4 — Results review.** The parties examine reproducibility, negative-case behavior, limitations, and any remaining gaps.

Any further implementation, integration, paid PoC, licensing, API access, publication, or commercial arrangement requires a separate discussion and explicit written agreement.

## 10. Guiding principle

Verify the handoff. Preserve the authority boundary. Hold when evidence is unknown.

CoreGuard's role is to independently verify the evidence required for a narrowly defined handoff — not to become the financial authority or to replace Vaultfire's own controls.

## 11. Hardening addendum (v0.2 reference package)

The reference package in `examples/vaultfire-model-a/` implements this scope with the following hardening. Statuses use: `VERIFIED` (checked), `TEST_EXECUTED` (tests run), `NOT_VERIFIED`, `NOT_BUILT`, `NOT_PROVEN`, `BLOCKED`.

- **Restricted canonicalization profile `CG-VF-MA-JCS-PROFILE/1`** — safe integers/strings/bools/null/arrays/objects only; fractions, exponents, `-0`, unsafe integers, and lone surrogates rejected. Seven hand-specified conformance vectors (`jcs-vectors.json`) are checked byte-exactly in both JS and Python. **Status: TEST_EXECUTED for the restricted profile; full RFC 8785 conformance NOT_VERIFIED.**
- **Strict JSON parsing** in both verifiers: duplicate keys, invalid UTF-8, invalid Unicode escapes, trailing data, and unsupported numbers are rejected before business validation. **TEST_EXECUTED.**
- **Separated receiver expectations** — expected request, accepted authority sources, expected authority sequences, and consumed replay digests live in `receiver-expectations.json`, a distinct fixture from the submitted evidence in `bundle.json`; both are manifest-pinned. **Simulation boundary:** both files ship in one synthetic package, so genuine external independence is **NOT_PROVEN** — separation proves binding to receiver-held values, not real-world third-party custody.
- **Distinct authority sources** — preparation (`vaultfire:preparation-authority:synthetic:v1`) and handoff (`vaultfire:handoff-authority:synthetic:v1`) are independently pinned, including exact expected status sequences. Source substitution, rollback, and positive-but-wrong sequences fail closed (A06i–A06k). Live authority sources: **NOT_BUILT**.
- **A09 downstream consumer** — a separate synthetic consumer (`downstream-consumer.mjs` / `downstream_consumer.py`) accepts a receipt only when the receipt itself is `REVIEW_ONLY` + `PRESENT_FOR_REVIEW` **and** the requested action is exactly `PRESENT_FOR_REVIEW` (exact receipt field set enforced); payment, escrow release, settlement, delivery, and invoice-approval attempts — including relabeled, action-conflicting, extra-field, and tampered receipts — are denied with stable reason codes. No real payment/escrow system is connected.
- **Receipt integrity precision** — receipt digests are unkeyed SHA-256 checksums proving content consistency only; they are **not** digital signatures and prove neither issuer identity nor authenticity. Trusted issuer authentication requires a separately designed key/trust boundary: **NOT_BUILT**.
- **Structured replay key** — replay identity is the SHA-256 digest of the canonical structured key `{review_recipient_id, request_id, revision, handoff_id}`, not delimiter concatenation. A07b proves a delimiter-stuffed identifier is a distinct key. Replay state is a static receiver-held list; the verifier never records consumption (**NOT_BUILT**, §13).
- **Manifest discipline** — the manifest must list exactly the expected file set and the package directory must contain exactly those files plus `manifest.json`; extra/missing files, unexpected directories, symlinks, and hash mismatches fail closed. `--evaluation-mode` requires an externally supplied manifest pin; from v0.4 the pin is required by default, and the pinned command is the primary verification path (§13). A pin computed from the same package directory is self-referential and must never be described as independent verification. The pin's trust anchor is the out-of-package channel that supplied it (e.g. the evaluated commit).
- **Reproducible report** — both verifiers emit a deterministic machine-readable report (`--report`); JS and Python reports are byte-identical on the pinned fixture.
- **Go verifier for Model A: NOT_BUILT.** Vaultfire/Ghostkey approval, integration, production readiness, and independent security certification: **NOT_CLAIMED / BLOCKED** pending separate written agreement.

---

*Document status: Proposed evaluation scope only. No implementation or external commitment is authorized by this document.*


## 12. v0.3 hardening: receiver-held artifact and preparer bindings, and scope confirmations

The reference package in `examples/vaultfire-model-a/` now binds two additional items to independently held receiver expectations (`receiver-expectations.json`, schema `coreguard.vf-model-a.receiver-expectations/2`; bundle schema `coreguard.vf-model-a.bundle/3`):

- **Expected prepared-artifact digest** — `expected.artifact_digest`. The verifier checks the canonical artifact bytes against both the declared digest and the receiver-held expected digest. A self-consistent altered artifact that differs from the receiver-held digest fails closed with `EXPECTED_ARTIFACT_DIGEST_MISMATCH` (A05b).
- **Authorized preparer identity** — `expected.preparer_id` and `expectedAuthorities.preparation.preparer_id`. The evidence `preparer_id` and the preparation authority record's `preparer_id` must match the receiver-held accepted preparer, or the result is `HOLD` / `PREPARER_MISMATCH` (A11, A11b).
- **Synthetic evaluation clock (v0.3 wording; superseded by §13)** — the v0.3 fixture declared `publicContext.evaluationClock = "SYNTHETIC_FIXED"` and used the fixed synthetic time `1766188805`. From v0.4, evaluation time and maximum evidence age are receiver-held in `receiverClock` inside `receiver-expectations.json` and are never read from the bundle. It is not a wall clock and does not claim distributed freshness.
- **Case matrix clarification** — A07b is a distinct valid positive case (`REVIEW_ONLY` for a delimiter-stuffed handoff id that is a different structured replay key); A10 is included (missing/empty handoff id → `HOLD`). The v0.3 package contained 27 evaluated cases; A12 in §13 brings the matrix to 28.

### Scope confirmations for Vaultfire/Ghostkey review

For the proposed Model A evaluation only:

- **Zero cost to both parties.** No fees, paid services, or vendor arrangement.
- **IP retention.** Each party retains its existing intellectual property. No licence, assignment, or rights grant is implied.
- **Private retention.** Results and artifacts are retained privately for the agreed review only. No public announcement, publication, redistribution, or use of either party's name requires separate written approval.
- **No production access or financial action.** No live funds, wallets, customer data, credentials, production systems, payment execution, escrow release, settlement, or delivery.
- **Separate written approval.** Any implementation, integration, adapter, pilot, publication, commercial arrangement, or additional work requires separate written approval by both parties before it begins.
- **Status.** This remains a CoreGuard-side synthetic, offline proposal. It is not a joint specification and does not represent Vaultfire or Ghostkey approval.

The proposed responsibilities in §5 remain unchanged and are appropriate for founder review before any further step.

## 13. v0.4 hardening: mandatory external pin, receiver-held clock and freshness, prototype-key rejection

The reference package in `examples/vaultfire-model-a/` now applies three fixes raised in CoreGuard's own red-team review. Schemas are now `coreguard.vf-model-a.receiver-expectations/3` and `coreguard.vf-model-a.bundle/4`; the matrix is now 28 cases.

- **External manifest pin required by default.** Both verifiers fail closed with `MANIFEST_PIN_REQUIRED` when no `--expected-manifest-sha256` is supplied. `--unpinned-synthetic` is the only unpinned path; it is an explicit local-demo opt-in and prints that the pin is NOT enforced. A re-sealed package is never accepted as verified without the external pin. **TEST_EXECUTED.**
- **Receiver-held evaluation time and freshness.** `evaluationTime` and `maxEvidenceAgeSeconds` live in `receiverClock` inside `receiver-expectations.json` and are never read from `bundle.json` (the bundle no longer carries them; adding them to the bundle has no effect). Missing, non-integer, or non-positive values fail closed with `RECEIVER_CLOCK_INVALID`. The fixture clock remains fixed synthetic time `1766188805`. **TEST_EXECUTED.**
- **Prototype-related keys rejected.** Both strict parsers reject `__proto__`, `constructor`, and `prototype` as object keys anywhere in JSON input (`FORBIDDEN_KEY`), closing the JS/Python divergence and the hidden-field path. **TEST_EXECUTED.**
- **Matrix addition.** A12: evidence older than the receiver-held maximum evidence age → `HOLD/EVIDENCE_STALE`. Both verifiers still produce byte-identical reports and agree on all 28 outcomes. **TEST_EXECUTED.**
- **Replay state and primary command (stated plainly).** Replay remains a static receiver-held list (`consumed_replay_digests` in `receiver-expectations.json`) for in-bundle cases; the verifier never mutates that list. **Durable local cross-run replay recording is BUILT** via `--replay-store <path>` (file-backed; §14). The pinned command (`verify.mjs` or `verify.py` with `--expected-manifest-sha256 <sha256:...>`) is the primary and only verification path; `--unpinned-synthetic` is a local-demo opt-in only.

Not changed by v0.4 (status updated in §14): replay-consumption recording and issuer signature/key trust boundary were later implemented at synthetic/local scope; genuine external custody of receiver expectations, currency metadata still read from `bundle.json`, receipt-rule parity between the verifier and the downstream consumer, live authority sources, Go verifier, and production/distributed guarantees remain open.

## 14. v0.5 status update: RFC 8785 JCS verified + trusted issuer authentication + local replay store (synthetic/local)

This addendum records the current Model A reference-package state (as of PR #326, merged to `main`). It does **not** change the evaluation boundary into a production claim.

- **Matrix size:** 32 evaluated cases (A01-A13d, including A12). JS and Python verifiers agree and produce byte-identical reports.
- **Canonicalization (RFC 8785 JCS): VERIFIED (bundled vectors, JS+Python implementation evidence; not third-party certification).** Canonicalization follows RFC 8785 rules (UTF-16 key ordering, JSON string escaping, ECMAScript `Number::toString` for finite IEEE 754 numbers incl. decimals/exponents; `-0` normalized to `0`). 12 bundled conformance vectors pass in both verifiers. An explicit precision guard remains: integer tokens outside IEEE 754 safe-integer range are rejected (`UNSAFE_INTEGER`).
- **Trusted issuer authentication: BUILT (synthetic/local, TEST_EXECUTED).** Receiver-held `trustedIssuers` registry + `requireIssuerSignature` live in `receiver-expectations.json` (trust boundary). Evidence carries `issuer_attestation` (Ed25519) over a canonical payload binding request/revision/handoff/artifact/preparer/authority ids/issued_at. JS+Python fail closed: missing/unknown/untrusted/invalid/tampered signature (`ISSUER_ATTESTATION_MISSING`, `ISSUER_UNTRUSTED`, `ISSUER_SIGNATURE_INVALID`; A13-A13d).
  - **NOT_BUILT / NOT_CLAIMED:** HSM/KMS, production key custody/rotation/revocation, external PKI/CA, real issuer operations.
- **Replay consumption recording: BUILT (local file-backed).** `--replay-store <path>` records accepted REVIEW_ONLY replay digests in a local JSON store and rejects reuse as `REPLAY_CONSUMED` on subsequent runs.
  - **NOT_BUILT:** distributed replay ledger, HA/consensus, multi-region durability.
- **External receiver independence:** separate receiver-held file + separate-process verification supported; **real third-party custody NOT_PROVEN**.
- **Still NOT_BUILT / NOT_VERIFIED / NOT_PERFORMED:** live authority sources; Go verifier for Model A; receipt-rule parity closure beyond existing consumer; production deployment; independent security audit/certification; full regression beyond the listed Model A/integration tests; commercial/payment/customer proof.

Status labels remain strict: VERIFIED/TEST_EXECUTED/BUILT(local) do not imply production readiness, distributed correctness, or external assurance.
