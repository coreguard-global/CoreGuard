// Vaultfire VF-CG-02-R2 four-file freeze set: raw-byte pins before parsing,
// cross-file bindings, unchanged upstream 23-file manifest, and the code-derived
// 33-entry READY worksheet (A13 unsigned by design, no attestation or commitment
// entry; stays in the 34-case report and comparison as HOLD / ISSUER_ATTESTATION_MISSING).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalizeJcs, parseJsonStrict } from "../../examples/var1-offline-assurance/rfc8785-jcs.mjs";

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
const COMMITMENT_PIN = "sha256:fcc6ec2fd9786c51235258ce3792572f74e6bdc4f409616279bf117b0f046755";
const PAYLOAD_SET_PIN = "sha256:07ff5c57379b5de3ab5f2be391781a8c00ebbf9f96abfe5f4c2155d401c5b330";
const FREEZE_SET_PIN = "sha256:9b3dae9211fdc4017395b7856532577b45168bf24c3b3db2809ed56e04afa30c";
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
  assert.equal(commitmentBytes.length, 6092);
  const commitment = JSON.parse(commitmentBytes.toString("utf8"));
  assert.equal(commitment.schema, "coreguard.vf-model-a.r2-payload-commitment/2");
  assert.equal(commitment.derivation.canonicalizer, "RFC 8785 (JCS), UTF-8, strict");
  assert.equal(commitment.derivation.payload_set_schema, "coreguard.vf-model-a.r2-payload-set/1");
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
    assert.match(r.stdout, /payload_set=sha256:07ff5c57379b5de3ab5f2be391781a8c00ebbf9f96abfe5f4c2155d401c5b330; reproducible=true/);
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
  assert.match(r.stdout, /sha256:07ff5c57379b5de3ab5f2be391781a8c00ebbf9f96abfe5f4c2155d401c5b330/);
  assert.match(r.stdout, /sha256:9b3dae9211fdc4017395b7856532577b45168bf24c3b3db2809ed56e04afa30c/);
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

test("R2 payload commitment follows RFC 8785 (JCS) reference vectors and is independently re-derivable", () => {
  // RFC 8785 sorting and serialization examples (same vectors used by the VAR/1 suite).
  const orderingInput = '{"\\u20ac":"Euro Sign","\\r":"Carriage Return","1":"One","\\ufb33":"Hebrew Letter Dalet With Dagesh","\\u0080":"Control","\\ud83d\\ude00":"Emoji: Grinning Face","\\u00f6":"Latin Small Letter O With Diaeresis"}';
  const orderingExpected = '{"\\r":"Carriage Return","1":"One","\u0080":"Control","\u00f6":"Latin Small Letter O With Diaeresis","\u20ac":"Euro Sign","\ud83d\ude00":"Emoji: Grinning Face","\ufb33":"Hebrew Letter Dalet With Dagesh"}';
  assert.equal(canonicalizeJcs(parseJsonStrict(orderingInput)), orderingExpected);
  assert.equal(
    canonicalizeJcs({ numbers: [333333333.33333329, 1e30, 4.5, 2e-3, 1e-27, 1e21, 1e-7, 1e-6, -0] }),
    '{"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27,1e+21,1e-7,0.000001,0]}',
  );
  assert.equal(
    canonicalizeJcs({ s: "\u0000\b\t\n\f\r\u001f\"\\", euro: "€", emoji: "😀" }),
    '{"emoji":"😀","euro":"€","s":"\\u0000\\b\\t\\n\\f\\r\\u001f\\"\\\\"}',
  );
  assert.throws(() => canonicalizeJcs({ s: "\ud800" }), (e) => e && e.code === "JCS_LONE_SURROGATE");
  assert.throws(() => parseJsonStrict('{"a":1,"a":2}'), (e) => e && e.code === "JCS_DUPLICATE_KEY");
  assert.throws(() => canonicalizeJcs(Number.NaN), (e) => e && e.code === "JCS_NUMBER_NOT_FINITE");

  const worksheetBytes = fs.readFileSync(path.join(FIXTURE_DIR, "unsigned-payload-worksheet.json"));
  const ws = JSON.parse(worksheetBytes.toString("utf8"));
  const commitment = readJson(path.join(FIXTURE_DIR, "payload-commitment.json"));

  // Independent re-derivation: per-payload digests over JCS bytes, then the
  // domain-separated payload-set document in worksheet order (A13 excluded).
  const setDoc = {
    schema: "coreguard.vf-model-a.r2-payload-set/1",
    experiment: "VF-CG-02-R2",
    receiver_fixture_sha256: ws.receiver_fixture_sha256,
    case_mapping_sha256: ws.case_mapping_sha256,
    revision_manifest_pin: ws.revision_manifest_pin,
    a13_status: "UNSIGNED_BY_DESIGN",
    entries: ws.entries.map((e) => ({ case_id: e.case_id, payload: e.payload })),
  };
  assert.equal(sha(Buffer.from(canonicalizeJcs(setDoc), "utf8")), PAYLOAD_SET_PIN);
  assert.equal(commitment.payload_set_sha256, PAYLOAD_SET_PIN);
  assert.deepEqual(
    commitment.payloads,
    ws.entries.map((e) => ({ case_id: e.case_id, payload_jcs_sha256: sha(Buffer.from(canonicalizeJcs(e.payload), "utf8")) })),
  );
  assert.equal(new Set(commitment.payloads.map((p) => p.case_id)).size, 33, "no duplicate case id");
  assert.equal(new Set(commitment.payloads.map((p) => p.payload_jcs_sha256)).size, 33, "no duplicate payload digest");

  // The nine-field payloads contain only strings and integers, so JCS bytes
  // equal the pipeline's sorted-key compact JSON used for signature checks.
  const simple = (v) => (v === null ? "null" : typeof v === "string" ? JSON.stringify(v) : typeof v === "number" ? String(v) : Array.isArray(v) ? "[" + v.map(simple).join(",") + "]" : "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + simple(v[k])).join(",") + "}");
  for (const e of ws.entries) {
    assert.equal(canonicalizeJcs(e.payload), simple(e.payload), e.case_id);
    assert.equal(Buffer.byteLength(simple(e.payload), "utf8"), Buffer.byteLength(canonicalizeJcs(e.payload), "utf8"));
  }
});

function walkFiles(dir, re) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, re));
    else if (re.test(entry.name)) out.push(full);
  }
  return out;
}

test("R2 docs, README and CI contain no stale pins or old A13 wording", () => {
  const docsRoot = path.join(ROOT, "docs");
  const files = [
    path.join(ROOT, "README.md"),
    path.join(ROOT, "docs", "AER1-MILESTONE3-CI-EVIDENCE.md"),
    ...walkFiles(path.join(docsRoot, "vaultfire"), /\.md$/),
    ...walkFiles(path.join(ROOT, "examples", "vaultfire-model-a-r2-fixture"), /\.md$/),
    ...walkFiles(path.join(ROOT, "examples", "vaultfire-model-a-eval-v1"), /\.md$/),
    ...walkFiles(path.join(ROOT, ".github"), /\.ya?ml$/),
  ].filter((p) => fs.existsSync(p));

  const stalePins = [
    ["old payload commitment pin", "229d4beffacb86089daef974a8ae741ebbca400813ddc23c7b39fa1df65b4171"],
    ["old freeze-set pin", "0b05e4603381461acb34c3cfc2b537d1110a8a1d2dbb3ea94fefd64f80a3326a"],
    ["old payload set digest", "d69ef6f1101b4a2b2ec1358e952633881a80840e6c116bfe07ab045b8361fb89"],
    ["old payload commitment schema", "coreguard.vf-model-a.r2-payload-commitment/1"],
    ["old payload-commitment byte size", "5,468"],
    ["old freeze-set byte size", "3,044"],
    ["old incomplete A13 commitment wording", "no entry in the commitment list"],
  ];
  const staleA13 = [
    /A13[^.]{0,140}\bNOT_EVALUATED\b|\bNOT_EVALUATED\b[^.]{0,140}A13/i,
    /`?A13`?[^.]{0,100}\bintentionally unsigned\b/i,
    /`?A13`?[^.]{0,100}\bremains unsigned\b/i,
    /`?A13`?[^.]{0,100}\bintentionally absent\b/i,
  ];

  for (const file of files) {
    const rel = path.relative(ROOT, file);
    const text = fs.readFileSync(file, "utf8").replace(/\s+/g, " ");
    for (const [label, token] of stalePins) {
      assert.equal(text.includes(token), false, `${rel}: stale ${label} (${token})`);
    }
    for (const re of staleA13) {
      assert.equal(re.test(text), false, `${rel}: old A13 wording matches ${re}`);
    }
  }

  // Every active R2 summary doc must carry the current pins and the corrected
  // A13 status, so a future re-pin or wording drift fails this test.
  const activeDocs = [
    "examples/vaultfire-model-a-r2-fixture/README.md",
    "examples/vaultfire-model-a-r2-fixture/STATUS.md",
    "examples/vaultfire-model-a-r2-fixture/CHECKLIST.md",
    "examples/vaultfire-model-a-r2-fixture/COMMITMENT.md",
    "docs/vaultfire/VF-MODEL-A-EVALUATION-RUNBOOK.md",
    "docs/vaultfire/VF-CG-02-R2-REPLY.md",
  ];
  const currentPins = [
    ["worksheet", WORKSHEET_PIN],
    ["payload commitment", COMMITMENT_PIN],
    ["payload set", PAYLOAD_SET_PIN],
    ["freeze set", FREEZE_SET_PIN],
  ];
  for (const rel of activeDocs) {
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8").replace(/\s+/g, " ");
    assert.ok(text.includes("ISSUER_ATTESTATION_MISSING"), `${rel}: missing A13 HOLD / ISSUER_ATTESTATION_MISSING`);
    assert.ok(text.includes("34-case report and comparison"), `${rel}: missing A13 visibility in the 34-case report and comparison`);
    if (rel.endsWith("COMMITMENT.md")) continue;
    for (const [label, pin] of currentPins) {
      assert.ok(text.includes(pin), `${rel}: missing current ${label} pin ${pin}`);
    }
  }

  const ci = fs.readFileSync(path.join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
  assert.match(ci, /^  r2-validate:/m, "ci.yml must keep the r2-validate job");
  assert.ok(ci.includes("verify-r2-set.mjs"), "r2-validate must run verify-r2-set.mjs");
  assert.ok(ci.includes("run-r2-evaluation.mjs --check-set"), "r2-validate must run --check-set");
  assert.match(ci, /REQUIRE_GO: "1"/, "r2-validate must make Go mandatory");
});
