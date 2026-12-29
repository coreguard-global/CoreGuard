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

test("Model A (synthetic): JS verifier passes pinned 28-case matrix + conformance", () => {
  const pin = manifestPin(DIR);
  const r = runJs(DIR, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
  assert.equal(r.status, 0, r.stderr + "\n" + r.stdout);
  assert.match(r.stdout, /VAULTFIRE-MODEL-A: OK \(28 cases, 7 conformance vectors, decision computed independently\)/);
  assert.match(r.stdout, /Manifest SHA-256: sha256:[0-9a-f]{64}/);
  for (const id of ["A01", "A02", "A03a", "A03b", "A05b", "A06i", "A06j", "A06k", "A07", "A07b", "A08b", "A09", "A09b", "A10", "A11", "A11b", "A12"]) {
    assert.match(r.stdout, new RegExp(`OK ${id} ->`));
  }
  assert.match(r.stdout, /A01 -> computed=REVIEW_ONLY\/ALL_CHECKS_MATCH/);
  assert.match(r.stdout, /A07b -> computed=REVIEW_ONLY\/ALL_CHECKS_MATCH/);
  assert.match(r.stdout, /A09 -> computed=HOLD\/NO_FINANCIAL_AUTHORITY/);
  assert.match(r.stdout, /A09b -> computed=HOLD\/NO_FINANCIAL_AUTHORITY/);
  assert.match(r.stdout, /A05b -> computed=HOLD\/EXPECTED_ARTIFACT_DIGEST_MISMATCH/);
  assert.match(r.stdout, /A11 -> computed=HOLD\/PREPARER_MISMATCH/);
  assert.match(r.stdout, /A11b -> computed=HOLD\/PREPARER_MISMATCH/);
  assert.match(r.stdout, /A12 -> computed=HOLD\/EVIDENCE_STALE/);
});

test("Model A (synthetic): Python verifier parity on same pinned manifest", () => {
  const pin = manifestPin(DIR);
  const r = runPy(DIR, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
  assert.equal(r.status, 0, (r.stderr || "") + "\n" + (r.stdout || ""));
  assert.match(r.stdout, /VAULTFIRE-MODEL-A: OK \(28 cases, 7 conformance vectors, decision computed independently\)/);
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
    assert.equal(report.cases.length, 28);
    assert.equal(report.conformance.vectors.length, 7);
    assert.ok(report.cases.every((c) => c.ok === true));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Model A (synthetic): duplicate JSON keys rejected by strict parser (JS and Python)", () => {
  const { tmp, dest } = copyPackage();
  try {
    const bp = path.join(dest, "bundle.json");
    let text = fs.readFileSync(bp, "utf8");
    const needle = '"schema": "coreguard.vf-model-a.bundle/4",';
    assert.ok(text.includes(needle));
    text = text.replace(needle, needle + '\n  "schema": "coreguard.vf-model-a.bundle/4",');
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
    assert.match(rj.stdout, /OK \(28 cases/);
    const rpy = runPy(bundleCase.dest, ["--expected-manifest-sha256", pin]);
    assert.equal(rpy.status, 0, (rpy.stderr || "") + (rpy.stdout || ""));
    assert.match(rpy.stdout || "", /OK \(28 cases/);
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

test("Model A (synthetic): externally held receiver expectations pass with bound sha256 and byte-identical reports", () => {
  const { tmp, dest } = copyPackage();
  try {
    const ext = path.join(tmp, "receiver-held-expectations.json");
    fs.copyFileSync(path.join(dest, "receiver-expectations.json"), ext);
    const pin = manifestPin(dest);
    const extSha = "sha256:" + createHash("sha256").update(fs.readFileSync(ext)).digest("hex");
    const args = ["--expected-manifest-sha256", pin, "--external-receiver-expectations", ext];
    const rj = runJs(dest, args);
    assert.equal(rj.status, 0, rj.stderr + "\n" + rj.stdout);
    assert.match(rj.stdout, /VAULTFIRE-MODEL-A: OK \(28 cases, 7 conformance vectors, decision computed independently\)/);
    const rpy = runPy(dest, args);
    assert.equal(rpy.status, 0, (rpy.stderr || "") + "\n" + (rpy.stdout || ""));
    assert.match(rpy.stdout || "", /VAULTFIRE-MODEL-A: OK \(28 cases, 7 conformance vectors, decision computed independently\)/);
    const rjp = path.join(tmp, "external-js.json");
    const rpp = path.join(tmp, "external-py.json");
    assert.equal(runJs(dest, [...args, "--report", rjp]).status, 0);
    assert.equal(runPy(dest, [...args, "--report", rpp]).status, 0);
    const a = fs.readFileSync(rjp);
    const b = fs.readFileSync(rpp);
    assert.ok(a.equals(b), "JS/Python external-expectations reports must be byte-identical");
    const report = JSON.parse(a.toString("utf8"));
    assert.equal(report.manifestSha256, pin);
    assert.equal(report.receiverExpectationsSha256, extSha);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Model A (synthetic): external expectations fail closed on in-package path, missing file, and tampered expected digest", () => {
  const { tmp, dest } = copyPackage();
  try {
    const pin = manifestPin(dest);
    const base = ["--expected-manifest-sha256", pin, "--external-receiver-expectations"];
    const inside = path.join(dest, "receiver-expectations.json");
    const missing = path.join(tmp, "does-not-exist.json");
    const ext = path.join(tmp, "tampered-expectations.json");
    const doc = JSON.parse(fs.readFileSync(inside, "utf8"));
    doc.expected.artifact_digest = "sha256:" + "1".repeat(64);
    fs.writeFileSync(ext, JSON.stringify(doc, null, 2) + "\n");
    for (const [target, reason] of [[inside, "EXTERNAL_EXPECTATIONS_INSIDE_PACKAGE"], [missing, "EXTERNAL_EXPECTATIONS_UNREADABLE"]]) {
      const rj = runJs(dest, [...base, target]);
      assert.notEqual(rj.status, 0);
      assert.match(rj.stdout, new RegExp(reason));
      const rpy = runPy(dest, [...base, target]);
      assert.notEqual(rpy.status, 0);
      assert.match(rpy.stdout || "", new RegExp(reason));
    }
    const rj = runJs(dest, [...base, ext]);
    assert.notEqual(rj.status, 0);
    assert.match(rj.stdout, /FAIL A01 -> computed=HOLD\/EXPECTED_ARTIFACT_DIGEST_MISMATCH/);
    const rpy = runPy(dest, [...base, ext]);
    assert.notEqual(rpy.status, 0);
    assert.match(rpy.stdout || "", /FAIL A01 -> computed=HOLD\/EXPECTED_ARTIFACT_DIGEST_MISMATCH/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
