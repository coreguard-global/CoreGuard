#!/usr/bin/env node
/**
 * Technical Proof Package builder (offline, deterministic).
 *
 * Runs the execution-risk benchmark and the prepared payment-assurance pilot
 * case, hashes source files and artifacts, and writes a self-describing
 * package. No network call, no deployment and no external audit claim is made.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Hex } from "../packages/execution-trust/crypto.mjs";
import { runBenchmark } from "../benchmarks/execution-risk/run.mjs";
import { writePilotPackage } from "./execution-trust-pilot.mjs";

const SOURCE_FILES = [
  "packages/execution-trust/crypto.mjs",
  "packages/execution-trust/records.mjs",
  "packages/execution-trust/lock.mjs",
  "packages/execution-trust/atomic-log.mjs",
  "packages/execution-trust/unknown.mjs",
  "packages/execution-trust/verifier.mjs",
  "packages/execution-trust/engine.mjs",
  "packages/execution-trust/distributed-replay.mjs",
  "packages/execution-trust/timestamps.mjs",
  "packages/execution-trust/server.mjs",
  "packages/execution-trust/verify-cli.mjs",
  "examples/execution-trust/verify-bundle.mjs",
  "examples/execution-trust/verify-pilot-evidence.mjs",
  "examples/execution-trust/demo.mjs",
  "test/contract/EvidenceRegistryV4.invariant.t.sol",
  "test/execution-trust/core.test.mjs",
  "test/execution-trust/lock-multiprocess.test.mjs",
  "test/execution-trust/adversarial.test.mjs",
  "test/execution-trust/api-integration.test.mjs",
  "test/execution-trust/pilot-package.test.mjs",
  "test/execution-trust/timestamps.test.mjs",
  "benchmarks/execution-risk/run.mjs",
  "benchmarks/execution-risk/results.json",
  "scripts/execution-trust-pilot.mjs",
  "scripts/execution-trust-proof.mjs",
  "examples/execution-trust/pilot-case.json",
];

const PILOT_ARTIFACTS = [
  "README.md",
  "bundle.json",
  "pilot-manifest.json",
  "report.json",
  "report.md",
  "verification-package.json",
  "verification-standalone.json",
];

export async function buildProofPackage({ outDir }) {
  if (typeof outDir !== "string" || outDir.length === 0) {
    throw new Error("--out <dir> is required");
  }
  mkdirSync(outDir, { recursive: true });
  const benchmark = await runBenchmark();
  const caseData = JSON.parse(readFileSync("examples/execution-trust/pilot-case.json", "utf8"));
  const pilotDir = join(outDir, "pilot");
  const { report: pilot } = await writePilotPackage(caseData, pilotDir);

  const benchmarkText = `${JSON.stringify(benchmark, null, 2)}\n`;
  const pilotText = `${JSON.stringify(pilot, null, 2)}\n`;
  writeFileSync(join(outDir, "benchmark.json"), benchmarkText, "utf8");
  writeFileSync(join(outDir, "pilot-report.json"), pilotText, "utf8");

  const artifactDigests = {
    "benchmark.json": `sha256:${sha256Hex(benchmarkText)}`,
    "pilot-report.json": `sha256:${sha256Hex(pilotText)}`,
  };
  for (const name of PILOT_ARTIFACTS) {
    const relative = `pilot/${name}`;
    artifactDigests[relative] = `sha256:${sha256Hex(readFileSync(join(pilotDir, name)))}`;
  }

  const sourceDigests = {};
  for (const file of SOURCE_FILES) {
    sourceDigests[file] = `sha256:${sha256Hex(readFileSync(file))}`;
  }
  const manifest = {
    protocol: "CG-ET/1:TECHNICAL-PROOF-PACKAGE",
    version: 1,
    scope: "Offline source-level technical proof for Independent Execution Trust Infrastructure.",
    artifacts: artifactDigests,
    sourceDigests,
    summary: {
      benchmarkTotal: benchmark.summary.total,
      benchmarkPassed: benchmark.summary.passed,
      benchmarkFailed: benchmark.summary.failed,
      pilotCaseId: pilot.caseId,
      pilotStatus: pilot.status,
      pilotAcceptancePassed: Object.values(pilot.acceptance).filter(Boolean).length,
      pilotAcceptanceTotal: Object.keys(pilot.acceptance).length,
      pilotBundleRecords: pilot.metrics.recordsInBundle,
      pilotIndependentVerifierOk:
        pilot.verification.packageVerifier.ok === true &&
        pilot.verification.standaloneVerifier.ok === true &&
        pilot.verification.standaloneCli.ok === true,
      foundrySuite: "test/contract/EvidenceRegistryV4.invariant.t.sol",
    },
    reproduce: {
      nodeTests: "npm test",
      foundryTests: "forge test --match-path \"test/contract/*\"",
      benchmark: "node benchmarks/execution-risk/run.mjs --check",
      pilot: "node scripts/execution-trust-pilot.mjs --case examples/execution-trust/pilot-case.json --out <pilot-dir>",
      independentVerifyPilot: "node examples/execution-trust/verify-pilot-evidence.mjs --dir <pilot-dir>",
      independentVerifyBundle: "node examples/execution-trust/verify-bundle.mjs --bundle <pilot-dir>/bundle.json",
    },
    boundaries: {
      networkCall: "NOT_PERFORMED",
      deployment: "NOT_DEPLOYED",
      externalAudit: "NOT_PERFORMED",
      externalPilot: "NOT_PERFORMED",
      paidPilot: "NOT_PERFORMED",
      verifiedNotSafe: true,
    },
    limits: [
      "Foundry tests are reproduced by the contracts CI job and the command above; this Node script does not execute forge.",
      "The benchmark is an offline reference benchmark, not a vendor or blockchain performance comparison.",
      "The prepared pilot case uses synthetic data and a public deterministic fixture signing key; no customer data or customer pilot is included.",
      "No independent third-party security audit has been performed.",
      "VERIFIED != SAFE: valid evidence proves chain integrity and bindings, not payment safety or settlement finality.",
    ],
  };
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  writeFileSync(join(outDir, "manifest.json"), manifestText, "utf8");
  return manifest;
}

async function main() {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf("--out");
  const outDir = outIdx >= 0 ? args[outIdx + 1] : null;
  if (!outDir) {
    console.error("usage: node scripts/execution-trust-proof.mjs --out <dir>");
    process.exitCode = 2;
    return;
  }
  const manifest = await buildProofPackage({ outDir });
  console.log(JSON.stringify(manifest, null, 2));
  process.exitCode =
    manifest.summary.benchmarkFailed === 0 &&
    manifest.summary.pilotStatus === "PILOT_REPORT_READY" &&
    manifest.summary.pilotIndependentVerifierOk === true
      ? 0
      : 1;
}

if (process.argv[1] && process.argv[1].endsWith("execution-trust-proof.mjs")) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack || error.message : String(error));
    process.exitCode = 1;
  });
}
