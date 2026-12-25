import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("0xcon compat demo runs and produces expected decisions", () => {
  const r = spawnSync(process.execPath, ["examples/x402-0xcon-compat-demo/run-demo.mjs"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /0XCON-COMPAT-DEMO: OK/);
  assert.match(r.stdout, /HOLD\/OUTCOME_UNKNOWN_HOLD/);
  assert.match(r.stdout, /ALLOW_RETRY_WITH_FRESH_AUTHORIZATION/);
  assert.match(r.stdout, /DENY\/ALREADY_SETTLED_CONFIRMED/);
});
