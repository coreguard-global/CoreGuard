# CG-HOLD/1 — Accountable Hold Lifecycle

Status: implemented in-process with JSON persistence and a timer, plus **Ed25519 signed approvals** for release, closure/refund, escalation acknowledgement, and **owner/backup key rotation and revocation**. Production human queue, named owner SLA enforcement, external identity provider, and key custody/KMS are not built. The approval signature is real cryptography, but the trust root is the public key registered on the hold at creation; provisioning that key from a verified human identity is still an integration responsibility (see "Signed approval model" below).

## What is implemented now

- `agent-gate` fails closed at decision time.
- An unusable policy, a missing fact, or an unreadable expiry produces `HOLD`, never `ALLOW`.
- An expired intent produces `DENY`.
- The calling application cannot release or close its own hold (`APPLICATION_CANNOT_RELEASE_OWN_HOLD` / `APPLICATION_CANNOT_CLOSE_OWN_HOLD`).
- State guards: `releaseHold` and `closeHold` refuse already closed/released/refunded holds (`HOLD_ALREADY_CLOSED`); a duplicate `createHold` refuses to overwrite an existing hold (`HOLD_ID_COLLISION`).
- Signed approvals (NOT a self-asserted flag): `releaseHold`, `closeHold` and `acknowledgeEscalation` require an `authority` object `{ actorId, keyId, issuedAt, expiresAt, signature }` where `signature` is an Ed25519 signature by an ACTIVE key registered on the hold for the owner or backup owner.
- `createHold` accepts `ownerPublicKey` and `backupOwnerPublicKey` (Ed25519 SPKI PEM). Invalid keys are rejected with `TypeError`. A hold created without a key cannot be released/closed/acknowledged (`HOLD_AUTHORITY_UNCONFIGURED`); there is no fallback to `documented: true`.
- `holdKeyId()` derives the stable key id (`sha256:<hex>` over the SPKI DER bytes of the Ed25519 public key). Approvals bind this key id, so an approval is tied to one concrete key, not just an actor name.
- `signHoldApproval()` is the reference signer; production callers should sign outside the hold process with a KMS or hardware key.
- The hold lifecycle fields are defined in `agent-gate`: `holdId`, `ownerId`, `backupOwnerId`, `expiresAt`, `escalationAt`.
- `agent-gate` can create a hold through an injected hold lifecycle.
- `packages/hold-lifecycle` persists holds (including the key registry and key-change events) to a JSON file. Legacy stores without a registry are migrated in memory by registering `ownerPublicKey`/`backupOwnerPublicKey` as ACTIVE keys.
- `packages/hold-lifecycle` has a timer that escalates expired holds.
- Expired holds stay `HOLD` and create escalation events; approval verification for an escalation acknowledgement reads the hold's live key registry, so rotation or revocation after the escalation is honored.
- `rotateAuthorityKey()` replaces the ACTIVE key of a role (`OWNER` or `BACKUP`) with a new Ed25519 key. The old key becomes `ROTATED`.
- `revokeAuthorityKey()` permanently revokes the ACTIVE key of a role. The key becomes `REVOKED`.

## Signed approval model (important)

`authorityDenial()` verifies an Ed25519 signature over a canonical SHA-256 digest bound to:

- domain `CGEP/1:HOLD_APPROVAL` and version `CG-HOLD/1`;
- `action` (`RELEASE`, `CLOSE`, `REFUND`, `ACK_ESCALATION`, `ROTATE_KEY`, `REVOKE_KEY`);
- `holdId`, and `actorId` (must equal `ownerId` or `backupOwnerId`);
- `keyId` (the signing key's id);
- `role` and `newKeyId` for key-change approvals (`ROTATE_KEY`/`REVOKE_KEY`);
- `disposition` (`CLOSED`/`REFUNDED`) and `eventId` when the action needs them;
- `reason` (the effective reason stored on the hold, event or key event);
- `issuedAt` and `expiresAt` (approval expiry).

Verification rules:

- The public key is read only from the hold's key registry (or, for an absent hold record, keys copied onto the escalation event). A key supplied inside `authority` is ignored.
- `actorId` must be the owner or backup owner (`UNAUTHORIZED_ACTOR`).
- Missing/unsigned authority, including the old `{ actorId, documented: true }` shape, fails with `UNDOCUMENTED_AUTHORITY`.
- No registered Ed25519 key for that actor fails with `HOLD_AUTHORITY_UNCONFIGURED`.
- A `keyId` that is not in the hold's registry for that actor fails with `INVALID_APPROVAL_SIGNATURE` (same answer as a bad signature).
- A registered key whose status is `ROTATED` or `REVOKED` fails with `HOLD_KEY_REVOKED`, even if `expiresAt` is still in the future.
- Malformed validity window or `issuedAt` more than 5 minutes in the future fails with `INVALID_APPROVAL`; `expiresAt <= now()` fails with `APPROVAL_EXPIRED`.
- A bad signature, or a valid signature reused for another hold, action, disposition, event, reason, role, or new key fails with `INVALID_APPROVAL_SIGNATURE`.

`prototypeStatus()` reports `authorityModel: "ED25519_SIGNED_APPROVAL_BOUND_TO_HOLD"`, `authorityAssurance: "SIGNATURE_VERIFIED_AGAINST_HOLD_REGISTERED_KEY"`, `keyRotation: "IMPLEMENTED_IN_PROCESS"` and `keyRevocation: "IMPLEMENTED_IN_PROCESS"`.

## Key rotation and revocation (important)

Each hold carries an `authorityKeys` registry (`OWNER` and `BACKUP`) and an append-only-in-practice `keyEvents` list. Every registered key entry stores `{ keyId, publicKey, status, registeredAt, addedBy, endedAt, endedBy, reason }` with status `ACTIVE`, `ROTATED`, or `REVOKED`.

- **Rotate:** sign a `ROTATE_KEY` approval with an ACTIVE owner or backup key for THIS hold, binding `role` and `newKeyId` (derived from the new Ed25519 public key). Call `rotateAuthorityKey({ holdId, role, newPublicKey, authority, reason })`. The signer may be the key being rotated (self-rotation) or the other role (recovery). The old key becomes `ROTATED`; the new key becomes `ACTIVE`; `ownerPublicKey`/`backupOwnerPublicKey` points at the new active key.
- **Revoke:** sign a `REVOKE_KEY` approval with an ACTIVE owner or backup key for THIS hold, binding `role`. Call `revokeAuthorityKey({ holdId, role, authority, reason })`. The signer may be the key being revoked (self-revocation) or the other role (for example, backup revokes a compromised owner key). The revoked key becomes `REVOKED`; the role's current public key field becomes `null`.
- **Revocation is bound to the hold and to approvals:** the approval digest includes `holdId`, `actorId`, `keyId`, `role` (and `newKeyId` for rotation) and `reason`. An approval for another hold, role, action, or key fails with `INVALID_APPROVAL_SIGNATURE`. Each key event stores that `approvalDigest` and the signed `authority` object.
- **Revocation invalidates approvals:** after rotation or revocation, any approval signed by the old key fails with `HOLD_KEY_REVOKED`, regardless of its validity window. Approvals signed by the new ACTIVE key work.
- **Revocation is permanent per hold:** a key id that exists anywhere in the hold's registry (ACTIVE, ROTATED, or REVOKED) cannot be registered again by rotation (`KEY_ALREADY_REGISTERED`).
- **Fail-closed edge cases:** an unknown role returns `INVALID_AUTHORITY_ROLE`; revoking a role with no active key returns `HOLD_KEY_ALREADY_REVOKED` (or `HOLD_AUTHORITY_UNCONFIGURED` when the role was never configured); rotating a role with no active key returns `HOLD_AUTHORITY_UNCONFIGURED`. If both owner and backup keys are revoked, no signed approval can release, close, refund or acknowledge the hold; the hold stays `HOLD` and still escalates.
- **Persistence:** the key registry and key events persist in the JSON store and reload with the same statuses and digests.

Limits that remain (do not overclaim):

- The root of trust is the key registered at `createHold`. If the caller who creates the hold can be tricked into registering an attacker key, the signature check will accept that attacker. Binding `ownerId` to a real human identity (SSO, WebAuthn, directory attestation) is still an integration responsibility.
- Keys are registered per hold, not in a global identity directory. Rotation/revocation does not propagate to other holds owned by the same actor.
- The process boundary is not enforced: anyone who can call the in-process API can submit a signed approval, but without the private key they cannot produce a valid signature for the owner's `actorId`.
- No tamper-evident external audit log; approvals and key events are stored in the JSON store (`ownerResponse`, key-event fields).
- Key provisioning from an external KMS/hardware key and recovery policy approval are not production features.

## What is design-only

- A production human queue.
- A named owner with a response SLA.
- External identity binding for `ownerId`/`backupOwnerId` and managed key custody/KMS. A design-only plan for binding owner/backup keys to a verified human identity and for identity-bound rotation/revocation lives in `docs/PLAN-HOLD-IDENTITY-2026-12-25-ar.md`; it is not implemented and changes no current behavior.
- A tamper-evident audit log and durable integration across separate processes beyond the JSON file.

## Core rule

A hold that expires without an owner response does not become `ALLOW`. It fails closed.
Human escalation is an in-process track in this prototype.
