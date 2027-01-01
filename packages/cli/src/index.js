/**
 * CoreGuard CLI
 *
 * analyze    — Analyze an execution against intent and policy (on-chain or offline)
 * verify     — Independently verify an execution receipt
 * verify-run — External verification surface (CGEP/1:VERIFY-RUN) with exit codes
 * verify-provenance — AgentProof: verify a declared provenance manifest (§10)
 * report     — Render a human-readable report from a receipt
 * demo       — Run the reference Vault demo ladder (allow | attack)
 *
 * Examples:
 *   analyze --intent intent.json --policy policy.json --trace trace.json
 *   analyze --tx 0x... --intent intent.json --policy policy.json --rpc https://rpc.test2.btcs.network
 *   verify --receipt receipt.json [--intent intent.json --policy policy.json --trace trace.json]
 *   verify-run --receipt receipt.json --intent intent.json --policy policy.json --trace trace.json --json
 *   verify-run --bundle verify-bundle.json [--rpc https://rpc.test2.btcs.network] [--json]
 *   verify-provenance --manifest manifest.json --evidence evidence.json [--json]
 *   report --receipt receipt.json
 *   demo [allow|attack]
 */

import { readFile } from "fs/promises";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";

import { hashIntent, hashPolicy } from "../../canonical/index.js";
import { evaluatePolicy } from "../../policy/index.js";
import { computeStateDelta, normalizeExecution } from "../../trace/index.js";
import { createEvidenceBundle, createReceipt } from "../../evidence/index.js";
import { verifyReceipt } from "../../verifier/index.js";
import { runVerification, deriveRpcBindings } from "../../verifier/run.js";
import { runVerifyProvenanceCli } from "./verify-provenance.js";
import { outcomeForVerificationReport } from "../../agent-commerce/outcomes-bridge.mjs";
import { CoreTestnet2Adapter } from "../../canonical/chain-adapter.js";
import { detectAgentPay } from "../../../detectors/agent-pay/index.js";
import { detectCrossBorder } from "../../../detectors/crossborder/index.js";
import { detectRwa } from "../../../detectors/rwa/index.js";
import { detectOracle } from "../../../detectors/oracle/index.js";
import { detectLending } from "../../../detectors/lending/index.js";
import { scanPqcReadiness } from "../../../detectors/pqc-readiness/index.js";
import { detectChain } from "../../../detectors/chain/index.js";
import { detectIntelligence } from "../../../detectors/intelligence/index.js";

const VERIFIER_VERSION = "0.1.0";
const VERIFICATION_LEVEL = "L1"; // chain receipt; L2 when replay trace provided

async function loadJson(path, label) {
  try {
    const full = resolve(path);
    return JSON.parse(await readFile(full, "utf8"));
  } catch (err) {
    throw new Error(`Cannot load ${label} from "${path}": ${err.message}`);
  }
}

function getArg(args, name) {
  const idx = args.indexOf(name);
  if (idx === -1 || idx + 1 >= args.length) return null;
  return args[idx + 1];
}

function printUsage() {
  console.log(`
CoreGuard CLI v${VERIFIER_VERSION}

Usage:
  coreguard analyze --intent <file> --policy <file> [--trace <file>]
  coreguard analyze --tx <hash> --intent <file> --policy <file> [--rpc <url>]
  coreguard verify  --receipt <file> [--intent <file> --policy <file> --trace <file>]
  coreguard verify-run [--receipt <file>] [--evidence <file>] [--intent <file>] [--policy <file>]
                       [--trace <file>] [--bundle <file>] [--rpc <url>] [--json]
  coreguard verify-provenance --manifest <file> --evidence <file> [--json]
  coreguard detect  <file.json>
  coreguard report  --receipt <file>
  coreguard demo [allow|attack]

Commands:
  analyze    Analyze an execution against intent and policy
  verify     Independently verify an execution receipt
  verify-run External verification surface (CGEP/1:VERIFY-RUN). Exit codes:
             0=VERIFIED · 1=CLI/input error · 2=INVALID · 3=UNVERIFIED · 4=INCONCLUSIVE
             Each run also prints a CG-OUT/1 Outcome beside the verdict, so an
             unevaluated record reads NOT_CHECKED instead of a failure.
  verify-provenance
             AgentProof surface (CGEP/1:VERIFY-PROVENANCE). Exit codes same
             discipline: 0=verified · 1=CLI/input error · 2=invalid ·
             3=not proven/unverified · 4=inconclusive
  detect     Run the eight PROTOTYPE detectors on a JSON file (CG-DETECT/1).
             Exit codes: 0=all blocking VERIFIED · 1=CLI/input error ·
             2=any blocking REJECTED · 3=any blocking NOT_VERIFIED
  report     Render a human-readable report from a receipt
  demo       Reference Vault ladder: allow (deposit ALLOW → VERIFIED → anchor)
             or attack (six blocked attacks + post-execution INVALID)
`);
}

async function main() {
  const args = process.argv.slice(2);
  const command = args[0];

  switch (command) {
    case "analyze":
      return await cmdAnalyze(args.slice(1));
    case "verify":
      return await cmdVerify(args.slice(1));
    case "verify-run":
      return await cmdVerifyRun(args.slice(1));
    case "verify-provenance":
      return await cmdVerifyProvenance(args.slice(1));
    case "detect":
      return await cmdDetect(args.slice(1));
    case "report":
      return await cmdReport(args.slice(1));
    case "demo":
      return await cmdDemo(args.slice(1));
    default:
      printUsage();
      process.exit(command ? 1 : 0);
  }
}

/* ------------------------------------------------------------------ *
 * `coreguard detect <file.json>` — CG-DETECT/1
 *
 * Runs the eight PROTOTYPE detectors on ONE JSON document keyed by detector
 * id and prints ONE unified JSON report. Exit codes:
 *   0 = every blocking detector VERIFIED (pqc-readiness is inventory-only and
 *       never blocking — it never claims post-quantum readiness)
 *   1 = CLI or input error (missing/unreadable file, invalid JSON, not an object)
 *   2 = at least one blocking detector REJECTED (dominates)
 *   3 = no rejection, at least one blocking detector NOT_VERIFIED (fail-closed)
 * ------------------------------------------------------------------ */

export const DETECT_CONTRACT = "CG-DETECT/1";
export const DETECT_VERSION = "0.1.0";
export const DETECT_SARIF_SCHEMA = "https://json.schemastore.org/sarif-2.1.0.json";
export const DETECT_SARIF_VERSION = "2.1.0";
export const DETECT_BOUNDARY =
  "PROTOTYPE deterministic detectors only — lexical/structural checks, not an audit or a safety guarantee; " +
  "pqc-readiness is an inventory scan and never claims post-quantum readiness; VERIFIED ≠ SAFE";

const DETECTOR_RUNNERS = Object.freeze([
  { id: "agent-pay", blocking: true, run: (v) => detectAgentPay(v) },
  { id: "crossborder", blocking: true, run: (v) => detectCrossBorder(v) },
  { id: "rwa", blocking: true, run: (v) => detectRwa(v) },
  { id: "oracle", blocking: true, run: (v) => detectOracle(v) },
  { id: "lending", blocking: true, run: (v) => detectLending(v) },
  {
    id: "pqc-readiness",
    blocking: false,
    run: (v) => scanPqcReadiness(typeof v === "string" ? v : v && typeof v === "object" ? v.source : v),
  },
  { id: "chain", blocking: true, run: (v) => detectChain(v) },
  { id: "intelligence", blocking: true, run: (v) => detectIntelligence(v) },
]);

export const DETECT_DETECTOR_IDS = Object.freeze(DETECTOR_RUNNERS.map((d) => d.id));

/**
 * Run all eight detectors over a parsed input document and aggregate ONE
 * unified verdict. Pure and total: a detector that throws is reported as
 * NOT_VERIFIED (fail-closed), never an uncaught error.
 */
export function runDetectors(doc) {
  const input = doc && typeof doc === "object" && !Array.isArray(doc) ? doc : {};
  const results = DETECTOR_RUNNERS.map(({ id, blocking, run }) => {
    let out;
    try {
      out = run(input[id]);
    } catch (err) {
      out = {
        status: "PROTOTYPE",
        verdict: "NOT_VERIFIED",
        reasons: [],
        not_verified: [`DETECTOR_ERROR: ${err && err.message ? err.message : err}`],
      };
    }
    out = out && typeof out === "object" ? out : {};
    const verdict = out.verdict === "VERIFIED" || out.verdict === "REJECTED" ? out.verdict : "NOT_VERIFIED";
    const result = {
      detector: id,
      blocking,
      status: typeof out.status === "string" ? out.status : "PROTOTYPE",
      verdict,
      reasons: Array.isArray(out.reasons) ? out.reasons : [],
      notVerified: Array.isArray(out.not_verified) ? out.not_verified : [],
    };
    if (Array.isArray(out.inventory)) {
      result.inventory = out.inventory;
      if (typeof out.crypto_agility_note === "string") result.cryptoAgilityNote = out.crypto_agility_note;
    }
    return result;
  });

  const blocking = results.filter((r) => r.blocking);
  const rejected = blocking.filter((r) => r.verdict === "REJECTED").length;
  const blockingNotVerified = blocking.filter((r) => r.verdict === "NOT_VERIFIED").length;
  const verdict = rejected > 0 ? "REJECTED" : blockingNotVerified > 0 ? "NOT_VERIFIED" : "VERIFIED";
  const exitCode = verdict === "REJECTED" ? 2 : verdict === "NOT_VERIFIED" ? 3 : 0;
  return {
    verdict,
    exitCode,
    counts: {
      total: results.length,
      verified: results.filter((r) => r.verdict === "VERIFIED").length,
      rejected: results.filter((r) => r.verdict === "REJECTED").length,
      notVerified: results.filter((r) => r.verdict === "NOT_VERIFIED").length,
    },
    results,
  };
}

/**
 * Project a CG-DETECT/1 report to SARIF 2.1.0 for code-scanning ingestion.
 * Only non-VERIFIED outcomes become results: REJECTED -> error, blocking
 * NOT_VERIFIED -> warning, non-blocking NOT_VERIFIED (pqc-readiness) -> note.
 * The mapping is evidence-preserving and never upgrades a verdict.
 */
export function buildDetectSarif(report, artifactUri) {
  const rules = DETECTOR_RUNNERS.map(({ id, blocking }) => ({
    id: `CG-DETECT/${id}`,
    name: id,
    shortDescription: { text: `CoreGuard ${id} detector (${blocking ? "blocking" : "non-blocking"}, PROTOTYPE)` },
    properties: { blocking, contract: DETECT_CONTRACT },
  }));
  const levelFor = (r) => (r.verdict === "REJECTED" ? "error" : r.blocking ? "warning" : "note");
  const uri = String(artifactUri).replace(/\\/g, "/");
  const results = report.results
    .filter((r) => r.verdict !== "VERIFIED")
    .map((r) => {
      const details = [
        ...r.reasons.map((x) => `reason: ${x}`),
        ...r.notVerified.map((x) => `not verified: ${x}`),
      ];
      return {
        ruleId: `CG-DETECT/${r.detector}`,
        ruleIndex: DETECTOR_RUNNERS.findIndex((d) => d.id === r.detector),
        level: levelFor(r),
        message: { text: `${r.detector}: ${r.verdict}${details.length ? ` — ${details.join("; ")}` : ""}` },
        locations: [{ physicalLocation: { artifactLocation: { uri } } }],
        properties: {
          detector: r.detector,
          status: r.status,
          verdict: r.verdict,
          blocking: r.blocking,
          reasons: r.reasons,
          notVerified: r.notVerified,
        },
      };
    });
  return {
    $schema: DETECT_SARIF_SCHEMA,
    version: DETECT_SARIF_VERSION,
    runs: [
      {
        tool: {
          driver: {
            name: "CoreGuard",
            fullName: "CoreGuard detect (CG-DETECT/1)",
            version: DETECT_VERSION,
            semanticVersion: DETECT_VERSION,
            informationUri: "https://github.com/coreguard-global/CoreGuard",
            rules,
          },
        },
        invocations: [
          {
            executionSuccessful: true,
            exitCode: report.exitCode,
            properties: { contract: report.contract, verdict: report.verdict, boundary: report.boundary },
          },
        ],
        results,
        properties: {
          contract: report.contract,
          verdict: report.verdict,
          exitCode: report.exitCode,
          verdictCounts: report.counts,
          boundary: report.boundary,
        },
      },
    ],
  };
}

function printDetectHelp() {
  console.log(`
CoreGuard detect (${DETECT_CONTRACT} v${DETECT_VERSION})

Usage:
  coreguard detect <file.json> [--format json|sarif]
  npm run detect -- <file.json> [--format json|sarif]

The JSON file is an object keyed by detector id. Each key is optional; an
absent or malformed key makes that detector return NOT_VERIFIED (fail-closed).

Detector ids (fixed order, 8 total):
  agent-pay, crossborder, rwa, oracle, lending, pqc-readiness, chain, intelligence

pqc-readiness accepts a source string or { "source": "..." }. It is an
inventory scan: its verdict is always NOT_VERIFIED and it never blocks.

Output: one unified JSON report on stdout (contract ${DETECT_CONTRACT}).
--format sarif emits SARIF 2.1.0 (non-VERIFIED results only: REJECTED -> error,
blocking NOT_VERIFIED -> warning, pqc-readiness -> note) for code scanning.

Exit codes:
  0 = every blocking detector VERIFIED
  1 = CLI or input error
  2 = at least one blocking detector REJECTED (dominates)
  3 = no rejection, at least one blocking detector NOT_VERIFIED
`);
}

async function cmdDetect(args) {
  if (args.includes("--help") || args.includes("-h")) {
    printDetectHelp();
    return;
  }
  let format = "json";
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--format") {
      if (i + 1 >= args.length || args[i + 1].startsWith("-")) {
        console.error("Error: --format expects a value (json or sarif) (see: coreguard detect --help)");
        process.exitCode = 1;
        return;
      }
      format = args[++i];
    } else if (arg.startsWith("-")) {
      console.error(`Error: unknown detect option "${arg}" (see: coreguard detect --help)`);
      process.exitCode = 1;
      return;
    } else {
      positional.push(arg);
    }
  }
  if (format !== "json" && format !== "sarif") {
    console.error(`Error: unknown detect format "${format}" (expected json or sarif)`);
    process.exitCode = 1;
    return;
  }
  if (positional.length !== 1) {
    console.error("Error: detect expects exactly one JSON file path (see: coreguard detect --help)");
    process.exitCode = 1;
    return;
  }
  const file = positional[0];
  let doc;
  try {
    doc = JSON.parse(await readFile(resolve(file), "utf8"));
  } catch (err) {
    console.error(`Error: cannot load detector input from "${file}": ${err.message}`);
    process.exitCode = 1;
    return;
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    console.error(`Error: detector input must be a JSON object keyed by detector id (${DETECT_DETECTOR_IDS.join(", ")})`);
    process.exitCode = 1;
    return;
  }
  const outcome = runDetectors(doc);
  const report = {
    contract: DETECT_CONTRACT,
    version: DETECT_VERSION,
    input: file,
    verdict: outcome.verdict,
    exitCode: outcome.exitCode,
    counts: outcome.counts,
    results: outcome.results,
    boundary: DETECT_BOUNDARY,
  };
  const output = format === "sarif" ? buildDetectSarif(report, file) : report;
  console.log(JSON.stringify(output, null, 2));
  process.exitCode = outcome.exitCode;
}

/** `coreguard demo [allow|attack]` — runs the reference Vault ladder (§2.3). */
async function cmdDemo(args) {
  const mode = (args[0] || "allow").toLowerCase();
  if (mode !== "allow" && mode !== "attack") {
    console.error("Error: demo expects [allow|attack]");
    process.exit(1);
  }
  const demoPath = resolve(dirname(fileURLToPath(import.meta.url)), "../../../examples/vault/vault-demo.mjs");
  const { spawnSync } = await import("node:child_process");
  const run = spawnSync(process.execPath, [demoPath, `--${mode}`], { stdio: "inherit" });
  process.exit(run.status ?? 1);
}

async function cmdAnalyze(args) {
  const intentFile = getArg(args, "--intent");
  const policyFile = getArg(args, "--policy");
  const traceFile = getArg(args, "--trace");
  const txHash = getArg(args, "--tx");
  const rpcUrl = getArg(args, "--rpc");

  if ((!intentFile || !policyFile) || (!traceFile && !txHash)) {
    console.error(
      "Error: needs --intent, --policy, and either --trace or --tx"
    );
    process.exit(1);
  }

  const intent = await loadJson(intentFile, "intent");
  const policy = await loadJson(policyFile, "policy");

  let trace;
  let execution = null;
  let adapter = null;

  if (traceFile) {
    trace = await loadJson(traceFile, "trace");
  } else {
    adapter = new CoreTestnet2Adapter(rpcUrl || undefined);
    const tx = await adapter.getTransaction(txHash);
    const receipt = await adapter.getReceipt(txHash);
    const block = await adapter.getBlock(tx.blockNumber);
    receipt.timestamp = block.timestamp;
    trace = normalizeExecution(
      tx,
      receipt,
      null, // replay trace not yet fetched
      null,
      null
    );
    execution = {
      blockNumber: String(tx.blockNumber),
      blockHash: receipt.blockHash,
    };
  }

  const policyResult = evaluatePolicy(policy, {
    value: trace.value,
    target: trace.to,
    recipient: extractRecipient(trace) || intent.recipient,
    selector: trace.calldata ? trace.calldata.slice(0, 10) : intent.selector,
    blockTimestamp: trace.blockTimestamp,
    slippageBps: trace.slippageBps || "0",
  });

  const stateDelta = computeStateDelta(trace);
  const intentHash = await hashIntent(intent);
  const policyHash = await hashPolicy(policy);

  const result = policyResult.result === "SATISFIED" ? "VALID" : "INVALID";

  console.log(`\nCoreGuard Analysis (v${VERIFIER_VERSION})`);
  console.log(`${"─".repeat(56)}`);
  console.log(`Intent hash:   ${intentHash}`);
  console.log(`Policy hash:   ${policyHash}`);
  console.log(`Action:        ${intent.action}${trace.to ? " -> " + trace.to : ""}`);
  console.log(`Trace blocks:  ${trace.blockHash}`);
  console.log(`Policy result: ${result}`);
  console.log(`${"─".repeat(56)}`);

  for (const rule of policyResult.rules) {
    const mark = rule.result === "PASS" ? "✓" : "✗";
    console.log(`  ${mark} ${rule.ruleId} (${rule.typeOf || rule.severity})`);
    if (rule.result === "FAIL") {
      console.log(`      expected ${rule.expected}`);
      console.log(`      observed  ${rule.observed}`);
    }
  }
  console.log(`${"─".repeat(56)}`);
  console.log(`State delta: ${stateDelta.callCount} calls, ${stateDelta.eventCount} events, status ${trace.status}`);

  return { intent, policy, trace, policyResult, stateDelta, intentHash, policyHash };
}

function extractRecipient(trace) {
  const sel = trace.calldata ? trace.calldata.slice(0, 10) : null;
  if (sel === "0xa9059cbb" && trace.calldata.length >= 74) {
    return "0x" + trace.calldata.slice(34, 74);
  }
  if (sel === "0x23b872dd" && trace.calldata.length >= 138) {
    return "0x" + trace.calldata.slice(98, 138);
  }
  return null;
}

async function cmdVerify(args) {
  const receiptFile = getArg(args, "--receipt");
  if (!receiptFile) {
    console.error("Error: --receipt is required");
    process.exit(1);
  }

  const intentFile = getArg(args, "--intent");
  const policyFile = getArg(args, "--policy");
  const traceFile = getArg(args, "--trace");

  const receiptDoc = await loadJson(receiptFile, "receipt");
  const receipt = receiptDoc.receiptId && receiptDoc.receipt
    ? { receiptId: receiptDoc.receiptId, ...receiptDoc.receipt }
    : receiptDoc;

  const intent = intentFile ? await loadJson(intentFile, "intent") : null;
  const policy = policyFile ? await loadJson(policyFile, "policy") : null;
  const trace = traceFile ? await loadJson(traceFile, "trace") : null;

  const verification = await verifyReceipt(receipt, null, intent, policy, trace);

  console.log(`\nCoreGuard Verification (v${VERIFIER_VERSION})`);
  console.log(`${"─".repeat(56)}`);
  console.log(`Receipt ID:    ${verification.receiptId}`);
  console.log(`Result:        ${verification.result}`);
  console.log(`${"─".repeat(56)}`);
  for (const check of verification.checks) {
    const mark = check.result === "PASS" ? "✓" : check.result === "NOT_RUN" ? "·" : "✗";
    console.log(`  ${mark} ${check.check} — ${check.detail}`);
  }
  console.log(`${"─".repeat(56)}`);
  return verification;
}

async function cmdVerifyRun(args) {
  const json = args.includes("--json");
  const bundleFile = getArg(args, "--bundle");
  const receiptFile = getArg(args, "--receipt");
  const intentFile = getArg(args, "--intent");
  const policyFile = getArg(args, "--policy");
  const traceFile = getArg(args, "--trace");
  const evidenceFile = getArg(args, "--evidence");
  const rpcUrl = getArg(args, "--rpc");

  const bundleDoc = bundleFile ? await loadJson(bundleFile, "bundle") : null;
  const receiptRaw = bundleFile ? readFileFromBundle(bundleDoc, "receipt") : await loadJson(receiptFile, "receipt");
  const receipt = receiptRaw && (receiptRaw.receiptId && receiptRaw.receipt)
    ? { receiptId: receiptRaw.receiptId, ...receiptRaw.receipt }
    : receiptRaw;

  const intent = bundleFile
    ? readFileFromBundle(bundleDoc, "intent")
    : intentFile
      ? await loadJson(intentFile, "intent")
      : null;
  const policy = bundleFile
    ? readFileFromBundle(bundleDoc, "policy")
    : policyFile
      ? await loadJson(policyFile, "policy")
      : null;
  const trace = bundleFile
    ? readFileFromBundle(bundleDoc, "trace")
    : traceFile
      ? await loadJson(traceFile, "trace")
      : null;
  const evidence = bundleFile
    ? readFileFromBundle(bundleDoc, "evidence")
    : evidenceFile
      ? await loadJson(evidenceFile, "evidence")
      : null;

  let rpcChecks = [];
  if (rpcUrl) {
    rpcChecks = await cmdRpcBindings(receipt, rpcUrl);
  }

  const report = await runVerification({
    receipt,
    evidence,
    intent,
    policy,
    trace,
    rpcChecks,
  });

  // The verdict above is this verifier's own word (VERIFIED/INVALID/UNVERIFIED/
  // INCONCLUSIVE, with exit codes consumers already depend on). The outcome is
  // the layer above it: what a reader may CONCLUDE. They disagree on purpose in
  // one place — UNVERIFIED and INCONCLUSIVE are not judgements, so they read as
  // NOT_CHECKED rather than as failed verifications.
  report.outcome = outcomeForVerificationReport(report);

  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printHumanReport(report);
  }

  process.exitCode = report.exitCode;
  return report;
}

async function cmdVerifyProvenance(args) {
  const manifestFile = getArg(args, "--manifest");
  const evidenceFile = getArg(args, "--evidence");
  const json = args.includes("--json");

  if (!manifestFile || !evidenceFile) {
    console.error("Error: --manifest and --evidence are required");
    process.exit(1);
  }

  const manifest = await loadJson(manifestFile, "manifest");
  const evidence = await loadJson(evidenceFile, "evidence");

  const exitCode = await runVerifyProvenanceCli({ manifest, evidence, json });
  process.exitCode = exitCode;
  return exitCode;
}

async function cmdRpcBindings(receipt, rpcUrl) {
  const adapter = new CoreTestnet2Adapter(rpcUrl);
  const snapshot = {};
  try {
    snapshot.chainId = await adapter.getChainId();
  } catch {
    // read-only optional binding; failure leaves it NOT_RUN, never a contradiction
  }
  try {
    snapshot.tx = await adapter.getTransaction(receipt.txHash);
  } catch {
    snapshot.tx = undefined;
  }
  try {
    snapshot.receiptLog = await adapter.getReceipt(receipt.txHash);
  } catch {
    snapshot.receiptLog = undefined;
  }
  try {
    const blockNumber = Number(receipt.blockNumber || "0");
    snapshot.block = blockNumber > 0 ? await adapter.getBlock(blockNumber) : undefined;
  } catch {
    snapshot.block = undefined;
  }
  return deriveRpcBindings(receipt, snapshot);
}

function readFileFromBundle(doc, key) {
  return doc && doc[key] !== undefined ? doc[key] : null;
}

function printHumanReport(report) {
  console.log(`\nCoreGuard Verify-Run (${report.contract} v${report.version})`);
  console.log(`${"─".repeat(56)}`);
  console.log(`Receipt ID:    ${report.observed.receiptId}`);
  console.log(`Level:         ${report.verdict.verificationLevel}`);
  console.log(`Verdict:       ${report.verdict.verdict} (${report.verdict.code})`);
  if (report.outcome) {
    console.log(`Outcome:       ${report.outcome.outcome} (${report.outcome.code ?? "—"})`);
    if (report.outcome.blocks === false) console.log(`               does not travel as BLOCK — ${report.outcome.reason}`);
  }
  console.log(`Exit code:     ${report.exitCode}`);
  console.log(`${"─".repeat(56)}`);
  for (const check of report.verified) {
    const mark = check.result === "PASS" ? "✓" : check.result === "NOT_RUN" ? "·" : "✗";
    console.log(`  ${mark} ${check.check} — ${check.detail}`);
  }
  if (report.verdict.requiredMissing.length > 0) {
    console.log(`${"─".repeat(56)}`);
    console.log(`Missing required: ${report.verdict.requiredMissing.join(", ")}`);
  }
  if (report.verdict.failing.length > 0) {
    console.log(`${"─".repeat(56)}`);
    console.log(`Failing: ${report.verdict.failing.join(", ")}`);
  }
  console.log(`${"─".repeat(56)}`);
}

async function cmdReport(args) {
  const receiptFile = getArg(args, "--receipt");
  if (!receiptFile) {
    console.error("Error: --receipt is required");
    process.exit(1);
  }

  const receiptDoc = await loadJson(receiptFile, "receipt");
  const receipt = receiptDoc.receiptId && receiptDoc.receipt
    ? { receiptId: receiptDoc.receiptId, ...receiptDoc.receipt }
    : receiptDoc;

  console.log(`\nCOREGUARD EXECUTION RECEIPT (v${VERIFIER_VERSION})`);
  console.log(`${"─".repeat(56)}`);
  console.log(`Result:        ${receipt.result}`);
  console.log(`Receipt ID:    ${receipt.receiptId}`);
  console.log(`Chain:         ${receipt.chainId}`);
  console.log(`TX:            ${receipt.txHash}`);
  console.log(`Block:         ${receipt.blockNumber} (${receipt.blockHash})`);
  console.log(`Intent hash:   ${receipt.intentHash}`);
  console.log(`Policy hash:   ${receipt.policyHash}`);
  console.log(`Trace hash:    ${receipt.executionTraceHash}`);
  console.log(`Evidence root: ${receipt.evidenceRoot}`);
  console.log(`Simulation:    block ${receipt.simulation?.blockNumber} (${receipt.simulation?.blockHash})`);
  console.log(`Execution:     block ${receipt.execution?.blockNumber} (${receipt.execution?.blockHash})`);
  console.log(`Verification:  ${receipt.verificationLevel} (${receipt.verifierVersion})`);
  console.log(`Timestamp:     ${receipt.timestamp}`);
  console.log(`${"─".repeat(56)}`);
  return receipt;
}

// Run if called directly
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}

export { extractRecipient }; // re-usable for other tooling