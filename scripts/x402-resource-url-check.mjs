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
 * Usage:
 *   node scripts/x402-resource-url-check.mjs [--fixture <path>] [--json]
 *
 * Exit: 0 every row matched, 1 a row disagreed, 2 usage/read error.
 *
 * Output: a deterministic report (rows in fixture order, keys in a fixed
 * order) plus its own SHA-256, so two runs of this file can be compared byte for
 * byte the way the readers of the fixture compare theirs.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const DEFAULT_FIXTURE = join(REPO, "spec", "x402-resource-url-whitespace-v1.json");

// Unicode White_Space, 25 code points. Named, not inherited: three runtimes
// disagree at U+001C–U+001F (CPython adds them), U+FEFF (ECMAScript trims it)
// and U+0085 (ECMAScript keeps it), so importing a host trim would import a
// different spec in each language.
const WHITE_SPACE = new Set([
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0xa0, 0x1680,
  0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a,
  0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
]);

// Kept by the binder, refused one layer down at host resolution. Named here so a
// checker cannot silently promote them to a P0 veto (which would make it refuse
// values the spec binds) or drop them entirely (which would make it accept a URL
// no host resolves).
const HOST_RESOLUTION_ONLY = new Set([0x200b, 0xfeff]);

const trim = (s) => {
  const c = [...s];
  let i = 0, j = c.length;
  while (i < j && WHITE_SPACE.has(c[i].codePointAt(0))) i++;
  while (j > i && WHITE_SPACE.has(c[j - 1].codePointAt(0))) j--;
  return c.slice(i, j).join("");
};

/** The policy, in one place. Returns { outcome, identity?, code?, layer? }. */
export function classify(resource) {
  if (resource === undefined || resource === null || !("url" in resource)) {
    return { outcome: "absent", identity: "" };
  }
  const url = resource.url;
  if (url === null) return { outcome: "absent", identity: "" };
  if (typeof url !== "string") return { outcome: "veto", code: "P0_VETO: resource_not_string" };
  const id = trim(url);
  if (id.length === 0) return { outcome: "veto", code: "P0_VETO: url_empty_after_trim" };
  const invisible = [...id].some((ch) => HOST_RESOLUTION_ONLY.has(ch.codePointAt(0)));
  return invisible
    ? { outcome: "bind", identity: id, layer: "host_resolution", note: "kept by the binder; refusal belongs to host resolution" }
    : { outcome: "bind", identity: id };
}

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
    checkedWith: `x402-resource-url-check @ node ${process.version}`,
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

main();
