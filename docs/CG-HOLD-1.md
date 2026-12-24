# CG-HOLD/1 — Accountable Hold Lifecycle

Status: implemented in-process with JSON persistence and a timer. Production human queue, named owner SLA enforcement, and documented authority are not built. The owner/backup-owner check on release/close/acknowledge is **defense-in-depth only, NOT real authentication**: `authority` is a caller-supplied plain object, its `documented` flag and `actorId` are self-asserted, and any party can impersonate the owner's `actorId` (see "Authority model" below).

## What is implemented now

- `agent-gate` fails closed at decision time.
- An unusable policy, a missing fact, or an unreadable expiry produces `HOLD`, never `ALLOW`.
- An expired intent produces `DENY`.
- The calling application cannot release or close its own hold (`APPLICATION_CANNOT_RELEASE_OWN_HOLD` / `APPLICATION_CANNOT_CLOSE_OWN_HOLD`).
- State guards: `releaseHold` and `closeHold` refuse already closed/released/refunded holds (`HOLD_ALREADY_CLOSED`); a duplicate `createHold` refuses to overwrite an existing hold (`HOLD_ID_COLLISION`).
- Defense-in-depth check (NOT authentication): `releaseHold`, `closeHold` and `acknowledgeEscalation` require `authority.documented === true` and `authority.actorId` equal to the hold's `ownerId` or `backupOwnerId` (otherwise `UNDOCUMENTED_AUTHORITY` / `UNAUTHORIZED_ACTOR`). This only catches accidental non-owner use; it does not prove identity.
- The hold lifecycle fields are defined in `agent-gate`: `holdId`, `ownerId`, `backupOwnerId`, `expiresAt`, `escalationAt`.
- `agent-gate` can create a hold through an injected hold lifecycle.
- `packages/hold-lifecycle` persists holds to a JSON file.
- `packages/hold-lifecycle` has a timer that escalates expired holds.
- Expired holds stay `HOLD` and create escalation events.

## Authority model (important)

`authorityDenial()` compares a caller-supplied plain object with the hold's owner fields. It is **defense-in-depth, not real authentication**. It does **not** prove who the caller is:

- `documented: true` is self-asserted; no document, signature or credential is verified.
- `actorId` is self-asserted; any party who can call the in-process API can impersonate the owner's `actorId` (and the backup owner's) and pass the check.
- There is no authenticated actor identity, no signed approval, no tamper-evident audit trail, and no separation between the application process and the authority check.

So the check only prevents accidental non-owner release/closure and simple misuse. It must not be described as authentication, authorization, or a closed security gap. `prototypeStatus()` reports `authorityModel: "SELF_ASSERTED_PROTOTYPE_HARDENING_NOT_AUTHENTICATION"` so the status is machine-checkable.

## What is design-only

- A production human queue.
- A named owner with a response SLA.
- Real documented authority for human release or closure: authenticated actor identity, signed approval bound to the hold, and a tamper-evident audit record.
- Durable integration across separate processes beyond the JSON file.

## Core rule

A hold that expires without an owner response does not become `ALLOW`. It fails closed.
Human escalation is an in-process track in this prototype.
