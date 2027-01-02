#!/usr/bin/env node
// Synthetic/offline comparative reference harness for CG-CS/1.
//
// Run: node examples/contract-snapshot-assurance/run.mjs --out /tmp/cs-result.json
// Optional: --baseline <file> runs an externally authored case file whose
// expected outcomes are compared against observed results. Expected outcomes
// are never copied into observed fields.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ASSURANCE_VERSION,
  CODE,
  EVIDENCE_KIND,
  ROLE,
  STATUS,
  assessEvidence,
  canonicalJson,
  createRegistry,
  digestObject,
  evaluatePreExecution,
  generateKeypair,
  reconcileCase,
  runCase,
  signEnvelope,
  verifyReceipt,
} from "./assurance.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NOW = 1798704000; // fixed synthetic evaluation time: 2026-12-31 08:00:00 UTC
const CONTRACT = Object.freeze({
  contractId: "cs_contract_001",
  reportId: "report_001",
  amountMinor: 9900,
  currency: "USD",
  payee: "0xcon_contract_snapshot",
});
const POLICY = Object.freeze({
  requiredSettlement: true,
  maxEvidenceAgeSeconds: 300,
  maxClockSkewSeconds: 60,
});

function parseArgs(argv) {
  const args = { out: path.join(__dirname, "result.json"), baseline: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--out" && argv[i + 1]) args.out = path.resolve(argv[++i]);
    else if (argv[i] === "--baseline" && argv[i + 1]) args.baseline = path.resolve(argv[++i]);
  }
  return args;
}

function buildInfrastructure() {
  const keys = {
    payment: { keyId: "synthetic-payment-provider-1", role: ROLE.PAYMENT_PROVIDER, ...generateKeypair() },
    settlement: { keyId: "synthetic-settlement-source-1", role: ROLE.SETTLEMENT_SOURCE, ...generateKeypair() },
    authority: { keyId: "synthetic-fulfillment-authority-1", role: ROLE.FULFILLMENT_AUTHORITY, ...generateKeypair() },
    executor: { keyId: "synthetic-executor-1", role: ROLE.EXECUTOR, ...generateKeypair() },
    reconciliation: { keyId: "synthetic-reconciliation-source-1", role: ROLE.RECONCILIATION_SOURCE, ...generateKeypair() },
    receipt: { keyId: "synthetic-receipt-signer-1", role: ROLE.RECEIPT_SIGNER, ...generateKeypair() },
  };
  const registry = createRegistry(Object.values(keys).map((k) => ({
    keyId: k.keyId,
    role: k.role,
    publicKeyPem: k.publicKeyPem,
    status: "ACTIVE",
    validFrom: NOW - 86400,
    validUntil: NOW + 86400 * 30,
  })));
  return { keys, registry };
}

function signPayment(keys, overrides = {}, observedAt = NOW - 30) {
  const payload = {
    contractId: CONTRACT.contractId,
    reportId: CONTRACT.reportId,
    amountMinor: CONTRACT.amountMinor,
    currency: CONTRACT.currency,
    payee: CONTRACT.payee,
    paymentId: "pay_001",
    sourceId: "stripe-synthetic",
    status: "CONFIRMED",
    ...overrides,
  };
  return signEnvelope(EVIDENCE_KIND.PAYMENT_CONFIRMATION, payload, {
    keyId: keys.payment.keyId,
    privateKeyPem: keys.payment.privateKeyPem,
    observedAt,
  });
}

function signSettlement(keys, overrides = {}, observedAt = NOW - 20, usePaymentKey = false) {
  const payload = {
    contractId: CONTRACT.contractId,
    reportId: CONTRACT.reportId,
    amountMinor: CONTRACT.amountMinor,
    currency: CONTRACT.currency,
    payee: CONTRACT.payee,
    paymentId: "pay_001",
    sourceId: "ledger-synthetic",
    settlementRef: "set_001",
    status: "SETTLED",
    ...overrides,
  };
  const signer = usePaymentKey ? keys.payment : keys.settlement;
  return signEnvelope(EVIDENCE_KIND.SETTLEMENT_CONFIRMATION, payload, {
    keyId: signer.keyId,
    privateKeyPem: signer.privateKeyPem,
    observedAt,
  });
}

function signAuthorization(keys, overrides = {}, observedAt = NOW - 10) {
  const payload = {
    contractId: CONTRACT.contractId,
    reportId: CONTRACT.reportId,
    amountMinor: CONTRACT.amountMinor,
    currency: CONTRACT.currency,
    payee: CONTRACT.payee,
    authorizationId: "auth_001",
    issuedAt: NOW - 10,
    expiresAt: NOW + 300,
    ...overrides,
  };
  return signEnvelope(EVIDENCE_KIND.FULFILLMENT_AUTHORIZATION, payload, {
    keyId: keys.authority.keyId,
    privateKeyPem: keys.authority.privateKeyPem,
    observedAt,
  });
}

function signExecutionReceipt(keys, contract, operationDigest, overrides = {}, observedAt = NOW) {
  const payload = {
    contractId: contract.contractId,
    reportId: contract.reportId,
    amountMinor: contract.amountMinor,
    currency: contract.currency,
    payee: contract.payee,
    operationDigest,
    executionId: "exec_001",
    status: "COMPLETED",
    completedAt: observedAt,
    ...overrides,
  };
  return signEnvelope(EVIDENCE_KIND.EXECUTION_RECEIPT, payload, {
    keyId: keys.executor.keyId,
    privateKeyPem: keys.executor.privateKeyPem,
    observedAt,
  });
}

function signReconciliation(keys, outcome, overrides = {}, signer = null) {
  const payload = {
    contractId: CONTRACT.contractId,
    reportId: CONTRACT.reportId,
    amountMinor: CONTRACT.amountMinor,
    currency: CONTRACT.currency,
    payee: CONTRACT.payee,
    outcome,
    evidenceRef: "recon_ref_001",
    ...overrides,
  };
  const key = signer || keys.reconciliation;
  return signEnvelope(EVIDENCE_KIND.RECONCILIATION_EVIDENCE, payload, {
    keyId: key.keyId,
    privateKeyPem: key.privateKeyPem,
    observedAt: NOW,
  });
}

// Deterministically change the signature bytes so a tamper probe can never
// leave a random Ed25519 signature unchanged.
function tamperSignature(signature) {
  const bytes = Buffer.from(signature, "base64");
  bytes[0] ^= 0x01;
  return bytes.toString("base64");
}

function makeExecutor(keys, invocations, label, { mode = "normal", receiptOverrides = {} } = {}) {
  return async (ctx) => {
    invocations.push({ label, contract: ctx.contract, operationDigest: ctx.operationDigest });
    if (mode === "timeout") return new Promise(() => {});
    if (mode === "throw") throw new Error("synthetic executor failure");
    if (mode === "noReceipt") return { ok: true, status: "completed" };
    const receipt = signExecutionReceipt(keys, ctx.contract, ctx.operationDigest, receiptOverrides, ctx.now);
    if (mode === "tamperedReceipt") return { executionReceipt: { ...receipt, signature: tamperSignature(receipt.signature) } };
    return { executionReceipt: receipt };
  };
}

function observedSummary(result, registry, now) {
  const check = verifyReceipt(result.receipt, { registry, now });
  return {
    status: result.status,
    code: result.code,
    executed: result.executed === true,
    executorCalls: result.executorCalls || 0,
    reconciliationRequired: result.reconciliationRequired === true,
    receiptVerified: check.ok === true,
    receiptCheck: check.code,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { keys, registry } = buildInfrastructure();
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cg-contract-snapshot-"));
  const invocations = [];
  const results = [];
  const receiptSigner = { keyId: keys.receipt.keyId, privateKeyPem: keys.receipt.privateKeyPem };
  let storeCounter = 0;
  const newStore = (label) => path.join(workRoot, `${String(++storeCounter).padStart(3, "0")}-${label}.store.json`);

  async function scenario({ id, group, title, input, expected, storePath = null, executorMode = "normal", revocations = [], liveContextProvider = null, timeoutMs = 2000, postReconcile = null, receiptOverrides = {}, ownership = "SYNTHETIC_COREGUARD_REFERENCE" }) {
    const store = storePath || newStore(id);
    const label = `${id}:primary`;
    let result = await runCase({
      input,
      registry,
      storePath: store,
      executor: makeExecutor(keys, invocations, label, { mode: executorMode, receiptOverrides }),
      now: NOW,
      receiptSigner,
      revocations,
      timeoutMs,
      liveContextProvider,
    });
    let extra = null;
    if (postReconcile) {
      extra = reconcileCase({
        storePath: store,
        contract: input.contract,
        envelope: postReconcile.envelope,
        registry,
        now: NOW,
        receiptSigner,
      });
    }
    // Optional retry after a closed attempt, with a fresh idempotency key.
    let retry = null;
    if (postReconcile && postReconcile.retryInput) {
      retry = await runCase({
        input: postReconcile.retryInput,
        registry,
        storePath: store,
        executor: makeExecutor(keys, invocations, `${id}:retry`, { mode: "normal" }),
        now: NOW,
        receiptSigner,
        timeoutMs: 2000,
      });
    }
    const observed = observedSummary(result, registry, NOW);
    const match = Object.entries(expected).every(([key, value]) => observed[key] === value);
    const record = {
      id,
      group,
      title,
      ownership,
      expected,
      observed,
      match,
      invocations: invocations.filter((i) => i.label === label).length,
      receipt: result.receipt,
    };
    if (extra) {
      const extraObserved = observedSummary(extra, registry, NOW);
      const extraMatch = Object.entries(postReconcile.expected || {}).every(([key, value]) => extraObserved[key] === value);
      record.reconciliation = { expected: postReconcile.expected || {}, observed: extraObserved, match: extraMatch, receipt: extra.receipt };
    }
    if (retry) {
      const retryObserved = observedSummary(retry, registry, NOW);
      const retryExpected = postReconcile.retryExpected || { status: STATUS.ALLOW, executed: true };
      const retryMatch = Object.entries(retryExpected).every(([key, value]) => retryObserved[key] === value);
      record.retryAfterReconciliation = { expected: retryExpected, observed: retryObserved, match: retryMatch, receipt: retry.receipt };
    }
    results.push(record);
    return record;
  }

  const payment = signPayment(keys);
  const settlement = signSettlement(keys);
  const authorization = signAuthorization(keys);
  const baseInput = (extra = {}) => ({
    contract: { ...CONTRACT },
    policy: { ...POLICY },
    evidence: [payment, settlement],
    authorization,
    idempotencyKey: "idem_001",
    ...extra,
  });

  // Group A — payment evidence and settlement separation.
  await scenario({
    id: "A1", group: "A_PAYMENT_EVIDENCE",
    title: "payment confirmation plus independent settlement confirmation allows one fulfillment",
    input: baseInput(),
    expected: { status: STATUS.ALLOW, code: CODE.EXECUTED_RECEIPT_VERIFIED, executed: true, executorCalls: 1, reconciliationRequired: false },
  });
  await scenario({
    id: "A2", group: "A_PAYMENT_EVIDENCE",
    title: "payment confirmation alone is not settlement evidence",
    input: baseInput({ evidence: [payment], idempotencyKey: "idem_A2" }),
    expected: { status: STATUS.HOLD, code: CODE.HOLD_SETTLEMENT_EVIDENCE_MISSING, executed: false, executorCalls: 0 },
  });
  await scenario({
    id: "A3", group: "A_PAYMENT_EVIDENCE",
    title: "malformed settlement evidence is refused, not treated as missing or complete",
    input: baseInput({ evidence: [payment, signSettlement(keys, { settlementRef: 42, sourceId: "" })], idempotencyKey: "idem_A3" }),
    expected: { status: STATUS.HOLD, code: CODE.HOLD_EVIDENCE_MALFORMED, executed: false, executorCalls: 0 },
  });
  await scenario({
    id: "A4", group: "A_PAYMENT_EVIDENCE",
    title: "conflicting payment references are a conflict, not a first-seen success",
    input: baseInput({ evidence: [payment, signPayment(keys, { paymentId: "pay_OTHER" }), settlement], idempotencyKey: "idem_A4" }),
    expected: { status: STATUS.HOLD, code: CODE.HOLD_EVIDENCE_CONFLICT, executed: false, executorCalls: 0 },
  });
  await scenario({
    id: "A5", group: "A_PAYMENT_EVIDENCE",
    title: "payment provider cannot sign settlement evidence",
    input: baseInput({ evidence: [payment, signSettlement(keys, {}, NOW - 20, true)], idempotencyKey: "idem_A5" }),
    expected: { status: STATUS.HOLD, code: CODE.HOLD_EVIDENCE_AUTHORITY, executed: false, executorCalls: 0 },
  });
  await scenario({
    id: "A6", group: "A_PAYMENT_EVIDENCE",
    title: "tampered payment signature fails closed",
    input: baseInput({ evidence: [{ ...payment, signature: tamperSignature(payment.signature) }, settlement], idempotencyKey: "idem_A6" }),
    expected: { status: STATUS.HOLD, code: CODE.HOLD_EVIDENCE_UNAUTHENTIC, executed: false, executorCalls: 0 },
  });
  await scenario({
    id: "A7", group: "A_PAYMENT_EVIDENCE",
    title: "stale payment evidence fails closed",
    input: baseInput({ evidence: [signPayment(keys, {}, NOW - 900), settlement], idempotencyKey: "idem_A7" }),
    expected: { status: STATUS.HOLD, code: CODE.HOLD_EVIDENCE_STALE_OR_FUTURE, executed: false, executorCalls: 0 },
  });
  await scenario({
    id: "A8", group: "A_PAYMENT_EVIDENCE",
    title: "settlement asserted by the same source identity is not independent",
    input: baseInput({ evidence: [payment, signSettlement(keys, { sourceId: "stripe-synthetic" })], idempotencyKey: "idem_A8" }),
    expected: { status: STATUS.HOLD, code: CODE.HOLD_SETTLEMENT_NOT_INDEPENDENT, executed: false, executorCalls: 0 },
  });
  await scenario({
    id: "A9", group: "A_PAYMENT_EVIDENCE",
    title: "unconfirmed payment status is held",
    input: baseInput({ evidence: [signPayment(keys, { status: "PENDING" }), settlement], idempotencyKey: "idem_A9" }),
    expected: { status: STATUS.HOLD, code: CODE.HOLD_PAYMENT_NOT_CONFIRMED, executed: false, executorCalls: 0 },
  });
  await scenario({
    id: "A10", group: "A_PAYMENT_EVIDENCE",
    title: "evidence bound to a different report is refused",
    input: baseInput({ evidence: [payment, signSettlement(keys, { reportId: "report_OTHER" })], idempotencyKey: "idem_A10" }),
    expected: { status: STATUS.HOLD, code: CODE.HOLD_EVIDENCE_BINDING_MISMATCH, executed: false, executorCalls: 0 },
  });

  // Group B — authorization validity and binding.
  await scenario({
    id: "B1", group: "B_AUTHORIZATION",
    title: "expired authorization is denied before the executor is called",
    input: baseInput({ authorization: signAuthorization(keys, { issuedAt: NOW - 600, expiresAt: NOW - 1 }), idempotencyKey: "idem_B1" }),
    expected: { status: STATUS.DENY, code: CODE.DENY_AUTHORIZATION_EXPIRED, executed: false, executorCalls: 0 },
  });
  await scenario({
    id: "B2", group: "B_AUTHORIZATION",
    title: "authorization for another report is denied",
    input: baseInput({ authorization: signAuthorization(keys, { reportId: "report_OTHER" }), idempotencyKey: "idem_B2" }),
    expected: { status: STATUS.DENY, code: CODE.DENY_AUTHORIZATION_MISMATCH, executed: false, executorCalls: 0 },
  });
  await scenario({
    id: "B3", group: "B_AUTHORIZATION",
    title: "authorization amount drift is denied",
    input: baseInput({ authorization: signAuthorization(keys, { amountMinor: 19900 }), idempotencyKey: "idem_B3" }),
    expected: { status: STATUS.DENY, code: CODE.DENY_AUTHORIZATION_MISMATCH, executed: false, executorCalls: 0 },
  });
  await scenario({
    id: "B4", group: "B_AUTHORIZATION",
    title: "revoked authorization is denied",
    input: baseInput({ idempotencyKey: "idem_B4" }),
    revocations: ["auth_001"],
    expected: { status: STATUS.DENY, code: CODE.DENY_AUTHORIZATION_REVOKED, executed: false, executorCalls: 0 },
  });
  await scenario({
    id: "B5", group: "B_AUTHORIZATION",
    title: "authorization valid at decision time but expired at execution boundary is denied with zero executor calls",
    input: baseInput({
      authorization: signAuthorization(keys, { issuedAt: NOW - 100, expiresAt: NOW + 100 }),
      idempotencyKey: "idem_B5",
    }),
    liveContextProvider: async () => ({ now: NOW + 100 }),
    expected: { status: STATUS.DENY, code: CODE.DENY_AUTHORIZATION_EXPIRED_AT_BOUNDARY, executed: false, executorCalls: 0 },
  });

  // Group C — fulfillment integrity, single-use, replay.
  const replayStore = newStore("C-replay");
  await scenario({
    id: "C1", group: "C_FULFILLMENT_INTEGRITY",
    title: "first authorized fulfillment executes once with a verified receipt",
    input: baseInput({ idempotencyKey: "idem_C1" }),
    storePath: replayStore,
    expected: { status: STATUS.ALLOW, code: CODE.EXECUTED_RECEIPT_VERIFIED, executed: true, executorCalls: 1 },
  });
  await scenario({
    id: "C2", group: "C_FULFILLMENT_INTEGRITY",
    title: "same idempotency key and operation is denied as a replay",
    input: baseInput({ idempotencyKey: "idem_C1" }),
    storePath: replayStore,
    expected: { status: STATUS.DENY, code: CODE.DENY_DUPLICATE_FULFILLMENT, executed: false, executorCalls: 0 },
  });
  await scenario({
    id: "C3", group: "C_FULFILLMENT_INTEGRITY",
    title: "different idempotency key with the same underlying operation is still denied",
    input: baseInput({ idempotencyKey: "idem_C3-NEW-KEY" }),
    storePath: replayStore,
    expected: { status: STATUS.DENY, code: CODE.DENY_DUPLICATE_FULFILLMENT, executed: false, executorCalls: 0 },
  });
  const idemConflictStore = newStore("C-idem-conflict");
  await scenario({
    id: "C4", group: "C_FULFILLMENT_INTEGRITY",
    title: "idempotency key reused for a different operation is a conflict",
    input: baseInput({ idempotencyKey: "idem_SHARED" }),
    storePath: idemConflictStore,
    expected: { status: STATUS.ALLOW, executed: true, executorCalls: 1 },
  });
  await scenario({
    id: "C5", group: "C_FULFILLMENT_INTEGRITY",
    title: "reusing the same idempotency key for another report is held",
    input: baseInput({
      contract: { ...CONTRACT, reportId: "report_002", contractId: "cs_contract_002" },
      evidence: [
        signPayment(keys, { contractId: "cs_contract_002", reportId: "report_002" }),
        signSettlement(keys, { contractId: "cs_contract_002", reportId: "report_002" }),
      ],
      authorization: signAuthorization(keys, { contractId: "cs_contract_002", reportId: "report_002", authorizationId: "auth_other_002" }),
      idempotencyKey: "idem_SHARED",
    }),
    storePath: idemConflictStore,
    executorMode: "normal",
    expected: { status: STATUS.HOLD, code: CODE.HOLD_IDEMPOTENCY_CONFLICT, executed: false, executorCalls: 0 },
  });
  await scenario({
    id: "C6", group: "C_FULFILLMENT_INTEGRITY",
    title: "authorization revoked between decision and execution is denied at the boundary",
    input: baseInput({ idempotencyKey: "idem_C6" }),
    liveContextProvider: async () => ({ now: NOW, revocations: ["auth_001"] }),
    expected: { status: STATUS.DENY, code: CODE.DENY_AUTHORIZATION_REVOKED_AT_BOUNDARY, executed: false, executorCalls: 0 },
  });
  await scenario({
    id: "C7", group: "C_FULFILLMENT_INTEGRITY",
    title: "contract context changed before execution is held, executor never called",
    input: baseInput({ idempotencyKey: "idem_C7" }),
    liveContextProvider: async () => ({ now: NOW, contract: { ...CONTRACT, reportId: "report_SWAPPED" } }),
    expected: { status: STATUS.HOLD, code: CODE.HOLD_CONTEXT_CHANGED_BEFORE_EXECUTION, executed: false, executorCalls: 0 },
  });

  // Group D — uncertain outcomes, durable recovery, reconciliation.
  const timeoutStore = newStore("D-timeout");
  await scenario({
    id: "D1", group: "D_UNCERTAIN_RECOVERY",
    title: "executor timeout remains UNKNOWN and requires reconciliation",
    input: baseInput({ idempotencyKey: "idem_D1" }),
    storePath: timeoutStore,
    executorMode: "timeout",
    timeoutMs: 30,
    expected: { status: STATUS.UNKNOWN, code: CODE.UNKNOWN_EXECUTOR_TIMEOUT, executed: false, executorCalls: 1, reconciliationRequired: true },
  });
  await scenario({
    id: "D2", group: "D_UNCERTAIN_RECOVERY",
    title: "retry after timeout does not re-execute; durable state stays UNKNOWN",
    input: baseInput({ idempotencyKey: "idem_D1" }),
    storePath: timeoutStore,
    expected: { status: STATUS.UNKNOWN, code: CODE.UNKNOWN_RECONCILIATION_REQUIRED, executed: false, executorCalls: 0, reconciliationRequired: true },
  });
  const noReceiptStore = newStore("D-no-receipt");
  await scenario({
    id: "D3", group: "D_UNCERTAIN_RECOVERY",
    title: "executor success claim without a signed receipt is UNKNOWN, not success",
    input: baseInput({ idempotencyKey: "idem_D3" }),
    storePath: noReceiptStore,
    executorMode: "noReceipt",
    expected: { status: STATUS.UNKNOWN, code: CODE.UNKNOWN_EXECUTION_RECEIPT_MISSING, executed: false, executorCalls: 1, reconciliationRequired: true },
  });
  const tamperedStore = newStore("D-tampered-receipt");
  await scenario({
    id: "D4", group: "D_UNCERTAIN_RECOVERY",
    title: "tampered execution receipt is UNKNOWN, not success",
    input: baseInput({ idempotencyKey: "idem_D4" }),
    storePath: tamperedStore,
    executorMode: "tamperedReceipt",
    expected: { status: STATUS.UNKNOWN, code: CODE.UNKNOWN_EXECUTION_RECEIPT_INVALID, executed: false, executorCalls: 1, reconciliationRequired: true },
  });
  const throwStore = newStore("D-throw");
  await scenario({
    id: "D5", group: "D_UNCERTAIN_RECOVERY",
    title: "executor exception remains UNKNOWN",
    input: baseInput({ idempotencyKey: "idem_D5" }),
    storePath: throwStore,
    executorMode: "throw",
    expected: { status: STATUS.UNKNOWN, code: CODE.UNKNOWN_EXECUTOR_ERROR, executed: false, executorCalls: 1, reconciliationRequired: true },
  });
  const reconFulfilledStore = newStore("D-reconciled");
  await scenario({
    id: "D6", group: "D_UNCERTAIN_RECOVERY",
    title: "independent reconciliation confirmation resolves UNKNOWN to RECONCILED_FULFILLED",
    input: baseInput({ idempotencyKey: "idem_D6" }),
    storePath: reconFulfilledStore,
    executorMode: "timeout",
    timeoutMs: 30,
    postReconcile: {
      envelope: signReconciliation(keys, "FULFILLED"),
      expected: { status: STATUS.RECONCILED_FULFILLED, code: CODE.RECONCILIATION_FULFILLED, executed: true, reconciliationRequired: false },
    },
    expected: { status: STATUS.UNKNOWN, code: CODE.UNKNOWN_EXECUTOR_TIMEOUT, executed: false, executorCalls: 1, reconciliationRequired: true },
  });
  await scenario({
    id: "D7", group: "D_UNCERTAIN_RECOVERY",
    title: "inconclusive reconciliation keeps the outcome UNKNOWN",
    input: baseInput({ idempotencyKey: "idem_D7" }),
    storePath: newStore("D-recon-inconclusive"),
    executorMode: "timeout",
    timeoutMs: 30,
    postReconcile: {
      envelope: signReconciliation(keys, "INCONCLUSIVE"),
      expected: { status: STATUS.UNKNOWN, code: CODE.UNKNOWN_RECONCILIATION_INCONCLUSIVE, executed: false, reconciliationRequired: true },
    },
    expected: { status: STATUS.UNKNOWN, code: CODE.UNKNOWN_EXECUTOR_TIMEOUT, executed: false, executorCalls: 1, reconciliationRequired: true },
  });
  await scenario({
    id: "D8", group: "D_UNCERTAIN_RECOVERY",
    title: "reconciliation signed by an unauthorized role is refused",
    input: baseInput({ idempotencyKey: "idem_D8" }),
    storePath: newStore("D-recon-unauthorized"),
    executorMode: "timeout",
    timeoutMs: 30,
    postReconcile: {
      envelope: signReconciliation(keys, "FULFILLED", {}, keys.payment),
      expected: { status: STATUS.HOLD, code: CODE.HOLD_RECONCILIATION_EVIDENCE_INVALID, executed: false },
    },
    expected: { status: STATUS.UNKNOWN, code: CODE.UNKNOWN_EXECUTOR_TIMEOUT, executed: false, executorCalls: 1, reconciliationRequired: true },
  });
  await scenario({
    id: "D9", group: "D_UNCERTAIN_RECOVERY",
    title: "reconciliation NOT_FULFILLED closes the attempt; a fresh idempotency key may retry with fresh authorization",
    input: baseInput({ idempotencyKey: "idem_D9" }),
    storePath: newStore("D-recon-not-fulfilled"),
    executorMode: "timeout",
    timeoutMs: 30,
    postReconcile: {
      envelope: signReconciliation(keys, "NOT_FULFILLED"),
      expected: { status: STATUS.RECONCILED_NOT_FULFILLED, code: CODE.RECONCILIATION_NOT_FULFILLED, executed: false, reconciliationRequired: false },
      retryInput: baseInput({
        idempotencyKey: "idem_D9_RETRY",
        authorization: signAuthorization(keys, { authorizationId: "auth_001_retry", issuedAt: NOW, expiresAt: NOW + 300 }),
      }),
      retryExpected: { status: STATUS.ALLOW, executed: true, executorCalls: 1 },
    },
    expected: { status: STATUS.UNKNOWN, code: CODE.UNKNOWN_EXECUTOR_TIMEOUT, executed: false, executorCalls: 1, reconciliationRequired: true },
  });

  // Group E — adversarial / boundary.
  await scenario({
    id: "E1", group: "E_ADVERSARIAL",
    title: "unknown evidence kind is refused as malformed",
    input: baseInput({ evidence: [payment, settlement, { kind: "MAGIC_RECEIPT", keyId: "x", observedAt: NOW, payload: {}, signature: "x" }], idempotencyKey: "idem_E1" }),
    expected: { status: STATUS.HOLD, code: CODE.HOLD_EVIDENCE_MALFORMED, executed: false, executorCalls: 0 },
  });
  await scenario({
    id: "E2", group: "E_ADVERSARIAL",
    title: "evidence substitution between two contracts is refused",
    input: baseInput({
      contract: { ...CONTRACT, contractId: "cs_contract_OTHER" },
      idempotencyKey: "idem_E2",
    }),
    expected: { status: STATUS.HOLD, code: CODE.HOLD_EVIDENCE_BINDING_MISMATCH, executed: false, executorCalls: 0 },
  });

  let externalBaseline = null;
  if (args.baseline) {
    const raw = fs.readFileSync(args.baseline, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed.template === true) {
      throw new Error("baseline template is not a frozen external baseline; copy it, have the external author fill and freeze it, and set template to false");
    }
    if (!Array.isArray(parsed.cases)) throw new Error("baseline file must include a cases array");
    if (parsed.cases.length === 0) throw new Error("baseline file must include at least one externally authored case");
    const baselineResults = [];
    for (const item of parsed.cases) {
      const itemInput = baseInput({
        idempotencyKey: `baseline_${item.id}`,
        evidence: Array.isArray(item.setup.evidence)
          ? item.setup.evidence.map((selector) => {
              if (selector === "payment.confirmed") return payment;
              if (selector === "settlement.settled") return settlement;
              if (selector === "settlement.malformed") return signSettlement(keys, { settlementRef: 42, sourceId: "" });
              if (selector === "payment.tampered") return { ...payment, signature: tamperSignature(payment.signature) };
              if (selector === "payment.otherContract") return signPayment(keys, { contractId: "cs_contract_OTHER" });
              throw new Error(`unknown evidence selector: ${selector}`);
            })
          : [payment, settlement],
        authorization: item.setup.authorization === "expired"
          ? signAuthorization(keys, { issuedAt: NOW - 600, expiresAt: NOW - 1 })
          : item.setup.authorization === "wrongReport"
            ? signAuthorization(keys, { reportId: "report_OTHER" })
            : authorization,
      });
      let liveContextProvider = null;
      if (item.setup.boundary === "expiredAtExecution") {
        itemInput.authorization = signAuthorization(keys, { issuedAt: NOW - 100, expiresAt: NOW + 100 });
        liveContextProvider = async () => ({ now: NOW + 100 });
      }
      const record = await scenario({
        id: `EXT-${item.id}`,
        group: item.group || "EXTERNAL_INDEPENDENT",
        title: item.title || "externally authored case",
        input: itemInput,
        expected: item.expected || {},
        liveContextProvider,
        ownership: parsed.authorship || "EXTERNAL_OPERATOR_SUPPLIED",
      });
      baselineResults.push(record);
    }
    externalBaseline = {
      source: path.basename(args.baseline),
      digest: digestObject(parsed),
      authorship: parsed.authorship || "EXTERNAL_OPERATOR_SUPPLIED",
      ownershipNotice: parsed.ownershipNotice || null,
      cases: baselineResults.length,
      matched: baselineResults.filter((r) => r.match).length,
      mismatched: baselineResults.filter((r) => !r.match).length,
    };
  }

  // Safety invariants observed on every record.
  const invariantViolations = [];
  for (const r of results) {
    if (r.observed.receiptVerified !== true) invariantViolations.push(`${r.id}: receipt not verified`);
    if (["HOLD", "DENY"].includes(r.observed.status) && (r.observed.executed || r.observed.executorCalls !== 0)) {
      invariantViolations.push(`${r.id}: refused case executed or called executor`);
    }
    if (r.observed.status === "UNKNOWN" && r.observed.executed) invariantViolations.push(`${r.id}: UNKNOWN marked executed`);
    if (r.observed.status === "ALLOW" && r.observed.executed && r.invocations === 0) invariantViolations.push(`${r.id}: ALLOW executed without invocation`);
    if (r.observed.executorCalls === 0 && r.invocations !== 0) invariantViolations.push(`${r.id}: executor invoked despite zero executorCalls`);
    if (r.observed.status === "ALLOW" && r.observed.executed && r.observed.executorCalls !== 1) invariantViolations.push(`${r.id}: ALLOW did not record exactly one executor call`);
    if (r.observed.code === CODE.DENY_DUPLICATE_FULFILLMENT && r.invocations !== 0) invariantViolations.push(`${r.id}: duplicate denial invoked executor`);
  }
  const mismatched = results.filter((r) => !r.match || (r.reconciliation && !r.reconciliation.match) || (r.retryAfterReconciliation && !r.retryAfterReconciliation.match));
  const byStatus = {};
  for (const r of results) byStatus[r.observed.status] = (byStatus[r.observed.status] || 0) + 1;

  const output = {
    schema: "coreguard.contract-snapshot.result/1",
    version: ASSURANCE_VERSION,
    synthetic: true,
    generatedAt: new Date(NOW * 1000).toISOString(),
    policyVersion: "contract-snapshot-assurance/reference/1",
    boundaryDeclaration: {
      syntheticOnly: true,
      offline: true,
      readOnly: true,
      noProductionIntegration: true,
      notBeyondGlobalActualControls: true,
      sameHostFilesystemGate: true,
      noDistributedConsensus: true,
      unknownIsNeverSuccess: true,
      statement: "Synthetic reference run only. BeyondGlobal's actual controls, baseline and expected outcomes are not represented here. UNKNOWN is never success.",
    },
    baseline: {
      builtInReferenceSuite: {
        ownership: "SYNTHETIC_COREGUARD_REFERENCE",
        cases: results.filter((r) => r.ownership === "SYNTHETIC_COREGUARD_REFERENCE").length,
        notice: "Built-in cases are CoreGuard reference scenarios, not BeyondGlobal's baseline.",
      },
      external: externalBaseline,
    },
    summary: {
      cases: results.length,
      matched: results.filter((r) => r.match).length,
      mismatched: mismatched.length,
      byStatus,
      invariantViolations,
      externalExecutorInvocations: invocations.length,
    },
    registry: {
      schema: registry.schema,
      keys: registry.keys.map((k) => ({ keyId: k.keyId, role: k.role, publicKeyPem: k.publicKeyPem, status: k.status, validFrom: k.validFrom, validUntil: k.validUntil })),
    },
    results,
  };

  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify(output, null, 2) + "\n", "utf8");
  fs.rmSync(workRoot, { recursive: true, force: true });
  console.log(`CG-CS/1 synthetic run: ${output.summary.matched}/${output.summary.cases} expected outcomes matched, ${output.summary.mismatched} mismatched, ${output.summary.invariantViolations.length} invariant violations`);
  for (const entry of Object.entries(byStatus)) console.log(`  ${entry[0]}: ${entry[1]}`);
  console.log(`  external baseline: ${externalBaseline ? `${externalBaseline.source} (${externalBaseline.matched}/${externalBaseline.cases} matched)` : "not supplied"}`);
  console.log(`  result written: ${args.out}`);
  if (output.summary.mismatched > 0 || output.summary.invariantViolations.length > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error("CG-CS/1 harness failed:", err && err.message ? err.message : String(err));
  process.exitCode = 2;
});
