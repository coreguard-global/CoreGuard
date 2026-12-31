# KMS / HSM Scoping (Draft)

Status: SCOPING ONLY. Not implemented. No provider selected. Production stays HOLD.

## Goal

Define what a managed KMS or HSM integration must provide before CoreGuard can claim managed key custody.

## Scope questions

1. Which keys are in scope: hold authority keys, evidence signing keys, or both?
2. Key hierarchy: root, wrapping, and signing keys. Who owns each level?
3. Operations: sign, verify, rotate, revoke, disable, and audit. Which are required?
4. Availability: what happens when the KMS/HSM is unreachable? Default is fail-closed HOLD.
5. Recovery: break-glass, backup, and restore. Who can approve recovery?
6. Audit: what logs does the provider expose? Can an outside party verify key use?
7. Boundary: what stays in CoreGuard, and what moves into the provider?
8. Cost: per-key, per-operation, and support tiers.

## Evaluation criteria

- Provider supports asymmetric signing (for example Ed25519 or customer-preferred algorithm).
- Key material never leaves the HSM boundary in clear.
- Rotation and revocation are auditable.
- Access control supports least privilege and separation of duties.
- Failure mode is explicit and testable (fail closed, no silent fallback to local keys).
- Terms allow independent assessment and evidence export.

## Required evidence before any production claim

- Provider selection record and signed agreement.
- Key hierarchy and policy document.
- Test results for sign, rotate, revoke, and unreachable-provider failure paths.
- Audit export sample that an outside party can verify.

## Honest boundary

Reference key handling in this repository is not a managed HSM. Do not present a local key file or mock as managed custody.
