import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = join(REPO, "scripts", "x402-idem-regression.mjs");

function run() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [SCRIPT, "--json"], { cwd: REPO, encoding: "utf8", env });
}

test("x402 idem regression: the three original cases pass on the pinned tree", () => {
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const report = JSON.parse(r.stdout);
  assert.equal(report.packet, "x402-idem-regression-v0.1");
  assert.equal(report.failed, 0);
  assert.equal(report.passed, 3);
  assert.deepEqual(report.checks.map((c) => c.id), [
    "intent_identity",
    "concurrent_terminal_transitions",
    "retention_expiry",
  ]);
  assert.ok(report.checks.every((c) => c.ok === true));
  assert.match(report.commit, /^[0-9a-f]{40}$/);
  assert.equal(report.dirty, false, "run the regression on a clean commit so the pin is reproducible");
});
