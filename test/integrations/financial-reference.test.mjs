import test from "node:test";
import assert from "node:assert/strict";

import {
  FINANCIAL_REFERENCE_VERSION,
  FINANCIAL_REFERENCE_HONESTY_RULE,
  createFinancialReferenceModel,
  createCoreGuardAdapter,
  applyOperation,
  compareSnapshots,
  financialScenarioFixtures,
  runFinancialScenario,
  runFinancialScenarios,
  authorizationBindingScenarios,
  runAuthorizationScenarios,
  authorizationBindingCheck,
  reconcileEscrow,
  buildEvidenceBundle,
  selfCheck,
} from "../../packages/financial-reference/index.mjs";
import { createBudgetLedger } from "../../packages/budget/ledger.mjs";

test("financial reference: self-check passes", () => {
  const r = selfCheck();
  assert.equal(r.ok, true, JSON.stringify(r.cases.filter(([, p]) => !p)));
});

test("financial reference: version and honesty rule", () => {
  assert.equal(FINANCIAL_REFERENCE_VERSION, "CG-FINREF/1");
  assert.ok(FINANCIAL_REFERENCE_HONESTY_RULE.includes("discrepancy"));
});

test("financial reference: independent model matches CoreGuard on all scenarios", () => {
  const runs = runFinancialScenarios();
  for (const run of runs) {
    assert.equal(run.ok, true, `${run.scenarioId}: ${JSON.stringify(run.discrepancies)}`);
  }
  assert.equal(runs.length, financialScenarioFixtures().length);
});

test("financial reference: adapter captures CoreGuard state", () => {
  const ledger = createBudgetLedger({ currency: "USDC" });
  ledger.openJob({ jobId: "adapt", ceilingCents: 100 });
  ledger.hold({ jobId: "adapt", amountCents: 100 });
  const adapter = createCoreGuardAdapter({ ledger, jobId: "adapt" });
  const snap = adapter.snapshot();
  assert.equal(snap.heldCents, 100);
  assert.equal(adapter.apply({ type: "disposition", jobId: "adapt", to: "RELEASED" }).ok, true);
  assert.equal(adapter.snapshot().heldCents, 0);
});

test("financial reference: authorization binding catches tampering", () => {
  const runs = runAuthorizationScenarios();
  for (const run of runs) {
    assert.equal(run.ok, true, `${run.scenarioId}: expected ${run.expectedOk}, got ${run.actualOk}`);
  }
  const changed = authorizationBindingCheck({
    originalEnvelope: { amountCents: 50, destination: "a", asset: "USDC", authorizationEvidence: "sig" },
    modifiedEnvelope: { amountCents: 51, destination: "a", asset: "USDC", authorizationEvidence: "sig" },
    executionOccurred: true,
    financialDelta: { reservedCents: 50, committedCents: 0, settledCents: 0 },
  });
  assert.equal(changed.ok, false);
  assert.equal(changed.unauthorizedExecution, true);
  assert.equal(changed.unauthorizedFinancialCommitment, true);
});

test("financial reference: escrow reconciliation", () => {
  const clean = reconcileEscrow({ ok: true, ceilingCents: 100, heldCents: 100, reservedCents: 0, committedCents: 0, releasedCents: 0, refundedCents: 0, availableCents: 100 });
  assert.equal(clean.ok, true);
  const bad = reconcileEscrow({ ok: true, ceilingCents: 100, heldCents: 100, reservedCents: 0, committedCents: 0, releasedCents: 0, refundedCents: 0, availableCents: 10 });
  assert.equal(bad.ok, false);
});

test("financial reference: evidence bundle builds with no failures", () => {
  const runs = runFinancialScenarios();
  const authRuns = runAuthorizationScenarios();
  const bundle = buildEvidenceBundle({ runs, authorizationRuns: authRuns });
  assert.equal(bundle.ok, true);
  assert.equal(bundle.summary.failed, 0);
  assert.equal(bundle.summary.financialScenarios, runs.length);
});