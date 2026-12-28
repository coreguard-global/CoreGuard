# G092 - Recovery State Machine (Design Spec)

## Objective
Make UNKNOWN/recovery explicit, persistent, and fail-closed. No UNKNOWN result as success.

## State model (target)
- `NOT_EXECUTED`
- `EXECUTION_PENDING`
- `EXECUTION_DISPATCHED_UNKNOWN` (timeout/network ambiguity; no authoritative outcome)
- `EXTERNAL_SUCCESS_CONFIRMED` (authoritative evidence only)
- `EXTERNAL_FAILURE_CONFIRMED` (authoritative evidence only)
- `RECONCILIATION_REQUIRED`
- `MANUAL_REVIEW_REQUIRED`
- `ABORTED_FINAL` (safe terminal before dispatch)

## Invariants
- UNKNOWN is not success, not failure, not "safe to retry blindly".
- No transition to EXTERNAL_*_CONFIRMED without authoritative verified evidence bound to tenant/op/attempt/outbox/provider identity.
- Timeout without observed failure evidence => UNKNOWN/DISPATCHED_UNKNOWN.
- Recovery audit may record lookups/decisions but cannot manufacture success.
- Reconciliation may re-query/confirm; it may not replay uncertain external side effects without explicit idempotency proof.

## Allowed transitions
- NOT_EXECUTED -> EXECUTION_PENDING
- EXECUTION_PENDING -> DISPATCHED_UNKNOWN | EXTERNAL_SUCCESS_CONFIRMED | EXTERNAL_FAILURE_CONFIRMED | ABORTED_FINAL
- DISPATCHED_UNKNOWN -> RECONCILIATION_REQUIRED | EXTERNAL_SUCCESS_CONFIRMED | EXTERNAL_FAILURE_CONFIRMED | MANUAL_REVIEW_REQUIRED
- RECONCILIATION_REQUIRED -> EXTERNAL_SUCCESS_CONFIRMED | EXTERNAL_FAILURE_CONFIRMED | MANUAL_REVIEW_REQUIRED
- Terminal: EXTERNAL_SUCCESS_CONFIRMED / EXTERNAL_FAILURE_CONFIRMED / ABORTED_FINAL / MANUAL_REVIEW_REQUIRED (manual-review may have controlled operator workflow later, but no automatic success promotion)

## Required evidence for confirmation
- Verified CG-EVIDENCE/1 (or versioned successor) envelope.
- Signature valid under trusted key.
- Key not revoked/expired; tenant/provider binding valid.
- payload/outcome identity matches target operation/attempt/outbox.
- Freshness/clock policy satisfied.

## Persistence / recovery
- Durable outbox state + attempt state + evidence rows + recovery audit rows in same transactional boundary where applicable.
- Restart resumes from persisted state; never infer success from absence of failure.
- Duplicate delivery/replay: same event id + same digest => idempotent no-op; different digest => conflict.

## Current implementation mapping
- Exists (partial): `DISPATCHED_UNKNOWN`, outcome evidence/recovery audit tables, v2 lifecycle guards, timeout->UNKNOWN classification, recovery audit cannot manufacture success.
- Missing: full recovery worker/orchestrator, provider lookup adapters with idempotency proofs, operator workflow for MANUAL_REVIEW_REQUIRED, end-to-end restart/reconcile service.
