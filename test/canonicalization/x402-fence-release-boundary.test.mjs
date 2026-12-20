import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PREREG = join(REPO, "scripts", "x402-fence-release-boundary-prereg.mjs");
const SYNC = join(REPO, "scripts", "x402-fence-release-boundary-sync.mjs");
const PACKET = join(REPO, "spec", "x402-fence-release-boundary-v0.1.json");
const work = mkdtempSync(join(tmpdir(), "cg-x402-fence-boundary-"));

test.after(() => rmSync(work, { recursive: true, force: true }));

function runJson(script, args = []) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [script, "--json", ...args], { cwd: REPO, encoding: "utf8", env });
}

test("x402 fence-release boundary: the three covered cases agree with the frozen packet and the sync guard passes", () => {
  const raw = readFileSync(PACKET);
  const packet = JSON.parse(raw.toString("utf8"));
  const normalized = Buffer.from(JSON.stringify(packet, null, 2) + "\n", "utf8");
  assert.equal(normalized.length, 5508);
  assert.equal(createHash("sha256").update(normalized).digest("hex"), "81b1bef778a4d450a0d1b4af129a3a0273104dfda967632aafec7834e19a805e");
  assert.equal(packet.packetId, "x402-fence-release-boundary-v0.1");
  assert.equal(packet.spec, "CG-X402-FENCE-RELEASE/1");
  assert.equal(packet.separateCoverage, true);

  const first = runJson(PREREG);
  const second = runJson(PREREG);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.equal(first.stdout, second.stdout, "two runs on the same commit must print the same bytes");
  const report = JSON.parse(first.stdout);
  assert.equal(report.packet, "x402-fence-release-boundary-v0.1");
  assert.equal(report.spec, "CG-X402-FENCE-RELEASE/1");
  assert.equal(report.packetSha256, "81b1bef778a4d450a0d1b4af129a3a0273104dfda967632aafec7834e19a805e");
  assert.equal(report.passed, 3);
  assert.equal(report.failed, 0);
  assert.equal(report.dirty, false, "run the boundary packet on a clean commit so the pin is reproducible");
  assert.deepEqual(report.checks.map((c) => c.id), [
    "fresh-id-after-terminal-release",
    "fresh-id-held-without-release",
    "fresh-id-after-fence-expiry-signed-unsettled",
  ]);
  assert.ok(report.checks.every((c) => c.ok));

  const sync = runJson(SYNC);
  assert.equal(sync.status, 0, sync.stdout + sync.stderr);
  const syncReport = JSON.parse(sync.stdout);
  assert.equal(syncReport.failed, 0);
  assert.equal(syncReport.passed, 4);
  assert.deepEqual(syncReport.checks.map((c) => c.id), ["packet_digest", "packet_shape", "pins", "prereg_stable"]);
  assert.ok(syncReport.checks.every((c) => c.ok));
  assert.ok(raw.equals(readFileSync(PACKET)), "the packet bytes must not change");
});

test("x402 fence-release boundary: a mutated packet, a missing case and a moved expectation are refused", () => {
  const base = JSON.parse(readFileSync(PACKET, "utf8"));

  // Negative control 1: changed expectation -> digest mismatch, no run.
  const changed = structuredClone(base);
  changed.cases[1].expect.freshReserve = "RESERVED";
  const p1 = join(work, "changed-expectation.json");
  writeFileSync(p1, JSON.stringify(changed, null, 2) + "\n");
  const r1 = runJson(PREREG, ["--packet", p1]);
  assert.equal(r1.status, 2);
  assert.match(r1.stderr, /packet digest mismatch/);

  // Negative control 2: dropped case -> digest mismatch, no run.
  const dropped = structuredClone(base);
  dropped.cases.pop();
  const p2 = join(work, "dropped-case.json");
  writeFileSync(p2, JSON.stringify(dropped, null, 2) + "\n");
  const r2 = runJson(PREREG, ["--packet", p2]);
  assert.equal(r2.status, 2);
  assert.match(r2.stderr, /packet digest mismatch/);

  // Negative control 3: a widened scope line is not silently accepted.
  const widened = structuredClone(base);
  widened.scope = `${widened.scope} Also claims safety.`;
  const p3 = join(work, "widened-scope.json");
  writeFileSync(p3, JSON.stringify(widened, null, 2) + "\n");
  const r3 = runJson(PREREG, ["--packet", p3]);
  assert.equal(r3.status, 2);
  assert.match(r3.stderr, /packet digest mismatch/);

  // The repo packet itself is untouched by the controls.
  const raw = readFileSync(PACKET);
  assert.equal(createHash("sha256").update(Buffer.from(JSON.stringify(JSON.parse(raw.toString("utf8")), null, 2) + "\n", "utf8")).digest("hex"), "81b1bef778a4d450a0d1b4af129a3a0273104dfda967632aafec7834e19a805e");
});
