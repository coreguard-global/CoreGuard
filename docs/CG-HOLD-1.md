# CG-HOLD/1 — Accountable Hold Lifecycle

Status: implemented in-process with JSON persistence and a timer, plus **Ed25519 signed approvals** for release, closure/refund and escalation acknowledgement. Production human queue, named owner SLA enforcement, external identity provider, and key custody/KMS are not built. The approval signature is real cryptography, but the trust root is the public key registered on the hold at creation; provisioning that key from a verified human identity is still an integration responsibility (see "Signed approval model" below).

## What is implemented now

- `agent-gate` fails closed at decision time.
- An unusable policy, a missing fact, or an unreadable expiry produces `HOLD`, never `ALLOW`.
- An expired intent produces `DENY`.
- The calling application cannot release or close its own hold (`APPLICATION_CANNOT_RELEASE_OWN_HOLD` / `APPLICATION_CANNOT_CLOSE_OWN_HOLD`).
- State guards: `releaseHold` and `closeHold` refuse already closed/released/refunded holds (`HOLD_ALREADY_CLOSED`); a duplicate `createHold` refuses to overwrite an existing hold (`HOLD_ID_COLLISION`).
- Signed approvals (NOT a self-asserted flag): `releaseHold`, `closeHold` and `acknowledgeEscalation` require an `authority` object `{ actorId, issuedAt, expiresAt, signature }` where `signature` is an Ed25519 signature by the key registered on the hold for the owner or backup owner.
- `createHold` accepts `ownerPublicKey` and `backupOwnerPublicKey` (Ed25519 SPKI PEM). Invalid keys are rejected with `TypeError`. A hold created without a key cannot be released/closed/acknowledged (`HOLD_AUTHORITY_UNCONFIGURED`); there is no fallback to `documented: true`.
- `signHoldApproval()` is the reference signer; production callers should sign outside the hold process with a KMS or hardware key.
- The hold lifecycle fields are defined in `agent-gate`: `holdId`, `ownerId`, `backupOwnerId`, `expiresAt`, `escalationAt`.
- `agent-gate` can create a hold through an injected hold lifecycle.
- `packages/hold-lifecycle` persists holds (including registered public keys) to a JSON file.
- `packages/hold-lifecycle` has a timer that escalates expired holds.
- Expired holds stay `HOLD` and create escalation events; events carry the owner/backup public keys so acknowledgement stays verifiable after reload.

## Signed approval model (important)

`authorityDenial()` verifies an Ed25519 signature over a canonical SHA-256 digest bound to:

- domain `CGEP/1:HOLD_APPROVAL` and version `CG-HOLD/1`;
- `action` (`RELEASE`, `CLOSE`, `REFUND`, `ACK_ESCALATION`);
- `holdId`, and `actorId` (must equal `ownerId` or `backupOwnerId`);
- `disposition` (`CLOSED`/`REFUNDED`) and `eventId` when the action needs them;
- `reason` (the effective reason stored on the hold or event);
- `issuedAt` and `expiresAt` (approval expiry).

Verification rules:

- The public key is read only from the hold (or its escalation event). A key supplied inside `authority` is ignored.
- `actorId` must be the owner or backup owner (`UNAUTHORIZED_ACTOR`).
- Missing/unsigned authority, including the old `{ actorId, documented: true }` shape, fails with `UNDOCUMENTED_AUTHORITY`.
- No registered Ed25519 key for that actor, or an unusable key, fails with `HOLD_AUTHORITY_UNCONFIGURED`.
- Malformed validity window or `issuedAt` more than 5 minutes in the future fails with `INVALID_APPROVAL`; `expiresAt <= now()` fails with `APPROVAL_EXPIRED`.
- A bad signature, or a valid signature reused for another hold, action, disposition, event or reason, fails with `INVALID_APPROVAL_SIGNATURE`.

`prototypeStatus()` reports `authorityModel: "ED25519_SIGNED_APPROVAL_BOUND_TO_HOLD"` and `authorityAssurance: "SIGNATURE_VERIFIED_AGAINST_HOLD_REGISTERED_KEY"`.

Limits that remain (do not overclaim):

- The root of trust is the key registered at `createHold`. If the caller who creates the hold can be tricked into registering an attacker key, the signature check will accept that attacker. Binding `ownerId` to a real human identity (SSO, WebAuthn, directory attestation) is still an integration responsibility.
- Key rotation and revocation are not implemented; rotate by closing/recreating holds or adding a registry in a later version.
- The process boundary is not enforced: anyone who can call the in-process API can submit a signed approval, but without the private key they cannot produce a valid signature for the owner's `actorId`.
- No tamper-evident external audit log; approvals are stored in the JSON store's `ownerResponse`/event fields.

## What is design-only

- A production human queue.
- A named owner with a response SLA.
- External identity binding for `ownerId`/`backupOwnerId` and managed key custody/KMS with rotation and revocation.
- A tamper-evident audit log and durable integration across separate processes beyond the JSON file.

## Core rule

A hold that expires without an owner response does not become `ALLOW`. It fails closed.
Human escalation is an in-process track in this prototype.
