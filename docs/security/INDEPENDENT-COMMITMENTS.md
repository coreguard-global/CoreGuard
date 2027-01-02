# Independent Commitments (Generic)

## 1. Purpose
`@coreguard/independent-commitments` provides small, fail-closed verification primitives for cases where a receiver must compare evidence against **independently held expectations**.

It is intentionally narrow: artifact digest commitment verification and three-way actor identity binding. It does **not** implement authority lifecycle, replay stores, payment authorization, or workflow orchestration.

## 2. Threat model
Defends against:
- A producer declaring a digest that does not match the submitted artifact.
- A producer substituting an artifact and recomputing a self-consistent declared digest while the receiver holds a different expected digest.
- Missing/malformed receiver expectations being treated as acceptance.
- Actor identity mismatch between evidence, receiver-accepted expectation, and authority record.
- Ambiguous/unsupported inputs causing permissive behavior.

Out of scope: issuer cryptographic authenticity, external receiver independence, live authority sources, freshness/replay enforcement, financial authorization.

## 3. Receiver-held expected digest
The receiver-expected artifact digest MUST be supplied by the caller from an independently held source (configuration, pinned manifest, trusted registry, or other receiver-controlled input). The function does not derive or fetch expectations.

## 4. Artifact integrity invariant
`computed_artifact_digest == declared_artifact_digest == receiver_expected_artifact_digest`

- `computed_artifact_digest` is computed from the submitted artifact using CGEP/1 canonicalization bytes (`@coreguard/canonical` `canonicalize()`) hashed with SHA-256.
- `declaredDigest` is supplied by evidence/producer.
- `expectedDigest` is independently supplied by receiver.

Any missing/invalid/mismatch/unsupported value fails closed.

## 5. Three-way actor identity invariant
`evidenceActorId == receiverExpectedActorId == authorityActorId`

All values must be non-empty strings. Missing/invalid/mismatch fails closed. Comparison is exact (case-sensitive), no coercion.
Role mapping: a "preparer" is one domain-specific actor role; the generic API uses `actor`.

## 6. API reference
### `digestCanonicalValue(value)`
Returns `{ digest: "sha256:<hex64>", canonical: "<canonical-string>" }` or throws on unsupported/ambiguous values.

### `sha256Digest(bytes)`
Returns `sha256:<hex64>` for bytes.

### `isValidSha256Digest(value)`
Returns boolean for `sha256:` + 64 lowercase hex chars.

### `verifyArtifactCommitment({ artifact, declaredDigest, expectedDigest, digestAlgorithm? })`
- `digestAlgorithm` default: `SHA-256` (only supported value).
- Returns `{ ok: true, reason: "ARTIFACT_DIGEST_MATCH", computedDigest }` on match.
- Returns `{ ok: false, reason, computedDigest? }` on failure.

### `verifyActorIdentityBinding({ evidenceActorId, receiverExpectedActorId, authorityActorId })`
- Returns `{ ok: true, reason: "ACTOR_ID_MATCH" }` or `{ ok: false, reason }`.

## 7. Input/output examples
```js
import { digestCanonicalValue, verifyArtifactCommitment, verifyActorIdentityBinding } from "@coreguard/independent-commitments";

const artifact = { requestId: "REQ-100", revision: 2, amountMinor: 1500 };
const expected = digestCanonicalValue(artifact).digest;
verifyArtifactCommitment({ artifact, declaredDigest: expected, expectedDigest: expected });
// => { ok: true, reason: "ARTIFACT_DIGEST_MATCH", computedDigest: "sha256:..." }

verifyActorIdentityBinding({ evidenceActorId: "actor-1", receiverExpectedActorId: "actor-1", authorityActorId: "actor-1" });
// => { ok: true, reason: "ACTOR_ID_MATCH" }
```

## 8. Reason-code reference
Artifact: `INPUT_INVALID`, `UNSUPPORTED_DIGEST_ALGORITHM`, `EXPECTED_ARTIFACT_DIGEST_MISSING`, `EXPECTED_ARTIFACT_DIGEST_INVALID`, `DECLARED_ARTIFACT_DIGEST_MISSING`, `DECLARED_ARTIFACT_DIGEST_INVALID`, `ARTIFACT_DIGEST_COMPUTATION_FAILED`, `DECLARED_ARTIFACT_DIGEST_MISMATCH`, `EXPECTED_ARTIFACT_DIGEST_MISMATCH`, `ARTIFACT_DIGEST_MATCH`.

Actor: `INPUT_INVALID`, `EXPECTED_ACTOR_ID_MISSING`, `EXPECTED_ACTOR_ID_INVALID`, `EVIDENCE_ACTOR_ID_MISSING`, `EVIDENCE_ACTOR_ID_INVALID`, `AUTHORITY_ACTOR_ID_MISSING`, `AUTHORITY_ACTOR_ID_INVALID`, `ACTOR_ID_MISMATCH`, `ACTOR_ID_MATCH`.

## 9. Canonicalization profile (CGEP/1)
Digest input is UTF-8 bytes of `canonicalize(value)` from `@coreguard/canonical` (project CGEP/1 canonicalization profile). Deterministic for supported values; throws on unsupported/ambiguous values (e.g. unsafe numbers, bigints).

**RFC8785_NOT_VERIFIED.** Do not claim RFC 8785 JCS compliance.

## 10. Security limitations
- No cryptographic signature / issuer authenticity verification.
- No authority freshness/expiry/revocation/replay logic.
- No external receiver-independence mechanism (caller controls input source).
- No key custody / HSM / trust store.
- No financial authorization semantics.
- SHA-256 only.

## 11. Usage examples
```js
const a = verifyArtifactCommitment({ artifact, declaredDigest, expectedDigest });
if (!a.ok) return { decision: "HOLD", reason: a.reason };
const id = verifyActorIdentityBinding({ evidenceActorId, receiverExpectedActorId, authorityActorId });
if (!id.ok) return { decision: "HOLD", reason: id.reason };
```

## 12. Production prerequisites
- Independently controlled receiver expectation source (not producer-supplied).
- Signed/authenticated transport or storage for expectations where needed.
- Authority lifecycle/replay/freshness checks in surrounding system.
- Issuer authenticity/signature verification where required.
- Threat review for canonicalization/profile compatibility.
- Test evidence on target runtime(s).

Status labels: **IMPLEMENTED** (this primitive). **TESTED** (focused JS tests). **NOT_PROVEN** (external receiver independence, issuer authenticity). **NOT_BUILT** (live authority validation, production integration).
