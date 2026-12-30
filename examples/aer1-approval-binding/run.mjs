// Run the AER-1 approval-binding vectors and the CoreGuard decision-binding
// bridge offline. Node built-ins plus python3 (when present) for checker
// parity. Exit 0 only when every vector matches its expected outcome class in
// both the Node and Python checkers and the CoreGuard decision-bound chain
// verifies in both. No network, no key, no account.
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DecisionBridgeError,
  buildDecisionBoundChain,
  expectedClass,
  listVectorDirs,
  loadChain,
  outcomeClass,
  verifyChain,
  verifyDecisionBinding,
} from "./chain.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PYTHON = process.env.PYTHON || "python3";
const CHECKER = join(HERE, "check_chain.py");
const DECISION_PATH = join(HERE, "..", "aer1-decision-binding", "decision.json");
const RESULT = { symbol: "BTC", price_usd: "48229.65", currency: "USD" };

function pythonAvailable() {
  const probe = spawnSync(PYTHON, ["--version"], { encoding: "utf8" });
  return probe.status === 0;
}

function runPython(dir) {
  const run = spawnSync(PYTHON, [CHECKER, dir], { encoding: "utf8" });
  const outcomeLine = (run.stdout || "").split("\n").find((line) => line.startsWith("OUTCOME: ")) || "";
  return { status: run.status, outcome: outcomeLine.replace(/^OUTCOME: /, "").trim(), stdout: run.stdout, stderr: run.stderr };
}

function writeChain(dir, records) {
  mkdirSync(dir, { recursive: true });
  for (const [name, record] of Object.entries(records)) {
    if (record) writeFileSync(join(dir, `${name}.json`), JSON.stringify(record, null, 2) + "\n");
  }
}

const usePython = pythonAvailable();
const rows = [];
let failed = 0;

for (const { name, dir } of listVectorDirs(join(HERE, "vectors"))) {
  const expected = JSON.parse(readFileSync(join(dir, "expected.json"), "utf8"));
  const want = expectedClass(expected.expected_outcome);
  const nodeVerdict = verifyChain(loadChain(dir));
  const nodeOk = outcomeClass(nodeVerdict) === want && nodeVerdict.exitCode === (want === "CHAIN VERIFIED" ? 0 : want === "REJECTED" ? 2 : 1);
  let py = null;
  let pyOk = true;
  if (usePython) {
    py = runPython(dir);
    const pyClass = py.outcome.startsWith("CHAIN VERIFIED") ? "CHAIN VERIFIED" : py.outcome.startsWith("CHAIN VERIFICATION FAILED") ? "CHAIN VERIFICATION FAILED" : py.outcome.startsWith("REJECTED") ? "REJECTED" : "UNKNOWN";
    pyOk = pyClass === want && py.status === nodeVerdict.exitCode;
  }
  const ok = nodeOk && pyOk;
  if (!ok) failed += 1;
  rows.push({ name, expected: want, node: nodeVerdict.outcome, python: py ? py.outcome : "NOT_RUN", ok });
}

// CoreGuard decision -> offer -> acceptance -> execution -> handover packet.
const decisionBytes = readFileSync(DECISION_PATH);
const decision = JSON.parse(decisionBytes.toString("utf8"));
const bound = buildDecisionBoundChain({ decisionBytes, decision, result: RESULT });
const binding = verifyDecisionBinding({ decisionBytes, decision, offer: bound.offer });
const boundDir = mkdtempSync(join(tmpdir(), "cg-aer1-approval-"));
let boundChainOk;
let boundPy = "NOT_RUN";
let boundPyOk = true;
try {
  writeChain(boundDir, bound);
  const nodeBound = verifyChain(bound);
  boundChainOk = nodeBound.outcome === "CHAIN VERIFIED" && nodeBound.exitCode === 0;
  if (usePython) {
    const py = runPython(boundDir);
    boundPy = py.outcome;
    boundPyOk = py.status === 0 && py.outcome.startsWith("CHAIN VERIFIED");
  }
} finally {
  rmSync(boundDir, { recursive: true, force: true });
}
const bridgeOk = binding.ok && boundChainOk && boundPyOk;
if (!bridgeOk) failed += 1;

// Negative control: a CoreGuard decision with verdict deny must not produce an
// AER-1 offer. The emitter accepts only allow/hold, so this deny record is a
// synthetic out-of-schema fixture used only to exercise the bridge guard.
let denyRefused = false;
let denyDetail = "";
try {
  const denyDecision = { ...decision, verdict: "deny" };
  buildDecisionBoundChain({ decisionBytes: Buffer.from(JSON.stringify(denyDecision), "utf8"), decision: denyDecision, result: RESULT });
  denyDetail = "bridge BUILT an offer from a deny decision";
} catch (error) {
  denyRefused = error instanceof DecisionBridgeError && error.code === "DECISION_NOT_ALLOW";
  denyDetail = error instanceof DecisionBridgeError ? error.code : `${error?.name ?? "Error"}: ${error?.message ?? error}`;
}
const denyOk = denyRefused;
if (!denyOk) failed += 1;
console.log(`NEGATIVE deny decision: ${denyOk ? "OK" : "FAIL"} (bridge refused to build an AER-1 offer: ${denyDetail}; synthetic out-of-schema fixture)`);

for (const row of rows) {
  console.log(`${row.ok ? "OK  " : "FAIL"} ${row.name}: expected ${row.expected} | node ${row.node} | python ${row.python}`);
}
console.log(`BRIDGE CoreGuard decision -> offer -> acceptance -> execution -> packet: ${bridgeOk ? "OK" : "FAIL"}`);
for (const c of binding.checks) console.log(`  [${c.ok ? "PASS" : "FAIL"}] ${c.name}: ${c.detail}`);
console.log(`  chain node: ${boundChainOk ? "CHAIN VERIFIED" : "NOT VERIFIED"}; python: ${boundPy}`);
console.log("");
console.log(`AER1-APPROVAL-BINDING: ${failed === 0 ? "OK" : "FAIL"} (${rows.length} vectors, node${usePython ? " + python" : " only"}, decision-bound chain ${bridgeOk ? "verified" : "failed"}, deny decision ${denyOk ? "refused" : "NOT refused"})`);
console.log("Boundary: synthetic fixtures only. VERIFIED != work was correct, policy was followed, or money moved.");
process.exit(failed === 0 ? 0 : 1);
