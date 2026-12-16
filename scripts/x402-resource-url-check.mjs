#!/usr/bin/env node
/**
 * x402-resource-url-check.mjs — run a resource.url whitespace fixture against
 * the policy in spec/x402-terms-canonicalization-v0.1.md, with no dependency on
 * any vendor adapter.
 *
 * The point of this file is independence: it is a third reader of the same
 * fixture, written from the prose, so two implementations agreeing can be told
 * apart from two copies of one implementation agreeing.
 *
 * The policy itself is NOT declared here — the trim set, the host-resolution
 * layer and the classification rule live in `spec/x402-resource-url-policy-v1.mjs`
 * and are imported, so this reader and §10 of the spec cannot drift apart
 * silently. `node scripts/x402-policy-sync.mjs` is the command that proves it.
 *
 * Usage:
 *   node scripts/x402-resource-url-check.mjs [--fixture <path>] [--json]
 *
 * Exit: 0 every row matched, 1 a row disagreed, 2 usage/read error.
 *
 * Output: a deterministic report (rows in fixture order, keys in a fixed
 * order) plus its own SHA-256, so two runs of this file can be compared byte for
 * byte the way the readers of the fixture compare theirs. The report carries
 * inputs and named outcomes only — not the Node runtime version — so the Node
 * 22 and Node 24 legs print the same bytes and the digest pins the policy, not
 * the interpreter that ran it.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { classify } from "../spec/x402-resource-url-policy-v1.mjs";

export { classify };

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const DEFAULT_FIXTURE = join(REPO, "spec", "x402-resource-url-whitespace-v1.json");

function main() {
  const args = process.argv.slice(2);
  const fi = args.indexOf("--fixture");
  const asJson = args.includes("--json");
  const path = fi >= 0 ? resolve(process.cwd(), args[fi + 1] ?? "") : DEFAULT_FIXTURE;
  if (!isAbsolute(path)) {
    console.error("x402-resource-url-check: fixture path must resolve");
    process.exit(2);
  }
  let fixture;
  try {
    fixture = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    console.error(`x402-resource-url-check: cannot read fixture ${path}: ${e.message}`);
    process.exit(2);
  }
  if (!Array.isArray(fixture.rows) || fixture.rows.length === 0) {
    console.error("x402-resource-url-check: fixture has no rows — refusing to report a green over nothing");
    process.exit(2);
  }

  const rows = [];
  const failures = [];
  for (const row of fixture.rows) {
    const actual = classify(row.resource);
    rows.push({ id: row.id, ...actual });
    for (const [key, expected] of Object.entries(row.expected ?? {})) {
      if (actual[key] !== expected) {
        failures.push({ id: row.id, field: key, expected, actual: actual[key] });
      }
    }
  }

  const failedIds = new Set(failures.map((f) => f.id));
  const report = {
    fixture_version: fixture.version,
    rows,
    passed: rows.length - failedIds.size,
    failed: failedIds.size,
  };
  const encoded = JSON.stringify(report, null, 2) + "\n";
  const digest = createHash("sha256").update(Buffer.from(encoded, "utf8")).digest("hex");

  if (asJson) {
    process.stdout.write(encoded);
  } else {
    for (const r of rows) {
      const tail = r.outcome === "bind" ? `${JSON.stringify(r.identity)}${r.layer ? ` [${r.layer}]` : ""}` : (r.code ?? "");
      console.log(`${failures.some((f) => f.id === r.id) ? "FAIL" : "ok  "} ${r.id.padEnd(38)} ${r.outcome.padEnd(7)} ${tail}`);
    }
    console.log(`\n${report.passed}/${rows.length} rows matched · report sha256 ${digest}`);
    console.log("Rows are inputs and named outcomes only. Matching is not a conformance, safety, or upstream-acceptance claim.");
  }
  if (failures.length) {
    console.error(JSON.stringify(failures, null, 2));
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
