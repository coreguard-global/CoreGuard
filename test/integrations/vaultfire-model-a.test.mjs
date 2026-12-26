import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const DIR = path.join(ROOT, "examples", "vaultfire-model-a");

function manifestPin() {
  const raw = fs.readFileSync(path.join(DIR, "manifest.json"));
  return "sha256:" + createHash("sha256").update(raw).digest("hex");
}

test("Model A (synthetic): JS verifier passes pinned 17-case matrix", () => {
  const pin = manifestPin();
  const r = spawnSync(process.execPath, [path.join(DIR, "verify.mjs"), "--require-manifest-pin", "--expected-manifest-sha256", pin], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 120000,
  });
  assert.equal(r.status, 0, r.stderr + "\n" + r.stdout);
  assert.match(r.stdout, /VAULTFIRE-MODEL-A: OK \(17 cases, decision computed independently\)/);
  assert.match(r.stdout, new RegExp(`Manifest SHA-256: ${pin.replace("sha256:", "sha256:")}`));
  for (const id of ["A01", "A02", "A03a", "A03b", "A04", "A05", "A06a", "A06h", "A07", "A08", "A09"]) {
    assert.match(r.stdout, new RegExp(`OK ${id} ->`));
  }
  assert.match(r.stdout, /A01 -> computed=REVIEW_ONLY\/ALL_CHECKS_MATCH/);
  assert.match(r.stdout, /A09 -> computed=HOLD\/NO_FINANCIAL_AUTHORITY/);
});

test("Model A (synthetic): Python verifier parity on same pinned manifest", () => {
  const pin = manifestPin();
  const py = spawnSync("python", [path.join(DIR, "verify.py"), "--require-manifest-pin", "--expected-manifest-sha256", pin], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 120000,
  });
  if (py.error && py.error.code === "ENOENT") {
    // python not available in this environment; JS coverage above still binds the matrix.
    return;
  }
  assert.equal(py.status, 0, (py.stderr || "") + "\n" + (py.stdout || ""));
  assert.match(py.stdout, /VAULTFIRE-MODEL-A: OK \(17 cases, decision computed independently\)/);
});

test("Model A (synthetic): wrong manifest pin fails closed", () => {
  const r = spawnSync(process.execPath, [path.join(DIR, "verify.mjs"), "--require-manifest-pin", "--expected-manifest-sha256", "sha256:" + "0".repeat(64)], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 120000,
  });
  assert.notEqual(r.status, 0);
});
