import { test } from "node:test";
import assert from "node:assert/strict";
import { detectAgentPay } from "../../detectors/agent-pay/index.js";
import { scanPqcReadiness } from "../../detectors/pqc-readiness/index.js";
import { detectOracle } from "../../detectors/oracle/index.js";

const BASE_PAY = {
  contextVerified: true,
  amount: 10,
  dailySpent: 20,
  sessionSpent: 30,
  perTransactionLimit: 10,
  dailyLimit: 30,
  sessionLimit: 40,
  recipient: "alice",
  recipientAllowlist: ["alice"],
};

test("PROTOTYPE agent-pay verifies at exact spending limits and allowlisted recipient", () => {
  const res = detectAgentPay(BASE_PAY);
  assert.equal(res.verdict, "VERIFIED");
  assert.deepEqual(res.reasons, []);
});

test("PROTOTYPE agent-pay rejects violated per-tx, daily, session limits or unlisted recipient", () => {
  assert.deepEqual(detectAgentPay({ ...BASE_PAY, perTransactionLimit: 9 }).reasons, ["PER_TRANSACTION_LIMIT"]);
  assert.deepEqual(detectAgentPay({ ...BASE_PAY, dailyLimit: 29 }).reasons, ["DAILY_LIMIT"]);
  assert.deepEqual(detectAgentPay({ ...BASE_PAY, sessionLimit: 39 }).reasons, ["SESSION_LIMIT"]);
  assert.deepEqual(detectAgentPay({ ...BASE_PAY, recipient: "bob" }).reasons, ["RECIPIENT"]);
});

test("PROTOTYPE agent-pay fails closed (NOT_VERIFIED) on missing, negative, or unverified context", () => {
  for (const key of Object.keys(BASE_PAY)) {
    const missing = { ...BASE_PAY };
    delete missing[key];
    assert.equal(detectAgentPay(missing).verdict, "NOT_VERIFIED");
  }
  assert.equal(detectAgentPay({ ...BASE_PAY, amount: -1 }).verdict, "NOT_VERIFIED");
  assert.equal(detectAgentPay({ ...BASE_PAY, contextVerified: false }).verdict, "NOT_VERIFIED");
  assert.equal(detectAgentPay(null).verdict, "NOT_VERIFIED");
});

test("PROTOTYPE pqc-readiness inventories algorithms and never claims readiness", () => {
  const res = scanPqcReadiness("Ed25519 ECDSA secp256k1 RSA RSA-2048 ML-DSA-65 Dilithium3");
  assert.equal(res.inventory.length, 5);
  assert.equal(res.inventory.find((x) => x.algorithm === "RSA").count, 2);
  assert.equal(res.verdict, "NOT_VERIFIED");
  assert.match(res.crypto_agility_note, /do not prove readiness/);
  assert.equal(scanPqcReadiness(null).verdict, "NOT_VERIFIED");
});

const BASE_ORACLE = {
  contextVerified: true,
  nowSec: 100,
  maxAgeSec: 10,
  maxDeviationBps: 100,
  minSources: 2,
  sources: [
    { id: "a", price: 10000, timestampSec: 90 },
    { id: "b", price: 10100, timestampSec: 100 },
  ],
};

test("PROTOTYPE oracle verifies fresh, quorum-met prices within deviation bps", () => {
  const res = detectOracle(BASE_ORACLE);
  assert.equal(res.verdict, "VERIFIED");
  assert.deepEqual(res.reasons, []);
});

test("PROTOTYPE oracle rejects stale price, excess deviation, or insufficient sources", () => {
  assert.deepEqual(detectOracle({ ...BASE_ORACLE, maxAgeSec: 9 }).reasons, ["STALE_PRICE"]);
  assert.deepEqual(detectOracle({ ...BASE_ORACLE, maxDeviationBps: 99 }).reasons, ["PRICE_DEVIATION"]);
  assert.deepEqual(detectOracle({ ...BASE_ORACLE, minSources: 3 }).reasons, ["INSUFFICIENT_SOURCES"]);
});

test("PROTOTYPE oracle fails closed on future timestamp, duplicate source id, or missing input", () => {
  assert.equal(
    detectOracle({ ...BASE_ORACLE, sources: [{ ...BASE_ORACLE.sources[0], timestampSec: 101 }, BASE_ORACLE.sources[1]] }).verdict,
    "NOT_VERIFIED",
  );
  assert.equal(
    detectOracle({ ...BASE_ORACLE, sources: [BASE_ORACLE.sources[0], { ...BASE_ORACLE.sources[1], id: "a" }] }).verdict,
    "NOT_VERIFIED",
  );
  assert.equal(detectOracle(null).verdict, "NOT_VERIFIED");
});
