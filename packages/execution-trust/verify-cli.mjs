#!/usr/bin/env node
/**
 * Independent verifier CLI for CG-ET/1 bundles.
 * Offline only: reads a JSON bundle and verifies signatures and bindings.
 */

import { readFileSync } from "node:fs";
import { verifyBundle } from "./verifier.mjs";

function parseArgs(argv) {
  const args = { bundle: null, out: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--bundle") args.bundle = argv[++i];
    else if (argv[i] === "--out") args.out = argv[++i];
    else if (argv[i] === "--help" || argv[i] === "-h") args.help = true;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.bundle) {
    console.error("usage: node packages/execution-trust/verify-cli.mjs --bundle <bundle.json> [--out <result.json>]");
    process.exitCode = 2;
    return;
  }
  let bundle;
  try {
    bundle = JSON.parse(readFileSync(args.bundle, "utf8"));
  } catch (error) {
    console.log(JSON.stringify({ ok: false, verdict: "INVALID", errors: [{ code: "BUNDLE_UNREADABLE", message: error instanceof Error ? error.message : String(error) }] }, null, 2));
    process.exitCode = 1;
    return;
  }
  const result = verifyBundle(bundle);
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
