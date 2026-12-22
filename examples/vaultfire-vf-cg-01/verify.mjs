/**
 * VF-CG-01 standalone re-verifier (offline - synthetic - zero keys)
 *
 * Reads the committed artifacts.json and re-derives the result using
 * CoreGuard's published verification implementation:
 *   verifyConsent   - re-derives every commitment in the approval record
 *   verifyExecution - compares an execution record against the approval binding
 *
 * It is standalone in execution from the fixture generator and does not trust
 * the recorded verdicts: it recomputes them and fails closed on any
 * disagreement. It uses CoreGuard's own implementation, so it is not an
 * independent third-party implementation. No network, no keys, no wall clock,
 * no funds.
 *
 * Exit 0 only when every re-derived outcome equals the recorded outcome and
 * the expected outcome for that case.
 */

import { readFile } from "fs/promises";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

import { verifyConsent, verifyExecution } from "../../packages/agent-commerce/index.mjs";

const here = dirname(fileURLToPath(import.meta.url));

function bindingPresent(record) {
  return Boolean(
    record &&
      typeof record === "object" &&
      record.spec === "CGCR/1" &&
      record.receipt &&
      typeof record.receipt === "object" &&
      typeof record.receiptId === "string" &&
      record.receiptId.length > 0 &&
      typeof record.receipt.intentHash === "string" &&
      typeof record.receipt.policyHash === "string" &&
      typeof record.receipt.executionTraceHash === "string" &&
      record.intent &&
      record.policy &&
      record.declaredTrace
  );
}

async function rederive(artifacts, recorded) {
  // Rebuild inputs from the recorded case + committed artifact only.
  const approved = artifacts.approvalRecord.record;
  let approvalRecord = approved;
  let executionRecord = artifacts.alteredExecution.trace;

  if (recorded.case === "CASE_1_EXACT_MATCH") {
    executionRecord = approved.declaredTrace;
  } else if (recorded.case === "CASE_3A_MISSING_APPROVAL_RECORD") {
    approvalRecord = null;
  } else if (recorded.case === "CASE_3B_MISSING_EXECUTION_RECORD") {
    executionRecord = null;
  } else if (recorded.case === "CASE_3C_MISSING_BINDING_EVIDENCE") {
    approvalRecord = JSON.parse(JSON.stringify(approved));
    delete approvalRecord.receipt.executionTraceHash;
  }

  const missing = [];
  if (!approvalRecord || typeof approvalRecord !== "object") missing.push("approvalRecord");
  if (!executionRecord || typeof executionRecord !== "object") missing.push("executionRecord");
  if (!missing.length && !bindingPresent(approvalRecord)) missing.push("approvalToExecutionBinding");
  if (missing.length > 0) {
    return { comparisonOutcome: "UNKNOWN", coreguardVerdict: null, missing };
  }

  const integrity = await verifyConsent(approvalRecord);
  if (!integrity || integrity.result !== "VERIFIED" || integrity.checks.some((c) => c.result === "FAIL")) {
    return { comparisonOutcome: "INVALID", coreguardVerdict: "INVALID" };
  }

  const execution = await verifyExecution(approvalRecord, executionRecord, { consumedSet: new Set() });
  const matched = execution.verdict === "VERIFIED" && execution.risk.classification === "CLEAN";
  return {
    comparisonOutcome: matched ? "MATCH" : "MISMATCH",
    coreguardVerdict: execution.verdict,
    violationCodes: execution.risk.violations.map((v) => v.code),
    driftNamed: execution.driftNamed ?? [],
  };
}

async function main() {
  const artifacts = JSON.parse(await readFile(resolve(here, "artifacts.json"), "utf8"));
  let ok = true;
  const lines = [];

  for (const recorded of artifacts.cases) {
    const live = await rederive(artifacts, recorded);
    const agrees =
      live.comparisonOutcome === recorded.comparisonOutcome &&
      (live.coreguardVerdict ?? null) === (recorded.coreguardVerdict ?? null) &&
      live.comparisonOutcome === recorded.expected;
    ok = ok && agrees;
    lines.push(
      `${recorded.case.padEnd(32)} expected ${String(recorded.expected).padEnd(8)} recorded ${String(recorded.comparisonOutcome).padEnd(8)} re-derived ${String(live.comparisonOutcome).padEnd(8)} - ${agrees ? "OK" : "FAIL"}`
    );
  }

  const approvedIntegrity = await verifyConsent(artifacts.approvalRecord.record);
  const alteredIntegrity = await verifyConsent(artifacts.alteredExecution.selfConsistentRecord);
  const integrityOk =
    approvedIntegrity.result === "VERIFIED" &&
    alteredIntegrity.result === "VERIFIED" &&
    artifacts.alteredExecution.selfConsistentIntegrityVerdict === "VERIFIED";
  ok = ok && integrityOk;
  lines.push(
    `RECORD INTEGRITY                approval=${approvedIntegrity.result} alteredSelfRecord=${alteredIntegrity.result} - ${integrityOk ? "OK" : "FAIL"}`
  );
  lines.push(ok ? "RE-VERIFY: VF-CG-01 STANDALONE RE-DERIVATION OK - exit 0" : "RE-VERIFY: MISMATCH - exit 1");
  console.log(lines.join("\n"));
  process.exitCode = ok ? 0 : 1;
}

main().catch((err) => {
  console.error(`vf-cg-01 re-verify failed: ${err && err.stack ? err.stack : err}`);
  process.exitCode = 1;
});
