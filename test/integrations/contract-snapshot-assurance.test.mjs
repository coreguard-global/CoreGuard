import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  CODE,
  EVIDENCE_KIND,
  ROLE,
  STATUS,
  STORE_VERSION,
  assessEvidence,
  createRegistry,
  digestObject,
  generateKeypair,
  reconcileCase,
  runCase,
  signEnvelope,
  verifyReceipt,
} from "../../examples/contract-snapshot-assurance/assurance.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const EXAMPLE = path.join(ROOT, "examples", "contract-snapshot-assurance");
const NOW = 1798704000;
const CONTRACT = Object.freeze({
  contractId: "cs_test_001",
  reportId: "report_test_001",
  amountMinor: 9900,
  currency: "USD",
  payee: "0xcon_contract_snapshot",
});
const POLICY = Object.freeze({ requiredSettlement: true, maxEvidenceAgeSeconds: 300, maxClockSkewSeconds: 60 });

// Change the signature bytes so a tamper probe is never a no-op, no matter
// which random Ed25519 signature the generated key produces.
function tamperSignature(signature) {
  const bytes = Buffer.from(signature, "base64");
  bytes[0] ^= 0x01;
  return bytes.toString("base64");
}

function setup() {
  const keys = {
    payment: { keyId: "test-payment", role: ROLE.PAYMENT_PROVIDER, ...generateKeypair() },
    settlement: { keyId: "test-settlement", role: ROLE.SETTLEMENT_SOURCE, ...generateKeypair() },
    authority: { keyId: "test-authority", role: ROLE.FULFILLMENT_AUTHORITY, ...generateKeypair() },
    executor: { keyId: "test-executor", role: ROLE.EXECUTOR, ...generateKeypair() },
    reconciliation: { keyId: "test-reconciliation", role: ROLE.RECONCILIATION_SOURCE, ...generateKeypair() },
    receipt: { keyId: "test-receipt", role: ROLE.RECEIPT_SIGNER, ...generateKeypair() },
  };
  const registry = createRegistry(Object.values(keys).map((k) => ({
    keyId: k.keyId,
    role: k.role,
    publicKeyPem: k.publicKeyPem,
    status: "ACTIVE",
    validFrom: NOW - 1000,
    validUntil: NOW + 100000,
  })));
  const receiptSigner = { keyId: keys.receipt.keyId, privateKeyPem: keys.receipt.privateKeyPem };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cg-cs-test-"));
  return { keys, registry, receiptSigner, tmp, storePath: path.join(tmp, "store.json") };
}

function paymentEnvelope(keys, overrides = {}, observedAt = NOW - 30) {
  return signEnvelope(EVIDENCE_KIND.PAYMENT_CONFIRMATION, {
    ...CONTRACT, paymentId: "pay_test", sourceId: "stripe-synthetic", status: "CONFIRMED", ...overrides,
  }, { keyId: keys.payment.keyId, privateKeyPem: keys.payment.privateKeyPem, observedAt });
}

function settlementEnvelope(keys, overrides = {}, observedAt = NOW - 20, usePaymentKey = false) {
  const signer = usePaymentKey ? keys.payment : keys.settlement;
  return signEnvelope(EVIDENCE_KIND.SETTLEMENT_CONFIRMATION, {
    ...CONTRACT, paymentId: "pay_test", sourceId: "ledger-synthetic", settlementRef: "set_test", status: "SETTLED", ...overrides,
  }, { keyId: signer.keyId, privateKeyPem: signer.privateKeyPem, observedAt });
}

function authorizationEnvelope(keys, overrides = {}, observedAt = NOW - 5) {
  return signEnvelope(EVIDENCE_KIND.FULFILLMENT_AUTHORIZATION, {
    ...CONTRACT, authorizationId: "auth_test", issuedAt: NOW - 5, expiresAt: NOW + 300, ...overrides,
  }, { keyId: keys.authority.keyId, privateKeyPem: keys.authority.privateKeyPem, observedAt });
}

function executionReceipt(keys, contract, operationDigest, overrides = {}) {
  return signEnvelope(EVIDENCE_KIND.EXECUTION_RECEIPT, {
    ...contract, operationDigest, executionId: "exec_test", status: "COMPLETED", completedAt: NOW, ...overrides,
  }, { keyId: keys.executor.keyId, privateKeyPem: keys.executor.privateKeyPem, observedAt: NOW });
}

function makeInput(ctx, overrides = {}) {
  return {
    contract: { ...CONTRACT },
    policy: { ...POLICY },
    evidence: [paymentEnvelope(ctx.keys), settlementEnvelope(ctx.keys)],
    authorization: authorizationEnvelope(ctx.keys),
    idempotencyKey: "idem_test_1",
    ...overrides,
  };
}

async function run(ctx, overrides = {}, options = {}) {
  const input = makeInput(ctx, overrides);
  const calls = [];
  const executor = options.executor || (async (callCtx) => {
    calls.push(callCtx);
    return { executionReceipt: executionReceipt(ctx.keys, callCtx.contract, callCtx.operationDigest) };
  });
  const result = await runCase({
    input,
    registry: ctx.registry,
    storePath: options.storePath || ctx.storePath,
    executor,
    now: NOW,
    receiptSigner: ctx.receiptSigner,
    revocations: options.revocations || [],
    timeoutMs: options.timeoutMs || 5000,
    liveContextProvider: options.liveContextProvider || null,
    lockWaitMs: options.lockWaitMs || 100,
  });
  return { result, calls, input };
}

test("CG-CS/1 separates payment confirmation from settlement evidence", () => {
  const ctx = setup();
  const payment = paymentEnvelope(ctx.keys);
  const onlyPayment = assessEvidence([payment], { contract: { ...CONTRACT }, registry: ctx.registry, now: NOW });
  assert.equal(onlyPayment.ok, false);
  assert.equal(onlyPayment.code, CODE.HOLD_SETTLEMENT_EVIDENCE_MISSING);
  assert.equal(onlyPayment.classes.paymentConfirmation, "COMPLETE");
  assert.equal(onlyPayment.classes.settlementConfirmation, "MISSING");

  const complete = assessEvidence([payment, settlementEnvelope(ctx.keys)], { contract: { ...CONTRACT }, registry: ctx.registry, now: NOW });
  assert.equal(complete.ok, true);
  assert.equal(complete.classes.settlementConfirmation, "COMPLETE");
  assert.equal(complete.classes.independence, "INDEPENDENT_SOURCE_VERIFIED");

  const malformed = assessEvidence([payment, settlementEnvelope(ctx.keys, { settlementRef: 7 })], { contract: { ...CONTRACT }, registry: ctx.registry, now: NOW });
  assert.equal(malformed.ok, false);
  assert.equal(malformed.code, CODE.HOLD_EVIDENCE_MALFORMED);

  const conflict = assessEvidence([payment, paymentEnvelope(ctx.keys, { paymentId: "pay_other" }), settlementEnvelope(ctx.keys)], { contract: { ...CONTRACT }, registry: ctx.registry, now: NOW });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, CODE.HOLD_EVIDENCE_CONFLICT);
  assert.equal(conflict.classes.conflict, "CONFLICTING");
});

test("CG-CS/1 enforces authenticity, source authority, freshness, binding and independence", () => {
  const ctx = setup();
  const payment = paymentEnvelope(ctx.keys);
  const settlement = settlementEnvelope(ctx.keys);
  const check = (evidence) => assessEvidence(evidence, { contract: { ...CONTRACT }, registry: ctx.registry, now: NOW });

  assert.equal(check([{ ...payment, signature: tamperSignature(payment.signature) }, settlement]).code, CODE.HOLD_EVIDENCE_UNAUTHENTIC);
  assert.equal(check([payment, settlementEnvelope(ctx.keys, {}, NOW - 20, true)]).code, CODE.HOLD_EVIDENCE_AUTHORITY);
  assert.equal(check([paymentEnvelope(ctx.keys, {}, NOW - 900), settlement]).code, CODE.HOLD_EVIDENCE_STALE_OR_FUTURE);
  assert.equal(check([payment, settlementEnvelope(ctx.keys, { reportId: "other_report" })]).code, CODE.HOLD_EVIDENCE_BINDING_MISMATCH);
  assert.equal(check([payment, settlementEnvelope(ctx.keys, { sourceId: "stripe-synthetic" })]).code, CODE.HOLD_SETTLEMENT_NOT_INDEPENDENT);
  assert.equal(check([paymentEnvelope(ctx.keys, { status: "PENDING" }), settlement]).code, CODE.HOLD_PAYMENT_NOT_CONFIRMED);
});

test("CG-CS/1 authorization is bound to the contract and must be valid at decision and execution time", async () => {
  const ctx = setup();
  const expired = await run(ctx, { authorization: authorizationEnvelope(ctx.keys, { issuedAt: NOW - 600, expiresAt: NOW - 1 }) });
  assert.equal(expired.result.status, STATUS.DENY);
  assert.equal(expired.result.code, CODE.DENY_AUTHORIZATION_EXPIRED);
  assert.equal(expired.result.executorCalls, 0);
  assert.equal(expired.calls.length, 0);

  const wrongReport = await run(ctx, { authorization: authorizationEnvelope(ctx.keys, { reportId: "other_report" }) }, { storePath: path.join(ctx.tmp, "b.json") });
  assert.equal(wrongReport.result.status, STATUS.DENY);
  assert.equal(wrongReport.result.code, CODE.DENY_AUTHORIZATION_MISMATCH);
  assert.equal(wrongReport.calls.length, 0);

  const revoked = await run(ctx, {}, { revocations: ["auth_test"], storePath: path.join(ctx.tmp, "c.json") });
  assert.equal(revoked.result.code, CODE.DENY_AUTHORIZATION_REVOKED);
  assert.equal(revoked.calls.length, 0);

  const boundaryExpired = await run(ctx, {
    authorization: authorizationEnvelope(ctx.keys, { issuedAt: NOW - 100, expiresAt: NOW + 100 }),
  }, { storePath: path.join(ctx.tmp, "d.json"), liveContextProvider: async () => ({ now: NOW + 100 }) });
  assert.equal(boundaryExpired.result.status, STATUS.DENY);
  assert.equal(boundaryExpired.result.code, CODE.DENY_AUTHORIZATION_EXPIRED_AT_BOUNDARY);
  assert.equal(boundaryExpired.result.executorCalls, 0);
  assert.equal(boundaryExpired.calls.length, 0);
});

test("CG-CS/1 executes once, rejects same-key and different-key replay, and holds idempotency conflicts", async () => {
  const ctx = setup();
  const first = await run(ctx, { idempotencyKey: "idem_once" });
  assert.equal(first.result.status, STATUS.ALLOW);
  assert.equal(first.result.code, CODE.EXECUTED_RECEIPT_VERIFIED);
  assert.equal(first.result.executed, true);
  assert.equal(first.result.executorCalls, 1);
  assert.equal(first.calls.length, 1);
  assert.equal(verifyReceipt(first.result.receipt, { registry: ctx.registry, now: NOW }).ok, true);

  const sameKey = await run(ctx, { idempotencyKey: "idem_once" });
  assert.equal(sameKey.result.status, STATUS.DENY);
  assert.equal(sameKey.result.code, CODE.DENY_DUPLICATE_FULFILLMENT);
  assert.equal(sameKey.calls.length, 0);

  const otherKey = await run(ctx, { idempotencyKey: "idem_new_key" });
  assert.equal(otherKey.result.code, CODE.DENY_DUPLICATE_FULFILLMENT);
  assert.equal(otherKey.calls.length, 0);

  const otherContract = { contractId: "cs_test_002", reportId: "report_test_002" };
  const conflict = await run(ctx, {
    contract: { ...CONTRACT, ...otherContract },
    evidence: [paymentEnvelope(ctx.keys, otherContract), settlementEnvelope(ctx.keys, otherContract)],
    authorization: authorizationEnvelope(ctx.keys, { ...otherContract, authorizationId: "auth_other" }),
    idempotencyKey: "idem_once",
  });
  assert.equal(conflict.result.status, STATUS.HOLD);
  assert.equal(conflict.result.code, CODE.HOLD_IDEMPOTENCY_CONFLICT);
  assert.equal(conflict.calls.length, 0);
});

test("CG-CS/1 concurrent claimers produce exactly one execution and one side effect", async () => {
  const ctx = setup();
  let sideEffects = 0;
  const executor = async (callCtx) => {
    sideEffects += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
    return { executionReceipt: executionReceipt(ctx.keys, callCtx.contract, callCtx.operationDigest) };
  };
  const attempts = Array.from({ length: 8 }, (_, i) =>
    run(ctx, { idempotencyKey: `idem_concurrent_${i}` }, { executor, lockWaitMs: 2, timeoutMs: 5000, storePath: path.join(ctx.tmp, "concurrent.json") })
  );
  const settled = await Promise.all(attempts);
  const executed = settled.filter((s) => s.result.executed === true);
  assert.equal(executed.length, 1);
  assert.equal(sideEffects, 1);
  assert.ok(settled.every((s) => s.result.status !== STATUS.UNKNOWN));
  assert.ok(settled.filter((s) => s.result.executed !== true).every((s) => [STATUS.DENY, STATUS.HOLD].includes(s.result.status) && s.result.executorCalls === 0));
});

test("CG-CS/1 timeout, missing/tampered execution receipt, and exceptions stay UNKNOWN and never re-execute", async () => {
  const ctx = setup();
  const storeTimeout = path.join(ctx.tmp, "timeout.json");
  const timed = await run(ctx, { idempotencyKey: "idem_timeout" }, {
    storePath: storeTimeout,
    timeoutMs: 25,
    executor: () => new Promise(() => {}),
  });
  assert.equal(timed.result.status, STATUS.UNKNOWN);
  assert.equal(timed.result.code, CODE.UNKNOWN_EXECUTOR_TIMEOUT);
  assert.equal(timed.result.executed, false);
  assert.equal(timed.result.reconciliationRequired, true);

  // Recovery on the same durable store: no second executor call.
  let retryCalls = 0;
  const recovered = await run(ctx, { idempotencyKey: "idem_timeout" }, {
    storePath: storeTimeout,
    executor: async () => { retryCalls += 1; return {}; },
  });
  assert.equal(recovered.result.status, STATUS.UNKNOWN);
  assert.equal(recovered.result.code, CODE.UNKNOWN_RECONCILIATION_REQUIRED);
  assert.equal(recovered.result.executorCalls, 0);
  assert.equal(retryCalls, 0);

  const noReceipt = await run(ctx, { idempotencyKey: "idem_no_receipt" }, {
    storePath: path.join(ctx.tmp, "noreceipt.json"),
    executor: async () => ({ ok: true, status: "COMPLETED" }),
  });
  assert.equal(noReceipt.result.status, STATUS.UNKNOWN);
  assert.equal(noReceipt.result.code, CODE.UNKNOWN_EXECUTION_RECEIPT_MISSING);
  assert.equal(noReceipt.result.executed, false);

  const tampered = await run(ctx, { idempotencyKey: "idem_tampered" }, {
    storePath: path.join(ctx.tmp, "tampered.json"),
    executor: async (callCtx) => {
      const receipt = executionReceipt(ctx.keys, callCtx.contract, callCtx.operationDigest);
      return { executionReceipt: { ...receipt, signature: tamperSignature(receipt.signature) } };
    },
  });
  assert.equal(tampered.result.status, STATUS.UNKNOWN);
  assert.equal(tampered.result.code, CODE.UNKNOWN_EXECUTION_RECEIPT_INVALID);
  assert.equal(tampered.result.executed, false);

  const thrown = await run(ctx, { idempotencyKey: "idem_throw" }, {
    storePath: path.join(ctx.tmp, "throw.json"),
    executor: async () => { throw new Error("boom"); },
  });
  assert.equal(thrown.result.status, STATUS.UNKNOWN);
  assert.equal(thrown.result.code, CODE.UNKNOWN_EXECUTOR_ERROR);
  assert.equal(thrown.result.executed, false);
  assert.equal(thrown.result.reconciliationRequired, true);
});

test("CG-CS/1 boundary re-check stops authorization revocation and context swap before the executor", async () => {
  const ctx = setup();
  const revoked = await run(ctx, { idempotencyKey: "idem_race_revoke" }, {
    storePath: path.join(ctx.tmp, "race-revoke.json"),
    liveContextProvider: async () => ({ now: NOW, revocations: ["auth_test"] }),
  });
  assert.equal(revoked.result.status, STATUS.DENY);
  assert.equal(revoked.result.code, CODE.DENY_AUTHORIZATION_REVOKED_AT_BOUNDARY);
  assert.equal(revoked.calls.length, 0);

  const swapped = await run(ctx, { idempotencyKey: "idem_race_swap" }, {
    storePath: path.join(ctx.tmp, "race-swap.json"),
    liveContextProvider: async () => ({ now: NOW, contract: { ...CONTRACT, amountMinor: 19900 } }),
  });
  assert.equal(swapped.result.status, STATUS.HOLD);
  assert.equal(swapped.result.code, CODE.HOLD_CONTEXT_CHANGED_BEFORE_EXECUTION);
  assert.equal(swapped.calls.length, 0);
});

test("CG-CS/1 reconciliation requires an authorized source and keeps UNKNOWN when inconclusive", async () => {
  const ctx = setup();
  const reconciliation = (outcome, signer = ctx.keys.reconciliation) =>
    signEnvelope(EVIDENCE_KIND.RECONCILIATION_EVIDENCE, {
      ...CONTRACT, outcome, evidenceRef: `recon_${outcome}`,
    }, { keyId: signer.keyId, privateKeyPem: signer.privateKeyPem, observedAt: NOW });

  const storeA = path.join(ctx.tmp, "recon-a.json");
  const input = makeInput(ctx, { idempotencyKey: "idem_recon_a" });
  await runCase({
    input, registry: ctx.registry, storePath: storeA, executor: () => new Promise(() => {}),
    now: NOW, receiptSigner: ctx.receiptSigner, timeoutMs: 20,
  });
  const unauthorized = reconcileCase({
    storePath: storeA, contract: { ...CONTRACT }, envelope: reconciliation("FULFILLED", ctx.keys.payment),
    registry: ctx.registry, now: NOW, receiptSigner: ctx.receiptSigner,
  });
  assert.equal(unauthorized.status, STATUS.HOLD);
  assert.equal(unauthorized.code, CODE.HOLD_RECONCILIATION_EVIDENCE_INVALID);
  assert.equal(unauthorized.executorCalls, 0);

  const inconclusive = reconcileCase({
    storePath: storeA, contract: { ...CONTRACT }, envelope: reconciliation("INCONCLUSIVE"),
    registry: ctx.registry, now: NOW, receiptSigner: ctx.receiptSigner,
  });
  assert.equal(inconclusive.status, STATUS.UNKNOWN);
  assert.equal(inconclusive.code, CODE.UNKNOWN_RECONCILIATION_INCONCLUSIVE);
  assert.equal(inconclusive.reconciliationRequired, true);

  const confirmed = reconcileCase({
    storePath: storeA, contract: { ...CONTRACT }, envelope: reconciliation("FULFILLED"),
    registry: ctx.registry, now: NOW, receiptSigner: ctx.receiptSigner,
  });
  assert.equal(confirmed.status, STATUS.RECONCILED_FULFILLED);
  assert.equal(confirmed.executed, true);
  assert.equal(confirmed.reconciliationRequired, false);

  // Once reconciled as fulfilled, a retry is a duplicate.
  const afterConfirm = await run(ctx, { idempotencyKey: "idem_recon_a_again" }, { storePath: storeA });
  assert.equal(afterConfirm.result.status, STATUS.DENY);
  assert.equal(afterConfirm.result.code, CODE.DENY_DUPLICATE_FULFILLMENT);
  assert.equal(afterConfirm.calls.length, 0);

  const storeB = path.join(ctx.tmp, "recon-b.json");
  const inputB = makeInput(ctx, { idempotencyKey: "idem_recon_b" });
  await runCase({
    input: inputB, registry: ctx.registry, storePath: storeB, executor: () => new Promise(() => {}),
    now: NOW, receiptSigner: ctx.receiptSigner, timeoutMs: 20,
  });
  const notFulfilled = reconcileCase({
    storePath: storeB, contract: { ...CONTRACT }, envelope: reconciliation("NOT_FULFILLED"),
    registry: ctx.registry, now: NOW, receiptSigner: ctx.receiptSigner,
  });
  assert.equal(notFulfilled.status, STATUS.RECONCILED_NOT_FULFILLED);
  assert.equal(notFulfilled.executed, false);

  // Same idempotency key is closed; fresh key + fresh authorization may execute once.
  const sameKeyRetry = await run(ctx, { idempotencyKey: "idem_recon_b" }, { storePath: storeB });
  assert.equal(sameKeyRetry.result.status, STATUS.HOLD);
  assert.equal(sameKeyRetry.result.code, CODE.HOLD_IDEMPOTENCY_CONFLICT);
  assert.equal(sameKeyRetry.calls.length, 0);

  const freshRetry = await run(ctx, {
    idempotencyKey: "idem_recon_b_retry",
    authorization: authorizationEnvelope(ctx.keys, { authorizationId: "auth_retry", issuedAt: NOW, expiresAt: NOW + 300 }),
  }, { storePath: storeB });
  assert.equal(freshRetry.result.status, STATUS.ALLOW);
  assert.equal(freshRetry.result.executed, true);
  assert.equal(freshRetry.result.executorCalls, 1);
  assert.equal(freshRetry.calls.length, 1);
});

test("CG-CS/1 harness and independent verifier pass, and the verifier rejects tampering", () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cg-cs-run-")), "result.json");
  const baseline = path.join(EXAMPLE, "fixtures", "independent-baseline.sample.json");
  const runProc = spawnSync(process.execPath, [path.join(EXAMPLE, "run.mjs"), "--out", out, "--baseline", baseline], { encoding: "utf8", timeout: 120000 });
  assert.equal(runProc.status, 0, runProc.stderr || runProc.stdout);
  const result = JSON.parse(fs.readFileSync(out, "utf8"));
  assert.equal(result.synthetic, true);
  assert.equal(result.boundaryDeclaration.notBeyondGlobalActualControls, true);
  assert.ok(result.results.length >= 30);
  assert.equal(result.summary.mismatched, 0, JSON.stringify(result.results.filter((r) => !r.match).map((r) => ({ id: r.id, expected: r.expected, observed: r.observed }))));
  assert.deepEqual(result.summary.invariantViolations, []);
  assert.equal(result.baseline.external.authorship, "EXTERNAL_OPERATOR_SUPPLIED_SAMPLE_PLACEHOLDER");
  assert.equal(result.baseline.external.matched, result.baseline.external.cases);

  const verifyProc = spawnSync(process.execPath, [path.join(EXAMPLE, "verify.mjs"), out], { encoding: "utf8", timeout: 60000 });
  assert.equal(verifyProc.status, 0, verifyProc.stderr || verifyProc.stdout);
  assert.match(verifyProc.stdout, /INDEPENDENT VERIFICATION: PASS/);

  const tamperedPath = out.replace(/result\.json$/, "result-tampered.json");
  const tampered = JSON.parse(fs.readFileSync(out, "utf8"));
  tampered.results[0].observed.status = STATUS.UNKNOWN;
  fs.writeFileSync(tamperedPath, JSON.stringify(tampered, null, 2));
  const badVerify = spawnSync(process.execPath, [path.join(EXAMPLE, "verify.mjs"), tamperedPath], { encoding: "utf8", timeout: 60000 });
  assert.notEqual(badVerify.status, 0);
  assert.match(badVerify.stdout, /INDEPENDENT VERIFICATION: FAIL/);
});

test("CG-CS/1 BeyondGlobal baseline template is clearly marked and rejected until externally authored", () => {
  const templatePath = path.join(EXAMPLE, "fixtures", "beyondglobal-baseline.template.json");
  const template = JSON.parse(fs.readFileSync(templatePath, "utf8"));
  assert.equal(template.template, true);
  assert.equal(template.authorship, "PENDING_BEYONDGLOBAL_AUTHORSHIP");
  assert.deepEqual(template.cases, []);
  assert.match(template.ownershipNotice, /TEMPLATE ONLY/);
  assert.match(template.ownershipNotice, /not written any case/);

  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cg-cs-template-")), "result.json");
  const proc = spawnSync(process.execPath, [path.join(EXAMPLE, "run.mjs"), "--out", out, "--baseline", templatePath], { encoding: "utf8", timeout: 60000 });
  assert.notEqual(proc.status, 0);
  assert.match(proc.stderr, /baseline template is not a frozen external baseline/);
  assert.equal(fs.existsSync(out), false);
});

test("CG-CS/1 crash recovery: IN_PROGRESS claim stays UNKNOWN and needs reconciliation before any retry executes", async () => {
  const ctx = setup();
  const operationDigest = digestObject({ ...CONTRACT });
  const idempotencyKey = "idem_crash_in_progress";
  const storePath = path.join(ctx.tmp, "crash-in-progress.json");
  fs.writeFileSync(storePath, JSON.stringify({
    version: STORE_VERSION,
    records: {
      [operationDigest]: {
        status: "IN_PROGRESS",
        operationDigest,
        idempotencyKeyHash: digestObject({ idempotencyKey }),
        authorizationId: "auth_test",
        contract: { ...CONTRACT },
        claimedAt: NOW - 10,
        attempts: 1,
      },
    },
    idempotency: { [digestObject({ idempotencyKey })]: operationDigest },
  }, null, 2));

  const retry = await run(ctx, { idempotencyKey }, { storePath });
  assert.equal(retry.result.status, STATUS.UNKNOWN);
  assert.equal(retry.result.code, CODE.UNKNOWN_RECONCILIATION_REQUIRED);
  assert.equal(retry.result.reconciliationRequired, true);
  assert.equal(retry.result.executorCalls, 0);
  assert.equal(retry.calls.length, 0);

  const envelope = signEnvelope(EVIDENCE_KIND.RECONCILIATION_EVIDENCE, {
    ...CONTRACT, outcome: "FULFILLED", evidenceRef: "recon_crash_fulfilled",
  }, { keyId: ctx.keys.reconciliation.keyId, privateKeyPem: ctx.keys.reconciliation.privateKeyPem, observedAt: NOW });
  const reconciled = reconcileCase({
    storePath, contract: { ...CONTRACT }, envelope, registry: ctx.registry, now: NOW, receiptSigner: ctx.receiptSigner,
  });
  assert.equal(reconciled.status, STATUS.RECONCILED_FULFILLED);
  assert.equal(reconciled.executed, true);
  assert.equal(reconciled.executorCalls, 0);
  assert.equal(reconciled.reconciliationRequired, false);

  const afterReconcile = await run(ctx, { idempotencyKey: "idem_crash_after_fulfilled" }, { storePath });
  assert.equal(afterReconcile.result.status, STATUS.DENY);
  assert.equal(afterReconcile.result.code, CODE.DENY_DUPLICATE_FULFILLMENT);
  assert.equal(afterReconcile.calls.length, 0);
});

test("CG-CS/1 crash recovery: a NOT_FULFILLED reconciliation closes the key and allows only a fresh key to execute once", async () => {
  const ctx = setup();
  const operationDigest = digestObject({ ...CONTRACT });
  const idempotencyKey = "idem_crash_not_fulfilled";
  const storePath = path.join(ctx.tmp, "crash-not-fulfilled.json");
  fs.writeFileSync(storePath, JSON.stringify({
    version: STORE_VERSION,
    records: {
      [operationDigest]: {
        status: "IN_PROGRESS",
        operationDigest,
        idempotencyKeyHash: digestObject({ idempotencyKey }),
        authorizationId: "auth_test",
        contract: { ...CONTRACT },
        claimedAt: NOW - 10,
        attempts: 1,
      },
    },
    idempotency: { [digestObject({ idempotencyKey })]: operationDigest },
  }, null, 2));

  const envelope = signEnvelope(EVIDENCE_KIND.RECONCILIATION_EVIDENCE, {
    ...CONTRACT, outcome: "NOT_FULFILLED", evidenceRef: "recon_crash_not_fulfilled",
  }, { keyId: ctx.keys.reconciliation.keyId, privateKeyPem: ctx.keys.reconciliation.privateKeyPem, observedAt: NOW });
  const reconciled = reconcileCase({
    storePath, contract: { ...CONTRACT }, envelope, registry: ctx.registry, now: NOW, receiptSigner: ctx.receiptSigner,
  });
  assert.equal(reconciled.status, STATUS.RECONCILED_NOT_FULFILLED);
  assert.equal(reconciled.executed, false);
  assert.equal(reconciled.executorCalls, 0);

  const sameKey = await run(ctx, { idempotencyKey }, { storePath });
  assert.equal(sameKey.result.status, STATUS.HOLD);
  assert.equal(sameKey.result.code, CODE.HOLD_IDEMPOTENCY_CONFLICT);
  assert.equal(sameKey.calls.length, 0);

  const fresh = await run(ctx, {
    idempotencyKey: "idem_crash_fresh_retry",
    authorization: authorizationEnvelope(ctx.keys, { authorizationId: "auth_fresh_after_crash", issuedAt: NOW, expiresAt: NOW + 300 }),
  }, { storePath });
  assert.equal(fresh.result.status, STATUS.ALLOW);
  assert.equal(fresh.result.executed, true);
  assert.equal(fresh.result.executorCalls, 1);
  assert.equal(fresh.calls.length, 1);
});

test("CG-CS/1 crash recovery: corrupt store fails closed and a stale crash lock is reclaimed safely", async () => {
  const ctx = setup();
  const corruptPath = path.join(ctx.tmp, "corrupt-store.json");
  fs.writeFileSync(corruptPath, "{not-valid-json");
  const corrupt = await run(ctx, { idempotencyKey: "idem_corrupt_store" }, { storePath: corruptPath });
  assert.equal(corrupt.result.status, STATUS.HOLD);
  assert.equal(corrupt.result.code, CODE.HOLD_STORE_UNREADABLE);
  assert.equal(corrupt.result.executorCalls, 0);
  assert.equal(corrupt.calls.length, 0);

  const lockStore = path.join(ctx.tmp, "stale-lock-store.json");
  const operationDigest = digestObject({ ...CONTRACT });
  const lockDir = `${lockStore}.lock.${operationDigest.slice(7, 27)}`;
  fs.mkdirSync(lockDir, { recursive: true });
  fs.writeFileSync(path.join(lockDir, "owner"), `${process.pid}:${Date.now() - 120000}\n`);
  const stale = new Date(Date.now() - 120000);
  fs.utimesSync(lockDir, stale, stale);
  const recovered = await run(ctx, { idempotencyKey: "idem_stale_lock" }, { storePath: lockStore });
  assert.equal(recovered.result.status, STATUS.ALLOW);
  assert.equal(recovered.result.executed, true);
  assert.equal(recovered.result.executorCalls, 1);
  assert.equal(recovered.calls.length, 1);
  assert.equal(fs.existsSync(lockDir), false);
});

test("CG-CS/1 result is deterministic in decisions but receipts are signed and verifiable", async () => {
  const ctx = setup();
  const a = await run(ctx, { idempotencyKey: "idem_det_a" }, { storePath: path.join(ctx.tmp, "det-a.json") });
  const b = await run(ctx, { idempotencyKey: "idem_det_b" }, { storePath: path.join(ctx.tmp, "det-b.json") });
  assert.equal(a.result.status, b.result.status);
  assert.equal(a.result.code, b.result.code);
  assert.equal(a.result.operationDigest, b.result.operationDigest);
  assert.equal(a.result.operationDigest, digestObject({ ...CONTRACT }));
  assert.equal(verifyReceipt(a.result.receipt, { registry: ctx.registry, now: NOW }).ok, true);
  assert.equal(verifyReceipt({ ...a.result.receipt, code: "TAMPERED" }, { registry: ctx.registry, now: NOW }).ok, false);
});
