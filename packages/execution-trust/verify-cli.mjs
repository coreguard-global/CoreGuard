#!/usr/bin/env node
/**
 * Independent verifier CLI for CG-ET/1 bundles.
 * Offline only: reads a JSON bundle and verifies signatures and bindings.
 * Optional flags verify a witness timestamp proof.
 */

import { readFileSync } from "node:fs";
import { verifyBundle } from "./verifier.mjs";

function parseArgs(argv) {
  const args = {
    bundle: null,
    out: null,
    requireTimestamp: false,
    witnessRegistry: null,
    now: null,
    deadline: null,
    required: null,
    maxClockSkew: null,
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--bundle") args.bundle = argv[++i];
    else if (argv[i] === "--out") args.out = argv[++i];
    else if (argv[i] === "--require-timestamp") args.requireTimestamp = true;
    else if (argv[i] === "--witness-registry") args.witnessRegistry = argv[++i];
    else if (argv[i] === "--now") args.now = Number(argv[++i]);
    else if (argv[i] === "--deadline") args.deadline = Number(argv[++i]);
    else if (argv[i] === "--required") args.required = Number(argv[++i]);
    else if (argv[i] === "--max-clock-skew") args.maxClockSkew = Number(argv[++i]);
    else if (argv[i] === "--help" || argv[i] === "-h") args.help = true;
  }
  return args;
}

function usage() {
  return [
    "usage: node packages/execution-trust/verify-cli.mjs --bundle <bundle.json> [options]",
    "",
    "options:",
    "  --out <result.json>          write the JSON result to a file",
    "  --require-timestamp          fail when the bundle has no timestampProof",
    "  --witness-registry <file>    external witness registry JSON (overrides the embedded one)",
    "  --now <unix-seconds>         verifier clock for timestamp freshness",
    "  --deadline <unix-seconds>    latest acceptable timestamp proof issuance time",
    "  --required <n>               minimum distinct witnesses required",
    "  --max-clock-skew <seconds>   allowed future clock skew (default 60)",
  ].join("\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.bundle) {
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  let bundle;
  let witnessRegistry;
  try {
    bundle = JSON.parse(readFileSync(args.bundle, "utf8"));
    if (args.witnessRegistry) {
      witnessRegistry = JSON.parse(readFileSync(args.witnessRegistry, "utf8"));
    }
  } catch (error) {
    console.log(JSON.stringify({ ok: false, verdict: "INVALID", errors: [{ code: "BUNDLE_UNREADABLE", message: error instanceof Error ? error.message : String(error) }] }, null, 2));
    process.exitCode = 1;
    return;
  }
  const options = {};
  if (args.requireTimestamp) options.requireTimestamp = true;
  if (witnessRegistry !== undefined) options.witnessRegistry = witnessRegistry;
  if (args.now !== null) options.now = args.now;
  if (args.deadline !== null) options.timestampDeadline = args.deadline;
  if (args.required !== null) options.requiredWitnesses = args.required;
  if (args.maxClockSkew !== null) options.maxClockSkew = args.maxClockSkew;
  const result = verifyBundle(bundle, options);
  const text = `${JSON.stringify(result, null, 2)}\n`;
  if (args.out) {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(args.out, text, "utf8");
  }
  process.stdout.write(text);
  process.exitCode = result.ok ? 0 : 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
