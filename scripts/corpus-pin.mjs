#!/usr/bin/env node
/**
 * corpus-pin.mjs — apply CG-CORPUS-PIN/1 to two records.
 *
 * Answers one question a verifier stack pin has to answer out loud: when a
 * pinned corpus head moves, does the pin still hold? The rule is in
 * `packages/agent-commerce/corpus-pin.mjs`; this file only reads two JSON
 * records and prints the verdict.
 *
 * Usage:
 *   node scripts/corpus-pin.mjs --pinned <record.json> --observed <record.json> [--json] [--out <file>]
 *
 * Each record carries `{head, manifest_sha256, vectors_sha256, rows_sha256}`
 * (the annex's `verification.corpus` shape, or a file that contains one).
 *
 * Exit: 0 = the pin stands (unchanged, or head moved with identical data)
 *       1 = data changed; a new pin and a new replay are required
 *       2 = a digest is missing or malformed; incomparable is not a pass
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  compareCorpusPin,
  formatCorpusPinVerdict,
} from "../packages/agent-commerce/corpus-pin.mjs";

function usage(code = 2) {
  const out = code === 0 ? console.log : console.error;
  out(
    [
      "node scripts/corpus-pin.mjs --pinned <record.json> --observed <record.json> [--json] [--out <file>]",
      "",
      "  --pinned    the corpus record a verifier already pins",
      "  --observed  the corpus record just read",
      "  --json      print the CG-CORPUS-PIN/1 verdict as JSON",
      "  --out       also write the verdict to this path",
      "",
      "Exit 0 = pin stands, 1 = data changed (repin + replay), 2 = incomparable.",
    ].join("\n"),
  );
  process.exit(code);
}

/** Read a JSON record, unwrapping `verification.corpus` when present. */
function readRecord(path) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(resolve(path), "utf8"));
  } catch (error) {
    console.error(`corpus-pin: ${path}: ${error.message}`);
    process.exit(2);
  }
  if (parsed && typeof parsed === "object" && parsed.corpus && typeof parsed.corpus === "object") {
    return parsed.corpus;
  }
  if (parsed && typeof parsed === "object" && parsed.verification && parsed.verification.corpus) {
    return parsed.verification.corpus;
  }
  return parsed;
}

const args = process.argv.slice(2);
if (args.length === 0 || args.includes("--help") || args.includes("-h")) usage(args.length === 0 ? 2 : 0);

let pinnedPath = null;
let observedPath = null;
let asJson = false;
let outPath = null;

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === "--pinned") pinnedPath = args[++i];
  else if (arg === "--observed") observedPath = args[++i];
  else if (arg === "--json") asJson = true;
  else if (arg === "--out") outPath = args[++i];
  else {
    console.error(`corpus-pin: unknown argument ${JSON.stringify(arg)}`);
    usage(2);
  }
}

if (!pinnedPath || !observedPath) {
  console.error("corpus-pin: --pinned and --observed are both required");
  usage(2);
}

const verdict = compareCorpusPin(readRecord(pinnedPath), readRecord(observedPath));

if (outPath) writeFileSync(resolve(outPath), `${JSON.stringify(verdict, null, 2)}\n`);
if (asJson) console.log(JSON.stringify(verdict, null, 2));
else {
  console.log(formatCorpusPinVerdict(verdict));
  for (const reason of verdict.reasons) console.log(`  reason    ${reason}`);
  for (const limit of verdict.limits) console.log(`  limit     ${limit}`);
}

process.exit(verdict.exitCode);
