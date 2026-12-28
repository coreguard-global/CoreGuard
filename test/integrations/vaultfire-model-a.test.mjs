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

test("Model A (synthetic): JS verifier passes pinned 24-case matrix + conformance", () => {
  const pin = manifestPin(DIR);
  const r = runJs(DIR, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
  assert.equal(r.status, 0, r.stderr + "\n" + r.stdout);
  assert.match(r.stdout, /VAULTFIRE-MODEL-A: OK \(24 cases, 7 conformance vectors, decision computed independently\)/);
  assert.match(r.stdout, /Manifest SHA-256: sha256:[0-9a-f]{64}/);
  for (const id of ["A01", "A02", "A03a", "A03b", "A06i", "A06j", "A06k", "A07", "A07b", "A08b", "A09", "A09b", "A10"]) {
    assert.match(r.stdout, new RegExp(`OK ${id} ->`));
  }
  assert.match(r.stdout, /A01 -> computed=REVIEW_ONLY\/ALL_CHECKS_MATCH/);
  assert.match(r.stdout, /A07b -> computed=REVIEW_ONLY\/ALL_CHECKS_MATCH/);
  assert.match(r.stdout, /A09 -> computed=HOLD\/NO_FINANCIAL_AUTHORITY/);
  assert.match(r.stdout, /A09b -> computed=HOLD\/NO_FINANCIAL_AUTHORITY/);
  assert.match(r.stdout, /A05 -> computed=HOLD\/ARTIFACT_DIGEST_MISMATCH/);
});

test("Model A (synthetic): Python verifier parity on same pinned manifest", () => {
  const pin = manifestPin(DIR);
  const r = runPy(DIR, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
  assert.equal(r.status, 0, (r.stderr || "") + "\n" + (r.stdout || ""));
  assert.match(r.stdout, /VAULTFIRE-MODEL-A: OK \(24 cases, 7 conformance vectors, decision computed independently\)/);
  assert.match(r.stdout, new RegExp(`Manifest SHA-256: ${pin}`));
});

test("Model A (synthetic): wrong manifest pin and evaluation-mode-without-pin fail closed", () => {
  const wrong = runJs(DIR, ["--require-manifest-pin", "--expected-manifest-sha256", "sha256:" + "0".repeat(64)]);
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stdout, /MANIFEST_PIN_MISMATCH/);
  const noPin = runJs(DIR, ["--evaluation-mode"]);
  assert.notEqual(noPin.status, 0);
  assert.match(noPin.stdout, /MANIFEST_PIN_REQUIRED/);
});

test("Model A (synthetic): JS and Python reports are byte-identical", () => {
  const { tmp, dest } = copyPackage();
  try {
    assert.equal(runJs(dest, []).status, 0);
    const rj = path.join(tmp, "report-js.json");
    const rp = path.join(tmp, "report-py.json");
    assert.equal(runJs(dest, ["--report", rj]).status, 0);
    const pr = runPy(dest, ["--report", rp]);
    assert.equal(pr.status, 0, (pr.stderr || "") + (pr.stdout || ""));
    const a = fs.readFileSync(rj);
    const b = fs.readFileSync(rp);
    assert.ok(a.equals(b), "JS/Python reports must be byte-identical");
    const report = JSON.parse(a.toString("utf8"));
    assert.equal(report.cases.length, 24);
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
    const needle = '"schema": "coreguard.vf-model-a.bundle/2",';
    assert.ok(text.includes(needle));
    text = text.replace(needle, needle + '\n  "schema": "coreguard.vf-model-a.bundle/2",');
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

test("Model A (synthetic): manifest file-set tampering fails closed (extra and missing files)", () => {
  const extra = copyPackage();
  try {
    fs.writeFileSync(path.join(extra.dest, "extra.txt"), "smuggled\n");
    const rj = runJs(extra.dest, []);
    assert.notEqual(rj.status, 0);
    assert.match(rj.stdout, /MANIFEST_FILE_SET_MISMATCH/);
  } finally {
    fs.rmSync(extra.tmp, { recursive: true, force: true });
  }
  const missing = copyPackage();
  try {
    fs.unlinkSync(path.join(missing.dest, "downstream_consumer.py"));
    const rj = runJs(missing.dest, []);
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
    const rj = runJs(dirCase.dest, []);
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
      const rj = runJs(linkCase.dest, []);
      assert.notEqual(rj.status, 0);
      assert.match(rj.stdout, /MANIFEST_FILE_SET_MISMATCH/);
      const rp = runPy(linkCase.dest, []);
      assert.notEqual(rp.status, 0);
      assert.match(rp.stdout || "", /MANIFEST_FILE_SET_MISMATCH/);
    }
  } finally {
    fs.rmSync(linkCase.tmp, { recursive: true, force: true });
  }
});

test("Model A (synthetic): receiver-held expected artifact_digest missing/mismatch causes A01 HOLD (fail closed)", () => {
  for (const mutation of ["missing", "wrong"]) {
    const { tmp, dest } = copyPackage();
    try {
      const rp = path.join(dest, "receiver-expectations.json");
      const rx = JSON.parse(fs.readFileSync(rp, "utf8"));
      if (mutation === "missing") delete rx.expected.artifact_digest;
      else rx.expected.artifact_digest = "sha256:" + "f".repeat(64);
      fs.writeFileSync(rp, JSON.stringify(rx, null, 2) + "\n");
      const pin = retamperManifest(dest, "receiver-expectations.json");
      const rj = runJs(dest, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
      assert.notEqual(rj.status, 0);
      const code = mutation === "missing" ? "EXPECTED_ARTIFACT_DIGEST_MISSING" : "EXPECTED_ARTIFACT_DIGEST_MISMATCH";
      assert.match(rj.stdout, new RegExp("FAIL A01 -> computed=HOLD/" + code));
      const rpy = runPy(dest, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
      assert.notEqual(rpy.status, 0);
      assert.match((rpy.stdout || ""), new RegExp("FAIL A01 -> computed=HOLD/" + code));
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
});

test("Model A (synthetic): receiver-held preparer_id missing or wrong causes A01 HOLD (fail closed)", () => {
  for (const mutation of ["missing", "wrong"]) {
    const { tmp, dest } = copyPackage();
    try {
      const rp = path.join(dest, "receiver-expectations.json");
      const rx = JSON.parse(fs.readFileSync(rp, "utf8"));
      if (mutation === "missing") delete rx.expectedAuthorities.preparation.preparer_id;
      else rx.expectedAuthorities.preparation.preparer_id = "preparer-UNAUTHORIZED";
      fs.writeFileSync(rp, JSON.stringify(rx, null, 2) + "\n");
      const pin = retamperManifest(dest, "receiver-expectations.json");
      const rj = runJs(dest, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
      assert.notEqual(rj.status, 0);
      assert.match(rj.stdout, /FAIL A01 -> computed=HOLD\/PREPARER_ID_MISMATCH/);
      const rpy = runPy(dest, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
      assert.notEqual(rpy.status, 0);
      assert.match((rpy.stdout || ""), /FAIL A01 -> computed=HOLD\/PREPARER_ID_MISMATCH/);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
});

test("Model A (synthetic): evidence preparer mismatch fails closed (tampered case)", () => {
  const { tmp, dest } = copyPackage();
  try {
    const bp = path.join(dest, "bundle.json");
    const b = JSON.parse(fs.readFileSync(bp, "utf8"));
    const a01 = b.cases.find((c) => c.id === "A01");
    a01.evidence.preparer_id = "preparer-UNAUTHORIZED";
    fs.writeFileSync(bp, JSON.stringify(b, null, 2) + "\n");
    const pin = retamperManifest(dest, "bundle.json");
    const rj = runJs(dest, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
    assert.notEqual(rj.status, 0);
    assert.match(rj.stdout, /FAIL A01 -> computed=HOLD\/PREPARER_ID_MISMATCH/);
    const rpy = runPy(dest, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
    assert.notEqual(rpy.status, 0);
    assert.match((rpy.stdout || ""), /FAIL A01 -> computed=HOLD\/PREPARER_ID_MISMATCH/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("Model A (synthetic): self-consistent artifact substitution fails closed when receiver expected digest is unchanged (tamper)", () => {
  // Recompute a digest using the same canonicalization the verifier uses: easiest is to read the digest
  // produced by a known-good recomputation via the verifier's own build-style canonical JSON.
  // We construct the substituted artifact, then get its digest by running a tiny node snippet.
  const { tmp, dest } = copyPackage();
  try {
    const bp = path.join(dest, "bundle.json");
    const b = JSON.parse(fs.readFileSync(bp, "utf8"));
    const a01 = b.cases.find((c) => c.id === "A01");
    const substituted = { ...a01.evidence.artifact, amount_minor: 1 };
    // compute digest via node using the package's own canonicalizer through verify.mjs contract is heavy;
    // instead compute via JSON-canonical-like approach: canonicalize uses sorted keys recursively.
    function canon(v){ if(v===null||typeof v!=='object') return JSON.stringify(v); if(Array.isArray(v)) return '['+v.map(canon).join(',')+']'; const ks=Object.keys(v).sort(); return '{'+ks.map(k=>JSON.stringify(k)+':'+canon(v[k])).join(',')+'}'; }
    const subDigest = "sha256:" + createHash("sha256").update(Buffer.from(canon(substituted),"utf8")).digest("hex");
    a01.evidence.artifact = substituted;
    a01.evidence.artifact_digest = subDigest; // self-consistent with substituted artifact
    fs.writeFileSync(bp, JSON.stringify(b, null, 2) + "\n");
    const pin = retamperManifest(dest, "bundle.json"); // receiver-expectations.json left unchanged (still expects original digest)
    const rj = runJs(dest, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
    assert.notEqual(rj.status, 0);
    assert.match(rj.stdout, /FAIL A01 -> computed=HOLD\/EXPECTED_ARTIFACT_DIGEST_MISMATCH/);
    const rpy = runPy(dest, ["--require-manifest-pin", "--expected-manifest-sha256", pin]);
    assert.notEqual(rpy.status, 0);
    assert.match((rpy.stdout || ""), /FAIL A01 -> computed=HOLD\/EXPECTED_ARTIFACT_DIGEST_MISMATCH/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
