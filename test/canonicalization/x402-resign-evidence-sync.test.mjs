import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
const PYTHON3 = process.platform === "win32" ? "python" : "python3";
process.env.PYTHONIOENCODING = process.env.PYTHONIOENCODING || "utf-8";
const normNL = (s) => (typeof s === 'string' ? s.replace(/\r\n/g, '\n') : s);

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PACKET = join(REPO, "spec", "x402-resign-evidence-v0.1.json");
const GUARD = join(REPO, "scripts", "x402-resign-evidence-sync.mjs");
const NODE_LEG = join(REPO, "packages", "x402", "resign-evidence.mjs");
const PY_LEG = join(REPO, "implementations", "python", "x402_resign_evidence_v01.py");
const sha256 = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");

function run(args, opts = {}) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, args, { cwd: REPO, encoding: "utf8", env, ...opts });
}

test("x402 resign-evidence sync: packet pin, shape and Node/Python byte parity pass 3/3", () => {
  const packetText = readFileSync(PACKET, "utf8");
  assert.equal(Buffer.byteLength(packetText, "utf8"), 30716);
  assert.equal(sha256(packetText), "107980df1991a3f6f190bd926c2ee167b2efb5811e63479aeb1cbf64f3ccc416");

  const guard = run([GUARD, "--json"]);
  assert.equal(guard.status, 0, guard.stderr + guard.stdout);
  const summary = JSON.parse(guard.stdout);
  assert.equal(summary.passed, 3);
  assert.equal(summary.failed, 0);
  assert.deepEqual(summary.checks.map((c) => c.id), ["packet_digest", "packet_shape", "runtime_parity"]);
  assert.ok(summary.checks.every((c) => c.ok));

  const nodeRun = run([NODE_LEG, "--packet", PACKET]);
  const pyRun = spawnSync(PYTHON3, [PY_LEG, "--packet", PACKET], { cwd: REPO, encoding: "utf8" });
  assert.equal(nodeRun.status, 0, nodeRun.stderr);
  assert.equal(pyRun.status, 0, pyRun.stderr);
  assert.equal(normNL(nodeRun.stdout), normNL(pyRun.stdout), "Node and Python legs must print identical bytes");
  const report = JSON.parse(nodeRun.stdout);
  assert.equal(report.passed, 14);
  assert.equal(report.failed, 0);
  assert.equal(Buffer.byteLength(nodeRun.stdout, "utf8"), 12354);
  assert.equal(sha256(nodeRun.stdout), "538ba88cc84853e6c7da8f40ebc9372fbe04ab9f132f4b1b9ed4c6d8e9227b4a");
});

test("x402 resign-evidence sync: a mutated expected verdict is refused by digest and parity", () => {
  const tmp = mkdtempSync(join(tmpdir(), "cg-resign-evidence-"));
  try {
    const packet = JSON.parse(readFileSync(PACKET, "utf8"));
    packet.vectors[0].expected.verdict = "settled_confirmed";
    const mutated = join(tmp, "mutated.json");
    writeFileSync(mutated, JSON.stringify(packet, null, 2) + "\n", "utf8");
    const guard = run([GUARD, "--packet", mutated, "--json"]);
    assert.equal(guard.status, 1, guard.stdout + guard.stderr);
    const summary = JSON.parse(guard.stdout);
    assert.equal(summary.failed, 2);
    assert.equal(summary.checks.find((c) => c.id === "packet_digest").ok, false);
    assert.equal(summary.checks.find((c) => c.id === "packet_shape").ok, true);
    assert.equal(summary.checks.find((c) => c.id === "runtime_parity").ok, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
