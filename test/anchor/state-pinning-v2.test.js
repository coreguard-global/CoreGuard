/**
 * State-pinning v2 (CGEP/1:STATEPIN2) tests.
 *
 * Opt-in rule on top of the legacy v1 presence check:
 *   R1 wells-formed pins  R2 execution ↔ receipt block  R3 execution ↔ trace
 *   R4 simulation pin distinct from execution  R5 evidence bundle pins match.
 * Legacy receipts (no statePinningScheme) are unchanged and still VERIFIED.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  hashIntent,
  hashPolicy,
  hashTrace,
  hashStateDelta,
  computeReceiptId,
} from "../../packages/canonical/index.js";
import { computeCanonicalStateDelta } from "../../packages/trace/index.js";
import {
  createEvidenceBundle,
  createReceipt,
  STATE_PINNING_SCHEME_V2,
} from "../../packages/evidence/index.js";
import {
  verifyReceipt,
  STATE_PINNING_SCHEME_V2 as VERIFIER_STATE_PINNING_SCHEME_V2,
} from "../../packages/verifier/index.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const read = (rel) => JSON.parse(readFileSync(join(REPO, rel), "utf8"));

const intent = read("examples/transfer/intent.json");
const policy = read("examples/transfer/policy.json");
const trace = read("examples/transfer/trace.json");

const EXEC_PIN = {
  blockNumber: String(trace.blockNumber),
  blockHash: String(trace.blockHash).toLowerCase(),
};
const SIM_PIN = { blockNumber: "123450", blockHash: "0x" + "cc".repeat(32) };

function statePinning(result) {
  const c = result.checks.find((x) => x.check === "STATE_PINNING");
  assert.ok(c, "STATE_PINNING check must be present");
  return c;
}

async function makeV2({ simulationPin = SIM_PIN, executionPin = EXEC_PIN } = {}) {
  const intentHash = await hashIntent(intent);
  const policyHash = await hashPolicy(policy);
  const traceHash = await hashTrace(trace);
  const stateDeltaHash = await hashStateDelta(computeCanonicalStateDelta(trace));

  const evidence = await createEvidenceBundle({
    intentHash,
    policyHash,
    traceHash,
    stateDeltaHash,
    stateDeltaScheme: "CGEP/1:STATEDELTA",
    result: "VALID",
    verifications: [{ level: "L1", engine: "coreguard-v0.1.0" }],
    simulation: simulationPin,
    execution: executionPin,
  });

  const created = await createReceipt({
    chainId: String(intent.chainId),
    txHash: trace.txHash,
    blockHash: trace.blockHash,
    blockNumber: trace.blockNumber,
    intentHash,
    policyHash,
    executionTraceHash: traceHash,
    stateDeltaHash,
    evidenceRoot: evidence.hash,
    simulation: simulationPin,
    execution: executionPin,
    verifierVersion: "0.1.0",
    verificationLevel: "L2",
    result: "VALID",
    checks: [],
    statePinningScheme: STATE_PINNING_SCHEME_V2,
    now: () => 1789017669 * 1000,
  });

  return {
    receipt: created.receipt,
    receiptId: created.receiptId,
    fullReceipt: { ...created.receipt, receiptId: created.receiptId },
    evidence: evidence.evidence,
  };
}

async function resign(fullReceipt, mutate) {
  const { receiptId: _old, ...payload } = fullReceipt;
  mutate(payload);
  const receiptId = await computeReceiptId(payload);
  return { ...payload, receiptId };
}

async function verifyV2(fullReceipt, evidence = null, verifyTrace = trace) {
  return verifyReceipt(fullReceipt, evidence, intent, policy, verifyTrace);
}

test("state-pinning v2: a consistent receipt + evidence + trace is VERIFIED", async () => {
  assert.equal(STATE_PINNING_SCHEME_V2, VERIFIER_STATE_PINNING_SCHEME_V2);
  const built = await makeV2();
  const result = await verifyV2(built.fullReceipt, built.evidence);
  assert.equal(result.result, "VERIFIED");
  const c = statePinning(result);
  assert.equal(c.result, "PASS");
  assert.match(c.detail, /CGEP\/1:STATEPIN2/);
  const delta = result.checks.find((x) => x.check === "STATE_DELTA_CANONICAL");
  assert.equal(delta.result, "PASS");
});

test("state-pinning v2 R2: execution.blockHash must equal receipt.blockHash and blockNumber", async () => {
  const built = await makeV2();
  const hashBad = await resign(built.fullReceipt, (p) => {
    p.execution.blockHash = "0x" + "dd".repeat(32);
  });
  const r1 = await verifyV2(hashBad, built.evidence);
  assert.equal(r1.result, "INVALID");
  assert.equal(statePinning(r1).result, "FAIL");
  assert.match(statePinning(r1).detail, /STATE_PINNING_EXECUTION_BLOCK_MISMATCH/);

  const numBad = await resign(built.fullReceipt, (p) => {
    p.execution.blockNumber = "123457";
  });
  const r2 = await verifyV2(numBad, built.evidence);
  assert.equal(r2.result, "INVALID");
  assert.match(statePinning(r2).detail, /STATE_PINNING_EXECUTION_NUMBER_MISMATCH/);
});

test("state-pinning v2 R2: receipt top-level block fields must equal execution pins", async () => {
  const built = await makeV2();
  const bad = await resign(built.fullReceipt, (p) => {
    p.blockHash = "0x" + "ee".repeat(32);
    p.blockNumber = "999999";
  });
  const r = await verifyV2(bad, built.evidence);
  assert.equal(r.result, "INVALID");
  assert.match(statePinning(r).detail, /STATE_PINNING_EXECUTION_BLOCK_MISMATCH/);
  assert.match(statePinning(r).detail, /STATE_PINNING_EXECUTION_NUMBER_MISMATCH/);
});

test("state-pinning v2 R3: execution pin must match the trace block", async () => {
  const built = await makeV2();
  const badHashTrace = { ...trace, blockHash: "0x" + "ab".repeat(32) };
  const r1 = await verifyV2(built.fullReceipt, built.evidence, badHashTrace);
  assert.equal(statePinning(r1).result, "FAIL");
  assert.match(statePinning(r1).detail, /STATE_PINNING_TRACE_BLOCK_MISMATCH/);
  assert.equal(r1.result, "INVALID");

  const badNumTrace = { ...trace, blockNumber: "123457" };
  const r2 = await verifyV2(built.fullReceipt, built.evidence, badNumTrace);
  assert.equal(statePinning(r2).result, "FAIL");
  assert.match(statePinning(r2).detail, /STATE_PINNING_TRACE_NUMBER_MISMATCH/);
});

test("state-pinning v2 R3: no trace => STATE_PINNING NOT_RUN and never VERIFIED", async () => {
  const built = await makeV2();
  const r = await verifyV2(built.fullReceipt, built.evidence, null);
  const check = statePinning(r);
  assert.equal(check.result, "NOT_RUN");
  assert.equal(check.detail, "State pinning requires the trace (CGEP/1:STATEPIN2): trace block binding not checked");
  assert.equal(check.violations, undefined);
  assert.equal(r.result, "UNVERIFIED");
  assert.notEqual(r.result, "VERIFIED");
});

test("state-pinning v2 R4: simulation pin equal to execution pin is refused (hash, number, both)", async () => {
  const sameHash = await makeV2({ simulationPin: { blockNumber: "123450", blockHash: EXEC_PIN.blockHash } });
  const r1 = await verifyV2(sameHash.fullReceipt, sameHash.evidence);
  assert.equal(r1.result, "INVALID");
  assert.match(statePinning(r1).detail, /STATE_PINNING_SIMULATION_EQ_EXECUTION_HASH/);

  const sameNumber = await makeV2({ simulationPin: { blockNumber: EXEC_PIN.blockNumber, blockHash: "0x" + "cc".repeat(32) } });
  const r2 = await verifyV2(sameNumber.fullReceipt, sameNumber.evidence);
  assert.equal(r2.result, "INVALID");
  assert.match(statePinning(r2).detail, /STATE_PINNING_SIMULATION_EQ_EXECUTION_NUMBER/);

  const sameBoth = await makeV2({ simulationPin: { ...EXEC_PIN } });
  const r3 = await verifyV2(sameBoth.fullReceipt, sameBoth.evidence);
  assert.equal(r3.result, "INVALID");
  assert.match(statePinning(r3).detail, /STATE_PINNING_SIMULATION_EQ_EXECUTION_HASH/);
  assert.match(statePinning(r3).detail, /STATE_PINNING_SIMULATION_EQ_EXECUTION_NUMBER/);
});

test("state-pinning v2 R1: malformed pins fail closed", async () => {
  const built = await makeV2();
  const badHash = await resign(built.fullReceipt, (p) => {
    p.simulation.blockHash = "0x1234";
  });
  const r1 = await verifyV2(badHash, built.evidence);
  assert.equal(r1.result, "INVALID");
  assert.match(statePinning(r1).detail, /STATE_PINNING_MALFORMED/);

  const badNumber = await resign(built.fullReceipt, (p) => {
    p.execution.blockNumber = "0123";
  });
  const r2 = await verifyV2(badNumber, built.evidence);
  assert.equal(r2.result, "INVALID");
  assert.match(statePinning(r2).detail, /STATE_PINNING_MALFORMED/);
});

test("state-pinning v2 R5: evidence bundle pins must match the receipt pins", async () => {
  const built = await makeV2();
  const badBundle = structuredClone(built.evidence);
  badBundle.execution.blockHash = "0x" + "ef".repeat(32);
  badBundle.simulation.blockNumber = "123999";
  const r = await verifyV2(built.fullReceipt, badBundle);
  assert.equal(statePinning(r).result, "FAIL");
  assert.match(statePinning(r).detail, /STATE_PINNING_EVIDENCE_PIN_MISMATCH/);
  assert.equal(r.result, "INVALID");
});

test("state-pinning v2: createReceipt refuses unknown statePinningScheme values", async () => {
  const built = await makeV2();
  const { receiptId: _old, ...payload } = built.fullReceipt;
  await assert.rejects(
    () => createReceipt({
      chainId: payload.chainId,
      txHash: payload.txHash,
      blockHash: payload.blockHash,
      blockNumber: payload.blockNumber,
      intentHash: payload.intentHash,
      policyHash: payload.policyHash,
      executionTraceHash: payload.executionTraceHash,
      stateDeltaHash: payload.stateDeltaHash,
      evidenceRoot: payload.evidenceRoot,
      simulation: payload.simulation,
      execution: payload.execution,
      verifierVersion: payload.verifierVersion,
      verificationLevel: payload.verificationLevel,
      result: payload.result,
      checks: [],
      statePinningScheme: "CGEP/1:STATEPIN9",
      now: () => 1789017669 * 1000,
    }),
    /unknown statePinningScheme/
  );
});

test("state-pinning v2 golden fixture is consistent and VERIFIED; v1 golden stays VERIFIED", async () => {
  const v2bundle = read("examples/state-pinning-v2/verify-bundle.json");
  const v2receipt = { receiptId: v2bundle.receipt.receiptId, ...v2bundle.receipt.receipt };
  assert.equal(v2receipt.statePinningScheme, "CGEP/1:STATEPIN2");
  assert.equal(v2receipt.execution.blockHash, v2bundle.trace.blockHash.toLowerCase());
  assert.equal(v2receipt.blockHash, v2receipt.execution.blockHash);
  assert.equal(v2receipt.execution.blockNumber, String(v2bundle.trace.blockNumber));
  assert.equal(v2receipt.blockNumber, v2receipt.execution.blockNumber);
  assert.notEqual(v2receipt.simulation.blockHash, v2receipt.execution.blockHash);
  assert.notEqual(v2receipt.simulation.blockNumber, v2receipt.execution.blockNumber);

  const r2 = await verifyReceipt(v2receipt, v2bundle.evidence, v2bundle.intent, v2bundle.policy, v2bundle.trace);
  assert.equal(r2.result, "VERIFIED");
  assert.equal(statePinning(r2).result, "PASS");
  assert.match(statePinning(r2).detail, /CGEP\/1:STATEPIN2/);
  assert.equal(r2.checks.find((x) => x.check === "STATE_DELTA_CANONICAL").result, "PASS");

  const v1doc = read("examples/transfer/receipt-valid.json");
  const v1bundle = read("examples/transfer/verify-bundle.json");
  const v1receipt = { receiptId: v1doc.receiptId, ...v1doc.receipt };
  assert.equal(v1receipt.statePinningScheme, undefined);
  const r1 = await verifyReceipt(v1receipt, v1bundle.evidence, v1bundle.intent, v1bundle.policy, v1bundle.trace);
  assert.equal(r1.result, "VERIFIED");
  assert.equal(statePinning(r1).result, "PASS");
  assert.equal(statePinning(r1).detail, "State pinning is consistent");
});
