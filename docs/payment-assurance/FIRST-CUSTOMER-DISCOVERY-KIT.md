# First-Customer Discovery Kit (Payment Assurance)

**Status:** planning artifact (non-binding).  
**Scope:** narrow first-customer qualification for a Stripe-based payment->fulfillment workflow.  
**No claims:** no prospects, no interest, no endorsement, no production readiness.

## Target profile (narrow)

A business selling a **digital product/service/deliverable** (e.g., contract snapshot/report/entitlement/API credit) using **Stripe**, where **payment confirmation triggers a fulfillment operation**.

## Roles

| Role | Who | Why involved |
|---|---|---|
| Economic buyer | Payments/risk/product/ops leader with budget ownership | Owns loss/risk/reconciliation cost and funding decision |
| Technical evaluator | Payments/platform/backend engineer | Validates Stripe event mapping, idempotency, integration fit |
| Operational owner | Ops/support/reconciliation lead | Owns ambiguous-case handling, manual review, runbooks |

## Purchase trigger / observable pain

**Trigger:** recurring duplicate/ambiguous payment-to-fulfillment incidents, or a new workflow where wrong fulfillment is costly.

**Observable pain signals (must be evidenced):**
- Duplicate webhook redeliveries causing manual checks or duplicate actions.
- Ambiguous "paid?" states (timeout/missing webhook/conflicting records).
- Manual reconciliation burden after retries.
- Duplicate fulfillment/entitlement or fear of it.
- No clear audit artifact explaining why an action was allowed/held/denied.

## Existing alternatives (expected)

- Stripe idempotency keys / webhook dedupe logic.
- Internal DB uniqueness constraints / job dedupe.
- Manual reconciliation/support runbooks.
- Payment processor dashboards and logs.

CoreGuard must be evaluated as a possible **complement** to existing controls, not assumed replacement.

## Qualification scorecard (no market benchmarks)

Score each item 0 (no), 1 (partial), 2 (yes). Use as discussion aid only; do not convert to market claims.

| Criterion | 0/1/2 | Evidence |
|---|---:|---|
| Stripe is used for target workflow |  |  |
| Payment confirmation triggers consequential fulfillment |  |  |
| Duplicate/ambiguous/retry incidents observed |  |  |
| Incident records/logs exist (baseline) |  |  |
| Technical owner available for mapping |  |  |
| Budget owner identified |  |  |
| Sandbox/test mode or redacted events available |  |  |
| Narrow one-workflow scope acceptable |  |  |
| Security/data handling path is feasible |  |  |
| Willing to run measured A/B evaluation |  |  |

**Qualification guidance:** proceed to pilot discussion only when scope is narrow, evidence exists, and economic+technical+ops owners are identified.

## Disqualification signals

- No concrete workflow or no fulfillment consequence.
- No baseline evidence and no willingness to collect it.
- Wants production go-live/real-money handling immediately.
- Requires claims CoreGuard cannot evidence (certification, guaranteed prevention, live rail support not built).
- No sandbox/redacted data path and no authorization path.
- No budget owner / no decision owner.

## Discovery questions

1. What happens between Stripe payment confirmation and fulfillment?
2. Which system is authoritative for payment status?
3. How are duplicate webhooks handled today?
4. How is duplicate fulfillment prevented today?
5. What happens when payment result is ambiguous or delayed?
6. How is recovery handled after timeout/crash/interrupted execution?
7. What is the documented cost of an operational incident (time/refunds/support)?
8. Where are logs/receipts/evidence stored, and who can verify them?
9. Who owns the decision and budget?
10. Would the customer fund a narrowly scoped evaluation if acceptance criteria are clear?


## Qualification worksheet (fill in before proposing a pilot)

| Field | Answer (customer-provided) |
|---|---|
| Named problem |  |
| Affected workflow (one) |  |
| Fulfillment action / consequence |  |
| Evidence of operational pain (tickets/logs/incidents) |  |
| Economic buyer (name/role) |  |
| Technical owner (name/role) |  |
| Operational owner (name/role) |  |
| Existing controls |  |
| Measured baseline (counts/cost/time; period) |  |
| Decision authority confirmed? | Yes/No |
| Budget plausibility / funding path |  |
| Sandbox or redacted evidence available? | Yes/No |
| Concrete next step |  |
| Disqualification reason (if any) |  |

**Rule:** do not proceed to pilot proposal without a named workflow, baseline evidence, accountable owner, and plausible funding path.
## Required evidence before proposing a pilot

- One named workflow and fulfillment action.
- Stripe sandbox/test-mode or redacted event samples.
- Field mapping (payment/order/fulfillment IDs).
- Baseline incident counts/cost categories (customer-provided).
- Named economic buyer, technical evaluator, operational owner.
- Written scope, data-handling boundaries, and acceptance criteria.

## Related documents
- [Commercial Capability Map](./COMMERCIAL-CAPABILITY-MAP.md)
- [Incremental Value Evaluation](./INCREMENTAL-VALUE-EVALUATION.md)
- [Contract Snapshot Assurance Offer](./CONTRACT-SNAPSHOT-ASSURANCE-OFFER.md)
- [BeyondGlobal Collaboration Framework](./BEYONDGLOBAL-COLLABORATION-FRAMEWORK.md)
- [BeyondGlobal Partner Brief](./BEYONDGLOBAL-PARTNER-BRIEF.md)
- [Independent Commercial Audit (G-031.1)](./G0311-INDEPENDENT-COMMERCIAL-AUDIT.md)
