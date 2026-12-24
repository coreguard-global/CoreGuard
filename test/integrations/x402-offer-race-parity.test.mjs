import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const PYTHON3 = process.platform === "win32" ? "python" : "python3";
process.env.PYTHONIOENCODING = process.env.PYTHONIOENCODING || "utf-8";
const normNL = (s) => (typeof s === 'string' ? s.replace(/\r\n/g, '\n') : s);

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const PACKET = join(ROOT, "spec/x402-identical-offer-v0.1.json");
const NODE_SYNC = join(ROOT, "scripts/x402-offer-race-sync.mjs");
const NODE_PREREG = join(ROOT, "scripts/x402-offer-race-prereg.mjs");
const PY_SYNC = join(ROOT, "implementations/python/x402_offer_race_sync.py");
const PY_PREREG = join(ROOT, "implementations/python/x402_offer_race_prereg.py");

const hasPython = spawnSync(PYTHON3, ["--version"], { encoding: "utf8" }).status === 0;
const node = (script, args = []) => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, [script, ...args], { cwd: ROOT, encoding: "utf8", env });
};
const python = (script, args = []) => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(PYTHON3, [script, ...args], { cwd: ROOT, encoding: "utf8", env });
};

test("CG-X402-OFFER-RACE/1: the Node and Python sync links print byte-identical reports on the same packet", { skip: !hasPython && "python3 not installed" }, () => {
  const a = node(NODE_SYNC, ["--json"]);
  const b = python(PY_SYNC, ["--json"]);
  assert.equal(a.status, 0, a.stderr);
  assert.equal(b.status, 0, b.stderr);
  assert.ok(a.stdout.length > 1000, "sync report must be a real report, not a stub");
  assert.equal(normNL(a.stdout), normNL(b.stdout), "Node and Python sync JSON must match byte for byte");

  const out = JSON.parse(a.stdout);
  assert.equal(out.packet, "x402-identical-offer-v0.1");
  assert.equal(out.passed, 6);
  assert.equal(out.failed, 0);
  assert.deepEqual(out.checks.map((c) => c.id), [
    "packet_digest",
    "contract_identity",
    "cases",
    "expectations",
    "controls",
    "determinism",
  ]);

  const ta = node(NODE_SYNC, []);
  const tb = python(PY_SYNC, []);
  assert.equal(ta.status, 0, ta.stderr);
  assert.equal(tb.status, 0, tb.stderr);
  assert.equal(normNL(ta.stdout), normNL(tb.stdout), "Node and Python sync text must match byte for byte");
});

test("CG-X402-OFFER-RACE/1: the Node and Python prereg links print byte-identical reports on the same packet", { skip: !hasPython && "python3 not installed" }, () => {
  const a = node(NODE_PREREG, ["--json"]);
  const b = python(PY_PREREG, ["--json"]);
  assert.equal(a.status, 0, a.stderr);
  assert.equal(b.status, 0, b.stderr);
  assert.equal(normNL(a.stdout), normNL(b.stdout), "Node and Python prereg JSON must match byte for byte");

  const report = JSON.parse(a.stdout);
  assert.equal(report.packet, "x402-identical-offer-prereg-v0.1");
  assert.equal(report.spec, "CG-X402-OFFER-RACE/1");
  assert.equal(report.packetDigest, "5101f82f6b1487223f5e53ec55246736d3582d2d41c8bb29d32be5d01ac4c232");
  assert.equal(report.failed, 0);
  assert.equal(report.passed, 2);
  assert.deepEqual(report.cases.map((c) => c.id), [
    "A10a-explicit-expectation",
    "A10b-first-accepted",
  ]);
  assert.equal(report.cases.every((c) => c.ok === true), true);
  assert.equal(report.cases[0].observation.gateOnly.signerCalls, 1);
  assert.equal(report.cases[1].observation.gateOnly.signerCalls, 2);
  assert.equal(report.cases[1].observation.fenced.signerCalls, 1);

  const ta = node(NODE_PREREG, []);
  const tb = python(PY_PREREG, []);
  assert.equal(ta.status, 0, ta.stderr);
  assert.equal(tb.status, 0, tb.stderr);
  assert.equal(normNL(ta.stdout), normNL(tb.stdout), "Node and Python prereg text must match byte for byte");
});

test("CG-X402-OFFER-RACE/1: seals written by either runtime verify identically in both", { skip: !hasPython && "python3 not installed" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "x402-offer-race-parity-"));
  try {
    const nodeSeal = join(dir, "node-seal.json");
    const pySeal = join(dir, "py-seal.json");
    const a = node(NODE_PREREG, ["--seal", nodeSeal]);
    const b = python(PY_PREREG, ["--seal", pySeal]);
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(b.status, 0, b.stdout + b.stderr);
    assert.equal(
      readFileSync(nodeSeal, "utf8"),
      readFileSync(pySeal, "utf8"),
      "Node and Python sealed envelopes must match byte for byte",
    );

    const nv = node(NODE_PREREG, ["--verify", pySeal]);
    const pv = python(PY_PREREG, ["--verify", nodeSeal]);
    assert.equal(nv.status, 0, nv.stdout + nv.stderr);
    assert.equal(pv.status, 0, pv.stdout + pv.stderr);
    assert.match(nv.stdout, /SEAL OK/);
    assert.match(pv.stdout, /SEAL OK/);
    assert.equal(normNL(nv.stdout), normNL(pv.stdout), "seal verification output must match byte for byte");

    const parsed = JSON.parse(readFileSync(pySeal, "utf8"));
    parsed.report.passed = 1;
    const tampered = join(dir, "tampered.json");
    writeFileSync(tampered, JSON.stringify(parsed, null, 2) + "\n", "utf8");
    const nbad = node(NODE_PREREG, ["--verify", tampered]);
    const pbad = python(PY_PREREG, ["--verify", tampered]);
    assert.equal(nbad.status, 1, nbad.stdout + nbad.stderr);
    assert.equal(pbad.status, 1, pbad.stdout + pbad.stderr);
    assert.match(nbad.stderr, /SEAL MISMATCH/);
    assert.match(pbad.stderr, /SEAL MISMATCH/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CG-X402-OFFER-RACE/1: a tampered expectation fails both sync links identically", { skip: !hasPython && "python3 not installed" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "x402-offer-race-mutant-"));
  try {
    const doc = JSON.parse(readFileSync(PACKET, "utf8"));
    const target = doc.expectations["A10b-first-accepted"].gateOnly;
    target.signerCalls = 1;
    target.commitments = 1;
    const path = join(dir, "tampered-packet.json");
    writeFileSync(path, JSON.stringify(doc, null, 2) + "\n", "utf8");

    const a = node(NODE_SYNC, ["--packet", path, "--json"]);
    const b = python(PY_SYNC, ["--packet", path, "--json"]);
    assert.equal(a.status, 1, a.stdout + a.stderr);
    assert.equal(b.status, 1, b.stdout + b.stderr);
    assert.equal(normNL(a.stdout), normNL(b.stdout), "failure reports must match byte for byte");
    const out = JSON.parse(a.stdout);
    const expectations = out.checks.find((c) => c.id === "expectations");
    assert.equal(expectations.ok, false);
    assert.match(expectations.detail, /packet expectations differ from the module/);
    assert.equal(normNL(a.stderr), normNL(b.stderr), "failure details must match byte for byte");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the Python offer-race harness passes its own unit tests without network or third-party packages", { skip: !hasPython && "python3 not installed" }, () => {
  const r = spawnSync(PYTHON3, [
    "-m", "unittest", "discover", "-s", "implementations/python",
    "-p", "test_x402_offer_race.py",
  ], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stderr, /Ran 6 tests/);
  assert.match(r.stderr, /\bOK\b/);
});
