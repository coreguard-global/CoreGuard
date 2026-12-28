# External Audit Pack (Ready, NOT PERFORMED)

## Status
External security audit: **NOT_PERFORMED** (no independent third-party audit report).

## Scope (suggested)
- CG-EVIDENCE/1 verification (`packages/agent-commerce/prod/v2-evidence.mjs`)
- Atomic validate+append (`packages/agent-commerce/prod/v2-atomic-acceptance.mjs`)
- SQLite tx/WAL storage (`packages/agent-commerce/prod/sqlite-storage.mjs`)
- Control-plane lock/store (`packages/agent-commerce/control-plane.mjs`)
- Key lifecycle/trust store (`packages/agent-commerce/prod/key-lifecycle.mjs`)
- Recovery/lifecycle semantics (`packages/agent-commerce/prod/v2-lifecycle*.mjs`, `packages/recovery/*`)

## Repro commands
- `npm ci`
- `node scripts/run-tests.mjs`
- `node scripts/aer1-reciprocal.mjs --out interop/aer1-reciprocal/latest-run`
- `node --test test/integrations/key-lifecycle.test.mjs test/integrations/distributed-replay-simulation.test.mjs`

## Evidence to provide auditor
- final SHA, CI run URLs, full regression output, AER-1 ledgers, reciprocal report, threat model, known limits.

## Known limits
- No distributed consensus/HA claim.
- Local temp SQLite / process model in tests is not production HA.
- KMS/HSM integration not productized.
