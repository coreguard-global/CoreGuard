import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const GO_DIR = path.join(ROOT, "packages", "verifier-go");
const FIXTURE = path.join(ROOT, "examples", "vaultfire-vf-cg-03");
const PIN = "sha256:b8ce64f130779550dca5e863e5efdc300464e494ca47ec6e8ce995cee3afcd0c";

function hasGo() {
  const r = spawnSync("go", ["version"], { encoding: "utf8" });
  return r.status === 0;
}

test("Go verifier: VF-CG-03 parity with pinned manifest (10/10)", { skip: !hasGo() && "go not installed" }, () => {
  const r = spawnSync("go", ["run", "./cmd/vf-cg-03-verify", "--dir", FIXTURE, "--require-manifest-pin", "--expected-manifest-sha256", PIN], {
    cwd: GO_DIR,
    encoding: "utf8",
    timeout: 120000,
  });
  assert.equal(r.status, 0, r.stderr + "\n" + r.stdout);
  assert.match(r.stdout, /VF-CG-03: OK \(10 cases, decision computed independently\)/);
  assert.match(r.stdout, /Manifest SHA-256: sha256:b8ce64f130779550dca5e863e5efdc300464e494ca47ec6e8ce995cee3afcd0c/);
  for (const id of [
    "case-01-invoice-preparation-match",
    "case-02-recipient-mismatch-hold",
    "case-03-amount-mismatch-hold",
    "case-04-intent-mismatch-hold",
    "case-05-revoked-authority-hold",
    "case-06-stale-authority-hold",
    "case-07-missing-authority-hold",
    "case-08-expired-before-evaluation-hold",
    "case-09-expiry-boundary-hold",
    "case-10-authority-source-mismatch-hold",
  ]) {
    assert.match(r.stdout, new RegExp(`OK ${id} ->`));
  }
});

test("Go verifier: go test ./... passes", { skip: !hasGo() && "go not installed" }, () => {
  const r = spawnSync("go", ["test", "./..."], { cwd: GO_DIR, encoding: "utf8", timeout: 120000 });
  assert.equal(r.status, 0, r.stderr + "\n" + r.stdout);
  assert.match(r.stdout + r.stderr, /ok\s+/);
});
