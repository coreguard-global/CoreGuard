# CGCP v2 Operation/Attempt/Outbox Lifecycle Contract (PROPOSED)

Baseline: `1da49e5c8e83de42e7262163110b31bb437e8075` (PR #293) + G-063 adapter (uncommitted, local).
Status: PROPOSED contract + pure validation module (`v2-lifecycle.mjs`) + tests. No runtime wiring.

## Evidence basis
- Schema CHECK constraints (`prod/schema.mjs`): operation `PENDING|COMMITTED|ABORTED_FINAL`; attempt `PENDING|COMMITTED|ABORTED|REJECTED`; outbox `NOT_DISPATCHED|DISPATCH_PENDING|DISPATCHED_UNKNOWN|EXTERNAL_SUCCESS_CONFIRMED|EXTERNAL_FAILURE_CONFIRMED`.
- Composite identity FKs enforce operation->attempt->outbox->evidence/recovery binding.
- G-041 semantics (recorded in audit): ambiguous external outcomes remain UNKNOWN/DISPATCHED_UNKNOWN; no auto-reclaim without provider proof; recovery+audit atomicity.
- No authoritative in-repo transition model existed before this contract.

## A. Operation lifecycle
- Initial: `PENDING`
- Legal transitions: `PENDING -> COMMITTED` (requires authoritative evidence), `PENDING -> ABORTED_FINAL` (explicit final abort/denial).
- Terminal: `COMMITTED`, `ABORTED_FINAL` (no reopen).
- Unknown external outcome: NOT representable as terminal operation state; operation remains `PENDING` while outbox is `DISPATCHED_UNKNOWN`.
- Authorization denial vs execution failure: schema cannot distinguish (both may end ABORTED_FINAL) ? schema gap.

## B. Attempt lifecycle
- Initial: `PENDING`
- Legal transitions: `PENDING -> COMMITTED` (authoritative success evidence), `PENDING -> ABORTED`, `PENDING -> REJECTED`.
- Terminal: `COMMITTED`, `ABORTED`, `REJECTED` (no reopen).
- Unknown provider outcome: attempt remains `PENDING` or moves to `ABORTED` only with explicit policy decision; do not mark COMMITTED without evidence.
- Retry: represented by a NEW attempt (new attempt_id) linked to same op; prior attempt evidence must remain intact. No in-place redispatch of terminal attempt.

## C. Outbox lifecycle
- Initial: `NOT_DISPATCHED`
- Legal transitions:
  - `NOT_DISPATCHED -> DISPATCH_PENDING` (dispatch started)
  - `DISPATCH_PENDING -> DISPATCHED_UNKNOWN` (timeout/ambiguous; no failure/success asserted)
  - `DISPATCH_PENDING -> EXTERNAL_SUCCESS_CONFIRMED` (authoritative success evidence)
  - `DISPATCH_PENDING -> EXTERNAL_FAILURE_CONFIRMED` (authoritative failure evidence)
  - `DISPATCHED_UNKNOWN -> EXTERNAL_SUCCESS_CONFIRMED` (authoritative recovery evidence)
  - `DISPATCHED_UNKNOWN -> EXTERNAL_FAILURE_CONFIRMED` (authoritative recovery evidence)
- Terminal: `EXTERNAL_SUCCESS_CONFIRMED`, `EXTERNAL_FAILURE_CONFIRMED`.
- Ambiguous/non-terminal: `DISPATCHED_UNKNOWN` (no auto-reclaim/redispatch without proof).
- No transitions: any terminal -> any; `DISPATCHED_UNKNOWN -> DISPATCH_PENDING/NOT_DISPATCHED`; `NOT_DISPATCHED -> EXTERNAL_*`.

## Cross-entity invariants
- Attempt.tenant/op must match operation.
- Outbox.tenant/op/attempt must match attempt (and schema composite FK).
- Evidence/recovery.tenant/op/outbox/attempt must match outbox (schema composite FK).
- Operation not COMMITTED merely because outbox exists.
- Provider timeout != provider failure; timeout => UNKNOWN/DISPATCHED_UNKNOWN.
- UNKNOWN must not become success without authoritative evidence.
- Retry creates new attempt; prior evidence retained.
- Terminal attempt/outbox cannot be redispatched/reopened.
- Recovery audit does not manufacture success; it records decision/evidence.

## Schema gaps / not representable
- No operation-level UNKNOWN/AMBIGUOUS terminal state.
- No distinction between authorization denial, execution failure, expiry, cancellation.
- No lease/claim owner fields on outbox (stale worker fencing NOT representable in schema).
- No authoritative in-repo evidence schema for "authoritative evidence" beyond caller assertion.
- No idempotency-key uniqueness constraint in schema (only op uniqueness / PKs / composite FKs).
