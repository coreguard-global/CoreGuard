# CG-HOLD/1 — Accountable Hold Lifecycle

Status: reference/in-process implementation (not a hosted production service). Implemented: JSON persistence + timer, **Ed25519 signed approvals** for release/closure/refund/escalation-ack and **owner/backup key rotation and revocation**, opt-in **attester-signed identity binding**, file-backed **human review queue** + **named-owner SLA enforcement**, reference **KMS signer-provider interface** (`LocalFileKmsProvider`), reference **identity status feed** verifier (signed feed, fail-closed), reference **WebAuthn/OIDC verifiers** (offline, Ed25519 reference format) that bridge into hold identity/approval evidence, and **agent-gate reference integration** (`evaluate` enqueues hold+SLA; `resolveHoldIntegration` resolves lifecycle+queue).

Honest boundaries (not claimed as built/connected): hosted production queue/SLA service, live WebAuthn browser ceremony / live OIDC provider / external IdP status APIs, managed KMS/HSM custody, tamper-evident external audit log, and external customer production adoption. The cryptography is real; trust roots are the keys configured/registered (and attester keys when identity binding is enabled).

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
- `packages/hold-lifecycle` persists holds (including the key registry, key-change events, identity bindings and identity events) to a JSON file. Legacy stores without these fields are migrated in memory: keys become ACTIVE and identity bindings stay `UNBOUND`.
- `packages/hold-lifecycle` has a timer that escalates expired holds.
- Expired holds stay `HOLD` and create escalation events; approval verification for an escalation acknowledgement reads the hold's live key registry and identity binding, so rotation, revocation or expiry after the escalation is honored.
- `rotateAuthorityKey()` replaces the ACTIVE key of a role (`OWNER` or `BACKUP`) with a new Ed25519 key. The old key becomes `ROTATED`. On identity-bound holds it also requires a fresh identity claim for the same human subject.
- `revokeAuthorityKey()` permanently revokes the ACTIVE key of a role. The key becomes `REVOKED` and its identity binding becomes `KEY_INACTIVE`.
- Identity binding is opt-in through `identityRequired: true` (or `identityScheme: "CG-HOLD/1:IDENTITY1"`, or passing identity claims). `createHold` accepts `ownerIdentityClaim` and `backupIdentityClaim`. Holds without identity remain `UNBOUND` and keep their previous behavior.
- `bindAuthorityIdentity()` binds an existing ACTIVE owner or backup key on an already created hold to an attester-signed identity claim, without recreating the hold. It requires a `BIND_IDENTITY` approval signed by the ACTIVE key of that same role and a matching claim bound to `holdId`. The hold becomes identity-enabled; the other role stays `UNBOUND` until bound the same way. A role that is already `VERIFIED` is refused with `IDENTITY_BINDING_ALREADY_VERIFIED`.
- `reattestAuthorityIdentity()` refreshes the binding of the same human on the same ACTIVE key with a `REATTEST_IDENTITY` approval and a fresh attester claim bound to `holdId`. The old binding becomes `SUPERSEDED`; the new binding gets a new `bindingId` and `claimDigest`, so approvals signed for the old binding fail with `IDENTITY_BINDING_MISMATCH`.
- `revokeIdentityBinding()` marks a role binding `REVOKED` without changing its ACTIVE key. It requires a `REVOKE_IDENTITY` approval bound to the target role; later approvals by that role fail with `IDENTITY_REVOKED` until re-attestation or key rotation with a fresh claim.
- `signIdentityClaim()` and `holdRequestDigest()` are the reference helpers for attester-signed identity claims at hold creation; rotation and later-binding claims bind `holdId` directly. Creation requests must carry a unique caller-generated `requestNonce` (for example a 128-bit random hex value or UUID); it is included in the request digest and in the signed identity claim/claim digest, persisted on the hold as `requestNonce`, and checked for reuse across stored holds. Missing or blank nonces fail with `HOLD_REQUEST_NONCE_REQUIRED`; reusing a nonce on another hold request fails with `HOLD_REQUEST_NONCE_REPLAY`. For identity-enabled creation requests, `requestNonce` is also included in the `holdId` derivation material, so two requests with identical fields and timestamp but different nonces get different hold ids instead of `HOLD_ID_COLLISION`; non-identity hold id derivation is unchanged.

## Signed approval model (important)

`authorityDenial()` verifies an Ed25519 signature over a canonical SHA-256 digest bound to:

- domain `CGEP/1:HOLD_APPROVAL` and version `CG-HOLD/1`;
- `action` (`RELEASE`, `CLOSE`, `REFUND`, `ACK_ESCALATION`, `ROTATE_KEY`, `REVOKE_KEY`, `BIND_IDENTITY`, `REATTEST_IDENTITY`, `REVOKE_IDENTITY`);
- `holdId`, and `actorId` (must equal `ownerId` or `backupOwnerId`);
- `keyId` (the signing key's id);
- `role` and `newKeyId` for key-change approvals (`ROTATE_KEY`/`REVOKE_KEY`);
- `disposition` (`CLOSED`/`REFUNDED`) and `eventId` when the action needs them;
- `reason` (the effective reason stored on the hold, event or key event);
- `issuedAt` and `expiresAt` (approval expiry);
- optional `identityBindingId` and `claimDigest` when the approval is used on an identity-enabled hold, bound to the signing role's current binding. They are omitted from the digest when absent, so approvals on non-identity holds keep their existing digest. `signHoldApproval()` accepts both fields; providing only one fails with a `TypeError`.

Verification rules:

- The public key is read only from the hold's key registry (or, for an absent hold record, keys copied onto the escalation event). A key supplied inside `authority` is ignored.
- `actorId` must be the owner or backup owner (`UNAUTHORIZED_ACTOR`).
- Missing/unsigned authority, including the old `{ actorId, documented: true }` shape, fails with `UNDOCUMENTED_AUTHORITY`.
- No registered Ed25519 key for that actor fails with `HOLD_AUTHORITY_UNCONFIGURED`.
- A `keyId` that is not in the hold's registry for that actor fails with `INVALID_APPROVAL_SIGNATURE` (same answer as a bad signature).
- A registered key whose status is `ROTATED` or `REVOKED` fails with `HOLD_KEY_REVOKED`, even if `expiresAt` is still in the future.
- On identity-bound holds, the signing key must have an `ACTIVE` identity binding for the same actor and key id, otherwise `HOLD_IDENTITY_UNVERIFIED`; an expired identity attestation fails with `IDENTITY_ATTESTATION_EXPIRED`; a non-verified binding fails with `IDENTITY_REVOKED`. The `identityBindingId` and `claimDigest` in the approval must match the signing role's current binding, otherwise `IDENTITY_BINDING_MISMATCH` (a `REATTEST_IDENTITY` approval is the recovery path for expired or revoked bindings and must match the existing binding). When an `identityStatusResolver` is configured, it is called after the local binding checks and before signature verification; `ACTIVE` allows the approval, `REVOKED` returns `IDENTITY_REVOKED`, `EXPIRED` returns `IDENTITY_ATTESTATION_EXPIRED`, and `UNKNOWN`, an invalid result or a thrown error returns `IDENTITY_STATUS_UNAVAILABLE`.
- Malformed validity window or `issuedAt` more than 5 minutes in the future fails with `INVALID_APPROVAL`; `expiresAt <= now()` fails with `APPROVAL_EXPIRED`.
- A bad signature, or a valid signature reused for another hold, action, disposition, event, reason, role, or new key fails with `INVALID_APPROVAL_SIGNATURE`.

`prototypeStatus()` reports `authorityModel: "ED25519_SIGNED_APPROVAL_BOUND_TO_HOLD"`, `authorityAssurance: "SIGNATURE_VERIFIED_AGAINST_HOLD_REGISTERED_KEY"`, `keyRotation: "IMPLEMENTED_IN_PROCESS"`, `keyRevocation: "IMPLEMENTED_IN_PROCESS"`, `identityBinding: "IMPLEMENTED_IN_PROCESS"`, `identityModel: "ATTESTER_SIGNED_IDENTITY_CLAIM_BOUND_TO_HOLD_KEY"` and `identityProviderIntegration: "NOT_BUILT"`.

## Key rotation and revocation (important)

Each hold carries an `authorityKeys` registry (`OWNER` and `BACKUP`) and an `keyEvents` list. Every registered key entry stores `{ keyId, publicKey, status, registeredAt, addedBy, endedAt, endedBy, reason }` with status `ACTIVE`, `ROTATED`, or `REVOKED`.

- **Rotate:** sign a `ROTATE_KEY` approval with an ACTIVE owner or backup key for THIS hold, binding `role` and `newKeyId` (derived from the new Ed25519 public key). Call `rotateAuthorityKey({ holdId, role, newPublicKey, authority, reason, newIdentityClaim? })`. The signer may be the key being rotated (self-rotation) or the other role (recovery). The old key becomes `ROTATED`; the new key becomes `ACTIVE`; `ownerPublicKey`/`backupOwnerPublicKey` points at the new active key.
- **Revoke:** sign a `REVOKE_KEY` approval with an ACTIVE owner or backup key for THIS hold, binding `role`. Call `revokeAuthorityKey({ holdId, role, authority, reason })`. The signer may be the key being revoked (self-revocation) or the other role (for example, backup revokes a compromised owner key). The revoked key becomes `REVOKED`; the role's current public key field becomes `null`.
- **Revocation is bound to the hold and to approvals:** the approval digest includes `holdId`, `actorId`, `keyId`, `role` (and `newKeyId` for rotation) and `reason`. An approval for another hold, role, action, or key fails with `INVALID_APPROVAL_SIGNATURE`. Each key event stores that `approvalDigest` and the signed `authority` object.
- **Revocation invalidates approvals:** after rotation or revocation, any approval signed by the old key fails with `HOLD_KEY_REVOKED`, regardless of its validity window. Approvals signed by the new ACTIVE key work.
- **Revocation is permanent per hold:** a key id that exists anywhere in the hold's registry (ACTIVE, ROTATED, or REVOKED) cannot be registered again by rotation (`KEY_ALREADY_REGISTERED`).
- **Fail-closed edge cases:** an unknown role returns `INVALID_AUTHORITY_ROLE`; revoking a role with no active key returns `HOLD_KEY_ALREADY_REVOKED` (or `HOLD_AUTHORITY_UNCONFIGURED` when the role was never configured); rotating a role with no active key returns `HOLD_AUTHORITY_UNCONFIGURED`. If both owner and backup keys are revoked, no signed approval can release, close, refund or acknowledge the hold; the hold stays `HOLD` and still escalates.
- **Persistence:** the key registry, key events, identity bindings and identity events persist in the JSON store and reload with the same statuses and digests.

## Identity binding (important)

When identity binding is enabled on a hold (`identityScheme: "CG-HOLD/1:IDENTITY1"`), each configured owner/backup key must be bound to a verified human subject before it can approve anything:

- **Claim format:** an attester-signed claim with domain `CGEP/1:HOLD_IDENTITY` and version `CG-HOLD/1`, bound to `attesterId`, `actorId` (must equal `ownerId` or `backupOwnerId`), `role` (`OWNER`/`BACKUP`), `subjectId` (pseudonymous subject id from the verifier), `keyId` (fingerprint of the registered public key), `provider` (for example `webauthn` or `oidc-sso`), `assurance` (`ATTESTED` or `VERIFIED`; `DECLARED` is rejected), `evidenceDigest` (digest of the provider verification evidence, never raw identity data), validity window, and `holdId` (rotation) or `requestDigest` plus the matching unique `requestNonce` (creation).
- **Attester trust root:** `createHoldLifecycle({ identityAttesters: [{ attesterId, publicKey }] })`. Attester keys are Ed25519 SPKI PEM configured in-process by the caller; a key supplied inside a claim or authority is never trusted. `signIdentityClaim()` is the offline reference signer and `holdRequestDigest()` binds the creation request fields (job, amount, owner/backup ids, keys, expiry, escalation, application) together with the unique `requestNonce`. `identityClaimDigest()` signs the nonce explicitly; changing the nonce changes both the request digest and the claim digest.
- **Verification:** `createHold` verifies both claims before creating the hold and stores `identityBindings.OWNER` / `.BACKUP` with `status: "VERIFIED"`, `subjectId`, `keyId`, `provider`, `assurance`, `evidenceDigest`, `claimDigest`, `attesterId`, validity window and the signed claim. Two `BIND_IDENTITY` events are stored in `identityEvents`.
- **Later binding on an existing hold:** `bindAuthorityIdentity({ holdId, role, claim, authority, reason })` verifies a `BIND_IDENTITY` approval signed by the ACTIVE key of the target role (digest bound to hold, actor, key id, role and reason) plus an attester claim bound to `holdId`, role, actor id and key id. It stores a `VERIFIED` binding and a `BIND_IDENTITY` identity event with both digests, switches the hold to `CG-HOLD/1:IDENTITY1`, and rejects a second binding for a `VERIFIED` role (`IDENTITY_BINDING_ALREADY_VERIFIED`). The other role stays `UNBOUND` and its approvals fail with `HOLD_IDENTITY_UNVERIFIED` until it is bound the same way.
- **Fail-closed codes:** `HOLD_IDENTITY_UNVERIFIED` (identity required but claim or binding missing), `HOLD_REQUEST_NONCE_REQUIRED` (identity-enabled create request missing/blank `requestNonce`), `HOLD_REQUEST_NONCE_REPLAY` (`requestNonce` already used by another stored hold), `IDENTITY_ATTESTER_UNCONFIGURED`, `INVALID_IDENTITY_ATTESTATION` (bad shape/signature, wrong role, wrong request/hold or nonce, refused assurance), `IDENTITY_KEY_MISMATCH`, `IDENTITY_ACTOR_MISMATCH`, `IDENTITY_ATTESTATION_EXPIRED`, `DUPLICATE_IDENTITY_SUBJECT` (owner and backup must be different humans), `IDENTITY_SUBJECT_MISMATCH` (rotation or re-attestation to a different human), `IDENTITY_BINDING_ALREADY_VERIFIED`, `IDENTITY_BINDING_ALREADY_REVOKED`, `IDENTITY_BINDING_MISMATCH`, `IDENTITY_REVOKED`, `IDENTITY_STATUS_UNAVAILABLE`.
- **Approval gating:** on identity-bound holds, every approval (`RELEASE`, `CLOSE`, `REFUND`, `ACK_ESCALATION`, `ROTATE_KEY`, `REVOKE_KEY`, `REATTEST_IDENTITY`, `REVOKE_IDENTITY`) requires an active binding for the signing key/actor and matching `identityBindingId`/`claimDigest`; the attestation must still be inside its validity window. `BIND_IDENTITY` itself is authorized by the target role's ACTIVE key plus the attester claim, so it can bind an `UNBOUND` role without requiring a prior binding.
- **Re-attestation:** `reattestAuthorityIdentity` accepts an existing binding (including an expired or locally `REVOKED` one), keeps the same `subjectId` and ACTIVE key, and requires a `REATTEST_IDENTITY` approval signed by that role's ACTIVE key and bound to the existing binding. The old binding becomes `SUPERSEDED`; the new binding is `VERIFIED` with a fresh `bindingId`, `claimDigest` and validity window. A different subject fails with `IDENTITY_SUBJECT_MISMATCH`; a subject already verified for the other role fails with `DUPLICATE_IDENTITY_SUBJECT`.
- **Identity binding revocation:** `revokeIdentityBinding({ holdId, role, authority, reason })` requires a `REVOKE_IDENTITY` approval bound to the target role, signed by that role's ACTIVE key or by another active owner/backup key through the normal approval gate. It sets the binding to `REVOKED` and leaves the key `ACTIVE`; later approvals by that role fail with `IDENTITY_REVOKED`. A second revocation returns `IDENTITY_BINDING_ALREADY_REVOKED`; an `UNBOUND` role returns `HOLD_IDENTITY_UNVERIFIED`. Re-attestation or key rotation with a fresh claim restores a `VERIFIED` binding.
- **Rotation:** `rotateAuthorityKey` requires `newIdentityClaim` bound to the same hold, the new key id, the role actor id and the same `subjectId` as the existing binding. The old binding becomes `SUPERSEDED`; the new key gets a fresh `VERIFIED` binding. A claim for another hold, another key, or another human is rejected. If another role signs the rotation, the target role's binding must still be `VERIFIED`, unexpired and acceptable to the configured resolver.
- **External status check:** `createHoldLifecycle({ identityStatusResolver })` accepts an optional function `(binding) => ({ status: "ACTIVE"|"REVOKED"|"EXPIRED"|"UNKNOWN", checkedAt })`. On identity-bound holds it is called for each approval (and for the target binding when the other role rotates a key): `ACTIVE` allows, `REVOKED` returns `IDENTITY_REVOKED`, `EXPIRED` returns `IDENTITY_ATTESTATION_EXPIRED`, and `UNKNOWN`, a malformed result or a thrown error returns `IDENTITY_STATUS_UNAVAILABLE`. It is an in-process callback; no live IdP/status API client is included.
- **Revocation:** `revokeAuthorityKey` marks the key `REVOKED` and its binding `KEY_INACTIVE`; later approvals fail with `HOLD_KEY_REVOKED`. If one role's key is revoked, the other role still works if its identity binding is valid; both revoked stays fail-closed.
- **Legacy compatibility:** holds created without identity fields are `identityScheme: "UNBOUND"` with `UNBOUND` bindings and keep the existing behavior. Existing JSON stores migrate on load without binding identity retroactively.

Security limits of identity binding (do not overclaim):

- The attester keys are configured in-process by the caller. If a caller is tricked into configuring an attacker attester key, that attester can attest fake identities. Bootstrapping attester trust (who attests the attester, key rotation for attesters) is an owner-governed integration responsibility and is not built.
- This is the offline reference claim format. Live WebAuthn attestation verification, OIDC/SSO token validation, provider challenge/nonce handling and provider metadata are adapter responsibilities and are not built (`identityProviderIntegration: "NOT_BUILT"`). The `requestNonce` is a caller-generated request-level replay guard persisted per lifecycle store; it is not a provider challenge and does not prevent a race by someone who has already obtained the signed claim before first use.
- `subjectId` is pseudonymous and evidence is stored as a digest only; no raw PII is stored. Linking `subjectId` to a legal identity or preventing one human from enrolling multiple subjects is a provider/policy responsibility.
- The binding is per hold. Local revocation of a binding in one hold does not propagate to other holds; the optional `identityStatusResolver` callback is the integration point for a provider status list or global revocation feed, but no live feed is included.
- Owner/backup transfer to a different human (`TRANSFER_AUTHORITY`) is design-only (see the plan below).

## Reference integrations now built (offline / in-process)

- **Human review queue (reference, file-backed):** `packages/hold-lifecycle/reference-integrations.mjs` `createHoldReviewQueue()` ? enqueue/ack/escalate/resolve, named owner/backup assignment, dedupe by open holdId, corrupt-store fail-closed.
- **Named-owner SLA enforcement (reference):** `evaluateHoldSla()` / `enforceHoldSla()` ? ack/resolve deadlines, breach detection, auto-escalation on breach (fail-closed on corrupt/invalid state).
- **KMS signer-provider interface (reference):** `createLocalFileKmsProvider()` ? key id/public key/signDigest/rotate/revoke/audit/status; local file-backed reference only (NOT HSM / NOT cloud KMS). Production should plug an AWS/GCP/Azure/HSM provider behind the same interface.
- **Identity status feed (reference, offline):** `signIdentityStatusFeed()` / `verifyIdentityStatusFeed()` / `checkIdentityStatusInFeed()` ? signed status feed, freshness/expiry/signature checks, ACTIVE/REVOKED/SUSPENDED/UNKNOWN fail-closed. Not a live IdP status API connection.
- **WebAuthn/OIDC reference verifiers (offline):** `verifyWebAuthnReferenceAssertion()` / `signWebAuthnReferenceAssertion()` and `verifyOidcReferenceToken()` / `signOidcReferenceToken()` ? reference Ed25519 verifiers for assertion/token-shaped payloads (fail-closed on challenge/origin/rpId/issuer/audience/nonce/expiry/signature mismatch). Bridges: `identityClaimFromVerifiedOidc()`, `approvalFromVerifiedWebAuthn()`. NOT a browser WebAuthn ceremony and NOT a live OIDC provider/JWKS integration.
- **Agent-gate integration (reference):** `evaluate()` can create the hold, enqueue queue item, and return SLA metadata (`holdIntegration`). `resolveHoldIntegration()` resolves lifecycle+queue together (queue updated only on lifecycle success). Fail-closed: queue/SLA errors never become ALLOW.

## Still not built / not connected (honest)

- Hosted production human-review queue/SLA service (managed, HA, multi-process).
- Live WebAuthn browser ceremony and live OIDC/SSO provider integration (real JWKS/OIDC discovery/provider metadata/nonce-session binding).
- External identity status resolution against live IdP APIs / global revocation feeds (only the fail-closed `identityStatusResolver` callback hook exists).
- Managed key custody/KMS/HSM production connection (the interface/reference exists; a real KMS is not connected).
- A tamper-evident external audit log and durable integration across separate processes beyond the JSON file.
- External customer production adoption / independent security audit.

## Core rule

A hold that expires without an owner response does not become `ALLOW`. It fails closed.
Human escalation is an in-process track in this prototype.
