import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(REPO, "packages", "cli", "src", "index.js");
const DETECTOR_ORDER = [
  "agent-pay",
  "crossborder",
  "rwa",
  "oracle",
  "lending",
  "pqc-readiness",
  "chain",
  "intelligence",
];

const VALID_INPUTS = {
  "agent-pay": {
    contextVerified: true,
    amount: 10,
    dailySpent: 20,
    sessionSpent: 30,
    perTransactionLimit: 10,
    dailyLimit: 30,
    sessionLimit: 40,
    recipient: "alice",
    recipientAllowlist: ["alice"],
  },
  crossborder: {
    contextVerified: true,
    instruction: { endToEndId: "e2e-1", amount: 100, currency: "USD", creditor: "ACME", reference: "inv-1" },
    settlement: { endToEndId: "e2e-1", amount: 100, currency: "USD", creditor: "ACME", reference: "inv-1" },
    priorEndToEndIds: ["e2e-0"],
  },
  rwa: {
    contextVerified: true,
    totalSupply: 100,
    cap: 100,
    totalMinted: 150,
    totalBurned: 50,
    reserves: [{ reserveId: "r1", asset: "USD", amount: 100 }],
    chainSupplies: [{ chainId: "1", supply: 100 }],
  },
  oracle: {
    contextVerified: true,
    nowSec: 100,
    maxAgeSec: 10,
    maxDeviationBps: 100,
    minSources: 2,
    sources: [
      { id: "a", price: 10000, timestampSec: 90 },
      { id: "b", price: 10100, timestampSec: 100 },
    ],
  },
  lending: {
    contextVerified: true,
    decision: { loanId: "L1", principal: 100 },
    disbursement: { loanId: "L1", principal: 100 },
    repayments: [{ repaymentId: "p1", amount: 100 }],
    collateral: { value: 200, debt: 100, liquidationThresholdBps: 8000 },
  },
  "pqc-readiness": { source: "Ed25519 ECDSA secp256k1 RSA-2048 ML-DSA-65" },
  chain: {
    contextVerified: true,
    adapter: { chainId: 1, expectedChainId: 1, verified: true },
    replay: { digest: "d1", chainId: 1, observations: [] },
    upgrade: { timelockDelaySec: 10, elapsedSec: 10, proposerAuthorized: true },
  },
  intelligence: {
    contextVerified: true,
    claim: { text: "a protocol upgrade landed", sources: [{ url: "https://docs.example.org/cap-1", tier: "PRIMARY" }] },
    allowedHosts: ["example.org"],
    minPrimarySources: 1,
  },
};

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: REPO, encoding: "utf8" });
}

function withFile(doc, fn) {
  const dir = mkdtempSync(join(tmpdir(), "coreguard-detect-"));
  try {
    const path = join(dir, "input.json");
    writeFileSync(path, typeof doc === "string" ? doc : JSON.stringify(doc), "utf8");
    return fn(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("detect: all eight valid inputs -> exit 0, unified CG-DETECT/1 JSON in fixed order", () => {
  withFile(VALID_INPUTS, (path) => {
    const r = runCli(["detect", path]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const report = JSON.parse(r.stdout);
    assert.equal(report.contract, "CG-DETECT/1");
    assert.equal(report.verdict, "VERIFIED");
    assert.equal(report.exitCode, 0);
    assert.equal(report.input, path);
    assert.match(report.boundary, /VERIFIED ≠ SAFE/);
    assert.deepEqual(report.results.map((x) => x.detector), DETECTOR_ORDER);
    assert.deepEqual(report.counts, { total: 8, verified: 7, rejected: 0, notVerified: 1 });
    for (const result of report.results) {
      assert.equal(typeof result.blocking, "boolean");
      assert.equal(result.status, "PROTOTYPE");
      assert.ok(Array.isArray(result.reasons));
      assert.ok(Array.isArray(result.notVerified));
    }
    const pqc = report.results.find((x) => x.detector === "pqc-readiness");
    assert.equal(pqc.blocking, false);
    assert.equal(pqc.verdict, "NOT_VERIFIED");
    assert.equal(pqc.inventory.length, 5);
    assert.match(pqc.cryptoAgilityNote, /do not prove readiness/);
  });
});

test("detect: a rejected blocking detector -> exit 2 and REJECTED dominates missing input", () => {
  const rejected = {
    ...VALID_INPUTS,
    "agent-pay": { ...VALID_INPUTS["agent-pay"], perTransactionLimit: 9 },
  };
  delete rejected.rwa;
  withFile(rejected, (path) => {
    const r = runCli(["detect", path]);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    const report = JSON.parse(r.stdout);
    assert.equal(report.verdict, "REJECTED");
    assert.equal(report.exitCode, 2);
    // 5 blocking VERIFIED, 1 blocking REJECTED, rwa missing (NOT_VERIFIED), pqc inventory NOT_VERIFIED
    assert.deepEqual(report.counts, { total: 8, verified: 5, rejected: 1, notVerified: 2 });
    const agentPay = report.results.find((x) => x.detector === "agent-pay");
    assert.deepEqual(agentPay.reasons, ["PER_TRANSACTION_LIMIT"]);
    assert.equal(agentPay.verdict, "REJECTED");
    const rwa = report.results.find((x) => x.detector === "rwa");
    assert.equal(rwa.verdict, "NOT_VERIFIED");
    assert.ok(rwa.notVerified.length > 0);
  });
});

test("detect: missing or untrusted context -> exit 3, NOT_VERIFIED for every detector", () => {
  withFile({}, (path) => {
    const r = runCli(["detect", path]);
    assert.equal(r.status, 3, r.stdout + r.stderr);
    const report = JSON.parse(r.stdout);
    assert.equal(report.verdict, "NOT_VERIFIED");
    assert.equal(report.exitCode, 3);
    assert.deepEqual(report.counts, { total: 8, verified: 0, rejected: 0, notVerified: 8 });
    for (const result of report.results) {
      assert.equal(result.verdict, "NOT_VERIFIED");
      assert.equal(result.blocking, result.detector !== "pqc-readiness");
      assert.ok(result.notVerified.length > 0);
    }
  });
});

test("detect: input errors -> exit 1, --help -> exit 0", () => {
  const noArg = runCli(["detect"]);
  assert.equal(noArg.status, 1);
  assert.match(noArg.stderr, /expects exactly one JSON file path/);

  const twoArgs = runCli(["detect", "a.json", "b.json"]);
  assert.equal(twoArgs.status, 1);

  const missing = runCli(["detect", join(REPO, "does-not-exist-" + Date.now() + ".json")]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /cannot load detector input/);

  withFile("{ not valid json", (path) => {
    const bad = runCli(["detect", path]);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /cannot load detector input/);
  });

  withFile([1, 2, 3], (path) => {
    const arrayDoc = runCli(["detect", path]);
    assert.equal(arrayDoc.status, 1);
    assert.match(arrayDoc.stderr, /must be a JSON object keyed by detector id/);
  });

  const help = runCli(["detect", "--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /CG-DETECT\/1/);
  assert.match(help.stdout, /Exit codes:/);
  assert.match(help.stdout, /pqc-readiness/);
});

test("detect: pqc-readiness accepts a plain source string and stays non-blocking", () => {
  withFile({ "pqc-readiness": "Ed25519 RSA" }, (path) => {
    const r = runCli(["detect", path]);
    assert.equal(r.status, 3, r.stdout + r.stderr);
    const report = JSON.parse(r.stdout);
    const pqc = report.results.find((x) => x.detector === "pqc-readiness");
    assert.equal(pqc.blocking, false);
    assert.equal(pqc.verdict, "NOT_VERIFIED");
    assert.deepEqual(pqc.inventory, [
      { algorithm: "Ed25519", count: 1 },
      { algorithm: "RSA", count: 1 },
    ]);
  });
});

test("detect --format sarif: valid SARIF 2.1.0 with eight rules and non-verified results only", () => {
  const rejected = {
    ...VALID_INPUTS,
    "agent-pay": { ...VALID_INPUTS["agent-pay"], perTransactionLimit: 9 },
  };
  delete rejected.rwa;
  withFile(rejected, (path) => {
    const r = runCli(["detect", path, "--format", "sarif"]);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    const sarif = JSON.parse(r.stdout);
    assert.equal(sarif["$schema"], "https://json.schemastore.org/sarif-2.1.0.json");
    assert.equal(sarif.version, "2.1.0");
    assert.equal(sarif.runs.length, 1);
    const run = sarif.runs[0];
    assert.equal(run.tool.driver.name, "CoreGuard");
    assert.equal(run.tool.driver.version, "0.1.0");
    assert.deepEqual(run.tool.driver.rules.map((x) => x.id), DETECTOR_ORDER.map((id) => `CG-DETECT/${id}`));
    assert.equal(run.tool.driver.rules.filter((x) => x.properties.blocking).length, 7);
    assert.equal(run.invocations[0].executionSuccessful, true);
    assert.equal(run.invocations[0].exitCode, 2);
    assert.equal(run.properties.verdict, "REJECTED");
    assert.match(run.properties.boundary, /VERIFIED ≠ SAFE/);
    // Only non-VERIFIED outcomes become results: agent-pay REJECTED, rwa missing, pqc inventory.
    const byRule = Object.fromEntries(run.results.map((x) => [x.ruleId, x]));
    assert.deepEqual(Object.keys(byRule).sort(), ["CG-DETECT/agent-pay", "CG-DETECT/pqc-readiness", "CG-DETECT/rwa"]);
    assert.equal(byRule["CG-DETECT/agent-pay"].level, "error");
    assert.equal(byRule["CG-DETECT/agent-pay"].properties.verdict, "REJECTED");
    assert.deepEqual(byRule["CG-DETECT/agent-pay"].properties.reasons, ["PER_TRANSACTION_LIMIT"]);
    assert.equal(byRule["CG-DETECT/rwa"].level, "warning");
    assert.equal(byRule["CG-DETECT/pqc-readiness"].level, "note");
    assert.equal(byRule["CG-DETECT/pqc-readiness"].properties.blocking, false);
    for (const result of run.results) {
      assert.equal(result.locations[0].physicalLocation.artifactLocation.uri, path);
      assert.ok(result.message.text.includes(result.properties.verdict));
      assert.ok(result.message.text.length > 0);
    }
  });
});

test("detect --format json (default) equals explicit --format json", () => {
  withFile(VALID_INPUTS, (path) => {
    const byDefault = runCli(["detect", path]);
    const explicit = runCli(["detect", path, "--format", "json"]);
    assert.equal(byDefault.status, 0, byDefault.stdout + byDefault.stderr);
    assert.equal(explicit.status, 0, explicit.stdout + explicit.stderr);
    assert.deepEqual(JSON.parse(explicit.stdout), JSON.parse(byDefault.stdout));
    assert.match(byDefault.stdout, /CG-DETECT\/1/);
  });
});

test("detect: bad --format or unknown option -> exit 1 with a clear error", () => {
  withFile(VALID_INPUTS, (path) => {
    const bad = runCli(["detect", path, "--format", "xml"]);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /unknown detect format "xml"/);

    const missingValue = runCli(["detect", path, "--format"]);
    assert.equal(missingValue.status, 1);
    assert.match(missingValue.stderr, /--format expects a value/);

    const unknown = runCli(["detect", path, "--machine-readable"]);
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /unknown detect option/);

    const twoFiles = runCli(["detect", path, path, "--format", "sarif"]);
    assert.equal(twoFiles.status, 1);
    assert.match(twoFiles.stderr, /expects exactly one JSON file path/);
  });
});
