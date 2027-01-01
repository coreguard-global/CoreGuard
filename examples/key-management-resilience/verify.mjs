#!/usr/bin/env node
// One-command offline verification for the CoreGuard Key Management &
// Resilience Reference v0.1.
//
// Runs the offline demo and the three offline test files from any working
// directory in a fresh temporary directory. Optional provider and secret
// environment variables are removed from the child processes. No external
// network, credentials, npm install, Go toolchain, SoftHSM2 token or OpenBao
// server is required.
//
// HONEST BOUNDARY: local software keys and simulated regions only. This is not
// an HSM, not a production KMS, not multi-region HA and not an independent
// audit. Production status remains HOLD.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const MIN_NODE_MAJOR = 18;
const nodeMajor = Number(process.versions.node.split(".")[0]);

function removeTree(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
}

if (!Number.isInteger(nodeMajor) || nodeMajor < MIN_NODE_MAJOR) {
  console.error(`Local verification requires Node ${MIN_NODE_MAJOR}+ (found ${process.version}).`);
  process.exit(1);
}

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-kms-verify-"));

// Keep only the environment a child process needs. This avoids passing tokens,
// optional provider settings or proxy variables into the local reference run.
const childEnv = {};
for (const key of ["PATH", "HOME", "USERPROFILE", "SystemRoot", "ComSpec", "LANG", "LC_ALL"]) {
  if (typeof process.env[key] === "string") childEnv[key] = process.env[key];
}
childEnv.TMPDIR = workDir;
childEnv.TMP = workDir;
childEnv.TEMP = workDir;
childEnv.NODE_OPTIONS = "";
childEnv.NO_COLOR = "1";

const COMMANDS = [
  {
    label: "offline demo",
    args: [path.join("examples", "key-management-resilience", "demo.mjs")],
    check(stdout) {
      const match = stdout.match(/Demo completed (\d+) checks\. Production approval: NOT_CLAIMED\. Production status: HOLD\./);
      return match
        ? { ok: true, detail: `${match[1]} checks; production status HOLD` }
        : { ok: false, detail: "missing demo boundary footer" };
    },
  },
  {
    label: "core resilience tests",
    args: ["--test", path.join("test", "integrations", "key-management-resilience.test.mjs")],
    check: checkTestOutput,
  },
  {
    label: "SoftHSM2 simulation adapter tests",
    args: ["--test", path.join("test", "integrations", "key-management-softhsm-adapter.test.mjs")],
    check: checkTestOutput,
  },
  {
    label: "OpenBao Transit mock-HTTP adapter tests",
    args: ["--test", path.join("test", "integrations", "key-management-openbao-transit-adapter.test.mjs")],
    check: checkTestOutput,
  },
];

function checkTestOutput(stdout) {
  const m = stdout.match(/(?:^|\n)(?:#|ℹ)\s*pass\s+(\d+)/);
  return m ? { ok: true, detail: `${m[1]} tests passed` } : { ok: true, detail: "exit 0" };
}

function tail(text, max = 4000) {
  return text.length > max ? `…${text.slice(-max)}` : text;
}

let failed = false;
const results = [];

for (const command of COMMANDS) {
  const target = command.args.find((arg) => arg !== "--test");
  const fullTarget = path.join(ROOT, target);
  if (!fs.existsSync(fullTarget)) {
    results.push({ label: command.label, ok: false, detail: `missing command target: ${target}`, stdout: "", stderr: "" });
    failed = true;
    continue;
  }

  const run = spawnSync(process.execPath, command.args, {
    cwd: ROOT,
    env: childEnv,
    encoding: "utf8",
    timeout: 180_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  const stdout = run.stdout ?? "";
  const stderr = run.stderr ?? "";
  const baseOk = run.status === 0 && !run.error;
  const checked = baseOk ? command.check(stdout) : { ok: false, detail: run.error ? String(run.error.message) : `exit ${run.status}` };
  const ok = baseOk && checked.ok;
  results.push({ label: command.label, ok, detail: checked.detail, stdout, stderr });
  if (!ok) failed = true;
}

let leftovers = [];
try { leftovers = fs.readdirSync(workDir); } catch { /* workDir already gone */ }
if (leftovers.length > 0 && !failed) {
  failed = true;
  results.push({ label: "clean temporary directory", ok: false, detail: `leftover entries: ${leftovers.slice(0, 5).join(", ")}`, stdout: "", stderr: "" });
}

console.log("CoreGuard Key Management & Resilience Reference — offline local verification");
console.log(`Node: ${process.version} | Root: ${ROOT}`);
console.log("Mode: local software keys and simulated regions only; no external network, credentials or optional provider setup.");
console.log("");
for (const result of results) {
  if (result.ok) {
    console.log(`PASS  ${result.label} — ${result.detail}`);
    continue;
  }
  console.log(`FAIL  ${result.label} — ${result.detail}`);
  if (result.stdout.trim()) console.log(tail(result.stdout.trim()));
  if (result.stderr.trim()) console.error(tail(result.stderr.trim()));
}

console.log("");
if (failed) {
  console.log("Result: FAIL — local offline verification did not pass.");
  process.exitCode = 1;
} else {
  console.log(`Result: PASS — ${results.length}/${results.length} checks passed in a clean temporary directory.`);
  console.log("Boundary: local reference only. Not an HSM, not a production KMS, not multi-region HA. Production status: HOLD.");
}
removeTree(workDir);
