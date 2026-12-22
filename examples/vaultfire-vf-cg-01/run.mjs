/**
 * VF-CG-01 - Vaultfire x CoreGuard offline invoice conformance fixture
 * (offline - synthetic - zero keys - zero network - no funds)
 *
 * Independent conformance exercise built from the fixture values proposed by
 * Vaultfire:
 *   invoice VF-CG-01 - revision 2 - treasury T-4 - payee V-7 / V-8
 *   amount 4,200 TEST minor units - operation mock prepare-payment
 *
 * No data, code, endpoint or message is exchanged with Vaultfire. This is not
 * a live integration, a bilateral interoperability test, or an endorsement.
 *
 * The question under test: can a third party tell whether the execution record
 * matches the invoice the human approved, using only the two records and the
 * published CoreGuard verifier? This exercise establishes the BINDING
 * SEMANTICS and drift detection. It does not prove invoice confidentiality or
 * a cryptographic equality proof that hides the invoice, and no
 * confidentiality claim is made for a plain canonical digest over guessable
 * invoice values.
 *
 * Cases:
 *   CASE 1  EXACT MATCH            approved V-7, executed V-7  -> MATCH    (VERIFIED)
 *   CASE 2  CHANGED PAYEE          approved V-7, executed V-8  -> MISMATCH (INVALID,
 *                                  RECIPIENT_SUBSTITUTION named), even though the
 *                                  altered execution's own record verifies on its
 *                                  own bytes
 *   CASE 3  MISSING RECORD/BINDING -> UNKNOWN, never PASS
 *           3A missing approval record
 *           3B missing execution record
 *           3C approval record present but binding evidence missing
 *
 * Comparison boundary (explicit mapping, no silent translation):
 *   MATCH    = CoreGuard verifyExecution verdict VERIFIED and AGR/1 risk CLEAN
 *   MISMATCH = binding verified but execution differs -> CoreGuard INVALID
 *   UNKNOWN  = a record or its binding is missing -> no VERIFIED result issued
 *   INVALID  = approval record is present but its own binding does not re-derive
 *
 * Exit contract: 0 ONLY on the exact arc above; any other outcome exits 1.
 * Re-running regenerates artifacts.json byte-identically.
 */

import { writeFile } from "fs/promises";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

import {
  createConsent,
  verifyConsent,
  verifyExecution,
  nameDrift,
  AGENT_COMMERCE_VERSION,
  CONSENT_SPEC,
} from "../../packages/agent-commerce/index.mjs";
import { AC_FIREWALL_VERSION } from "../../packages/agent-commerce/firewall.mjs";
import { AGR_VERSION } from "../../packages/agent-commerce/risk.mjs";
import { canonicalize } from "../../packages/canonical/index.js";

const here = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// The invented VF-CG-01 record (all values synthetic and pinned)
// ---------------------------------------------------------------------------

const INVOICE = Object.freeze({
  invoiceId: "VF-CG-01",
  revision: 2,
  treasury: "T-4",
  asset: "TEST",
  amount: "4200",
  operation: "mock-prepare-payment",
  approvedPayee: "V-7",
  changedPayee: "V-8",
});

const APPROVAL_EPOCH = 1799280000; // pinned approval second
const EXECUTION_EPOCH = APPROVAL_EPOCH + 60; // pinned mock execution second
const WINDOW_SECONDS = 900;
const MOCK_AGENT = "vaultfire-mock-agent (declared, not detected)";

function makeIntent(payee) {
  return {
    version: "CGEP/1",
    chainId: "0", // offline mock ledger - no chain, no broadcast
    signer: MOCK_AGENT,
    nonce: "0",
    validAfter: "0",
    validUntil: String(APPROVAL_EPOCH + WINDOW_SECONDS),
    action: INVOICE.operation,
    target: payee,
    selector: "0x00000000", // mock prepare-payment selector
    asset: INVOICE.asset,
    amount: INVOICE.amount,
    recipient: payee,
    constraints: [{ type: "MAX_VALUE", value: INVOICE.amount }],
    invoiceId: INVOICE.invoiceId,
    invoiceRevision: INVOICE.revision,
    treasury: INVOICE.treasury,
    operation: INVOICE.operation,
    currency: INVOICE.asset,
    singleUse: true,
  };
}

function makeTrace(payee) {
  return {
    txHash: "0x" + "a1".repeat(32), // mock execution id - never broadcast
    blockHash: "0x" + "b1".repeat(32),
    blockNumber: 1,
    blockTimestamp: String(EXECUTION_EPOCH),
    from: MOCK_AGENT,
    to: payee,
    value: INVOICE.amount,
    calldata: "0x00000000", // mock prepare-payment selector
    slippageBps: "0",
    gasUsed: "21000",
    gasLimit: "21000",
    operation: INVOICE.operation,
    invoiceId: INVOICE.invoiceId,
    invoiceRevision: INVOICE.revision,
    treasury: INVOICE.treasury,
    asset: INVOICE.asset,
    orderRef: INVOICE.invoiceId,
    singleUse: true,
  };
}

function makePolicy(payee) {
  return {
    version: "CGEP/1",
    policyId: "0x000000000000000000000000000000000000f001",
    name: "VF-CG-01 mock prepare-payment policy",
    rules: [
      { ruleId: "VALUE_001", type: "VALUE_LIMIT", params: { max: INVOICE.amount }, severity: "CRITICAL" },
      { ruleId: "TARGET_001", type: "TARGET_ALLOWLIST", params: { targets: [payee] }, severity: "CRITICAL" },
      { ruleId: "RECIPIENT_001", type: "RECIPIENT_ALLOWLIST", params: { addresses: [payee] }, severity: "CRITICAL" },
      { ruleId: "SELECTOR_001", type: "SELECTOR_ALLOWLIST", params: { selectors: ["0x00000000"] }, severity: "CRITICAL" },
    ],
  };
}

// ---------------------------------------------------------------------------
// Comparison boundary: CoreGuard native verdicts -> three comparison outcomes
// ---------------------------------------------------------------------------

function bindingPresent(record) {
  return Boolean(
    record &&
      typeof record === "object" &&
      record.spec === CONSENT_SPEC &&
      record.receipt &&
      typeof record.receipt === "object" &&
      typeof record.receiptId === "string" &&
      record.receiptId.length > 0 &&
      typeof record.receipt.intentHash === "string" &&
      typeof record.receipt.policyHash === "string" &&
      typeof record.receipt.executionTraceHash === "string" &&
      record.intent &&
      typeof record.intent === "object" &&
      record.policy &&
      typeof record.policy === "object" &&
      record.declaredTrace &&
      typeof record.declaredTrace === "object"
  );
}

async function compare({ label, approvalRecord, executionRecord, expected }) {
  const missing = [];
  if (!approvalRecord || typeof approvalRecord !== "object") missing.push("approvalRecord");
  if (!executionRecord || typeof executionRecord !== "object") missing.push("executionRecord");
  if (!missing.length && !bindingPresent(approvalRecord)) missing.push("approvalToExecutionBinding");

  if (missing.length > 0) {
    return {
      case: label,
      expected,
      comparisonOutcome: "UNKNOWN",
      coreguardVerdict: null,
      engineVerdict: null,
      missing,
      reason: "missing record or binding evidence: no VERIFIED result may be issued",
      matchesExpectation: expected === "UNKNOWN",
    };
  }

  // 1) The approval record must re-derive its own commitments (integrity).
  let integrity = null;
  try {
    integrity = await verifyConsent(approvalRecord);
  } catch (err) {
    return {
      case: label,
      expected,
      comparisonOutcome: "INVALID",
      coreguardVerdict: null,
      engineVerdict: null,
      reason: `approval record could not be verified: ${err && err.message ? err.message : err}`,
      matchesExpectation: expected === "INVALID",
    };
  }
  if (!integrity || integrity.result !== "VERIFIED" || integrity.checks.some((c) => c.result === "FAIL")) {
    return {
      case: label,
      expected,
      comparisonOutcome: "INVALID",
      coreguardVerdict: "INVALID",
      engineVerdict: integrity ? integrity.result : null,
      reason: "approval record is present but its binding does not re-derive - fail closed",
      matchesExpectation: expected === "INVALID",
    };
  }

  // 2) Compare the executed record against the original approval binding.
  //    A fresh consumption ledger per case keeps single-use state out of the
  //    comparison (determinism is about the inputs, not shared ledger state).
  const execution = await verifyExecution(approvalRecord, executionRecord, { consumedSet: new Set() });
  const matched = execution.verdict === "VERIFIED" && execution.risk.classification === "CLEAN";
  const comparisonOutcome = matched ? "MATCH" : "MISMATCH";

  return {
    case: label,
    expected,
    comparisonOutcome,
    coreguardVerdict: execution.verdict,
    engineVerdict: execution.engineVerdict,
    riskClassification: execution.risk.classification,
    violationCodes: execution.risk.violations.map((v) => v.code),
    driftNamed: execution.driftNamed ?? nameDrift(approvalRecord.intent, executionRecord),
    failedChecks: execution.checks
      .filter((c) => c.result === "FAIL")
      .map((c) => ({ check: c.check, detail: c.detail ?? null })),
    approvalReceiptId: approvalRecord.receiptId,
    singleUseConsumedByThisVerification: execution.consumed,
    reason: matched
      ? "the executed record is byte-identical to the approved binding"
      : "the executed record differs from the approved binding - fail closed",
    boundary: execution.boundary,
    matchesExpectation: expected === comparisonOutcome,
  };
}

// ---------------------------------------------------------------------------
// The arc
// ---------------------------------------------------------------------------

async function runArc() {
  // Original approval: human approved payee V-7.
  const approvedConsent = await createConsent({
    intent: makeIntent(INVOICE.approvedPayee),
    policy: makePolicy(INVOICE.approvedPayee),
    declaredTrace: makeTrace(INVOICE.approvedPayee),
    nowSeconds: APPROVAL_EPOCH,
  });
  const approvedIntegrity = await verifyConsent(approvedConsent);

  // The altered execution's OWN record: payee V-8, all other fields unchanged.
  // This exists to prove the point that a receipt can verify on its own bytes
  // and still not match the original approval.
  const changedSelfRecord = await createConsent({
    intent: makeIntent(INVOICE.changedPayee),
    policy: makePolicy(INVOICE.changedPayee),
    declaredTrace: makeTrace(INVOICE.changedPayee),
    nowSeconds: APPROVAL_EPOCH,
  });
  const changedSelfIntegrity = await verifyConsent(changedSelfRecord);

  const exactTrace = makeTrace(INVOICE.approvedPayee);
  const changedTrace = makeTrace(INVOICE.changedPayee);

  const case1 = await compare({
    label: "CASE_1_EXACT_MATCH",
    approvalRecord: approvedConsent,
    executionRecord: exactTrace,
    expected: "MATCH",
  });

  const case2 = await compare({
    label: "CASE_2_CHANGED_PAYEE",
    approvalRecord: approvedConsent,
    executionRecord: changedTrace,
    expected: "MISMATCH",
  });

  const case2SelfReceipt = {
    description:
      "the altered V-8 execution record is self-consistent: its own CGCR/1 record re-derives VERIFIED, yet verifyExecution against the original V-7 approval returns INVALID",
    selfReceiptId: changedSelfRecord.receiptId,
    selfRecordIntegrityVerdict: changedSelfIntegrity.result,
    verdictAgainstOriginalApproval: case2.coreguardVerdict,
    violationCodes: case2.violationCodes,
    driftNamed: case2.driftNamed,
    provesSelfValidReceiptIsNotEqualityWithApproval:
      changedSelfIntegrity.result === "VERIFIED" &&
      case2.comparisonOutcome === "MISMATCH" &&
      case2.coreguardVerdict === "INVALID",
  };

  const case3a = await compare({
    label: "CASE_3A_MISSING_APPROVAL_RECORD",
    approvalRecord: null,
    executionRecord: exactTrace,
    expected: "UNKNOWN",
  });

  const case3b = await compare({
    label: "CASE_3B_MISSING_EXECUTION_RECORD",
    approvalRecord: approvedConsent,
    executionRecord: null,
    expected: "UNKNOWN",
  });

  const approvalWithoutBinding = JSON.parse(JSON.stringify(approvedConsent));
  delete approvalWithoutBinding.receipt.executionTraceHash;
  const case3c = await compare({
    label: "CASE_3C_MISSING_BINDING_EVIDENCE",
    approvalRecord: approvalWithoutBinding,
    executionRecord: exactTrace,
    expected: "UNKNOWN",
  });

  const cases = [case1, case2, case3a, case3b, case3c];

  const ok =
    approvedIntegrity.result === "VERIFIED" &&
    changedSelfIntegrity.result === "VERIFIED" &&
    case2SelfReceipt.provesSelfValidReceiptIsNotEqualityWithApproval &&
    case1.comparisonOutcome === "MATCH" &&
    case1.coreguardVerdict === "VERIFIED" &&
    case2.comparisonOutcome === "MISMATCH" &&
    case2.coreguardVerdict === "INVALID" &&
    Array.isArray(case2.violationCodes) &&
    case2.violationCodes.includes("RECIPIENT_SUBSTITUTION") &&
    Array.isArray(case2.driftNamed) &&
    case2.driftNamed.some((d) => d.includes("payee: approved V-7 -> executed V-8")) &&
    case3a.comparisonOutcome === "UNKNOWN" &&
    case3a.coreguardVerdict === null &&
    case3b.comparisonOutcome === "UNKNOWN" &&
    case3b.coreguardVerdict === null &&
    case3c.comparisonOutcome === "UNKNOWN" &&
    case3c.coreguardVerdict === null &&
    cases.every((c) => c.matchesExpectation === true);

  return {
    ok,
    approvedConsent,
    approvedIntegrity,
    changedSelfRecord,
    changedSelfIntegrity,
    exactTrace,
    changedTrace,
    cases,
    case2SelfReceipt,
  };
}

async function main() {
  const first = await runArc();
  const second = await runArc();

  const determinism = {
    comparisonBytesStable: canonicalize(first.cases) === canonicalize(second.cases),
    receiptIdsStable:
      first.approvedConsent.receiptId === second.approvedConsent.receiptId &&
      first.changedSelfRecord.receiptId === second.changedSelfRecord.receiptId,
    approvalReceiptId: first.approvedConsent.receiptId,
    changedSelfReceiptId: first.changedSelfRecord.receiptId,
  };

  const ok = first.ok && second.ok && determinism.comparisonBytesStable && determinism.receiptIdsStable;

  const artifacts = {
    fixture: "VF-CG-01",
    title: "Vaultfire x CoreGuard offline invoice conformance fixture (independent conformance exercise; no exchange with Vaultfire code or systems)",
    synthetic: true,
    network: "offline",
    funds: "none - no wallet, no keys, no live payment, no broadcast",
    boundary:
      "synthetic offline independent conformance exercise over the proposed VF-CG-01 values only; no exchange with Vaultfire code or systems, not a live or bilateral integration; standalone re-verification uses CoreGuard's published verification implementation, not an independent third-party implementation; proves approval-to-execution data binding and drift detection only, not invoice confidentiality or a cryptographic equality proof; VERIFIED does not mean SAFE; execution verification does not decide delivery conformity (DDE/1); no commercial commitment, integration access, data sharing, introductions or funds are implied",
    invoice: INVOICE,
    schemaVersions: {
      canonical: "CGEP/1",
      consent: CONSENT_SPEC,
      sdk: AGENT_COMMERCE_VERSION,
      firewall: AC_FIREWALL_VERSION,
      risk: AGR_VERSION,
    },
    approvalRecord: {
      description: "the original approval bound to the exact canonical approved-order bytes (payee V-7)",
      record: first.approvedConsent,
      integrityVerdict: first.approvedIntegrity.result,
    },
    alteredExecution: {
      description: "the mock execution record with payee changed V-7 -> V-8, all other fields unchanged",
      trace: first.changedTrace,
      selfConsistentRecord: first.changedSelfRecord,
      selfConsistentIntegrityVerdict: first.changedSelfIntegrity.result,
      selfReceiptVersusApproval: first.case2SelfReceipt,
    },
    cases: first.cases,
    privacyBoundary: {
      claim:
        "canonical commitments bind exact canonical fields and allow independent re-derivation; they do not hide those fields",
      digest_is_not_equality_proof: true,
      guessable_value_warning:
        "a plain hash of guessable invoice values is not sufficient for confidentiality; a brute-force check can confirm a guessed field",
      zeroKnowledgeEqualityProof:
        "RESEARCH / NOT CLAIMED as a production capability; any signed commitment or private-proof design is a separate technical scope",
    },
    determinism,
    exitContract: ok ? "VF_CG_01_EXACT_ARC" : "ARC_BROKEN",
    ok,
  };

  const case2 = first.cases.find((c) => c.case === "CASE_2_CHANGED_PAYEE");
  const lines = [];
  lines.push(`FIXTURE        VF-CG-01 rev ${INVOICE.revision} - treasury ${INVOICE.treasury} - asset ${INVOICE.asset} - amount ${INVOICE.amount} - ${INVOICE.operation}`);
  lines.push(`APPROVAL       payee ${INVOICE.approvedPayee} - CGCR/1 receipt ${first.approvedConsent.receiptId} - integrity ${first.approvedIntegrity.result}`);
  for (const c of first.cases) {
    const detail =
      c.comparisonOutcome === "UNKNOWN"
        ? `missing=${(c.missing ?? []).join(",")}`
        : `${c.coreguardVerdict} - risk ${c.riskClassification} - ${(c.violationCodes ?? []).join(",") || "no violations"}`;
    lines.push(
      `${c.case.padEnd(32)} expected ${String(c.expected).padEnd(8)} got ${String(c.comparisonOutcome).padEnd(8)} (${detail}) - ${c.matchesExpectation ? "OK" : "FAIL"}`
    );
  }
  lines.push(
    `SELF-RECEIPT   V-8 altered record integrity ${first.changedSelfIntegrity.result}; against original approval ${case2.coreguardVerdict} (${(case2.violationCodes ?? []).join(", ")})`
  );
  lines.push(`DRIFT NAMED    ${(case2.driftNamed ?? []).join(" | ")}`);
  lines.push(`DETERMINISM    comparison bytes stable=${determinism.comparisonBytesStable} - receipt ids stable=${determinism.receiptIdsStable}`);
  lines.push(ok ? "RESULT: VF-CG-01 EXACT ARC - exit 0" : "RESULT: NOT THE EXACT ARC - exit 1");
  console.log(lines.join("\n"));

  await writeFile(resolve(here, "artifacts.json"), JSON.stringify(artifacts, null, 2) + "\n", "utf8");

  process.exitCode = ok ? 0 : 1;
}

main().catch((err) => {
  console.error(`vf-cg-01 fixture failed: ${err && err.stack ? err.stack : err}`);
  process.exitCode = 1;
});
