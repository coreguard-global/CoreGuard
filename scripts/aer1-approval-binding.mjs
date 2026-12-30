#!/usr/bin/env node
/**
 * aer1-approval-binding.mjs — verify one AER-1 Approval-Binding Profile v1 chain
 * or a directory of test vectors.
 *
 * Usage:
 *   node scripts/aer1-approval-binding.mjs <vectorDir> [--decision <decision.json>] [--json]
 *   node scripts/aer1-approval-binding.mjs --vectors <root> [--json]
 *
 * --decision binds a CoreGuard authorization decision record to the chain root:
 * the decision must be a canonical, non-fixture, verdict-allow CoreGuard record
 * that authorizes exactly the offer's committed tool call for the party the
 * offer names, issued at or before the offer. A mismatch fails the chain.
 *
 * Exit for a single chain:
 *   0 CHAIN VERIFIED
 *   1 CHAIN VERIFICATION FAILED
 *   2 REJECTED: <reason> (or usage/input error)
 * For --vectors: 0 only when every vector lands on its expected outcome.
 */

import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

import { verifyApprovalChain, verifyVectorDirectory } from "../packages/agent-commerce/aer1-approval-binding.mjs";

const RECORD_FILES = Object.freeze({
  offer: "offer.json",
  acceptance: "acceptance.json",
  execution: "execution.json",
  packet: "packet.json",
});

function readJson(path) {
  try {
    return { ok: true, value: JSON.parse(readFileSync(path, "utf8")) };
  } catch (error) {
    return { ok: false, error: error.code === "ENOENT" ? "missing file" : error.message };
  }
}

function loadVector(dir) {
  const records = {};
  const loadErrors = [];
  for (const [name, file] of Object.entries(RECORD_FILES)) {
    const path = join(dir, file);
    const result = readJson(path);
    if (result.ok) records[name] = result.value;
    else if (result.error !== "missing file") loadErrors.push(`${file}: ${result.error}`);
  }
  if (loadErrors.length > 0) return { records, loadErrors };
  const expected = readJson(join(dir, "expected.json"));
  return { records, loadErrors, expected: expected.ok ? expected.value : null };
}

function printReport(report, { json = false } = {}) {
  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  for (const check of report.checks) {
    console.log(`[${check.ok ? "PASS" : "FAIL"}] ${check.name}: ${check.detail}`);
  }
  console.log();
  console.log("NOT PROVEN by a verified chain, stated plainly:");
  console.log("- It does not prove the work was correct. A verifiable receipt proves the");
  console.log("  saved record was not changed after it was issued, nothing more.");
  console.log("- It does not prove the offer's terms were wise, or that the counterparty's");
  console.log("  own policy was followed. The acceptance proves an acceptance record");
  console.log("  exists and was not changed; the policy behind it is the counterparty's.");
  console.log("- It does not prove who operated either system. The identifiers in the");
  console.log("  records are producer-asserted; binding them to a key is the job of the");
  console.log("  AER-1 attribution profile, not of this profile.");
  console.log("- It carries no proof that any money moved, and created_at values are");
  console.log("  checked for form and order only, not for truth.");
  console.log();
  console.log(`OUTCOME: ${report.outcome}`);
}

function failInput(message) {
  console.error(`aer1-approval-binding: ${message}`);
  process.exit(2);
}

const args = process.argv.slice(2);
if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
  console.log([
    "node scripts/aer1-approval-binding.mjs <vectorDir> [--decision <decision.json>] [--json]",
    "node scripts/aer1-approval-binding.mjs --vectors <root> [--json]",
    "",
    "Exit: 0 CHAIN VERIFIED · 1 CHAIN VERIFICATION FAILED · 2 REJECTED or input error",
  ].join("\n"));
  process.exit(args.length === 0 ? 2 : 0);
}

let vectorsRoot = null;
let vectorDir = null;
let decisionPath = null;
let asJson = false;
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === "--vectors") vectorsRoot = args[++i] ?? null;
  else if (arg === "--decision") decisionPath = args[++i] ?? null;
  else if (arg === "--json") asJson = true;
  else if (arg.startsWith("--")) failInput(`unknown argument ${JSON.stringify(arg)}`);
  else if (vectorDir === null) vectorDir = arg;
  else failInput(`one vector directory at a time (got ${JSON.stringify(arg)})`);
}

if (vectorsRoot !== null && decisionPath !== null) {
  failInput("--decision applies to one chain; it cannot be combined with --vectors");
}
let decisionBytes;
if (decisionPath !== null) {
  try {
    decisionBytes = readFileSync(resolve(decisionPath));
  } catch (error) {
    failInput(`cannot read decision record ${resolve(decisionPath)}: ${error.message}`);
  }
}

if (vectorsRoot !== null) {
  const root = resolve(vectorsRoot);
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  } catch (error) {
    failInput(`cannot read vectors root ${root}: ${error.message}`);
  }
  const rows = [];
  let failed = 0;
  for (const name of entries) {
    const dir = join(root, name);
    const loaded = loadVector(dir);
    if (loaded.loadErrors?.length) {
      failed += 1;
      rows.push({ vector: name, outcome: "LOAD ERROR", expected: null, matches: false, errors: loaded.loadErrors });
      continue;
    }
    const expected = loaded.expected?.expected_outcome ?? null;
    const report = verifyVectorDirectory(loaded.records, expected);
    if (report.expectedMatches !== true) failed += 1;
    rows.push({
      vector: name,
      outcome: report.outcome,
      expected,
      matches: report.expectedMatches === true,
      exitCode: report.exitCode,
      checks: report.checks,
    });
  }
  if (asJson) console.log(JSON.stringify({ vectors: rows.length, failed, rows }, null, 2));
  else {
    for (const row of rows) {
      console.log(`${row.matches ? "MATCH" : "MISMATCH"} ${row.vector}: expected ${row.expected ?? "(none)"} -> ${row.outcome}`);
    }
    console.log(`VECTORS: ${rows.length - failed}/${rows.length} outcomes as expected`);
  }
  process.exit(failed === 0 && rows.length > 0 ? 0 : 1);
}

if (vectorDir === null) failInput("a vector directory or --vectors <root> is required");
const loaded = loadVector(resolve(vectorDir));
if (loaded.loadErrors?.length) failInput(`invalid JSON: ${loaded.loadErrors.join("; ")}`);
const report = verifyApprovalChain(loaded.records, decisionBytes === undefined ? {} : { decisionBytes });
printReport(report, { json: asJson });
process.exit(report.exitCode);
