import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = join(REPO, "scripts", "x402-intent-fence-prereg.mjs");

function run() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [SCRIPT, "--json"], { cwd: REPO, encoding: "utf8", env });
}

test("x402 intent fence prereg: the one cross-purchase case passes on the pinned tree", () => {
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const report = JSON.parse(r.stdout);
  assert.equal(report.packet, "x402-intent-fence-prereg-v0.1");
  assert.equal(report.caseId, "cross-purchase-intent-fence");
  assert.equal(report.failed, 0);
  assert.equal(report.passed, 1);
  assert.deepEqual(report.checks.map((c) => c.id), ["cross_purchase_intent_fence"]);
  assert.equal(report.checks[0].ok, true);
  assert.match(report.commit, /^[0-9a-f]{40}$/);
  assert.equal(report.dirty, false, "run the pre-registered case on a clean commit so the pin is reproducible");
});
