# CG-HOLD/1 - Accountable Hold Lifecycle

Status: implemented in-process with JSON persistence, a timer, a human queue, named-owner response SLA, and documented human authority.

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
- Named owner response SLA: `createHold` accepts `responseSlaMs`; once the SLA passes with no owner response, the hold fails closed (`EXPIRED`/`HOLD`, `slaBreached: true`) and escalates.
- Human queue: every escalated hold enqueues a human task; `takeHumanTask()` claims the oldest pending task; `acknowledgeHumanTask()` resolves it with `RELEASE` or `CLOSE` (`REFUNDED`/`CLOSED`).
- Documented authority: `documentHumanAuthority(actorId)` registers a human; a registered human (or an authority with `documented: true`) can release or close holds through `releaseHold`/`closeHold`.
- Durable integration: the JSON store also carries human tasks and documented humans; store writes are lock-protected for cross-process use; `reload()` re-reads the store.

## Core rule

A hold that expires or breaches its response SLA without an owner response does not become `ALLOW`. It fails closed.