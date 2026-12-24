#!/usr/bin/env node
/**
 * combine-test-shards.mjs — the shard total is the suite total.
 *
 * `scripts/run-tests.mjs --shard k/n --json out.json` writes one summary per
 * shard. This script refuses a run where any shard failed, where a shard is
 * missing, or where the shards' pass+skip sum does not equal
 * docs/state-snapshot.json#testsTotal. A shard that silently matched nothing
 * (the [C44] class) therefore cannot pass the combine.
 *
 * Usage: node scripts/combine-test-shards.mjs <dir> <snapshot> <expected-shards>
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export function combine(shards, expected, testsTotal) {
  const errors = [];
  if (shards.length !== expected) errors.push(`expected ${expected} shard summaries, found ${shards.length}`);
  let pass = 0, skipped = 0, tests = 0, fail = 0;
  for (const s of shards) {
    if (!s || typeof s !== "object") { errors.push("a shard summary is not an object"); continue; }
    if (s.fail !== 0 || s.exitCode !== 0) errors.push(`shard ${s.shard ?? "?"} failed (fail=${s.fail}, exit=${s.exitCode})`);
    for (const k of ["pass", "skipped", "tests"]) {
      if (!Number.isInteger(s[k])) errors.push(`shard ${s.shard ?? "?"} has no integer ${k}`);
    }
    pass += Number(s.pass || 0);
    skipped += Number(s.skipped || 0);
    tests += Number(s.tests || 0);
    fail += Number(s.fail || 0);
  }
  if (fail !== 0) errors.push(`combined fail=${fail}`);
  if (Number.isInteger(testsTotal)) {
    if (pass + skipped !== testsTotal) errors.push(`pass+skip=${pass + skipped} but snapshot testsTotal=${testsTotal}`);
    if (tests !== testsTotal) errors.push(`reported tests=${tests} but snapshot testsTotal=${testsTotal}`);
  }
  return { ok: errors.length === 0, pass, skipped, tests, fail, shards: shards.length, errors };
}

function collect(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collect(p));
    else if (entry.name.endsWith(".json")) out.push(JSON.parse(readFileSync(p, "utf8")));
  }
  return out;
}

const invoked = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) {
  const [dir, snapshotPath, expectedArg] = process.argv.slice(2);
  if (!dir || !snapshotPath) {
    console.error("usage: node scripts/combine-test-shards.mjs <dir> <snapshot> <expected-shards>");
    process.exit(2);
  }
  const expected = Number(expectedArg || 8);
  let testsTotal = NaN;
  try { testsTotal = JSON.parse(readFileSync(snapshotPath, "utf8")).testsTotal; }
  catch (e) { console.error(`COMBINE: cannot read ${snapshotPath}: ${e.message}`); process.exit(2); }
  const result = combine(collect(dir), expected, testsTotal);
  const line = `COMBINE: ${result.ok ? "OK" : "FAIL"} — ${result.shards} shards · tests ${result.tests} · pass ${result.pass} · skip ${result.skipped} · fail ${result.fail} · snapshot ${testsTotal}`;
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const { appendFileSync } = await import("node:fs");
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${line}\n`);
  }
  if (!result.ok) {
    for (const e of result.errors) console.error(`  - ${e}`);
    process.exit(1);
  }
}
