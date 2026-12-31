# External Penetration Test Scope (Draft)

Status: DRAFT SCOPE. Not performed. No assessor engaged. Production stays HOLD.

## Purpose

Define a bounded, independent penetration test of CoreGuard's execution-trust reference components. Internal adversarial tests are not a substitute.

## Target

- Pinned revision: see `ALLIANCE-001-REVIEW-REVISION.md`.
- Components: hold lifecycle, approval verification, temporal checks, evidence records, standalone verifier.
- Environment: isolated test deployment with synthetic data. No live funds, no customer data.

## In scope

1. Approval and authority binding: forged actor, reused approval, wrong hold, revoked key.
2. Temporal checks: invalid clock, rollback, expiry boundaries, missing witness.
3. HOLD release path: direct approval, escalation quorum, restart recovery.
4. Evidence integrity: tamper detection, version conflict, record digest verification.
5. Offline verifier: untrusted key, modified record, policy rewrite.
6. Interface and API boundary: authentication, input validation, error leakage.

## Out of scope

- Production systems, live payment rails, customer data.
- Social engineering and physical access.
- Denial-of-service against shared infrastructure.
- Smart-contract audit unless separately scoped.

## Rules of engagement

- Assessor is independent and engaged by written agreement.
- Testing runs on an agreed snapshot and window.
- No destructive actions on shared infrastructure.
- Findings are shared privately first, then tracked to fix or accept.

## Deliverables

1. Scope and rules-of-engagement record.
2. Raw findings with severity and reproduction steps.
3. Evidence log tied to the pinned revision.
4. Fix status and re-test result for each finding.
5. Final report with residual risk and limits.

## Honest boundary

No external penetration test has been performed. Do not call internal tests an external audit.
