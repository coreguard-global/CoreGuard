# Commercial Pilot Pack (NOT PROVEN)

## Status
Paid customer / commercial validation: **NOT_PROVEN**.

## Narrow pilot offer
Payment / AI Agent Execution Assurance (one workflow):
- Pre-execution decision (ALLOW/HOLD/DENY/REQUIRE_REVIEW)
- Signed/verified evidence envelope (CG-EVIDENCE/1)
- UNKNOWN/DISPATCHED_UNKNOWN handling (no success claim without authoritative evidence)
- Replay/conflict detection
- Independent verification report

## Acceptance criteria (measurable)
- Invalid/tampered evidence rejected.
- Duplicate same event id+digest => ALREADY_APPLIED.
- Conflicting same event id+different digest => conflict (no confirmation).
- UNKNOWN never reported as success.
- Operator can verify evidence bundle/report.

## Evidence package
- Reciprocal test package: `node scripts/aer1-reciprocal.mjs ...`
- AER-1 corpus/check ledgers.
- Full regression certificate.

## Non-claims
- No revenue/customer logo/production-readiness claim until real pilot is executed and documented.
