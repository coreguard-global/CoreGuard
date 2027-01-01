# Commercial Pilot Technical Gaps (Payment Assurance / Stripe Contract Snapshot)

**Status:** evidence-bounded gap register (draft).  
**Base reference:** CoreGuard Payment Assurance reference implementation + 0XCON Stripe Contract Snapshot PoC scope.  
**Rule:** No item is VERIFIED for live Stripe/production behavior based on synthetic tests alone.

## Status labels
- **VERIFIED** - evidenced in current repo/runtime context.
- **PARTIALLY_VERIFIED** - reference/synthetic evidence exists; real-world/production evidence missing.
- **NOT_VERIFIED** - claimed/possible but not evidenced.
- **NOT_BUILT** - not implemented.
- **BLOCKED** - cannot be completed without external dependency/authorization.

## Gap register

| # | Item | Status | Current evidence | Missing evidence | Commercial impact | Required impl / customer input | Acceptance test needed | Blocks sandbox pilot? | Blocks production only? |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Stripe webhook signature verification | NOT_BUILT | Synthetic PoC uses signed/reference evidence; no live Stripe signature verifier | Real Stripe webhook signing secret handling, signature verification, replay window | Cannot trust inbound Stripe events in real environment | Implement Stripe webhook signature verification; customer provides sandbox webhook secret/endpoint config | Valid signature accepted; invalid/missing/stale signature rejected; tampered payload fails | Yes (for real Stripe sandbox webhook path) | No (also blocks sandbox if real webhooks used) |
| 2 | Stripe event & PaymentIntent lifecycle mapping | PARTIALLY_VERIFIED | Stripe-shaped synthetic events/cases in 0XCON PoC | Real event matrix, object versions, edge events, retries, disputes/refunds semantics | Wrong decisions from incomplete lifecycle mapping | Map required Stripe event types/fields; customer confirms workflow events | Deterministic decision for agreed event matrix including duplicates/out-of-order | Partially (can use synthetic/redacted samples) | Production requires full mapping |
| 3 | Authoritative payment evidence / settlement semantics | NOT_VERIFIED | Reference evidence contract slots; synthetic "settled" evidence | Authoritative Stripe source-of-truth rules (object/state/finality), reconciliation evidence | Risk of allowing action without real settlement | Define authoritative evidence source and finality rule; customer finance/ops sign-off | Reconciliation against authoritative Stripe records in sandbox | Can be simulated with redacted evidence | Blocks production |
| 4 | Payment-intent/amount/currency/customer binding | PARTIALLY_VERIFIED | Evidence-contract binding + PoC mismatch cases | Real Stripe field mapping (PaymentIntent/amount/currency/customer/metadata) | Wrong charge/payment could authorize wrong fulfillment | Implement field mapping; customer provides schema/metadata convention | Mismatch cases (amount/currency/payee/intent/customer) fail closed | Partially | Production needs real mapping |
| 5 | Event identity and operation identity | PARTIALLY_VERIFIED | Idempotency keys/receipts in reference model | Real Stripe event ID + business operation ID mapping rules | Dedupe/correlation failures | Define canonical IDs (event.id, intent.id, order/fulfillment id); customer provides IDs | Same operation not duplicated; different operation not collapsed | Partially | Production needs final mapping |
| 6 | Webhook deduplication | PARTIALLY_VERIFIED | Replay guard / duplicate-event PoC cases | Real webhook redelivery behavior and durable dedupe store | Duplicate processing | Durable dedupe keyed by verified event identity; integrate with customer infra | Redelivered event produces no second fulfillment/action | Can be shown in reference/sandbox | Production needs durable store |
| 7 | Fulfillment deduplication | PARTIALLY_VERIFIED | PoC separates delivery dedupe from webhook/payment dedupe | Real fulfillment system integration and atomicity boundary | Double delivery/entitlement | Integrate decision gate with fulfillment idempotency key; customer provides fulfillment API/DB constraint | One fulfillment per authorized operation under retries/races | Partially | Production required |
| 8 | Payment retry and idempotency | PARTIALLY_VERIFIED | Retry/resign evidence model, fail-closed guards | Real retry causes/policies and Stripe idempotency usage | Unjustified retries / duplicate charges | Define retry policy and Stripe idempotency-key behavior; customer runbook | Unjustified retry denied/held; justified retry follows policy | Partially | Production required |
| 9 | Distributed idempotency and concurrency | NOT_BUILT | Single-host replay/CAS reference; not distributed HA | Distributed lock/atomic claim across workers/regions | Race conditions in production | Implement distributed atomic store (DB/queue/transactional outbox) per customer infra | Concurrent workers cannot double-fulfill | No for local reference; yes for real multi-worker sandbox/prod | Blocks production |
| 10 | Persistent operation state | NOT_BUILT | File/reference receipts and in-memory/local reference patterns | Durable operation state machine storage | Lost/duplicated decisions after restart | Implement persistent state store + schema; customer DB choice | State survives restart; no duplicate transition | Partially | Blocks production |
| 11 | Crash recovery / interrupted execution | NOT_BUILT | Fail-closed intent in docs; no full lifecycle | PREPARED->EXECUTING->COMPLETED recovery implementation and tests | Duplicate or stuck fulfillment after crash | Implement recovery state machine and worker re-entry rules | Crash between payment and fulfillment causes safe hold or exactly-once completion | Reference only | Blocks production |
| 12 | Signed receipt verification | VERIFIED (reference) | JS/Python verifier and PoC receipts | Operational key custody, retention, verification SOP | Audit disputes / unverifiable decisions | Define receipt storage/verification runbook; customer retention policy | Independent verifier validates receipt for every decision | No | Production needs ops controls |
| 13 | Trust anchors, rotation, revocation | PARTIALLY_VERIFIED | Demo trust registry / pinned manifest patterns | Real key management, rotation, revocation, access control | Compromised/stale keys | KMS/HSM-backed key policy; customer security requirements | Rotated/revoked key behavior tested; old/new trust windows defined | Can use demo keys in sandbox | Blocks production |
| 14 | Trusted time and evidence freshness | PARTIALLY_VERIFIED | Freshness/temporal checks in reference logic | Trusted time source, skew policy, monotonic/operational clocks | Stale evidence accepted or valid evidence rejected | Define clock source/skew; NTP/infra policy | Stale/future/skewed evidence handled per policy | Partially | Production required |
| 15 | Independent verifier boundary | PARTIALLY_VERIFIED | Reference verifier exists; no independent deployment boundary | Separation of duties, independent runtime, access controls | Self-attestation risk | Deploy/operate verifier independently; customer governance model | Verifier reproduces decision from inputs/receipts without privileged mutation | No for reference | Blocks production assurance claims |
| 16 | Observability, audit logs, data retention | PARTIALLY_VERIFIED | Decision log concepts and reason codes in reference | Production logging/metrics/traces/retention/PII controls | Cannot investigate incidents or prove controls | Define log schema, retention, access, alerting; customer compliance input | Every decision has traceable evidence/receipt/log record | Basic needed for sandbox | Blocks production |
| 17 | Failure handling and operator escalation | PARTIALLY_VERIFIED | Fail-closed/HOLD semantics documented | Real runbooks, on-call, escalation SLAs, ticketing integration | Held cases become operational backlog or silent loss | Define operator playbooks and escalation path; customer ops owner | HOLD cases routed with reason codes and SLA workflow | Basic runbook needed | Blocks production |
| 18 | Deployment, availability, backup, recovery requirements | NOT_BUILT | No production deployment claims | HA topology, backups, restore tests, DR, SLOs | Outage causes unsafe bypass or unprocessed holds | Customer infra + SRE requirements; deployment design | Backup/restore and failover drills pass agreed criteria | Not required for local reference | Blocks production |

## Product implementation decision gate (no live adapter in this task)

### Minimum for a funded sandbox PoC (Stripe, one workflow)
- Confirm workflow + case matrix + baseline (Section C in buyer-value doc).
- Implement/verify Stripe sandbox webhook signature verification (or use vetted sandbox event export with explicit limitation).
- Map required Stripe event/PaymentIntent fields to evidence contract.
- Implement durable dedupe for event ID + operation/fulfillment ID (sandbox-grade).
- Integrate decision gate before fulfillment action in sandbox.
- Produce signed receipts + independent verification runbook.
- Provide operator HOLD/deny/allow runbook and gap report.

### Additional for production readiness
- Distributed atomic idempotency/concurrency controls.
- Persistent operation state + crash recovery lifecycle (PREPARED->EXECUTING->COMPLETED).
- KMS/HSM-backed trust anchors/rotation/revocation.
- Production observability, retention, access control, alerting.
- Deployment/HA/backup/restore/SRE controls.
- Security review and independent assessment (by independent assessor).

### Requires customer-specific schemas/credentials
- Stripe sandbox/production credentials and webhook secrets.
- PaymentIntent/metadata schema and customer/order identifiers.
- Fulfillment system API/DB constraints.
- Data-retention/compliance requirements.
- Incident baseline and cost inputs.

### Outside CoreGuard scope (unless separately agreed)
- Acting as payment processor/custodian.
- Real-money movement/settlement.
- Customer production infrastructure ownership.
- Independent security certification of CoreGuard by CoreGuard.
- Legal/compliance sign-off on customer's behalf.

## Evidence boundary
Synthetic/reference tests and local PoC evidence do not prove live Stripe behavior, production safety, distributed HA, or real-money correctness.
