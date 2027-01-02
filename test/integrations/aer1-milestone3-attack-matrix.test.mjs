// Frozen Milestone 3 attack matrix: one offline command, deterministic exact
// output, pass/fail exit code. Synthetic fixtures and test keys only.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const MATRIX = path.join(ROOT, "scripts", "aer1-milestone3-attack-matrix.mjs");

const runMatrix = () => spawnSync(process.execPath, [MATRIX], { cwd: ROOT, encoding: "utf8", timeout: 60_000 });

test("Milestone 3 frozen attack matrix runs offline, reports exact pass/fail output and is deterministic", () => {
  const first = runMatrix();
  const second = runMatrix();
  assert.equal(first.status, 0, first.stdout + "\n" + first.stderr);
  assert.equal(first.stderr, "");
  assert.equal(first.stdout, second.stdout, "attack matrix output must be byte-identical across runs");
  assert.doesNotMatch(first.stdout, /^FAIL /m, "no case may fail");
  assert.doesNotMatch(first.stdout, /\/tmp\/|cg-m3-matrix-|cg-m3-ledger-/, "output must not leak temporary paths");
  const lines = first.stdout.trimEnd().split("\n");
  assert.equal(lines[0], "AER-1 NATIVE RECORD BRIDGE — FROZEN ATTACK MATRIX (Milestone 3)");
  assert.equal(lines[1], "cases: 20 | offline | synthetic fixtures and test keys only");
  assert.equal(lines.filter((line) => line.startsWith("PASS ")).length, 20);
  assert.equal(lines.at(-2), "ATTACK MATRIX: PASS (20/20 cases, 0 failures)");
  assert.match(lines.at(-1), /^Boundary: synthetic fixtures and test keys only/);
});
