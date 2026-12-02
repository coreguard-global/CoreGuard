#!/usr/bin/env node
/**
 * state-repin.mjs — keep the canonical snapshot and every derived surface in
 * lock-step, automatically.
 *
 *   --write       (default) re-measure the tree, rewrite the snapshot, then
 *                 regenerate numbers/claims/passport/dashboard and sync every
 *                 public doc number. Prints the files to commit; never commits.
 *   --anchor-only rewrite only gitCommit + measuredAtUtc (fast; used by the
 *                 post-merge hook when a squash merge orphaned the anchor)
 *   --check       verify the snapshot + public numbers + doc facts; exit 1 on
 *                 any drift (CI and pre-push gate)
 *
 * Usage: node scripts/state-repin.mjs [--write|--anchor-only|--check]
 * Exit: 0 clean/written, 1 drift, 2 usage/error.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const SNAPSHOT = join(REPO, "docs", "state-snapshot.json");
const mode = process.argv.slice(2)[0] ?? "--write";
if (!["--write", "--anchor-only", "--check"].includes(mode)) {
  console.error("usage: node scripts/state-repin.mjs [--write|--anchor-only|--check]");
  process.exit(2);
}

const run = (args, opts = {}) => spawnSync(process.execPath, args, { cwd: REPO, encoding: "utf8", ...opts });
function fail(msg, code = 1) {
  console.error(`STATE-REPIN: ${msg}`);
  process.exit(code);
}

if (mode === "--anchor-only") {
  const snap = JSON.parse(readFileSync(SNAPSHOT, "utf8"));
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: REPO, encoding: "utf8" }).stdout.trim();
  snap.gitCommit = head;
  snap.measuredAtUtc = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  writeFileSync(SNAPSHOT, JSON.stringify(snap, null, 2) + "\n", "utf8");
  console.log(`STATE-REPIN: anchor -> ${head.slice(0, 8)} (fast path; run \`npm run state:repin\` to re-measure)`);
  process.exit(0);
}

if (mode === "--check") {
  const steps = [
    ["snapshot", [join(REPO, "scripts", "current-state.mjs"), "--check"]],
    ["public-numbers", [join(REPO, "scripts", "public-numbers.mjs"), "--check"]],
    ["doc-numbers", [join(REPO, "scripts", "sync-doc-numbers.mjs"), "--check"]],
    ["trust-center", [join(REPO, "scripts", "build-trust-center.mjs"), "--check"]],
  ];
  let bad = 0;
  for (const [name, args] of steps) {
    const r = run(args);
    const ok = r.status === 0;
    if (!ok) bad += 1;
    const line = (r.stdout || "").split("\n").find((l) => l.trim());
    console.log(`${ok ? "✔" : "✗"} ${name.padEnd(15)} ${ok ? "PASS" : "FAIL"}  ${(line || "").trim().slice(0, 120)}`);
    if (!ok && r.stderr) console.log(r.stderr.split("\n").slice(0, 4).join("\n"));
  }
  if (bad) fail(`${bad} surface(s) drifted — run \`npm run state:repin\` and commit the result`);
  console.log("STATE-REPIN: CHECK OK (snapshot · public numbers · doc facts)");
  process.exit(0);
}

// ---- --write ---------------------------------------------------------------
const snap = JSON.parse(readFileSync(SNAPSHOT, "utf8"));
const ti = process.argv.indexOf("--tests");
const tests = ti >= 0 ? Number(process.argv[ti + 1]) : Number(snap.testsTotal);
if (!Number.isInteger(tests)) fail("snapshot has no integer testsTotal — run npm test first, or pass --tests <n>", 2);
if (ti >= 0) {
  snap.testsTotal = tests;
  writeFileSync(SNAPSHOT, JSON.stringify(snap, null, 2) + "\n", "utf8");
}

// The docs contract executes `npm run claims:audit`, which compares the
// committed claims registry's derived numbers to the fresh snapshot. A suite
// count change makes that audit fail BEFORE the snapshot can be re-measured —
// pre-sync the registry so the measurement is not blocked by its own guard.
const pre = run([join(REPO, "scripts/ladder/claim-registry.mjs"), "--write"]);
if (pre.status !== 0) fail(`claims pre-sync failed:\n${pre.stdout}\n${pre.stderr}`);

console.log(`STATE-REPIN: re-measuring (tests=${tests}) ...`);
const write = run([join(REPO, "scripts", "current-state.mjs"), "--write", "--tests", String(tests)]);
if (write.status !== 0) fail(`current-state --write failed:\n${write.stdout}\n${write.stderr}`);

const regen = [
  ["public-numbers", "scripts/public-numbers.mjs", ["--write"]],
  ["claims", "scripts/ladder/claim-registry.mjs", ["--write"]],
  ["ladder:passport", "scripts/ladder/evidence-passport.mjs", ["--write"]],
  ["ladder:dashboard", "scripts/ladder/adoption-dashboard.mjs", ["--write"]],
  ["passport:v2", "scripts/passport-v2.mjs", ["--write"]],
  ["ladder:findings", "scripts/ladder/risk-findings.mjs", ["--write"]],
  ["ladder:reputation", "scripts/ladder/reputation.mjs", ["--write"]],
  ["trust-center", "scripts/build-trust-center.mjs", ["--write"]],
];
for (const [label, script, args] of regen) {
  const r = run([join(REPO, script), ...args]);
  if (r.status !== 0) fail(`${label} failed:\n${r.stdout}\n${r.stderr}`);
  console.log(`STATE-REPIN: ${label} OK`);
}

const sync = run([join(REPO, "scripts", "sync-doc-numbers.mjs"), "--write"]);
if (sync.status !== 0) fail(`sync-doc-numbers failed:\n${sync.stdout}\n${sync.stderr}`);
console.log("STATE-REPIN: doc numbers synced");

const status = spawnSync("git", ["status", "--short"], { cwd: REPO, encoding: "utf8" }).stdout.trim();
console.log(status ? `STATE-REPIN: changed files:\n${status}\nCommit these with your merge.` : "STATE-REPIN: no changes");
process.exit(0);
