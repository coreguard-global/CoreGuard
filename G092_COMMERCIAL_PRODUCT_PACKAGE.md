# G092 - Commercial Product Package (Honest, Minimal)

## No-claim rule
No customer demand, signed pilots, revenue, adoption, production readiness, or external audit claims.

## Product options

### 1) CoreGuard Verify (recommended first)
- Buyer: payments/agent platform engineer or security lead.
- Problem: unsafe or ambiguous action executed without verifiable pre-check.
- Minimum scope: verify authorization/evidence payload -> ALLOW/HOLD/DENY + reason + evidence hash.
- Integration: SDK/API called before execution.
- Acceptance: deterministic decisions on agreed test cases; fail-closed on invalid/missing evidence.
- Evidence required: reproducible test suite, demo, SHA-pinned run.
- Deployment: embedded library/service in customer env.
- Pricing hypothesis: design-partner pilot fee + monthly platform fee.
- Readiness: PARTIALLY_VERIFIED.

### 2) CoreGuard Evidence
- Buyer: compliance/security/ops.
- Problem: cannot prove what happened after incident.
- Minimum scope: signed/hashed receipts + verification report.
- Readiness: PARTIALLY_VERIFIED.

### 3) CoreGuard Recovery
- Buyer: ops/platform owner.
- Problem: UNKNOWN outcomes cause duplicate/manual chaos.
- Minimum scope: explicit UNKNOWN state + reconciliation workflow + audit trail.
- Readiness: PARTIALLY_VERIFIED / NOT_BUILT for full orchestrator.

### 4) Independent Verifier
- Buyer: auditor/partner/customer security team.
- Problem: "trust us" is insufficient.
- Minimum scope: offline verify bundle, deterministic report.
- Readiness: PARTIALLY_VERIFIED.

## Recommended first sellable evaluation
**Payment Assurance / AI Agent Execution Assurance pilot** (narrow): one workflow, pre-execution verify + evidence receipt + UNKNOWN hold/reconcile rule. Measure prevented duplicates/invalid actions, time-to-explain, and evidence completeness.
