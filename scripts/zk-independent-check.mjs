#!/usr/bin/env node
/**
 * zk-independent-check.mjs — run the independent Python binding-layer
 * implementation against the committed CG-ZK/1 conformance corpus.
 *
 * The corpus names the contract: reproduce every recorded verdict and digest
 * exactly, and report any disagreement as a finding. This runner locates a
 * Python 3 interpreter, executes the clean-room implementation, and turns its
 * JSON report into one PASS/FAIL line.
 *
 * Usage:
 *   node scripts/zk-independent-check.mjs [--json]
 *
 * Exit: 0 = every verify vector agrees, 1 = divergence or no Python 3,
 *       2 = unexpected runner error.
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const IMPL = join(REPO, "conformance", "independent", "python", "cgzk_binding.py");
const CORPUS = join(REPO, "conformance", "vectors.v0.1.json");

function findPython() {
  for (const candidate of ["python3", "python"]) {
    const probe = spawnSync(candidate, ["--version"], { encoding: "utf8" });
    if (probe.status === 0) return candidate;
  }
  return null;
}

/** Exported for tests: runs the implementation and returns the parsed report. */
export function runIndependentCheck() {
  if (!existsSync(IMPL)) return { ok: false, code: "IMPL_MISSING", reason: "independent implementation is missing" };
  const python = findPython();
  if (!python) return { ok: false, code: "PYTHON_MISSING", reason: "no python3 interpreter is available" };
  const run = spawnSync(python, [IMPL, "--corpus", CORPUS, "--json"], { cwd: REPO, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (run.status !== 0 && !run.stdout) {
    return { ok: false, code: "RUN_FAILED", reason: `python exited ${run.status}: ${run.stderr || ""}`.trim() };
  }
  let report;
  try {
    report = JSON.parse(run.stdout);
  } catch (error) {
    return { ok: false, code: "PARSE_FAILED", reason: `report is not JSON: ${error.message}` };
  }
  const agree = report.verifyAgreed === report.verifyVectors && report.verifyVectors >= 8 && report.divergences.length === 0;
  return { ok: agree, code: agree ? "AGREE" : "DIVERGENCE", report };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  try {
    const out = runIndependentCheck();
    if (process.argv.includes("--json")) {
      process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
    } else if (out.ok) {
      process.stdout.write(`ZK-INDEPENDENT: PASS (${out.report.verifyAgreed}/${out.report.verifyVectors} verify vectors agree; implementation ${out.report.implementation}; scope: ${out.report.scope})\n`);
    } else {
      process.stderr.write(`ZK-INDEPENDENT: FAIL (${out.code}) — ${out.reason ?? ""}\n`);
      for (const row of out.report?.divergences ?? []) process.stderr.write(`  ${row.id}: ${row.mismatches.join("; ")}\n`);
    }
    process.exitCode = out.ok ? 0 : 1;
  } catch (error) {
    process.stderr.write(`ZK-INDEPENDENT: ERROR ${error.stack || error.message}\n`);
    process.exitCode = 2;
  }
}
