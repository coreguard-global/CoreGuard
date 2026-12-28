# G092 - Cryptographic Evidence Spec (Design)

## Goal
Make evidence authenticity verifiable independently with explicit trust boundaries.

## Principles (No claim without evidence)
- Do not implement custom crypto. Use established libraries/primitives (Node crypto / audited libs).
- Separate: **key possession** vs **evidence authenticity** vs **provider identity** vs **provider business truth**.

## Evidence contract (next versioned iteration)
- Versioned envelope (`CG-EVIDENCE/1` now; future `CG-EVIDENCE/2` only with migration).
- Canonicalization: explicit, versioned (JCS-CG/1 currently used in code path; evaluate standard RFC 8785 JCS interoperability before changing).
- Required fields: tenant/operation/attempt/outbox/provider/event id, outcome, observed_at, payload digest, key id, algorithm, signature.
- Digest: SHA-256 over canonicalized payload (explicit domain/separator rules).
- Signature: Ed25519 (current) or justified alternative; algorithm agility explicit and allowlisted.

## Trust store / key lifecycle
- Trusted keys configured out-of-band (not from evidence envelope).
- Key record: key_id, tenant/provider binding, algorithm, public key, status(active/revoked), not_before, expires_at, rotation_parent(optional).
- Verification rules: reject unknown, revoked, expired, not-yet-valid, binding mismatch.
- Rotation: overlap window with explicit validity periods; audit old/new key usage.
- Revocation: immediate fail-closed for new confirmations.

## Verification audit record
- Persist: evidence id/event id, digest, key id, algorithm, verification status, reason, timestamps, bound identity, verifier build/version.

## Current implementation (evidence)
- Implemented: `packages/agent-commerce/prod/v2-evidence.mjs` + `test/integrations/control-plane-prod-v2-evidence.test.mjs`.
- Gaps: trust-store product API, rotation/revocation workflows, external key custody/HSM policy, independent bundle verifier for this envelope, standard JCS interoperability decision record.
