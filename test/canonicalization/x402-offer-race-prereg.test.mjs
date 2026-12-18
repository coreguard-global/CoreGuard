import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCRIPT = join(REPO, "scripts", "x402-offer-race-prereg.mjs");

function run(args) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: REPO, encoding: "utf8", env });
}

test("x402 identical-offer race: the two pre-registered cases and their controls pass on the pinned tree", () => {
  const r = run(["--json"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const report = JSON.parse(r.stdout);
  assert.equal(report.packet, "x402-identical-offer-prereg-v0.1");
  assert.equal(report.spec, "CG-X402-OFFER-RACE/1");
  assert.equal(report.packetDigest, "5101f82f6b1487223f5e53ec55246736d3582d2d41c8bb29d32be5d01ac4c232");
  assert.equal(report.failed, 0);
  assert.equal(report.passed, 2);
  assert.deepEqual(
    report.cases.map((c) => c.id),
    ["A10a-explicit-expectation", "A10b-first-accepted"],
  );
  assert.equal(report.cases.every((c) => c.ok === true), true);
  assert.match(report.commit, /^[0-9a-f]{40}$/);
  assert.equal(report.dirty, false, "run the pre-registered battery on a clean commit so the pin is reproducible");
  assert.equal(report.cases[0].observation.gateOnly.signerCalls, 1);
  assert.equal(report.cases[1].observation.gateOnly.signerCalls, 2);
  assert.equal(report.cases[1].observation.fenced.signerCalls, 1);
});

test("x402 identical-offer race: a sealed report verifies offline and a tampered one is rejected", () => {
  const dir = mkdtempSync(join(tmpdir(), "x402-offer-race-seal-"));
  try {
    const seal = join(dir, "sealed.json");
    const s = run(["--seal", seal]);
    assert.equal(s.status, 0, s.stdout + s.stderr);
    assert.match(s.stdout, /X402-OFFER-RACE-PREREG 2\/2/);
    assert.match(s.stdout, /seal written:/);

    const ok = run(["--verify", seal]);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /SEAL OK/);

    const parsed = JSON.parse(readFileSync(seal, "utf8"));
    parsed.report.passed = 1;
    writeFileSync(seal, JSON.stringify(parsed, null, 2) + "\n", "utf8");
    const bad = run(["--verify", seal]);
    assert.equal(bad.status, 1, bad.stdout + bad.stderr);
    assert.match(bad.stderr, /SEAL MISMATCH/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
