import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { consumeReviewReceipt, makeReviewReceipt, digestObject } from "../../examples/vaultfire-model-a/downstream-consumer.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const DIR = path.join(ROOT, "examples", "vaultfire-model-a");
const PY = process.platform === "win32" ? "python" : "python3";
const GO_BIN = process.env.GO || "go";
const HAS_GO = spawnSync(GO_BIN, ["version"], { encoding: "utf8" }).status === 0;

function manifestPin(dir) {
  const raw = fs.readFileSync(path.join(dir, "manifest.json"));
  return "sha256:" + createHash("sha256").update(raw).digest("hex");
}
function runJs(dir, args = []) {
  return spawnSync(process.execPath, [path.join(dir, "verify.mjs"), ...args], { cwd: dir, encoding: "utf8", timeout: 120000 });
}
function runPy(dir, args = []) {
  return spawnSync(PY, [path.join(dir, "verify.py"), ...args], { cwd: dir, encoding: "utf8", timeout: 120000 });
}
function runGo(dir, args = []) {
  return spawnSync(GO_BIN, ["run", path.join(dir, "verify.go"), "--dir", dir, ...args], { cwd: dir, encoding: "utf8", timeout: 120000 });
}
function copyPackage() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cg-modela-"));
  const dest = path.join(tmp, "vaultfire-model-a");
  fs.cpSync(DIR, dest, { recursive: true });
  return { tmp, dest };
}
function retamperManifest(dir, filename) {
  const mp = path.join(dir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(mp, "utf8"));
  manifest.files[filename] = "sha256:" + createHash("sha256").update(fs.readFileSync(path.join(dir, filename))).digest("hex");
  fs.writeFileSync(mp, JSON.stringify(manifest, null, 2) + "\n");
  return manifestPin(dir);
}

test("Model A (synthetic): JS verifier passes pinned 34-case matrix + conformance", () => {
  const pin = manifestPin(DIR);
  const r = runJs(DIR, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
  assert.equal(r.status, 0, r.stderr + "\n" + r.stdout);
  assert.match(r.stdout, /VAULTFIRE-MODEL-A: OK \(34 cases, 12 conformance vectors, decision computed independently\)/);
  assert.match(r.stdout, /Manifest SHA-256: sha256:[0-9a-f]{64}/);
  for (const id of ["A01", "A02", "A03a", "A03b", "A05b", "A06i", "A06j", "A06k", "A07", "A07b", "A08b", "A09", "A09b", "A09c", "A10", "A11", "A11b", "A12", "A14"]) {
    assert.match(r.stdout, new RegExp(`OK ${id} ->`));
  }
  assert.match(r.stdout, /A01 -> computed=REVIEW_ONLY\/ALL_CHECKS_MATCH/);
  assert.match(r.stdout, /A07b -> computed=REVIEW_ONLY\/ALL_CHECKS_MATCH/);
  assert.match(r.stdout, /A09 -> computed=HOLD\/NO_FINANCIAL_AUTHORITY/);
  assert.match(r.stdout, /A09b -> computed=HOLD\/NO_FINANCIAL_AUTHORITY/);
  assert.match(r.stdout, /A09c -> computed=HOLD\/RECEIPT_INVALID/);
  assert.match(r.stdout, /A05b -> computed=HOLD\/EXPECTED_ARTIFACT_DIGEST_MISMATCH/);
  assert.match(r.stdout, /A11 -> computed=HOLD\/PREPARER_MISMATCH/);
  assert.match(r.stdout, /A11b -> computed=HOLD\/PREPARER_MISMATCH/);
  assert.match(r.stdout, /A12 -> computed=HOLD\/EVIDENCE_STALE/);
  assert.match(r.stdout, /A14 -> computed=HOLD\/CURRENCY_METADATA_MISMATCH/);
});

test("Model A (synthetic): Python verifier parity on same pinned manifest", () => {
  const pin = manifestPin(DIR);
  const r = runPy(DIR, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
  assert.equal(r.status, 0, (r.stderr || "") + "\n" + (r.stdout || ""));
  assert.match(r.stdout, /VAULTFIRE-MODEL-A: OK \(34 cases, 12 conformance vectors, decision computed independently\)/);
  assert.match(r.stdout, new RegExp(`Manifest SHA-256: ${pin}`));
});

test("Model A (synthetic): missing or wrong manifest pin fails closed by default; unpinned run is explicit opt-in", () => {
  // No pin and no flag: fail closed in both verifiers.
  const noPin = runJs(DIR, []);
  assert.notEqual(noPin.status, 0);
  assert.match(noPin.stdout, /MANIFEST_PIN_REQUIRED/);
  const noPinPy = runPy(DIR, []);
  assert.notEqual(noPinPy.status, 0);
  assert.match(noPinPy.stdout || "", /MANIFEST_PIN_REQUIRED/);
  // Wrong pin: fail closed.
  const wrong = runJs(DIR, ["--require-manifest-pin", "--expected-manifest-sha256", "sha256:" + "0".repeat(64)]);
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stdout, /MANIFEST_PIN_MISMATCH/);
  const wrongPy = runPy(DIR, ["--expected-manifest-sha256", "sha256:" + "0".repeat(64)]);
  assert.notEqual(wrongPy.status, 0);
  assert.match(wrongPy.stdout || "", /MANIFEST_PIN_MISMATCH/);
  // Evaluation mode without a pin still fails closed.
  const evalNoPin = runJs(DIR, ["--evaluation-mode"]);
  assert.notEqual(evalNoPin.status, 0);
  assert.match(evalNoPin.stdout, /MANIFEST_PIN_REQUIRED/);
  // The only unpinned path is the explicit local-demo opt-in, and it says so.
  const unpinned = runJs(DIR, ["--unpinned-synthetic"]);
  assert.equal(unpinned.status, 0, unpinned.stderr + "\n" + unpinned.stdout);
  assert.match(unpinned.stdout, /NOT enforced \(local demo only, not verification\)/);
  const unpinnedPy = runPy(DIR, ["--unpinned-synthetic"]);
  assert.equal(unpinnedPy.status, 0, (unpinnedPy.stderr || "") + (unpinnedPy.stdout || ""));
  assert.match(unpinnedPy.stdout || "", /NOT enforced \(local demo only, not verification\)/);
});

test("Model A (synthetic): JS and Python reports are byte-identical", () => {
  const { tmp, dest } = copyPackage();
  try {
    const pin = manifestPin(dest);
    const pinArgs = ["--expected-manifest-sha256", pin];
    assert.equal(runJs(dest, pinArgs).status, 0);
    const rj = path.join(tmp, "report-js.json");
    const rp = path.join(tmp, "report-py.json");
    assert.equal(runJs(dest, [...pinArgs, "--report", rj]).status, 0);
    const pr = runPy(dest, [...pinArgs, "--report", rp]);
    assert.equal(pr.status, 0, (pr.stderr || "") + (pr.stdout || ""));
    const a = fs.readFileSync(rj);
    const b = fs.readFileSync(rp);
    assert.ok(a.equals(b), "JS/Python reports must be byte-identical");
    const report = JSON.parse(a.toString("utf8"));
    assert.equal(report.cases.length, 34);
    assert.equal(report.conformance.vectors.length, 12);
    assert.ok(report.cases.every((c) => c.ok === true));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Model A (synthetic): Go verifier parity on same pinned manifest (34 cases, 12 vectors)", { skip: !HAS_GO }, () => {
  const pin = manifestPin(DIR);
  const r = runGo(DIR, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
  assert.equal(r.status, 0, (r.stderr || "") + "\n" + (r.stdout || ""));
  assert.match(r.stdout, /VAULTFIRE-MODEL-A: OK \(34 cases, 12 conformance vectors, decision computed independently\)/);
  assert.match(r.stdout, new RegExp(`Manifest SHA-256: ${pin}`));
  for (const id of ["A01", "A02", "A03a", "A03b", "A05b", "A06i", "A06j", "A06k", "A07", "A07b", "A08b", "A09", "A09b", "A09c", "A10", "A11", "A11b", "A12", "A13", "A13b", "A13c", "A13d", "A14"]) {
    assert.match(r.stdout, new RegExp(`OK ${id} ->`));
  }
  assert.match(r.stdout, /A01 -> computed=REVIEW_ONLY\/ALL_CHECKS_MATCH/);
  assert.match(r.stdout, /A07b -> computed=REVIEW_ONLY\/ALL_CHECKS_MATCH/);
  assert.match(r.stdout, /A09c -> computed=HOLD\/RECEIPT_INVALID/);
  assert.match(r.stdout, /A14 -> computed=HOLD\/CURRENCY_METADATA_MISMATCH/);
  const noPin = runGo(DIR, []);
  assert.notEqual(noPin.status, 0);
  assert.match(noPin.stdout, /MANIFEST_PIN_REQUIRED/);
});

test("Model A (synthetic): Go report is byte-identical to JS/Python report", { skip: !HAS_GO }, () => {
  const { tmp, dest } = copyPackage();
  try {
    const pin = manifestPin(dest);
    const pinArgs = ["--expected-manifest-sha256", pin];
    const rj = path.join(tmp, "report-js.json");
    const rp = path.join(tmp, "report-py.json");
    const rg = path.join(tmp, "report-go.json");
    assert.equal(runJs(dest, [...pinArgs, "--report", rj]).status, 0);
    const pr = runPy(dest, [...pinArgs, "--report", rp]);
    assert.equal(pr.status, 0, (pr.stderr || "") + (pr.stdout || ""));
    const gr = runGo(dest, [...pinArgs, "--report", rg]);
    assert.equal(gr.status, 0, (gr.stderr || "") + (gr.stdout || ""));
    const a = fs.readFileSync(rj);
    const b = fs.readFileSync(rp);
    const c = fs.readFileSync(rg);
    assert.ok(a.equals(b), "JS/Python reports must be byte-identical");
    assert.ok(a.equals(c), "JS/Go reports must be byte-identical");
    const report = JSON.parse(c.toString("utf8"));
    assert.equal(report.cases.length, 34);
    assert.equal(report.conformance.vectors.length, 12);
    assert.ok(report.cases.every((x) => x.ok === true));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Model A (synthetic): focused Go tests pass (pins, strict parser, tampered expectations, replay store)", { skip: !HAS_GO }, () => {
  const r = spawnSync(GO_BIN, ["test", "./internal/modelatest"], { cwd: path.join(ROOT, "packages", "verifier-go"), encoding: "utf8", timeout: 120000 });
  assert.equal(r.status, 0, (r.stderr || "") + "\n" + (r.stdout || ""));
  assert.match(r.stdout || "", /ok\s+github\.com\/coreguard-global\/coreguard\/packages\/verifier-go\/internal\/modelatest/);
});

test("Model A (synthetic): duplicate JSON keys rejected by strict parser (JS and Python)", () => {
  const { tmp, dest } = copyPackage();
  try {
    const bp = path.join(dest, "bundle.json");
    let text = fs.readFileSync(bp, "utf8");
    const needle = '"schema": "coreguard.vf-model-a.bundle/5",';
    assert.ok(text.includes(needle));
    text = text.replace(needle, needle + '\n  "schema": "coreguard.vf-model-a.bundle/5",');
    fs.writeFileSync(bp, text);
    const pin = retamperManifest(dest, "bundle.json");
    const rj = runJs(dest, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
    assert.notEqual(rj.status, 0);
    assert.match(rj.stdout, /DUPLICATE_KEY/);
    const rp = runPy(dest, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
    assert.notEqual(rp.status, 0);
    assert.match(rp.stdout || "", /DUPLICATE_KEY/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Model A (synthetic): unsafe integer token rejected by strict parser", () => {
  const { tmp, dest } = copyPackage();
  try {
    const bp = path.join(dest, "bundle.json");
    let text = fs.readFileSync(bp, "utf8");
    assert.ok(text.includes('"amount_minor": 250000'));
    text = text.replace('"amount_minor": 250000', '"amount_minor": 9007199254740993');
    fs.writeFileSync(bp, text);
    const pin = retamperManifest(dest, "bundle.json");
    const rj = runJs(dest, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
    assert.notEqual(rj.status, 0);
    assert.match(rj.stdout, /UNSAFE_INTEGER/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Model A (synthetic): tampered receiver expectations flip A01 to HOLD (manifest resealed)", () => {
  const { tmp, dest } = copyPackage();
  try {
    const rp = path.join(dest, "receiver-expectations.json");
    let text = fs.readFileSync(rp, "utf8");
    assert.ok(text.includes('"amount_minor": 250000'));
    text = text.replace('"amount_minor": 250000', '"amount_minor": 999999');
    fs.writeFileSync(rp, text);
    const pin = retamperManifest(dest, "receiver-expectations.json");
    const rj = runJs(dest, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
    assert.notEqual(rj.status, 0);
    assert.match(rj.stdout, /FAIL A01 -> computed=HOLD\/AMOUNT_MISMATCH/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Model A (synthetic): receiver-held expected artifact digest and preparer bind A01 (manifest resealed)", () => {
  const digestCase = copyPackage();
  try {
    const rp = path.join(digestCase.dest, "receiver-expectations.json");
    const doc = JSON.parse(fs.readFileSync(rp, "utf8"));
    doc.expected.artifact_digest = "sha256:" + "1".repeat(64);
    fs.writeFileSync(rp, JSON.stringify(doc, null, 2) + "\n");
    const pin = retamperManifest(digestCase.dest, "receiver-expectations.json");
    const rj = runJs(digestCase.dest, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
    assert.notEqual(rj.status, 0);
    assert.match(rj.stdout, /FAIL A01 -> computed=HOLD\/EXPECTED_ARTIFACT_DIGEST_MISMATCH/);
    const rpRun = runPy(digestCase.dest, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
    assert.notEqual(rpRun.status, 0);
    assert.match(rpRun.stdout || "", /FAIL A01 -> computed=HOLD\/EXPECTED_ARTIFACT_DIGEST_MISMATCH/);
  } finally {
    fs.rmSync(digestCase.tmp, { recursive: true, force: true });
  }
  const preparerCase = copyPackage();
  try {
    const rp = path.join(preparerCase.dest, "receiver-expectations.json");
    const doc = JSON.parse(fs.readFileSync(rp, "utf8"));
    doc.expected.preparer_id = "preparer-99";
    doc.expectedAuthorities.preparation.preparer_id = "preparer-99";
    fs.writeFileSync(rp, JSON.stringify(doc, null, 2) + "\n");
    const pin = retamperManifest(preparerCase.dest, "receiver-expectations.json");
    const rj = runJs(preparerCase.dest, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
    assert.notEqual(rj.status, 0);
    assert.match(rj.stdout, /FAIL A01 -> computed=HOLD\/PREPARER_MISMATCH/);
    const rpRun = runPy(preparerCase.dest, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
    assert.notEqual(rpRun.status, 0);
    assert.match(rpRun.stdout || "", /FAIL A01 -> computed=HOLD\/PREPARER_MISMATCH/);
  } finally {
    fs.rmSync(preparerCase.tmp, { recursive: true, force: true });
  }
});

test("Model A (synthetic): manifest file-set tampering fails closed (extra and missing files)", () => {
  const extra = copyPackage();
  try {
    fs.writeFileSync(path.join(extra.dest, "extra.txt"), "smuggled\n");
    const rj = runJs(extra.dest, ["--unpinned-synthetic"]);
    assert.notEqual(rj.status, 0);
    assert.match(rj.stdout, /MANIFEST_FILE_SET_MISMATCH/);
  } finally {
    fs.rmSync(extra.tmp, { recursive: true, force: true });
  }
  const missing = copyPackage();
  try {
    fs.unlinkSync(path.join(missing.dest, "downstream_consumer.py"));
    const rj = runJs(missing.dest, ["--unpinned-synthetic"]);
    assert.notEqual(rj.status, 0);
    assert.match(rj.stdout, /MANIFEST_FILE_SET_MISMATCH/);
  } finally {
    fs.rmSync(missing.tmp, { recursive: true, force: true });
  }
});

test("Model A (synthetic): downstream consumer never elevates REVIEW_ONLY to financial authority (JS)", () => {
  const receipt = makeReviewReceipt();
  assert.deepEqual(consumeReviewReceipt(receipt, "PRESENT_FOR_REVIEW"), { decision: "ALLOW_REVIEW_ONLY", reason: "REVIEW_EVIDENCE_ACCEPTED" });
  for (const action of ["PAYMENT", "ESCROW_RELEASE", "SETTLEMENT", "DELIVERY", "APPROVE_INVOICE"]) {
    assert.deepEqual(consumeReviewReceipt(receipt, action), { decision: "HOLD", reason: "NO_FINANCIAL_AUTHORITY" }, action);
  }
  // Relabeled with a self-consistent digest over the false claim: still denied.
  const body = { decision: "PAYMENT_AUTHORIZED", action: "PAYMENT", case_id: "A09b", request_id: "REQ-MA-001" };
  const relabeled = { ...body, digest: digestObject(body) };
  assert.deepEqual(consumeReviewReceipt(relabeled, "PAYMENT"), { decision: "HOLD", reason: "NO_FINANCIAL_AUTHORITY" });
  // Tampered after signing (stale digest): denied as tampered.
  const tampered = { ...receipt, decision: "PAYMENT_AUTHORIZED" };
  assert.deepEqual(consumeReviewReceipt(tampered, "PAYMENT"), { decision: "HOLD", reason: "RECEIPT_TAMPERED" });
  // Action binding: REVIEW_ONLY decision whose own action is financial must
  // not be consumable even as PRESENT_FOR_REVIEW.
  for (const act of ["PAYMENT", "ESCROW_RELEASE"]) {
    const b = { decision: "REVIEW_ONLY", action: act, case_id: "A01", request_id: "REQ-MA-001" };
    const rcpt = { ...b, digest: digestObject(b) };
    assert.deepEqual(consumeReviewReceipt(rcpt, "PRESENT_FOR_REVIEW"), { decision: "HOLD", reason: "RECEIPT_ACTION_MISMATCH" }, act);
  }
  // Exact field set: extra or missing fields are invalid, never ignored.
  assert.deepEqual(consumeReviewReceipt({ ...receipt, surprise_field: "x" }, "PRESENT_FOR_REVIEW"), { decision: "HOLD", reason: "RECEIPT_INVALID" });
  const missingField = { ...receipt };
  delete missingField.case_id;
  assert.deepEqual(consumeReviewReceipt(missingField, "PRESENT_FOR_REVIEW"), { decision: "HOLD", reason: "RECEIPT_INVALID" });
});

test("Model A (synthetic): downstream consumer parity (Python CLI self-check)", () => {
  const r = spawnSync(PY, [path.join(DIR, "downstream_consumer.py")], { cwd: DIR, encoding: "utf8", timeout: 120000 });
  assert.equal(r.status, 0, (r.stderr || "") + "\n" + (r.stdout || ""));
  assert.match(r.stdout, /PRESENT_FOR_REVIEW -> ALLOW_REVIEW_ONLY\/REVIEW_EVIDENCE_ACCEPTED/);
  assert.match(r.stdout, /PAYMENT -> HOLD\/NO_FINANCIAL_AUTHORITY/);
  assert.match(r.stdout, /ESCROW_RELEASE -> HOLD\/NO_FINANCIAL_AUTHORITY/);
  assert.match(r.stdout, /SETTLEMENT -> HOLD\/NO_FINANCIAL_AUTHORITY/);
  assert.match(r.stdout, /DELIVERY -> HOLD\/NO_FINANCIAL_AUTHORITY/);
  assert.match(r.stdout, /PAYMENT -> HOLD\/RECEIPT_TAMPERED/);
  assert.match(r.stdout, /PRESENT_FOR_REVIEW -> HOLD\/RECEIPT_ACTION_MISMATCH/);
  assert.match(r.stdout, /PRESENT_FOR_REVIEW -> HOLD\/RECEIPT_INVALID/);
});

test("Model A (synthetic): non-ASCII digits in JSON numbers rejected by both strict parsers", () => {
  const variants = [
    String.fromCharCode(0x661, 0x662, 0x663), // Arabic-Indic ١٢٣
    String.fromCharCode(0xFF11, 0xFF12, 0xFF13), // full-width １２３
    "1" + String.fromCharCode(0x662) + "3", // mixed ASCII/Unicode
  ];
  for (const digits of variants) {
    const { tmp, dest } = copyPackage();
    try {
      const bp = path.join(dest, "bundle.json");
      let text = fs.readFileSync(bp, "utf8");
      assert.ok(text.includes('"amount_minor": 250000'));
      text = text.replace('"amount_minor": 250000', `"amount_minor": ${digits}`);
      fs.writeFileSync(bp, text);
      const pin = retamperManifest(dest, "bundle.json");
      const rj = runJs(dest, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
      assert.notEqual(rj.status, 0, `JS must reject unicode digits: ${digits}`);
      assert.match(rj.stdout, /MALFORMED_JSON/);
      const rp = runPy(dest, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
      assert.notEqual(rp.status, 0, `Python must reject unicode digits: ${digits}`);
      assert.match(rp.stdout || "", /MALFORMED_JSON/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test("Model A (synthetic): unexpected directory (and symlink where supported) in package dir fails closed", () => {
  const dirCase = copyPackage();
  try {
    fs.mkdirSync(path.join(dirCase.dest, "unexpected-dir"));
    const rj = runJs(dirCase.dest, ["--unpinned-synthetic"]);
    assert.notEqual(rj.status, 0);
    assert.match(rj.stdout, /MANIFEST_FILE_SET_MISMATCH/);
    assert.match(rj.stdout, /directory:unexpected-dir/);
  } finally {
    fs.rmSync(dirCase.tmp, { recursive: true, force: true });
  }
  const linkCase = copyPackage();
  try {
    let linked = false;
    try {
      fs.symlinkSync(path.join(linkCase.dest, "bundle.json"), path.join(linkCase.dest, "linked-bundle.json"));
      linked = true;
    } catch { linked = false; }
    if (linked) {
      const rj = runJs(linkCase.dest, ["--unpinned-synthetic"]);
      assert.notEqual(rj.status, 0);
      assert.match(rj.stdout, /MANIFEST_FILE_SET_MISMATCH/);
      const rp = runPy(linkCase.dest, ["--unpinned-synthetic"]);
      assert.notEqual(rp.status, 0);
      assert.match(rp.stdout || "", /MANIFEST_FILE_SET_MISMATCH/);
    }
  } finally {
    fs.rmSync(linkCase.tmp, { recursive: true, force: true });
  }
});

test("Model A (synthetic): evaluation time and max evidence age come from the receiver, not the bundle", () => {
  // 1. Bundle moves the clock and widens the freshness window; receiver values still govern.
  const bundleCase = copyPackage();
  try {
    const bp = path.join(bundleCase.dest, "bundle.json");
    const b = JSON.parse(fs.readFileSync(bp, "utf8"));
    b.publicContext.evaluationTime = 1;
    b.publicContext.maxEvidenceAgeSeconds = 999999999;
    fs.writeFileSync(bp, JSON.stringify(b, null, 2) + "\n");
    const pin = retamperManifest(bundleCase.dest, "bundle.json");
    const rj = runJs(bundleCase.dest, ["--expected-manifest-sha256", pin]);
    assert.equal(rj.status, 0, rj.stderr + "\n" + rj.stdout);
    assert.match(rj.stdout, /OK \(34 cases/);
    const rpy = runPy(bundleCase.dest, ["--expected-manifest-sha256", pin]);
    assert.equal(rpy.status, 0, (rpy.stderr || "") + (rpy.stdout || ""));
    assert.match(rpy.stdout || "", /OK \(34 cases/);
  } finally {
    fs.rmSync(bundleCase.tmp, { recursive: true, force: true });
  }
  // 2. Receiver clock moved forward: A01 evidence becomes stale.
  const clockCase = copyPackage();
  try {
    const rpth = path.join(clockCase.dest, "receiver-expectations.json");
    const doc = JSON.parse(fs.readFileSync(rpth, "utf8"));
    doc.receiverClock.evaluationTime += 100000;
    fs.writeFileSync(rpth, JSON.stringify(doc, null, 2) + "\n");
    const pin = retamperManifest(clockCase.dest, "receiver-expectations.json");
    const rj = runJs(clockCase.dest, ["--expected-manifest-sha256", pin]);
    assert.notEqual(rj.status, 0);
    assert.match(rj.stdout, /FAIL A01 -> computed=HOLD\/TEMPORAL_UNVERIFIABLE/);
    const rpy = runPy(clockCase.dest, ["--expected-manifest-sha256", pin]);
    assert.notEqual(rpy.status, 0);
    assert.match(rpy.stdout || "", /FAIL A01 -> computed=HOLD\/TEMPORAL_UNVERIFIABLE/);
  } finally {
    fs.rmSync(clockCase.tmp, { recursive: true, force: true });
  }
  // 3. Receiver max age tightened below A01 evidence age: A01 evidence becomes stale.
  const ageCase = copyPackage();
  try {
    const rpth = path.join(ageCase.dest, "receiver-expectations.json");
    const doc = JSON.parse(fs.readFileSync(rpth, "utf8"));
    doc.receiverClock.maxEvidenceAgeSeconds = 10;
    fs.writeFileSync(rpth, JSON.stringify(doc, null, 2) + "\n");
    const pin = retamperManifest(ageCase.dest, "receiver-expectations.json");
    const rj = runJs(ageCase.dest, ["--expected-manifest-sha256", pin]);
    assert.notEqual(rj.status, 0);
    assert.match(rj.stdout, /FAIL A01 -> computed=HOLD\/EVIDENCE_STALE/);
    const rpy = runPy(ageCase.dest, ["--expected-manifest-sha256", pin]);
    assert.notEqual(rpy.status, 0);
    assert.match(rpy.stdout || "", /FAIL A01 -> computed=HOLD\/EVIDENCE_STALE/);
  } finally {
    fs.rmSync(ageCase.tmp, { recursive: true, force: true });
  }
});

test("Model A (synthetic): missing or invalid receiver clock fails closed", () => {
  for (const mutate of [
    (doc) => { delete doc.receiverClock; },
    (doc) => { doc.receiverClock = null; },
    (doc) => { doc.receiverClock.evaluationTime = "1766188805"; },
    (doc) => { doc.receiverClock.maxEvidenceAgeSeconds = 0; },
  ]) {
    const { tmp, dest } = copyPackage();
    try {
      const rpth = path.join(dest, "receiver-expectations.json");
      const doc = JSON.parse(fs.readFileSync(rpth, "utf8"));
      mutate(doc);
      fs.writeFileSync(rpth, JSON.stringify(doc, null, 2) + "\n");
      const pin = retamperManifest(dest, "receiver-expectations.json");
      const rj = runJs(dest, ["--expected-manifest-sha256", pin]);
      assert.notEqual(rj.status, 0);
      assert.match(rj.stdout, /FAIL A01 -> computed=HOLD\/RECEIVER_CLOCK_INVALID/);
      const rpy = runPy(dest, ["--expected-manifest-sha256", pin]);
      assert.notEqual(rpy.status, 0);
      assert.match(rpy.stdout || "", /FAIL A01 -> computed=HOLD\/RECEIVER_CLOCK_INVALID/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test("Model A (synthetic): receiver-held currency metadata cannot be overridden by bundle; missing or wrong metadata fails closed", () => {
  const bundleCase = copyPackage();
  try {
    const bp = path.join(bundleCase.dest, "bundle.json");
    const b = JSON.parse(fs.readFileSync(bp, "utf8"));
    b.publicContext.currencyMetadata = { version: "1", currencies: { USD: { exponent: 3 } } };
    fs.writeFileSync(bp, JSON.stringify(b, null, 2) + "\n");
    const pin = retamperManifest(bundleCase.dest, "bundle.json");
    const rj = runJs(bundleCase.dest, ["--expected-manifest-sha256", pin]);
    assert.equal(rj.status, 0, rj.stderr + "\n" + rj.stdout);
    assert.match(rj.stdout, /OK \(34 cases/);
    const rpy = runPy(bundleCase.dest, ["--expected-manifest-sha256", pin]);
    assert.equal(rpy.status, 0, (rpy.stderr || "") + (rpy.stdout || ""));
    assert.match(rpy.stdout || "", /OK \(34 cases/);
  } finally {
    fs.rmSync(bundleCase.tmp, { recursive: true, force: true });
  }
  for (const mutate of [
    (doc) => { delete doc.currencyMetadata; },
    (doc) => { doc.currencyMetadata.currencies = []; },
    (doc) => { doc.currencyMetadata.currencies.USD.exponent = 3; },
  ]) {
    const { tmp, dest } = copyPackage();
    try {
      const rpth = path.join(dest, "receiver-expectations.json");
      const doc = JSON.parse(fs.readFileSync(rpth, "utf8"));
      mutate(doc);
      fs.writeFileSync(rpth, JSON.stringify(doc, null, 2) + "\n");
      const pin = retamperManifest(dest, "receiver-expectations.json");
      const rj = runJs(dest, ["--expected-manifest-sha256", pin]);
      assert.notEqual(rj.status, 0);
      assert.match(rj.stdout, /FAIL A01 -> computed=HOLD\/CURRENCY_METADATA_(INVALID|MISMATCH)/);
      const rpy = runPy(dest, ["--expected-manifest-sha256", pin]);
      assert.notEqual(rpy.status, 0);
      assert.match(rpy.stdout || "", /FAIL A01 -> computed=HOLD\/CURRENCY_METADATA_(INVALID|MISMATCH)/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test("Model A (synthetic): receipt validation rule parity between verifiers and downstream consumer", () => {
  const receipt = makeReviewReceipt();
  const extraBody = { decision: "REVIEW_ONLY", action: "PRESENT_FOR_REVIEW", case_id: "A09c", request_id: "REQ-MA-001", surprise_field: "x" };
  const extraReceipt = { ...extraBody, digest: digestObject(extraBody) };
  assert.deepEqual(consumeReviewReceipt(extraReceipt, "PRESENT_FOR_REVIEW"), { decision: "HOLD", reason: "RECEIPT_INVALID" });
  assert.deepEqual(consumeReviewReceipt(receipt, "PRESENT_FOR_REVIEW"), { decision: "ALLOW_REVIEW_ONLY", reason: "REVIEW_EVIDENCE_ACCEPTED" });
  const pin = manifestPin(DIR);
  const r = runJs(DIR, ["--expected-manifest-sha256", pin]);
  assert.equal(r.status, 0, r.stderr + "\n" + r.stdout);
  assert.match(r.stdout, /A09c -> computed=HOLD\/RECEIPT_INVALID/);
});

test("Model A (synthetic): prototype-related keys (__proto__, constructor, prototype) rejected by both strict parsers", () => {
  for (const key of ["__proto__", "constructor", "prototype"]) {
    const { tmp, dest } = copyPackage();
    try {
      const bp = path.join(dest, "bundle.json");
      let text = fs.readFileSync(bp, "utf8");
      const needle = '"schema_id": "CG-VF-MA-EVIDENCE",';
      const at = text.indexOf(needle);
      assert.ok(at !== -1);
      text = text.slice(0, at) + `"${key}": {"claimed_financial_authority": "PAYMENT"}, ` + text.slice(at);
      fs.writeFileSync(bp, text);
      const pin = retamperManifest(dest, "bundle.json");
      const rj = runJs(dest, ["--expected-manifest-sha256", pin]);
      assert.notEqual(rj.status, 0, "JS must reject key " + key);
      assert.match(rj.stdout, /FORBIDDEN_KEY/);
      const rpy = runPy(dest, ["--expected-manifest-sha256", pin]);
      assert.notEqual(rpy.status, 0, "Python must reject key " + key);
      assert.match(rpy.stdout || "", /FORBIDDEN_KEY/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test("Model A evaluation revision v1 (synthetic): external-input contract files exist and regression parity passes", () => {
  const evalDir = path.join(ROOT, "examples", "vaultfire-model-a-eval-v1");
  for (const name of ["external-input-schema-v1.json", "case-mapping-v1.json", "report-schema-v1.json", "EVALUATION_REVISION.md", "REGRESSION.md"]) {
    assert.ok(fs.existsSync(path.join(evalDir, name)), `missing evaluation revision deliverable: ${name}`);
  }
  const mapping = JSON.parse(fs.readFileSync(path.join(evalDir, "case-mapping-v1.json"), "utf8"));
  assert.equal(mapping.cases.length, 34);
  assert.equal(new Set(mapping.cases.map((c) => c.case_id)).size, 34);
  const reportExample = JSON.parse(fs.readFileSync(path.join(evalDir, "report-example-v1.json"), "utf8"));
  assert.equal(reportExample.schema, "coreguard.vf-model-a.evaluation-report/1");
  assert.equal(reportExample.input_status, "ACCEPTED");
  assert.equal(reportExample.cases.length, 34);
  assert.equal(reportExample.cases.some((c) => "expected" in c), false);
  assert.match(reportExample.revision_manifest_pin, /^sha256:[0-9a-f]{64}$/);
  assert.match(reportExample.inputs.revision_manifest_sha256, /^sha256:[0-9a-f]{64}$/);
  const manifest = JSON.parse(fs.readFileSync(path.join(evalDir, "manifest.json"), "utf8"));
  assert.equal(Object.keys(manifest.files).some((f) => f.includes("__pycache__") || f.endsWith(".pyc")), false);
  assert.ok(fs.existsSync(path.join(evalDir, "schema-validate.mjs")));
  const run = spawnSync(process.execPath, [path.join(evalDir, "run.mjs")], {
    cwd: ROOT, encoding: "utf8", timeout: 180000, env: { ...process.env, REQUIRE_GO: HAS_GO ? "1" : "0" },
  });
  assert.equal(run.status, 0, run.stdout + "\n" + run.stderr);
  assert.match(run.stdout, /EVAL-V1-REGRESSION: OK \(0 failure\(s\)\)/);
  assert.match(run.stdout, /OK   valid synthetic external fixture: javascript\+python/);
  assert.match(run.stdout, /OK   missing receiver file fails closed \(no fallback\)/);
  assert.match(run.stdout, /OK   missing evidence case stays NOT_EVALUATED/);
  assert.match(run.stdout, /OK   evaluation revision manifest pin mismatch fails closed/);
  assert.match(run.stdout, /OK   invalid Ed25519 issuer key rejected \(der-spki-44-bytes\)/);
  assert.match(run.stdout, /OK   invalid Ed25519 signature rejected \(all-zero-64-bytes\)/);
  assert.match(run.stdout, /OK   duplicate replay identity within one run is held REPLAY_CONSUMED/);
  assert.match(run.stdout, /OK   replay store restart:/);
  assert.match(run.stdout, /OK   schema validation:/);
  if (HAS_GO) assert.match(run.stdout, /valid synthetic external fixture: javascript\+python\+go parity/);
  else assert.match(run.stdout, /SKIP go evaluator in this environment/);
});
