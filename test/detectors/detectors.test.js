import { test } from "node:test";
import assert from "node:assert/strict";
import { detectAgentPay } from "../../detectors/agent-pay/index.js";
import { scanPqcReadiness } from "../../detectors/pqc-readiness/index.js";
import { detectOracle } from "../../detectors/oracle/index.js";
import { detectCrossBorder } from "../../detectors/crossborder/index.js";
import { detectRwa } from "../../detectors/rwa/index.js";
import { detectLending } from "../../detectors/lending/index.js";
import { detectChain } from "../../detectors/chain/index.js";
import { detectIntelligence } from "../../detectors/intelligence/index.js";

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

const BASE_CROSSBORDER = {
  contextVerified: true,
  instruction: { endToEndId: "e2e-1", amount: 100, currency: "USD", creditor: "ACME", reference: "inv-1" },
  settlement: { endToEndId: "e2e-1", amount: 100, currency: "USD", creditor: "ACME", reference: "inv-1" },
  priorEndToEndIds: ["e2e-0"],
};

test("PROTOTYPE crossborder verifies matched instruction/settlement and rejects drift or replay", () => {
  assert.equal(detectCrossBorder(BASE_CROSSBORDER).verdict, "VERIFIED");
  assert.deepEqual(
    detectCrossBorder({ ...BASE_CROSSBORDER, settlement: { ...BASE_CROSSBORDER.settlement, amount: 99 } }).reasons,
    ["AMOUNT_MISMATCH"],
  );
  assert.deepEqual(
    detectCrossBorder({ ...BASE_CROSSBORDER, settlement: { ...BASE_CROSSBORDER.settlement, currency: "EUR" } }).reasons,
    ["CURRENCY_MISMATCH"],
  );
  assert.deepEqual(
    detectCrossBorder({ ...BASE_CROSSBORDER, settlement: { ...BASE_CROSSBORDER.settlement, creditor: "OTHER" } }).reasons,
    ["CREDITOR_MISMATCH"],
  );
  assert.deepEqual(
    detectCrossBorder({ ...BASE_CROSSBORDER, priorEndToEndIds: ["e2e-1"] }).reasons,
    ["DUPLICATE_END_TO_END_ID"],
  );
  assert.equal(detectCrossBorder({ ...BASE_CROSSBORDER, contextVerified: false }).verdict, "NOT_VERIFIED");
  assert.equal(detectCrossBorder(null).verdict, "NOT_VERIFIED");
});

const BASE_RWA = {
  contextVerified: true,
  totalSupply: 100,
  cap: 100,
  totalMinted: 150,
  totalBurned: 50,
  reserves: [{ reserveId: "r1", asset: "USD", amount: 100 }],
  chainSupplies: [{ chainId: "1", supply: 100 }],
};

test("PROTOTYPE rwa enforces supply cap, conservation, cross-chain sum and reserve sufficiency", () => {
  assert.equal(detectRwa(BASE_RWA).verdict, "VERIFIED");
  assert.deepEqual(detectRwa({ ...BASE_RWA, cap: 90 }).reasons, ["SUPPLY_CAP_EXCEEDED"]);
  assert.deepEqual(detectRwa({ ...BASE_RWA, totalMinted: 160 }).reasons, ["SUPPLY_CONSERVATION_VIOLATION"]);
  assert.deepEqual(
    detectRwa({ ...BASE_RWA, chainSupplies: [{ chainId: "1", supply: 99 }] }).reasons,
    ["CROSS_CHAIN_SUPPLY_MISMATCH"],
  );
  assert.deepEqual(
    detectRwa({ ...BASE_RWA, reserves: [{ reserveId: "r1", asset: "USD", amount: 99 }] }).reasons,
    ["RESERVE_SHORTFALL"],
  );
  assert.deepEqual(detectRwa({ ...BASE_RWA, reserves: [] }).reasons, ["RESERVE_NOT_REPORTED"]);
  assert.equal(
    detectRwa({ ...BASE_RWA, reserves: [BASE_RWA.reserves[0], BASE_RWA.reserves[0]] }).verdict,
    "NOT_VERIFIED",
  );
  assert.equal(detectRwa(null).verdict, "NOT_VERIFIED");
});

const BASE_LENDING = {
  contextVerified: true,
  decision: { loanId: "L1", principal: 100 },
  disbursement: { loanId: "L1", principal: 100 },
  repayments: [{ repaymentId: "p1", amount: 100 }],
  collateral: { value: 200, debt: 100, liquidationThresholdBps: 8000 },
};

test("PROTOTYPE lending verifies decision/disbursement/repaid/collateral consistency", () => {
  assert.equal(detectLending(BASE_LENDING).verdict, "VERIFIED");
  assert.deepEqual(detectLending({ ...BASE_LENDING, disbursement: { ...BASE_LENDING.disbursement, loanId: "L2" } }).reasons, ["LOAN_ID_MISMATCH"]);
  assert.deepEqual(detectLending({ ...BASE_LENDING, disbursement: { ...BASE_LENDING.disbursement, principal: 90 } }).reasons, ["PRINCIPAL_MISMATCH"]);
  assert.deepEqual(
    detectLending({ ...BASE_LENDING, repayments: [{ repaymentId: "p1", amount: 101 }] }).reasons,
    ["REPAYMENT_EXCEEDS_PRINCIPAL"],
  );
  assert.deepEqual(
    detectLending({ ...BASE_LENDING, collateral: { ...BASE_LENDING.collateral, value: 50 } }).reasons,
    ["COLLATERAL_BELOW_LIQUIDATION_THRESHOLD"],
  );
  assert.equal(
    detectLending({ ...BASE_LENDING, repayments: [BASE_LENDING.repayments[0], BASE_LENDING.repayments[0]] }).verdict,
    "NOT_VERIFIED",
  );
  assert.equal(detectLending(null).verdict, "NOT_VERIFIED");
});

const BASE_CHAIN = {
  contextVerified: true,
  adapter: { chainId: 1, expectedChainId: 1, verified: true },
  replay: { digest: "d1", chainId: 1, observations: [] },
  upgrade: { timelockDelaySec: 10, elapsedSec: 10, proposerAuthorized: true },
};

test("PROTOTYPE chain enforces adapter identity, replay and upgrade timelock guards", () => {
  assert.equal(detectChain(BASE_CHAIN).verdict, "VERIFIED");
  assert.deepEqual(detectChain({ ...BASE_CHAIN, adapter: { ...BASE_CHAIN.adapter, expectedChainId: 2 } }).reasons, ["CHAIN_ID_MISMATCH"]);
  assert.deepEqual(detectChain({ ...BASE_CHAIN, adapter: { ...BASE_CHAIN.adapter, verified: false } }).reasons, ["ADAPTER_UNVERIFIED"]);
  assert.deepEqual(
    detectChain({ ...BASE_CHAIN, replay: { ...BASE_CHAIN.replay, observations: [{ digest: "d1", chainId: 1 }] } }).reasons,
    ["REPLAY_DETECTED"],
  );
  assert.deepEqual(
    detectChain({ ...BASE_CHAIN, replay: { ...BASE_CHAIN.replay, observations: [{ digest: "d1", chainId: 2 }] } }).reasons,
    ["CROSS_CHAIN_REPLAY"],
  );
  assert.deepEqual(detectChain({ ...BASE_CHAIN, upgrade: { ...BASE_CHAIN.upgrade, proposerAuthorized: false } }).reasons, ["UPGRADE_NOT_AUTHORIZED"]);
  assert.deepEqual(detectChain({ ...BASE_CHAIN, upgrade: { ...BASE_CHAIN.upgrade, elapsedSec: 5 } }).reasons, ["TIMELOCK_NOT_ELAPSED"]);
  assert.equal(detectChain({ ...BASE_CHAIN, contextVerified: false }).verdict, "NOT_VERIFIED");
  assert.equal(detectChain(null).verdict, "NOT_VERIFIED");
});

const BASE_INTEL = {
  contextVerified: true,
  claim: { text: "a protocol upgrade landed", sources: [{ url: "https://docs.example.org/cap-1", tier: "PRIMARY" }] },
  allowedHosts: ["example.org"],
  minPrimarySources: 1,
};

test("PROTOTYPE intelligence requires https allowlisted primary sources and rejects lookalikes", () => {
  assert.equal(detectIntelligence(BASE_INTEL).verdict, "VERIFIED");
  assert.deepEqual(detectIntelligence({ ...BASE_INTEL, claim: { ...BASE_INTEL.claim, sources: [] } }).reasons, ["NO_SOURCES"]);
  assert.deepEqual(
    detectIntelligence({ ...BASE_INTEL, claim: { ...BASE_INTEL.claim, sources: [{ url: "https://x.example.org/a", tier: "SOCIAL" }] } }).reasons,
    ["INSUFFICIENT_PRIMARY_SOURCES"],
  );
  assert.deepEqual(
    detectIntelligence({ ...BASE_INTEL, claim: { ...BASE_INTEL.claim, sources: [{ url: "http://docs.example.org/a", tier: "PRIMARY" }] } }).reasons,
    ["NON_HTTPS_SOURCE"],
  );
  assert.deepEqual(
    detectIntelligence({ ...BASE_INTEL, claim: { ...BASE_INTEL.claim, sources: [{ url: "https://evil.test/a", tier: "PRIMARY" }] } }).reasons,
    ["SOURCE_HOST_NOT_ALLOWED"],
  );
  assert.deepEqual(
    detectIntelligence({ ...BASE_INTEL, allowedHosts: ["xn--exmple-cua.org"], claim: { ...BASE_INTEL.claim, sources: [{ url: "https://xn--exmple-cua.org/a", tier: "PRIMARY" }] } }).reasons,
    ["LOOKALIKE_HOST"],
  );
  assert.deepEqual(
    detectIntelligence({ ...BASE_INTEL, claim: { ...BASE_INTEL.claim, sources: [{ url: "https://user:pass@docs.example.org/a", tier: "PRIMARY" }] } }).reasons,
    ["URL_CREDENTIALS"],
  );
  assert.equal(detectIntelligence({ ...BASE_INTEL, contextVerified: false }).verdict, "NOT_VERIFIED");
  assert.equal(detectIntelligence(null).verdict, "NOT_VERIFIED");
});
