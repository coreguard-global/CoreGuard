import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");

test("0XCON Stripe contract-snapshot PoC reference (synthetic) produces expected fail-closed decisions", () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, "examples", "x402-0xcon-contract-snapshot", "run.mjs")], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 120000,
  });
  assert.equal(r.status, 0, r.stderr + "\n" + r.stdout);
  assert.match(r.stdout, /POC_REFERENCE_OK/);
  const jsonStart = r.stdout.indexOf("[");
  const jsonEnd = r.stdout.indexOf("]\nPOC_REFERENCE_OK");
  const summary = JSON.parse(r.stdout.slice(jsonStart, jsonEnd + 1));
  const byId = Object.fromEntries(summary.map(s => [s.caseId, s]));
  assert.equal(byId["cs-01-confirmed-match"].decision, "ALLOW");
  assert.equal(byId["cs-02-duplicate-webhook"].decision, "DENY");
  assert.equal(byId["cs-03-missing-webhook-unknown"].decision, "HOLD");
  assert.equal(byId["cs-04-interrupted-ambiguous"].decision, "HOLD");
  assert.equal(byId["cs-05-stale-evidence"].decision, "HOLD");
  assert.equal(byId["cs-06-amount-mismatch"].decision, "DENY");
  assert.equal(byId["cs-07-settled-no-second-charge"].decision, "DENY");
  assert.ok(["HOLD","DENY"].includes(byId["cs-08-unjustified-retry-no-fresh-auth"].decision));
  for (const row of summary) assert.equal(row.receiptVerified, true);
});
