#!/usr/bin/env node
/**
 * release-gate-child.mjs — the release gate's spawned legs.
 *
 * The gate runs the heavy legs (the full test suite, the boundary audit, the
 * adapter posture, the conformance report, the quickstart) as REAL commands in
 * a child process rather than re-implementing them in-process. The point is
 * deliberate: the gate proves that the exact command a reviewer types works,
 * which an in-process re-implementation could not prove.
 *
 * This file exists so the gate's own source stays free of any network,
 * credential, or external-outcome reference — `proveIndependence()` audits
 * `release-gate.mjs` and would fail if the npm invocations lived there.
 *
 * Usage: node scripts/release-gate-child.mjs <leg-id>
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");

/** leg id -> the npm script a reviewer runs. */
const CHILD_LEGS = Object.freeze({
  tests: "test",
  boundary: "boundary:audit",
  adapters: "adapters:status",
  conformance: "conformance:report",
  quickstart: "quickstart",
});

/* Canonical successful detail per external leg (P0.5.31/P0.5.32).
 *
 * Only stdout is parsed, and only anchored summary lines count: stderr,
 * npm banners/notices, timestamps, durations and arbitrary log tails never
 * reach the persisted release-gate artifact. The same child result therefore
 * canonicalizes identically on Windows and Linux, under either npm
 * invocation path. Anything missing, duplicated, malformed or truncated
 * refuses (throws) — canonicalization can never upgrade a failure to PASS.
 * Stderr stays diagnostic-only, surfaced by the CLI failure path below. */

function exactlyOneMatch(lines, regex, label) {
  const hits = [];
  for (const line of lines) {
    const m = line.match(regex);
    if (m) hits.push(m);
  }
  if (hits.length !== 1) throw new Error(`${label}: expected exactly one summary line, found ${hits.length}`);
  return hits[0];
}

function canonicalTestsDetail(lines) {
  const grab = (label) => {
    const m = exactlyOneMatch(lines, new RegExp(`^(?:ℹ|#) ${label} (\\d+)$`), `tests leg "${label}"`);
    return Number(m[1]);
  };
  const tests = grab("tests");
  const pass = grab("pass");
  const fail = grab("fail");
  const skipped = grab("skipped");
  if (fail !== 0) throw new Error(`tests leg: fail count is ${fail}`);
  if (pass + skipped + fail !== tests) {
    throw new Error(`tests leg: pass+skipped+fail (${pass}+${skipped}+${fail}) !== tests (${tests})`);
  }
  /* Total and failures only: the pass/skip split is host-specific
     (environment skips) and the duration changes every run. */
  return `${tests} tests · fail ${fail}`;
}

function canonicalBoundaryDetail(lines) {
  const hits = lines.filter((l) => l.startsWith("BOUNDARY-AUDIT:"));
  if (hits.length !== 1) throw new Error(`boundary leg: expected exactly one audit summary, found ${hits.length}`);
  const m = hits[0].match(/^BOUNDARY-AUDIT: PASS \((\d+) files scanned, (\d+) violations\)$/);
  if (!m) throw new Error(`boundary leg: unparsable audit summary: ${hits[0]}`);
  if (Number(m[2]) !== 0) throw new Error(`boundary leg: violations=${m[2]}`);
  /* Violations only: the disk-walk file count differs per machine. */
  return `${m[2]} violations`;
}

function canonicalAdaptersDetail(lines) {
  const content = lines.map((l) => l.trim()).filter((l) => l.length > 0 && !l.startsWith("> "));
  if (content.length < 2 || content[0] !== "ADAPTER PROVIDERS — DRY_RUN, no credentials, no live claim") {
    throw new Error("adapters leg: missing status header");
  }
  const rows = content.slice(1).map((line) => {
    const t = line.split(/\s+/);
    if (t.length !== 5 || !t[2].startsWith("runMode=") || !t[3].startsWith("status=") || !t[4].startsWith("integration=")) {
      throw new Error(`adapters leg: malformed row: ${line}`);
    }
    return { id: t[0], runMode: t[2].slice("runMode=".length), integration: t[4].slice("integration=".length) };
  });
  if (new Set(rows.map((r) => r.id)).size !== rows.length) throw new Error("adapters leg: duplicate adapter id");
  const distinct = (vals) => [...new Set(vals)].sort().join("/");
  return `${rows.length} adapters · ${distinct(rows.map((r) => r.runMode))} · ${distinct(rows.map((r) => r.integration))}`;
}

function canonicalConformanceDetail(lines) {
  const m = exactlyOneMatch(lines, /^ {2}suite (\S+) · badgeIssuers (\d+) until a real integration runs the suite$/, "conformance leg");
  return `suite ${m[1]} · badgeIssuers ${m[2]}`;
}

function canonicalQuickstartDetail(lines) {
  const m = exactlyOneMatch(lines.map((l) => l.trim()), /^QUICKSTART SELF-CHECK: (PASS|FAIL)$/, "quickstart leg");
  if (m[1] !== "PASS") throw new Error("quickstart leg: self-check FAIL");
  return "self-check PASS";
}

export function canonicalChildDetail(leg, result) {
  const status = result?.status;
  if (status !== 0) throw new Error(`child leg "${leg}" exited ${status ?? "without a status code"}`);
  const lines = String(result?.stdout ?? "").split(/\r?\n/);
  if (leg === "tests") return canonicalTestsDetail(lines);
  if (leg === "boundary") return canonicalBoundaryDetail(lines);
  if (leg === "adapters") return canonicalAdaptersDetail(lines);
  if (leg === "conformance") return canonicalConformanceDetail(lines);
  if (leg === "quickstart") return canonicalQuickstartDetail(lines);
  throw new Error(`unknown child leg "${leg}"`);
}

/* `npm.cmd` is a batch shim, and modern Node refuses to spawn a .cmd/.bat
 * without a shell — which is not a failure the gate can see: spawnSync comes
 * back with status null, no stdout, no stderr, and every child leg dies as
 * "Command failed" with nothing to read. So resolve the JS entry that npm.cmd
 * itself invokes and run it under this process's node: no shell, no quoting
 * layer, and identical behaviour on Windows and Linux. */
function npmInvocation(script) {
  const candidates = [
    process.env.npm_execpath,
    process.platform === "win32" ? join(process.env.APPDATA || "", "npm", "node_modules", "npm", "bin", "npm-cli.js") : null,
    join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"),
    "/usr/local/lib/node_modules/npm/bin/npm-cli.js",
    "/usr/lib/node_modules/npm/bin/npm-cli.js",
  ].filter(Boolean);
  const cli = candidates.find((p) => existsSync(p));
  if (cli) return { cmd: process.execPath, argv: [cli, "run", script], via: cli };
  /* last resort: the shim, through a shell. The script name comes from the
     frozen map above, and the guard below refuses anything that is not a bare
     npm script token — so nothing interpolated here can become shell syntax. */
  if (!/^[a-z0-9:_-]+$/.test(script)) {
    console.error(`release-gate-child: refusing to spawn a non-literal script name "${script}"`);
    process.exit(2);
  }
  return { cmd: process.platform === "win32" ? "npm.cmd" : "npm", argv: ["run", script], shell: process.platform === "win32", via: "shell fallback" };
}

function main() {
  const leg = process.argv[2];
  const script = CHILD_LEGS[leg];
  if (!script) {
    console.error(`release-gate-child: unknown leg "${leg}" (known: ${Object.keys(CHILD_LEGS).join(", ")})`);
    process.exit(2);
  }
  const inv = npmInvocation(script);
  const out = spawnSync(inv.cmd, inv.argv, { cwd: REPO, encoding: "utf8", timeout: 900000, shell: inv.shell === true });
  const combined = `${out.stdout || ""}${out.stderr || ""}`.trim();
  let canonical;
  try {
    canonical = canonicalChildDetail(leg, { status: out.status, stdout: out.stdout || "", stderr: out.stderr || "" });
  } catch (error) {
    /* Fail closed, diagnostics preserved: a spawn error must never be silent
       (that silence is what let five legs report "Command failed" with no
       cause at all), and unparsable output refuses instead of guessing. */
    if (out.error) process.stderr.write(`release-gate-child: could not run npm via ${inv.via}: ${out.error.message}\n`);
    process.stdout.write(combined);
    process.stdout.write(`\nrelease-gate-child: ${script} canonicalization refused: ${error.message}\n`);
    process.exit(out.status === null || out.status === 0 ? 1 : out.status);
  }
  /* one line, so the gate's report stays readable */
  console.log(`npm run ${script} — ${canonical}`);
}

if (process.argv[1] && process.argv[1].endsWith("release-gate-child.mjs")) main();
