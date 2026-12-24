# CG-HOLD/1 — Accountable Hold Lifecycle

Status: implemented in-process with JSON persistence and a timer. Production human queue, named owner SLA enforcement, and documented authority are not built.

## What is implemented now

- `agent-gate` fails closed at decision time.
- An unusable policy, a missing fact, or an unreadable expiry produces `HOLD`, never `ALLOW`.
- An expired intent produces `DENY`.
- The calling application cannot release its own hold.
- The hold lifecycle fields are defined in `agent-gate`: `holdId`, `ownerId`, `backupOwnerId`, `expiresAt`, `escalationAt`.
- `agent-gate` can create a hold through an injected hold lifecycle.
- `packages/hold-lifecycle` persists holds to a JSON file.
- `packages/hold-lifecycle` has a timer that escalates expired holds.
- Expired holds stay `HOLD` and create escalation events.

## What is design-only

- A production human queue.
- A named owner with a response SLA.
- Documented authority for human release or closure.
- Durable integration across separate processes beyond the JSON file.

## Core rule

A hold that expires without an owner response does not become `ALLOW`. It fails closed.
Human escalation is an in-process track in this prototype.