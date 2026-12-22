#!/usr/bin/env node
/**
 * CG-FS/1 grant-scope FIRST_SEEN CLI — offline, deterministic, zero keys.
 *
 *   node packages/agent-commerce/first-seen-cli.mjs snapshot --tools tools.json --grant-id g-1 --out grant.json
 *   node packages/agent-commerce/first-seen-cli.mjs check --grant grant.json --tools current-tools.json [--json]
 *   node packages/agent-commerce/first-seen-cli.mjs self-check
 *
 * Exit codes for `check`: 0 MATCH, 2 FIRST_SEEN (re-consent required), 1 invalid/usage.
 */

import { readFileSync, writeFileSync } from "node:fs";
import {
  FIRST_SEEN_SPEC,
  createGrantSnapshot,
  verifyGrantFirstSeen,
  selfCheck,
} from "./first-seen.mjs";

const argv = process.argv.slice(2);
const command = argv[0] ?? "";

function flag(name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function readTools(path, label) {
  if (!path) throw new Error(`${label} path is required`);
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  if (Array.isArray(parsed)) return parsed;
  if (Array.isArray(parsed?.tools)) return parsed.tools;
  if (Array.isArray(parsed?.result?.tools)) return parsed.result.tools;
  throw new Error(`${label} must be a tools/list array, {tools:[...]} or a JSON-RPC tools/list response`);
}

function fail(message) {
  console.error(`FIRST-SEEN ERROR: ${message}`);
  process.exitCode = 1;
}

if (command === "snapshot") {
  try {
    const tools = readTools(flag("--tools"), "--tools");
    const grantId = flag("--grant-id");
    const made = createGrantSnapshot({ grantId, tools });
    if (!made.ok) {
      fail(`${made.code}: ${made.detail}`);
    } else {
      const out = flag("--out");
      const text = JSON.stringify(made.snapshot, null, 2) + "\n";
      if (out) {
        writeFileSync(out, text, "utf8");
        console.log(`GRANT SNAPSHOT ${made.snapshot.manifestDigest} (${made.snapshot.toolCount} tools) written: ${out}`);
      } else {
        process.stdout.write(text);
      }
    }
  } catch (err) {
    fail(err.message);
  }
} else if (command === "check") {
  try {
    const grantPath = flag("--grant");
    if (!grantPath) throw new Error("--grant path is required");
    const grant = JSON.parse(readFileSync(grantPath, "utf8"));
    const current = readTools(flag("--tools"), "--tools");
    const result = verifyGrantFirstSeen({ grant, current });
    if (!result.ok) {
      if (argv.includes("--json")) console.log(JSON.stringify(result, null, 2));
      else console.error(`FIRST-SEEN INVALID ${result.code}: ${result.detail}`);
      process.exitCode = 1;
    } else {
      if (argv.includes("--json")) {
        console.log(JSON.stringify(result, null, 2));
      } else if (result.verdict === "MATCH") {
        console.log(`FIRST-SEEN MATCH ${result.currentManifestDigest} (${result.toolCounts.current} tools)`);
      } else {
        const c = result.toolCounts;
        const named = result.changes
          ? `added=${c.added} removed=${c.removed} changed=${c.changed}`
          : "digest-only grant: changes not named";
        console.log(`FIRST-SEEN FIRST_SEEN — re-consent required (${named})`);
      }
      process.exitCode = result.requiresReconsent ? 2 : 0;
    }
  } catch (err) {
    fail(err.message);
  }
} else if (command === "self-check") {
  const check = selfCheck();
  console.log(`FIRST-SEEN SELF-CHECK ${check.passed}/${check.total} ${check.ok ? "PASS" : "FAIL"}`);
  process.exitCode = check.ok ? 0 : 1;
} else {
  console.error(
    `usage: first-seen-cli.mjs <snapshot|check|self-check> ...\n` +
    `  snapshot --tools <tools.json> --grant-id <id> [--out <grant.json>]\n` +
    `  check --grant <grant.json> --tools <tools.json> [--json]\n` +
    `  self-check\n` +
    `${FIRST_SEEN_SPEC}`,
  );
  process.exitCode = 1;
}
