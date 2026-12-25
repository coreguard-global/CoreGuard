#!/usr/bin/env node
/**
 * preflight.mjs — say what this host can and cannot run, before a test fails
 * with a misleading error.
 *
 * Two suites are environment-dependent by design:
 *   - test/verifier-c needs Python ^3.14 (CI installs it; a local 3.13 box
 *     gets a NAMED skip, never a "version pin violation" load error)
 *   - test/delivery/proxy-allowlist-e2e needs an IPv6 loopback (::1)
 *
 * CI must fail closed: on CI those two are required, not advisory.
 *
 * Usage: node scripts/preflight.mjs [--strict|--json]
 * Exit: 0 all required present (warnings allowed), 1 a required check failed.
 */
import { spawnSync } from "node:child_process";
const PYTHON3 = process.platform === 'win32' ? 'python' : 'python3';
import { networkInterfaces } from "node:os";

const strict = process.argv.includes("--strict");
const json = process.argv.includes("--json");
const onCI = Boolean(process.env.CI);
const requirePython = process.env.CG_REQUIRE_VERIFIER_C === "1";
const requireIpv6 = process.env.CG_REQUIRE_IPV6 === "1";

const checks = [];
function add(name, status, detail) {
  checks.push({ name, status, detail });
}

// Node: the runner supports 18+, the repo pins its CI matrix separately.
const nodeMajor = Number(process.versions.node.split(".")[0]);
add("node", nodeMajor >= 18 ? "OK" : "FAIL", `v${process.versions.node} (>=18 required)`);

// git: every measurement is committed-tree based.
const git = spawnSync("git", ["--version"], { encoding: "utf8" });
add("git", git.status === 0 ? "OK" : "FAIL", (git.stdout || git.stderr || "not found").trim());

// npm: only needed for the documented scripts.
const npm = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", ["--version"], { encoding: "utf8", shell: false });
add("npm", npm.status === 0 || process.env.npm_execpath ? "OK" : "WARN",
  (npm.stdout || process.env.npm_execpath || "not found").trim());

// Python ^3.14 for verifier-c.
function pythonVersion() {
  const candidates = process.env.PYTHON
    ? [process.env.PYTHON]
    : process.platform === "win32" ? ["python", "python3", "py"] : ["python3", "python"];
  for (const bin of candidates) {
    const r = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 10_000 });
    if (!r.error && r.status === 0) {
      const text = `${r.stdout || ""}${r.stderr || ""}`.trim();
      const m = text.match(/(\d+)\.(\d+)\.(\d+)/);
      return { bin, text, major: m ? Number(m[1]) : 0, minor: m ? Number(m[2]) : 0 };
    }
  }
  return null;
}
const py = pythonVersion();
const pyOk = Boolean(py && (py.major > 3 || (py.major === 3 && py.minor >= 14)));
add("python", pyOk ? "OK" : requirePython ? "FAIL" : "WARN",
  py
    ? `${py.text} (${py.bin})${pyOk ? "" : " — verifier-c needs ^3.14; its tests skip locally and CI enforces the pin (CG_REQUIRE_VERIFIER_C=1)"}`
    : `not found — verifier-c tests skip locally and CI enforces the pin (CG_REQUIRE_VERIFIER_C=1)`);

// IPv6 loopback for the proxy-topology e2e.
const hasV6 = Object.values(networkInterfaces()).flat().some((i) => i && i.address === "::1");
add("ipv6-loopback", hasV6 ? "OK" : requireIpv6 ? "FAIL" : "WARN",
  hasV6 ? "::1 present" : "no ::1 — the proxy-allowlist e2e skips locally and CI enforces it (CG_REQUIRE_IPV6=1)");

const fails = checks.filter((c) => c.status === "FAIL");
const warns = checks.filter((c) => c.status === "WARN");
if (json) {
  console.log(JSON.stringify({ ok: fails.length === 0, onCI, checks }, null, 2));
} else {
  for (const c of checks) console.log(`${c.status === "OK" ? "✔" : c.status === "WARN" ? "·" : "✗"} ${c.name.padEnd(14)} ${c.status.padEnd(4)} ${c.detail}`);
  console.log("─".repeat(72));
  console.log(fails.length
    ? `preflight: FAIL (${fails.length} required check(s) missing)${requirePython || requireIpv6 ? " — a required check is missing" : ""}`
    : `preflight: PASS${warns.length ? ` (${warns.length} advisory warning(s); named skips keep the suite honest)` : ""}`);
}
process.exit(fails.length || (strict && warns.length) ? 1 : 0);
