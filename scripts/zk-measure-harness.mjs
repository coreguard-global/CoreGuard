#!/usr/bin/env node
/**
 * zk-measure-harness.mjs — the instrument, published before any number exists.
 *
 * The pre-registration in `research/zk/measurement-preregistration-v0.1.md`
 * states the thresholds first. This harness is the thing that will fill them in
 * and the thing that refuses to fill them in dishonestly:
 *
 *   - every row starts at `NOT_MEASURED`, with `null` in every metric cell;
 *   - a row without its environment block (hardware, toolchain, circuit
 *     version, command, N) is `INCOMPLETE` and is discarded, not annotated;
 *   - a row whose number cannot be traced to a command is `UNTRACEABLE`;
 *   - `--judge` compares supplied rows against the pre-registered thresholds
 *     and prints ACCEPT / REJECT per row, with the threshold that decided it.
 *
 * There is no verifier, so today every row is `NOT_MEASURED`. That is the
 * correct output, not an empty one.
 *
 * Usage:
 *   node scripts/zk-measure-harness.mjs --template [--out <file>]
 *   node scripts/zk-measure-harness.mjs --judge <rows.json> [--json]
 *
 * Exit: 0 = template printed or every judged row has a verdict, 1 = a judged
 * row is untraceable/incomplete (the measurement cannot be trusted), 2 = usage.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { PROOF_FAMILY_IDS } from "../packages/zk-privacy/index.mjs";
import { PROOF_SYSTEM_IDS, proofSystemRegistry } from "../packages/zk-privacy/proof-systems.mjs";

/**
 * Pre-registered thresholds. Changing one is a research decision that belongs in
 * the decisions log, not an edit here: the point of publishing them first is
 * that a result cannot quietly move the goalposts.
 */
export const PREREGISTERED_THRESHOLDS = Object.freeze({
  maxVerifyInstructions: 100_000_000,
  maxVerifyGas: 300_000,
  maxProofBytes: 4_096,
  maxProverMs: 10_000,
  maxVerifierMs: 100,
  minMeasuredRuns: 30,
  requiredPercentiles: ["p50", "p95"],
});

export const ENVIRONMENT_FIELDS = Object.freeze(["hardware", "toolchain", "circuitVersion", "command", "runs"]);

const CHAINS = Object.freeze(["core-dao-mainnet", "ethereum-mainnet", "stellar-soroban"]);

/** One row per (family, chain, system). Every metric is null until measured. */
export function templateRows() {
  const rows = [];
  for (const family of PROOF_FAMILY_IDS) {
    for (const chain of CHAINS) {
      for (const system of PROOF_SYSTEM_IDS) {
        rows.push({
          id: `${family.toLowerCase()}/${chain}/${system.toLowerCase()}`,
          family,
          chain,
          system,
          circuitVersion: null,
          status: "NOT_MEASURED",
          metrics: {
            verifyInstructions: null,
            verifyGas: null,
            proofBytes: null,
            proverMs: null,
            verifierMs: null,
          },
          percentiles: { p50: null, p95: null },
          environment: { hardware: null, toolchain: null, circuitVersion: null, command: null, runs: null },
          reason: "No measurement exists for this row yet; there is nothing to measure in this row. The scoped SIGMA_RANGE_MODP14 measurement ships separately in research/zk/sigma-range-measurements.json.",
        });
      }
    }
  }
  return rows;
}

const number = (value) => typeof value === "number" && Number.isFinite(value);

/** Judge one row against the threshold that applies to its chain. */
export function judgeRow(row) {
  const reasons = [];
  const missing = ENVIRONMENT_FIELDS.filter((field) => row?.environment?.[field] === null || row?.environment?.[field] === undefined);
  if (missing.length > 0) return { id: row?.id ?? "(unnamed)", verdict: "INCOMPLETE", missing, reasons: [`environment block is missing ${missing.join(", ")}`] };

  const metrics = row.metrics ?? {};
  const numeric = Object.entries(metrics).filter(([, value]) => value !== null && value !== undefined);
  if (numeric.length === 0) return { id: row.id, verdict: "NOT_MEASURED", missing: [], reasons: ["every metric is null; nothing was measured"] };
  for (const [key, value] of numeric) {
    if (!number(value)) reasons.push(`${key} is not a finite number`);
  }
  if (!Number.isFinite(row.environment.runs) || row.environment.runs < PREREGISTERED_THRESHOLDS.minMeasuredRuns) {
    reasons.push(`runs ${row.environment.runs} is below the pre-registered minimum ${PREREGISTERED_THRESHOLDS.minMeasuredRuns}`);
  }
  for (const percentile of PREREGISTERED_THRESHOLDS.requiredPercentiles) {
    if (!number(row.percentiles?.[percentile])) reasons.push(`percentiles.${percentile} is required and missing`);
  }
  if (reasons.length > 0) return { id: row.id, verdict: "UNTRACEABLE", missing: [], reasons };

  const checks = [];
  if (number(metrics.verifyInstructions)) {
    checks.push({
      metric: "verifyInstructions",
      value: metrics.verifyInstructions,
      threshold: PREREGISTERED_THRESHOLDS.maxVerifyInstructions,
      ok: metrics.verifyInstructions <= PREREGISTERED_THRESHOLDS.maxVerifyInstructions,
    });
  }
  if (number(metrics.verifyGas)) {
    checks.push({ metric: "verifyGas", value: metrics.verifyGas, threshold: PREREGISTERED_THRESHOLDS.maxVerifyGas, ok: metrics.verifyGas <= PREREGISTERED_THRESHOLDS.maxVerifyGas });
  }
  if (number(metrics.proofBytes)) {
    checks.push({ metric: "proofBytes", value: metrics.proofBytes, threshold: PREREGISTERED_THRESHOLDS.maxProofBytes, ok: metrics.proofBytes <= PREREGISTERED_THRESHOLDS.maxProofBytes });
  }
  if (number(metrics.proverMs)) {
    checks.push({ metric: "proverMs", value: metrics.proverMs, threshold: PREREGISTERED_THRESHOLDS.maxProverMs, ok: metrics.proverMs <= PREREGISTERED_THRESHOLDS.maxProverMs });
  }
  if (number(metrics.verifierMs)) {
    checks.push({ metric: "verifierMs", value: metrics.verifierMs, threshold: PREREGISTERED_THRESHOLDS.maxVerifierMs, ok: metrics.verifierMs <= PREREGISTERED_THRESHOLDS.maxVerifierMs });
  }
  if (checks.length === 0) return { id: row.id, verdict: "UNTRACEABLE", missing: [], reasons: ["no metric is present to judge"] };

  const failed = checks.filter((check) => !check.ok);
  return {
    id: row.id,
    verdict: failed.length === 0 ? "ACCEPT" : "REJECT",
    missing: [],
    reasons: failed.map((check) => `${check.metric} ${check.value} exceeds the pre-registered ${check.threshold}`),
    checks,
  };
}

/** Only a direct invocation parses arguments; importing this file must be inert. */
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
const args = isMain ? process.argv.slice(2) : [];

if (isMain && (args.length === 0 || args.includes("--help") || args.includes("-h"))) {
  console.error(
    [
      "node scripts/zk-measure-harness.mjs --template [--out <file>]",
      "node scripts/zk-measure-harness.mjs --judge <rows.json> [--json]",
      "",
      "The template has one row per (family, chain, proof system) and every cell is null.",
      "A row is judged only against the thresholds pre-registered in",
      "research/zk/measurement-preregistration-v0.1.md.",
      "Exit 0 = judged, 1 = an untraceable/incomplete row, 2 = usage.",
    ].join("\n"),
  );
  process.exit(2);
}

if (isMain && args.includes("--template")) {
  const outIndex = args.indexOf("--out");
  const outPath = outIndex >= 0 ? args[outIndex + 1] : null;
  const rows = templateRows();
  const corpus = {
    schema: "CG-ZK-1-MEASUREMENTS/0.1",
    status: "NOT_MEASURED",
    zkClaim: "NONE",
    proofBackend: "NOT_BUILT",
    thresholds: PREREGISTERED_THRESHOLDS,
    systems: proofSystemRegistry(),
    note: "Every metric is null on purpose: there is no circuit, prover or verifier to measure. A filled row must carry its environment block and the command that produced it.",
    rows,
  };
  const text = `${JSON.stringify(corpus, null, 2)}\n`;
  if (outPath) {
    writeFileSync(resolve(outPath), text);
    process.stdout.write(`ZK-MEASURE: wrote ${outPath} (${rows.length} rows, all null)\n`);
  } else {
    process.stdout.write(text);
  }
  process.exitCode = 0;
} else if (isMain && args.includes("--judge")) {
  const input = args[args.indexOf("--judge") + 1];
  if (!input) {
    console.error("zk-measure-harness: --judge needs a rows file");
    process.exit(2);
  }
  const parsed = JSON.parse(readFileSync(resolve(input), "utf8"));
  const rows = Array.isArray(parsed) ? parsed : parsed.rows;
  if (!Array.isArray(rows)) {
    console.error("zk-measure-harness: the file carries no rows array");
    process.exit(2);
  }
  const verdicts = rows.map(judgeRow);
  const blocked = verdicts.filter((v) => v.verdict === "INCOMPLETE" || v.verdict === "UNTRACEABLE");
  const report = {
    schema: "CG-ZK-1-MEASUREMENTS/0.1",
    thresholds: PREREGISTERED_THRESHOLDS,
    counts: {
      rows: verdicts.length,
      accept: verdicts.filter((v) => v.verdict === "ACCEPT").length,
      reject: verdicts.filter((v) => v.verdict === "REJECT").length,
      notMeasured: verdicts.filter((v) => v.verdict === "NOT_MEASURED").length,
      blocked: blocked.length,
    },
    verdicts,
  };
  if (args.includes("--json")) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else {
    for (const verdict of verdicts) process.stdout.write(`${verdict.verdict.padEnd(13)} ${verdict.id}${verdict.reasons.length ? `  — ${verdict.reasons.join("; ")}` : ""}\n`);
    process.stdout.write(`ZK-MEASURE: ${report.counts.rows} rows · ${report.counts.accept} accept · ${report.counts.reject} reject · ${report.counts.notMeasured} not measured · ${report.counts.blocked} blocked\n`);
  }
  process.exitCode = blocked.length > 0 ? 1 : 0;
} else if (isMain) {
  console.error(`zk-measure-harness: unknown argument ${JSON.stringify(args[0])}`);
  process.exit(2);
}
