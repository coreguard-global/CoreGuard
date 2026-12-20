# External Effect Semantics & Idempotency (measured with a simulated downstream)

Simulated executor has its own durable JSON state, independent of the ledger.

| Scenario | Idempotent downstream | Non-idempotent downstream |
|---|---|---|
| A. Effect OK, crash before outcome (D) | effect count 1; retry deduped by key → count stays 1 (**effectively-once**) | naive retry → count 2 (**duplicate — measured**) |
| B. Effect fails / never applied, crash | UNKNOWN; reconcile with evidence required | UNKNOWN; same |
| C. Timeout after success | same as A | same as A |
| D. Retry after UNKNOWN | forbidden by protocol (reserve refuses); only reconcile | same |

**Semantics (binding statements):**
- DETE guarantees **at-most-once attempt** (reservation-before-effect, durable across restarts).
- **Effectively-once** holds *only* when the downstream honors the operation key idempotently — a contract DETE cannot impose.
- **Exactly-once across an external system is NOT claimed and is not achievable** from the ledger alone; anyone claiming it without a downstream atomicity/idempotency contract is overstating.
- UNKNOWN never auto-retries; reconciliation needs evidence + authorizer (tested: missing evidence refuses, missing authorizer refuses, duplicate reconcile refuses, terminal states refuse).
