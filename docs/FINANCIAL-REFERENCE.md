# Independent Financial Reference (CG-FINREF/1)

This document describes the independent financial validation capability built in
`packages/financial-reference/index.mjs`. It does not replace CoreGuard's own
budget ledger. It computes expected financial state from the same events and
compares it with CoreGuard's actual state.

## Purpose

The reference model answers one question: did CoreGuard's ledger produce the
same financial state that an independent accounting model produces from the same
inputs? A discrepancy is reported. It is never smoothed.

## Components

- `createFinancialReferenceModel` — an independent accounting model with the same
  operations as CG-BUD/1: open job, open scope, reserve, commit, release, meter,
  hold, disposition, snapshot.
- `createCoreGuardAdapter` — captures CoreGuard's actual state transitions.
- `applyOperation` — runs one operation on either implementation.
- `compareSnapshots` — returns a list of discrepancies.
- `financialScenarioFixtures` — automated scenarios with predetermined events.
- `runFinancialScenario` / `runFinancialScenarios` — run scenarios against both
  models and return expected, actual, and discrepancies.
- `authorizationBindingScenarios` / `runAuthorizationScenarios` — authorization
  envelope tampering checks.
- `authorizationBindingCheck` — checks that a changed envelope cannot execute or
  commit funds.
- `reconcileEscrow` — escrow accounting invariant check.
- `buildEvidenceBundle` — reproducible bundle with expected and actual outcomes,
  discrepancies, and execution records.

## Financial invariants

- A job has one ceiling. Every reservation draws on it.
- A scope may only draw on a share carved from its parent's remaining budget.
- Settlement and metered costs share the same ceiling.
- A refused cost changes nothing.
- An inconclusive acceptance outcome leaves escrow HELD.
- A changed authorization envelope produces no downstream execution and no
  financial commitment.

## Running tests

```sh
node --test test/integrations/financial-reference.test.mjs
node packages/financial-reference/index.mjs --self-check
```

## Configuration

The model uses integer cents. Currency defaults to `USDC`. No keys, network
calls, or external services are required.

## Deliverables

- Runnable independent reference model.
- Automated scenario fixtures.
- Integration adapter.
- Reproducible evidence bundle.
- Documentation and tests.