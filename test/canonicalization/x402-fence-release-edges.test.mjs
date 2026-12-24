import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const PYTHON3 = process.platform === "win32" ? "python" : "python3";
process.env.PYTHONIOENCODING = process.env.PYTHONIOENCODING || "utf-8";
const normNL = (s) => (typeof s === 'string' ? s.replace(/\r\n/g, '\n') : s);

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const NODE_LEG = join(REPO, "scripts", "x402-fence-release-edges-prereg.mjs");
const PY_LEG = join(REPO, "implementations", "python", "x402_fence_release_edges_prereg.py");
const SYNC = join(REPO, "scripts", "x402-fence-release-edges-sync.mjs");
const PACKET = join(REPO, "spec", "x402-fence-release-edges-v0.1.json");
const PACKET_SHA = "a03824e87569965491e3a3a874dd5c239252e319250183be4f390b599b0b4185";
const PACKET_BYTES = 9074;
const CASE_IDS = [
  "foreign-or-wrong-holder-release",
  "late-settle-after-expiry",
  "new-opened-fence-reserve-fails",
  "independent-fences-other-owner-or-intent",
];
const work = mkdtempSync(join(tmpdir(), "cg-x402-fence-edges-"));

test.after(() => rmSync(work, { recursive: true, force: true }));

function runJson(command, script, args = []) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(command, [script, "--json", ...args], { cwd: REPO, encoding: "utf8", env });
}

test("x402 fence-release edges: four frozen cases pass on Node and Python with byte-identical reports and the sync guard passes", () => {
  const raw = readFileSync(PACKET);
  const packet = JSON.parse(raw.toString("utf8"));
  const normalized = Buffer.from(JSON.stringify(packet, null, 2) + "\n", "utf8");
  assert.equal(normalized.length, PACKET_BYTES);
  assert.equal(createHash("sha256").update(normalized).digest("hex"), PACKET_SHA);
  assert.equal(packet.packetId, "x402-fence-release-edges-v0.1");
  assert.equal(packet.spec, "CG-X402-FENCE-RELEASE/1");
  assert.equal(packet.separateCoverage, true);
  assert.deepEqual(packet.cases.map((c) => c.id), CASE_IDS);

  const node = runJson(process.execPath, NODE_LEG);
  const python = runJson(PYTHON3, PY_LEG);
  assert.equal(node.status, 0, node.stdout + node.stderr);
  assert.equal(python.status, 0, python.stdout + python.stderr);
  assert.equal(normNL(node.stdout), normNL(python.stdout), "Node and Python must print identical bytes");
  const report = JSON.parse(node.stdout);
  assert.equal(report.packet, "x402-fence-release-edges-v0.1");
  assert.equal(report.spec, "CG-X402-FENCE-RELEASE/1");
  assert.equal(report.packetSha256, PACKET_SHA);
  assert.equal(report.passed, 4);
  assert.equal(report.failed, 0);
  assert.deepEqual(report.checks.map((c) => c.id), CASE_IDS);
  assert.ok(report.checks.every((c) => c.ok));

  const sync = runJson(process.execPath, SYNC);
  assert.equal(sync.status, 0, sync.stdout + sync.stderr);
  const syncReport = JSON.parse(sync.stdout);
  assert.equal(syncReport.failed, 0);
  assert.equal(syncReport.passed, 5);
  assert.deepEqual(syncReport.checks.map((c) => c.id), [
    "packet_digest",
    "packet_shape",
    "pins",
    "runtime_parity",
    "node_stable",
  ]);
  assert.ok(syncReport.checks.every((c) => c.ok));
  assert.ok(raw.equals(readFileSync(PACKET)), "the packet bytes must not change");
});

test("x402 fence-release edges: a mutated packet or case list is refused before any run", () => {
  const base = JSON.parse(readFileSync(PACKET, "utf8"));

  // Negative control 1: changed expectation -> digest mismatch, no run.
  const changed = structuredClone(base);
  changed.cases[0].expect.freshReserve = "RESERVED";
  const p1 = join(work, "changed-expectation.json");
  writeFileSync(p1, JSON.stringify(changed, null, 2) + "\n");
  const n1 = runJson(process.execPath, NODE_LEG, ["--packet", p1]);
  const y1 = runJson(PYTHON3, PY_LEG, ["--packet", p1]);
  assert.equal(n1.status, 2);
  assert.match(n1.stderr, /packet digest mismatch/);
  assert.equal(y1.status, 2);
  assert.match(y1.stderr, /packet digest mismatch/);

  // Negative control 2: dropped case -> digest mismatch, no run.
  const dropped = structuredClone(base);
  dropped.cases.pop();
  const p2 = join(work, "dropped-case.json");
  writeFileSync(p2, JSON.stringify(dropped, null, 2) + "\n");
  const n2 = runJson(process.execPath, NODE_LEG, ["--packet", p2]);
  const y2 = runJson(PYTHON3, PY_LEG, ["--packet", p2]);
  assert.equal(n2.status, 2);
  assert.match(n2.stderr, /packet digest mismatch/);
  assert.equal(y2.status, 2);
  assert.match(y2.stderr, /packet digest mismatch/);

  // Negative control 3: a widened scope line is not silently accepted.
  const widened = structuredClone(base);
  widened.scope = `${widened.scope} Also claims safety.`;
  const p3 = join(work, "widened-scope.json");
  writeFileSync(p3, JSON.stringify(widened, null, 2) + "\n");
  const n3 = runJson(process.execPath, NODE_LEG, ["--packet", p3]);
  const y3 = runJson(PYTHON3, PY_LEG, ["--packet", p3]);
  assert.equal(n3.status, 2);
  assert.match(n3.stderr, /packet digest mismatch/);
  assert.equal(y3.status, 2);
  assert.match(y3.stderr, /packet digest mismatch/);

  // The repo packet itself is untouched by the controls.
  const raw = readFileSync(PACKET);
  assert.equal(
    createHash("sha256")
      .update(Buffer.from(JSON.stringify(JSON.parse(raw.toString("utf8")), null, 2) + "\n", "utf8"))
      .digest("hex"),
    PACKET_SHA,
  );
});
