# CG-HOLD/1 — Accountable Hold Lifecycle

Status: design vocabulary plus an in-memory prototype. Automatic expiry, human escalation, named owner enforcement, and documented authority are not built.

## What is implemented now

- `agent-gate` fails closed at decision time.
- An unusable policy, a missing fact, or an unreadable expiry produces `HOLD`, never `ALLOW`.
- An expired intent produces `DENY`.
- The calling application cannot release its own hold.
- The hold lifecycle fields are defined in `agent-gate`: `holdId`, `ownerId`, `backupOwnerId`, `expiresAt`, `escalationAt`.
- `packages/hold-lifecycle` is an in-memory prototype with tests.

## What is design-only

- Persistence for holds.
- A timer that ends a hold automatically.
- A production human queue.
- A named owner with a response SLA.
- Integration between `agent-gate` decisions and hold lifecycle records.
- Documented authority for human release or closure.

## Core rule

A hold that expires without an owner response does not become `ALLOW`. It fails closed. Human escalation is a separate operational track and does not change the decision.