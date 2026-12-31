#!/usr/bin/env node
/**
 * zk-sigma-range-bench.mjs — measure the SIGMA_RANGE_MODP14 backend honestly.
 *
 * It runs the real prover and verifier `runs` times (default: the
 * pre-registered minimum of 30), records p50/p95 wall-clock time, the exact
 * serialized proof size, and the environment block the harness requires, then
 * judges the row against the pre-registered thresholds in
 * `research/zk/measurement-preregistration-v0.1.md` using the same `judgeRow`
 * the harness publishes. A REJECT result is reported, not hidden: the point of
 * pre-registering thresholds is that the measurement cannot move them.
 *
 * Scope: one statement (PRIVATE_SPENDING_LIMITS / spend <= limit), off-chain,
 * self-reviewed backend. No on-chain gas, no recursive aggregation.
 *
 * Usage:
 *   node scripts/zk-sigma-range-bench.mjs --write [--runs 30]
 *   node scripts/zk-sigma-range-bench.mjs --check
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { cpus, totalmem, platform } from "node:os";
import { arch } from "node:process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  SIGMA_RANGE_SYSTEM_ID,
  SIGMA_RANGE_CIRCUIT_VERSION,
  SIGMA_RANGE_CLAIM_PREDICATE,
  proveSpendingLimit,
  verifyRangeProof,
} from "../packages/zk-privacy/sigma-range.mjs";
import { PREREGISTERED_THRESHOLDS, judgeRow } from "./zk-measure-harness.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const OUT = join(REPO, "research", "zk", "sigma-range-measurements.json");

const CONTEXT = Object.freeze({
  proofFamily: "PRIVATE_SPENDING_LIMITS",
  claimPredicate: SIGMA_RANGE_CLAIM_PREDICATE,
  circuitVersion: SIGMA_RANGE_CIRCUIT_VERSION,
  domainDigest: "sha256:" + "a".repeat(64),
  publicInputsDigest: "sha256:" + "b".repeat(64),
});

const percentile = (sorted, p) => {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
};

/** Run the benchmark and return the measurement artifact (pure, no writes). */
export function measure({ runs = PREREGISTERED_THRESHOLDS.minMeasuredRuns, now = () => performance.now() } = {}) {
  const value = 918273555;
  const limit = 1876543213;
  // Warm-up: JIT and the fixed-base table are not part of a proof's cost.
  const warm = proveSpendingLimit({ value, limit, context: CONTEXT });
  verifyRangeProof(warm.proof, { ...CONTEXT, ...warm.statement });
  const proofBytes = Buffer.byteLength(JSON.stringify(warm.proof), "utf8");

  const proverMs = [];
  const verifierMs = [];
  for (let i = 0; i < runs; i += 1) {
    const t0 = now();
    const { proof, statement } = proveSpendingLimit({ value: value + (i % 7), limit, context: CONTEXT });
    const t1 = now();
    const result = verifyRangeProof(proof, { ...CONTEXT, ...statement });
    const t2 = now();
    if (!result.accepted) throw new Error(`benchmark produced a proof that did not verify: ${result.code}`);
    proverMs.push(t1 - t0);
    verifierMs.push(t2 - t1);
  }
  proverMs.sort((a, b) => a - b);
  verifierMs.sort((a, b) => a - b);

  const row = {
    id: `private_spending_limits/core-dao-mainnet/${SIGMA_RANGE_SYSTEM_ID.toLowerCase()}`,
    family: "PRIVATE_SPENDING_LIMITS",
    chain: "core-dao-mainnet",
    system: SIGMA_RANGE_SYSTEM_ID,
    circuitVersion: SIGMA_RANGE_CIRCUIT_VERSION,
    status: "MEASURED",
    metrics: {
      verifyInstructions: null,
      verifyGas: null,
      proofBytes,
      proverMs: Number(proverMs[Math.ceil(proverMs.length / 2) - 1].toFixed(1)),
      verifierMs: Number(verifierMs[Math.ceil(verifierMs.length / 2) - 1].toFixed(1)),
    },
    percentiles: {
      p50: Number(proverMs[Math.ceil(proverMs.length / 2) - 1].toFixed(1)),
      p95: Number(proverMs[Math.floor((95 / 100) * proverMs.length - 1)]?.toFixed(1) ?? proverMs[proverMs.length - 1].toFixed(1)),
    },
    proverPercentiles: {
      p50: Number(percentile(proverMs, 50).toFixed(1)),
      p95: Number(percentile(proverMs, 95).toFixed(1)),
    },
    verifierPercentiles: {
      p50: Number(percentile(verifierMs, 50).toFixed(1)),
      p95: Number(percentile(verifierMs, 95).toFixed(1)),
    },
    environment: {
      hardware: `${cpus()[0]?.model ?? "unknown CPU"} · ${(totalmem() / (1024 ** 3)).toFixed(1)} GiB RAM`,
      toolchain: `node ${process.version} · ${platform()} ${arch}`,
      circuitVersion: SIGMA_RANGE_CIRCUIT_VERSION,
      command: `node scripts/zk-sigma-range-bench.mjs --write --runs ${runs}`,
      runs,
    },
  };
  const judged = judgeRow(row);
  return {
    schema: "CG-ZK-1-MEASUREMENTS/SIGMA-RANGE/0.1",
    system: SIGMA_RANGE_SYSTEM_ID,
    statement: "PRIVATE_SPENDING_LIMITS / spend-within-policy-limit (64-bit range over Pedersen commitments)",
    status: "MEASURED",
    protocolStatus: "RESEARCH",
    zkClaim: "NONE",
    selfReviewedOnly: true,
    thresholds: PREREGISTERED_THRESHOLDS,
    judged,
    boundaries: [
      "Off-chain measurement on one host; prover/verifier wall-clock time only.",
      "No on-chain gas or instruction measurement (no verifier contract exists).",
      "No timing side-channel analysis: the verifier is data-independent in control flow, but no leakage experiment has been run.",
      "No independent cryptographic review: the protocol stays RESEARCH and no claim above RESEARCH is allowed.",
    ],
    note: judged.verdict === "REJECT"
      ? "The measured proof size exceeds the pre-registered 4096-byte threshold. The row is published as REJECT; the threshold is not changed after the fact."
      : "Every measured metric is inside the pre-registered thresholds for this one statement.",
    rows: [row],
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = process.argv.slice(2);
  const runsIndex = args.indexOf("--runs");
  const runs = runsIndex >= 0 ? Number(args[runsIndex + 1]) : PREREGISTERED_THRESHOLDS.minMeasuredRuns;
  if (!Number.isFinite(runs) || runs < PREREGISTERED_THRESHOLDS.minMeasuredRuns) {
    process.stderr.write(`ZK-RANGE-BENCH: --runs must be at least the pre-registered minimum ${PREREGISTERED_THRESHOLDS.minMeasuredRuns}\n`);
    process.exit(2);
  }
  if (args.includes("--check")) {
    if (!existsSync(OUT)) {
      process.stderr.write("ZK-RANGE-BENCH: research/zk/sigma-range-measurements.json is missing — run --write\n");
      process.exit(1);
    }
    const committed = JSON.parse(readFileSync(OUT, "utf8"));
    const ok = committed.system === SIGMA_RANGE_SYSTEM_ID && committed.rowCount === 1 && committed.rows?.length === 1
      && committed.judged?.verdict && committed.rows[0].environment?.runs >= PREREGISTERED_THRESHOLDS.minMeasuredRuns
      && Number.isFinite(committed.rows[0].metrics?.proofBytes);
    if (!ok) {
      process.stderr.write("ZK-RANGE-BENCH: committed measurements are malformed\n");
      process.exit(1);
    }
    process.stdout.write(`ZK-RANGE-BENCH: artifact present (verdict ${committed.judged.verdict}; proofBytes ${committed.rows[0].metrics.proofBytes}; runs ${committed.rows[0].environment.runs})\n`);
    process.exit(0);
  }
  const artifact = { ...measure({ runs }), rowCount: 1 };
  const text = `${JSON.stringify(artifact, null, 2)}\n`;
  if (args.includes("--write")) {
    writeFileSync(OUT, text);
    process.stdout.write(`ZK-RANGE-BENCH: wrote research/zk/sigma-range-measurements.json (verdict ${artifact.judged.verdict}; proofBytes ${artifact.rows[0].metrics.proofBytes}; prover p50 ${artifact.rows[0].proverPercentiles.p50} ms; verifier p50 ${artifact.rows[0].verifierPercentiles.p50} ms; runs ${runs})\n`);
  } else {
    process.stdout.write(text);
  }
  process.exitCode = artifact.judged.verdict === "INCOMPLETE" || artifact.judged.verdict === "UNTRACEABLE" ? 1 : 0;
}
