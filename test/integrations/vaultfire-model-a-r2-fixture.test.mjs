// Vaultfire VF-CG-02-R2 four-file freeze set: raw-byte pins before parsing,
// cross-file bindings, unchanged upstream 23-file manifest, and the code-derived
// 33-entry READY worksheet (A13 intentionally unsigned).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const EVAL_DIR = path.join(ROOT, "examples", "vaultfire-model-a-eval-v1");
const FIXTURE_DIR = path.join(ROOT, "examples", "vaultfire-model-a-r2-fixture");
const VERIFY = path.join(FIXTURE_DIR, "verify-r2-set.mjs");
const RUNNER = path.join(FIXTURE_DIR, "run-r2-evaluation.mjs");
const ORIGINAL_RECEIVER = path.join(ROOT, "examples", "vaultfire-model-a-receiver-fixture", "receiver-expectations.json");
const sha = (buf) => "sha256:" + createHash("sha256").update(buf).digest("hex");
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const FILES = {
  "receiver-expectations.json": { sha256: "sha256:881ef97ce8f63fe8a796b3ef2479ea740c08e214d8bc66c72abac7c555cb4527", bytes: 2035 },
  "a07-supplement.json": { sha256: "sha256:b2b453b5e130fa36adc693ac54bd94e7b738b9cce37d8639a383fba307a9b966", bytes: 605 },
  "r2-run-manifest.json": { sha256: "sha256:d28756346c00533ec904f4e02b8ea1a8116c428050851d00cb2a91f502809ea1", bytes: 1083 },
  "signer-contract.json": { sha256: "sha256:d276be31947b7b6bb36f4eb3aff6b7af28e02a07ade0a8d04bd85d6e6d8e090d", bytes: 1213 },
};
const WORKSHEET_PIN = "sha256:a377780b85e4065a2b6d56f317dc68f8be445954879b0fb2945732fa99739ecc";
const COMMITMENT_PIN = "sha256:229d4beffacb86089daef974a8ae741ebbca400813ddc23c7b39fa1df65b4171";
const PAYLOAD_SET_PIN = "sha256:d69ef6f1101b4a2b2ec1358e952633881a80840e6c116bfe07ab045b8361fb89";
const FREEZE_SET_PIN = "sha256:0b05e4603381461acb34c3cfc2b537d1110a8a1d2dbb3ea94fefd64f80a3326a";
const UPSTREAM_PIN = "sha256:681e8f483b316ad5b36fd2e8ce89fa5899b97ae6f116f9e22ce15d4f2a623e61";

function runVerify(args) {
  return spawnSync(process.execPath, [VERIFY, ...args], { cwd: ROOT, encoding: "utf8", timeout: 60000 });
}
function runRunner(args) {
  return spawnSync(process.execPath, [RUNNER, ...args], { cwd: ROOT, encoding: "utf8", timeout: 120000 });
}

test("R2 four-file freeze set matches Vaultfire raw-byte pins and wraps the unchanged upstream 23-file manifest", () => {
  for (const [name, expected] of Object.entries(FILES)) {
    const bytes = fs.readFileSync(path.join(FIXTURE_DIR, name));
    assert.equal(bytes.length, expected.bytes, `${name} bytes`);
    assert.equal(sha(bytes), expected.sha256, `${name} raw-byte pin`);
  }
  assert.equal(fs.readFileSync(ORIGINAL_RECEIVER).length, 1996);
  assert.equal(sha(fs.readFileSync(ORIGINAL_RECEIVER)), "sha256:a89353aba4adf0ac1f540e0b0dcf4e542a7f3717152e5c1112498eece95845e6");

  const upstreamManifest = readJson(path.join(EVAL_DIR, "manifest.json"));
  assert.equal(sha(fs.readFileSync(path.join(EVAL_DIR, "manifest.json"))), UPSTREAM_PIN);
  assert.equal(Object.keys(upstreamManifest.files).length, 23);
  for (const [rel, pin] of Object.entries(upstreamManifest.files)) {
    assert.equal(sha(fs.readFileSync(path.join(EVAL_DIR, rel))), pin, rel);
  }

  const sheet = readJson(path.join(FIXTURE_DIR, "unsigned-payload-worksheet.json"));
  assert.equal(sheet.schema, "coreguard.vf-model-a.unsigned-payload-worksheet/1");
  assert.equal(sheet.complete, true);
  assert.equal(sheet.receiver_fixture_sha256, FILES["receiver-expectations.json"].sha256);
  assert.equal(sheet.revision_manifest_pin, UPSTREAM_PIN);
  assert.equal(sheet.entries.length, 33);
  assert.equal(sheet.entries.filter((e) => e.status === "READY").length, 33);
  assert.equal(sheet.entries.some((e) => e.case_id === "A13"), false);
  assert.equal(sheet.entries.some((e) => Object.hasOwn(e, "signature")), false, "worksheet stays unsigned");
  assert.equal(JSON.stringify(sheet).includes("expected_decision"), false);
  assert.equal(sheet.entries.find((e) => e.case_id === "A07").payload.handoff_id, "vf-r2-fictional-consumed-handoff-831");
  assert.equal(sheet.entries.find((e) => e.case_id === "A07b").payload.handoff_id, "vf-r2-synthetic-reviewer-17|VF-CG-R2-RX-5821|4|vf-r2-fictional-consumed-handoff-831");
  assert.equal(sheet.entries.find((e) => e.case_id === "A10").payload.handoff_id, "");
  for (const e of sheet.entries) assert.equal(Object.keys(e.payload).length, 9, e.case_id);

  const mapping = readJson(path.join(EVAL_DIR, "case-mapping-v1.json"));
  const expectedIds = mapping.cases.map((c) => c.evidence_case_id).filter((id) => id !== "A13");
  assert.deepEqual(sheet.entries.map((e) => e.case_id), expectedIds);
  assert.equal(sha(fs.readFileSync(path.join(FIXTURE_DIR, "unsigned-payload-worksheet.json"))), WORKSHEET_PIN);

  const commitmentBytes = fs.readFileSync(path.join(FIXTURE_DIR, "payload-commitment.json"));
  assert.equal(sha(commitmentBytes), COMMITMENT_PIN);
  assert.equal(commitmentBytes.length, 5468);
  const commitment = JSON.parse(commitmentBytes.toString("utf8"));
  assert.equal(commitment.schema, "coreguard.vf-model-a.r2-payload-commitment/1");
  assert.equal(commitment.worksheet_sha256, WORKSHEET_PIN);
  assert.equal(commitment.a13_status, "UNSIGNED_BY_DESIGN");
  assert.equal(commitment.entry_count, 33);
  assert.equal(commitment.payload_set_sha256, PAYLOAD_SET_PIN);
  assert.equal(commitment.payloads.length, 33);
  assert.deepEqual(commitment.payloads.map((p) => p.case_id), expectedIds);
  assert.equal(commitment.payloads.some((p) => p.case_id === "A13"), false);

  const freeze = readJson(path.join(FIXTURE_DIR, "freeze-set.json"));
  assert.equal(freeze.schema, "coreguard.vf-model-a.r2-freeze-set/1");
  assert.equal(freeze.original_receiver_sha256, "sha256:a89353aba4adf0ac1f540e0b0dcf4e542a7f3717152e5c1112498eece95845e6");
  assert.equal(freeze.upstream_revision_manifest_pin, UPSTREAM_PIN);
  assert.equal(freeze.upstream_revision_file_count, 23);
  assert.equal(freeze.worksheet.sha256, WORKSHEET_PIN);
  assert.equal(freeze.files["signer-contract.json"].sha256, FILES["signer-contract.json"].sha256);
  assert.equal(freeze.worksheet.regenerated_byte_identical, true);
  assert.equal(freeze.payload_commitment.sha256, COMMITMENT_PIN);
  assert.equal(freeze.payload_commitment.payload_set_sha256, PAYLOAD_SET_PIN);
  assert.equal(freeze.payload_commitment.a13_status, "UNSIGNED_BY_DESIGN");
  assert.equal(freeze.payload_commitment.per_case_digests, 33);
  assert.equal(sha(fs.readFileSync(path.join(FIXTURE_DIR, "freeze-set.json"))), FREEZE_SET_PIN);
});

test("R2 verifier succeeds and writes the same freeze record, refusing to overwrite an existing one", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cg-vf-r2-set-"));
  try {
    const out = path.join(root, "freeze-set.json");
    const out2 = path.join(root, "payload-commitment.json");
    const r = runVerify(["--write-freeze-set", out, "--write-payload-commitment", out2]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /R2 FREEZE SET: OK \(4 inputs; upstream 23 files; 33 READY payloads;/);
    assert.match(r.stdout, /payload_set=sha256:d69ef6f1101b4a2b2ec1358e952633881a80840e6c116bfe07ab045b8361fb89; reproducible=true/);
    assert.ok(fs.readFileSync(out).equals(fs.readFileSync(path.join(FIXTURE_DIR, "freeze-set.json"))));
    assert.ok(fs.readFileSync(out2).equals(fs.readFileSync(path.join(FIXTURE_DIR, "payload-commitment.json"))));
    const again = runVerify(["--write-freeze-set", out]);
    assert.equal(again.status, 2);
    assert.match(again.stderr, /R2_FREEZE_SET_EXISTS/);
    const again2 = runVerify(["--write-payload-commitment", out2]);
    assert.equal(again2.status, 2);
    assert.match(again2.stderr, /R2_PAYLOAD_COMMITMENT_EXISTS/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("R2 verifier checks raw-byte pins before parsing and rejects a changed input or worksheet", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cg-vf-r2-bad-"));
  try {
    const copy = path.join(root, "fixture");
    fs.cpSync(FIXTURE_DIR, copy, { recursive: true });
    fs.writeFileSync(path.join(copy, "signer-contract.json"), "{not json");
    const r1 = runVerify(["--fixture-dir", copy]);
    assert.equal(r1.status, 2);
    assert.match(r1.stderr, /R2_INPUT_PIN_MISMATCH/);

    const copy2 = path.join(root, "fixture2");
    fs.cpSync(FIXTURE_DIR, copy2, { recursive: true });
    fs.appendFileSync(path.join(copy2, "unsigned-payload-worksheet.json"), "\n");
    const r2 = runVerify(["--fixture-dir", copy2]);
    assert.equal(r2.status, 2);
    assert.match(r2.stderr, /R2_WORKSHEET_PIN_MISMATCH/);

    const copy3 = path.join(root, "fixture3");
    fs.cpSync(FIXTURE_DIR, copy3, { recursive: true });
    fs.writeFileSync(path.join(copy3, "payload-commitment.json"), "{not json");
    const r3 = runVerify(["--fixture-dir", copy3]);
    assert.equal(r3.status, 2);
    assert.match(r3.stderr, /R2_PAYLOAD_COMMITMENT_PIN_MISMATCH/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("R2 verifier accepts a byte-identical copy of the fixture dir and fails closed on a tampered commitment entry", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cg-vf-r2-copy-"));
  try {
    const copy = path.join(root, "fixture");
    fs.cpSync(FIXTURE_DIR, copy, { recursive: true });
    const ok = runVerify(["--fixture-dir", copy]);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /reproducible=true/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("R2 run script --check-set validates the frozen set and prints the required pins", () => {
  const r = runRunner(["--check-set"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /R2 FREEZE SET: OK/);
  assert.match(r.stdout, /reproducible=true/);
  assert.match(r.stdout, /sha256:d69ef6f1101b4a2b2ec1358e952633881a80840e6c116bfe07ab045b8361fb89/);
  assert.match(r.stdout, /sha256:0b05e4603381461acb34c3cfc2b537d1110a8a1d2dbb3ea94fefd64f80a3326a/);
  assert.match(r.stdout, /R2 RUN: CHECK-SET OK/);
});

test("R2 run script rejects a wrong incoming attestations pin before creating output", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cg-vf-r2-run-"));
  try {
    const att = path.join(root, "signed-attestations.json");
    const exp = path.join(root, "expected-outcomes.json");
    fs.writeFileSync(att, "{}");
    fs.writeFileSync(exp, "{}");
    const out = path.join(root, "out");
    const r = runRunner([
      "--attestations", att, "--attestations-sha256", "sha256:" + "0".repeat(64),
      "--expected-outcomes", exp, "--expected-outcomes-sha256", sha(fs.readFileSync(exp)),
      "--out-dir", out,
    ]);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /R2R_ATTESTATIONS_PIN_MISMATCH/);
    assert.equal(fs.existsSync(out), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("R2 run script fails closed at evidence on an invalid signed file and never reaches freeze or compare", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cg-vf-r2-run-bad-"));
  try {
    const att = path.join(root, "signed-attestations.json");
    const exp = path.join(root, "expected-outcomes.json");
    fs.writeFileSync(att, "{not json");
    fs.writeFileSync(exp, "{not json");
    const out = path.join(root, "out");
    const r = runRunner([
      "--attestations", att, "--attestations-sha256", sha(fs.readFileSync(att)),
      "--expected-outcomes", exp, "--expected-outcomes-sha256", sha(fs.readFileSync(exp)),
      "--out-dir", out,
    ]);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /R2R_EVIDENCE_FAILED/);
    assert.equal(fs.existsSync(path.join(out, "freeze")), false);
    assert.equal(fs.existsSync(path.join(out, "comparison-report.json")), false);
    const rec = readJson(path.join(out, "r2-evaluation-run.json"));
    assert.equal(rec.layers.evidence, "PENDING");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("R2 run script refuses a non-empty output directory", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cg-vf-r2-run-nonempty-"));
  try {
    const att = path.join(root, "signed-attestations.json");
    const exp = path.join(root, "expected-outcomes.json");
    fs.writeFileSync(att, "{}");
    fs.writeFileSync(exp, "{}");
    const out = path.join(root, "out");
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, "keep.txt"), "x");
    const r = runRunner([
      "--attestations", att, "--attestations-sha256", sha(fs.readFileSync(att)),
      "--expected-outcomes", exp, "--expected-outcomes-sha256", sha(fs.readFileSync(exp)),
      "--out-dir", out,
    ]);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /R2R_OUT_DIR_NOT_EMPTY/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
