#!/usr/bin/env node
/**
 * Deterministic builder for the state-pinning v2 golden receipt + evidence.
 *
 * Reads the frozen transfer fixtures (examples/transfer/{intent,policy,trace}.json)
 * and writes NEW files under examples/state-pinning-v2/:
 *   - receipt-valid.json : CGEP/1 receipt with statePinningScheme CGEP/1:STATEPIN2
 *   - verify-bundle.json : CGEP/1:VERIFY-RUN bundle carrying the same receipt/evidence
 *
 * The execution pin is the REAL trace block (same blockHash/blockNumber as the
 * receipt's top-level block fields), the simulation pin is a distinct block,
 * and the receipt timestamp is pinned via the injectable clock. Re-running
 * produces byte-identical files; an existing differing file is refused unless
 * --force is passed. Never touches examples/transfer/* (the anchored v1 golden).
 *
 * Usage: node scripts/build-state-pinning-v2-golden.mjs [--force]
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { hashIntent, hashPolicy, hashTrace, hashStateDelta } from "../packages/canonical/index.js";
import { computeCanonicalStateDelta } from "../packages/trace/index.js";
import { evaluatePolicy } from "../packages/policy/index.js";
import { createEvidenceBundle, createReceipt, STATE_PINNING_SCHEME_V2 } from "../packages/evidence/index.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(REPO, "examples", "transfer");
const OUT = join(REPO, "examples", "state-pinning-v2");

// Pinned clock (same second as the v1 golden); time is never read from the wall.
const RECEIPT_TIMESTAMP_SECONDS = "1789017669";

const SIMULATION_PIN = { blockNumber: "123450", blockHash: "0x" + "cc".repeat(32) };

function decodeRecipient(trace) {
  const calldata = trace.calldata || "0x";
  const selector = calldata.slice(0, 10).toLowerCase();
  if (selector === "0xa9059cbb" && calldata.length >= 74) return "0x" + calldata.slice(34, 74);
  if (selector === "0x23b872dd" && calldata.length >= 138) return "0x" + calldata.slice(98, 138);
  return null;
}

async function build() {
  const load = (f) => JSON.parse(readFileSync(join(SRC, f), "utf8"));
  const intent = load("intent.json");
  const policy = load("policy.json");
  const trace = load("trace.json");

  const intentHash = await hashIntent(intent);
  const policyHash = await hashPolicy(policy);
  const traceHash = await hashTrace(trace);

  const policyResult = evaluatePolicy(policy, {
    value: trace.value,
    target: trace.to,
    recipient: decodeRecipient(trace) || intent.recipient,
    selector: trace.calldata.slice(0, 10),
    blockTimestamp: trace.blockTimestamp,
    slippageBps: "0",
  });
  const result = policyResult.result === "SATISFIED" ? "VALID" : "INVALID";
  if (result !== "VALID") {
    throw new Error(`state-pinning-v2 golden: transfer fixture policy did not evaluate SATISFIED (${policyResult.result})`);
  }

  // Canonical state delta committed with the explicit scheme so the optional
  // STATE_DELTA_CANONICAL check can recompute it from the trace.
  const stateDeltaHash = await hashStateDelta(computeCanonicalStateDelta(trace));

  // Execution pin = the REAL trace block; receipt top-level block fields = trace block.
  const executionPin = {
    blockNumber: String(trace.blockNumber),
    blockHash: String(trace.blockHash).toLowerCase(),
  };

  const evidence = await createEvidenceBundle({
    intentHash,
    policyHash,
    traceHash,
    stateDeltaHash,
    stateDeltaScheme: "CGEP/1:STATEDELTA",
    result,
    verifications: [{ level: "L1", engine: "coreguard-v0.1.0" }],
    simulation: SIMULATION_PIN,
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
    simulation: SIMULATION_PIN,
    execution: executionPin,
    verifierVersion: "0.1.0",
    verificationLevel: "L2",
    result,
    checks: [],
    statePinningScheme: STATE_PINNING_SCHEME_V2,
    now: () => Number(RECEIPT_TIMESTAMP_SECONDS) * 1000,
  });

  const fullReceipt = { ...created.receipt, receiptId: created.receiptId };
  const receiptDoc = { receiptId: created.receiptId, receipt: fullReceipt };
  const bundleDoc = {
    contract: "CGEP/1:VERIFY-RUN",
    version: "0.1.0",
    receipt: receiptDoc,
    evidence: evidence.evidence,
    intent,
    policy,
    trace,
  };

  return {
    "receipt-valid.json": JSON.stringify(receiptDoc, null, 2) + "\n",
    "verify-bundle.json": JSON.stringify(bundleDoc, null, 2) + "\n",
  };
}

async function main() {
  const force = process.argv.includes("--force");
  const files = await build();

  mkdirSync(OUT, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const path = join(OUT, name);
    if (existsSync(path)) {
      const current = readFileSync(path, "utf8");
      if (current !== content && !force) {
        console.error(
          `STATEPIN2-GOLDEN: refusing to overwrite ${name} with different bytes (pass --force to regenerate)`
        );
        process.exit(1);
      }
    }
    writeFileSync(path, content, "utf8");
    console.log(`STATEPIN2-GOLDEN: wrote examples/state-pinning-v2/${name}`);
  }
}

main().catch((e) => {
  console.error(`STATEPIN2-GOLDEN: ${e.message}`);
  process.exit(1);
});
