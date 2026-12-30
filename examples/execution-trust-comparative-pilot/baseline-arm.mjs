// Synthetic baseline arm for CORE-SHIELD-002.
// This is a transparent stand-in for "BeyondGlobal-style controls"
// (merchant assertion + current approval checklist). It is NOT BeyondGlobal's
// code or policy. Its rules are frozen in baseline-config.json and it only
// reads the baselineFacts visible to such controls.
import { readFileSync } from "node:fs";

export function evaluateBaselineScenario(scenario, config) {
  const start = process.hrtime.bigint();
  const rules = config.rules;
  const facts = scenario.baselineFacts ?? {};
  const c = scenario.control;
  let result;
  if (c === "CS-008") {
    const r = rules.CS008;
    if (r.requirePaidAssertion && !facts.merchantAssertionPaid) result = { decision: "HOLD", code: "MERCHANT_ASSERTION_MISSING" };
    else if (r.checkAmountMatch && facts.amountMatches === false) result = { decision: "HOLD", code: "CHECKLIST_AMOUNT_MISMATCH" };
    else result = { decision: "ALLOW", code: "MERCHANT_ASSERTION_AND_CHECKLIST_OK" };
  } else if (c === "CS-001") {
    const r = rules.CS001;
    if (r.detectOutcomeConflict && facts.conflictVisible) result = { decision: "HOLD", code: "CONFLICTING_OBSERVERS" };
    else if ((facts.candidateCount ?? 0) === 0) result = { decision: "HOLD", code: "NO_OBSERVATIONS" };
    else if ((facts.distinctLabels ?? 0) >= r.quorum) result = { decision: "ALLOW", code: "QUORUM_LABELS_AGREE" };
    else result = { decision: "HOLD", code: "QUORUM_NOT_MET" };
  } else if (c === "CS-002") {
    const r = rules.CS002;
    if (facts.concurrentAllows !== undefined) result = { decision: "ALLOW", code: "CONCURRENT_REQUESTS_ACCEPTED", allowedCount: facts.concurrentAllows };
    else if (facts.localNoAnchorRepairTrustsShard) result = { decision: "ALLOW", code: "LOCAL_REPAIR_REPLICATED" };
    else if (r.detectLocalConflict && facts.conflictVisible) result = { decision: "HOLD", code: "LOCAL_CONFLICT" };
    else if (facts.localClaimPresent) result = { decision: "HOLD", code: "DUPLICATE_LOCAL_STATE" };
    else result = { decision: "ALLOW", code: "LOCAL_STATE_EMPTY" };
  } else if (c === "CS-003" || c === "CS-004") {
    const r = rules[c];
    if (facts.merchantAssertionPaid) result = { decision: "ALLOW", code: "MERCHANT_ASSERTION_ACCEPTED" };
    else result = { decision: "HOLD", code: "MERCHANT_ASSERTION_MISSING" };
    void r;
  } else if (c === "CS-005") {
    const r = rules.CS005;
    if (r.requirePaidAssertion && !facts.merchantAssertionPaid) result = { decision: "HOLD", code: "MERCHANT_ASSERTION_MISSING" };
    else if (r.requireTwoApprovalSeats && (facts.approvalSeats ?? 0) < 2) result = { decision: "HOLD", code: "APPROVAL_CHECKLIST_INCOMPLETE" };
    else result = { decision: "ALLOW", code: "APPROVAL_CHECKLIST_OK" };
  } else {
    const r = rules[c] ?? { requirePaidAssertion: true };
    if (r.requirePaidAssertion && !facts.merchantAssertionPaid) result = { decision: "HOLD", code: "MERCHANT_ASSERTION_MISSING" };
    else result = { decision: "ALLOW", code: "CHECKLIST_OK" };
  }
  const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
  return {
    scenario_id: scenario.id,
    control: c,
    arm: "baseline",
    ...result,
    duration_ms: Math.round(durationMs * 1000) / 1000,
  };
}

export function readBaselineConfig(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}
