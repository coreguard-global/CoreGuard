import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const capturePath = path.join(root, "examples/var1-offline-assurance/metrecept-jwks-snapshot-exercise.json");
const cliPath = path.join(root, "examples/var1-offline-assurance/clock-anchor.mjs");

test("JWKS snapshot CLI: exercise capture verifies with named options", () => {
  const capture = JSON.parse(readFileSync(capturePath, "utf8"));
  const result = execFileSync(process.execPath, [
    cliPath,
    "--verify-jwks-snapshot",
    capturePath,
    "--root",
    capture.pinned.root,
    "--digest",
    capture.jwks_digest,
    "--slot",
    capture.pinned.body_slot,
    "--same-slot",
    capture.pinned.body_slot,
    "--kid",
    capture.pinned.kid,
    "--key-x",
    capture.pinned.key_x,
  ], { encoding: "utf8" });

  const verdict = JSON.parse(result);
  assert.equal(verdict.ok, true);
  assert.equal(verdict.closes_key_status_freshness, true);
  assert.equal(verdict.jwks_digest, capture.jwks_digest);
  assert.equal(verdict.active_kid, capture.pinned.kid);
});

test("JWKS snapshot CLI: unknown option exits 2", () => {
  let status = 0;
  try {
    execFileSync(process.execPath, [cliPath, "--verify-jwks-snapshot", capturePath, "--nope"], { encoding: "utf8", stdio: "pipe" });
  } catch (error) {
    status = error.status;
  }
  assert.equal(status, 2);
});