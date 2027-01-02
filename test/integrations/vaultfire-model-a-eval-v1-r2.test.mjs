// VF-CG-02-R2 fixture/sidecar contract: separate synthetic receiver, A07
// supplement, run manifest, unchanged /4 schema and 34-case mapping, and the
// full worksheet -> evidence -> evaluate/freeze -> verify --rerun path.
// Synthetic fixtures and ephemeral test keys only; no Vaultfire signature or
// approval is claimed.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign as edSign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runR2Evaluation, RunError } from "../../examples/vaultfire-model-a-r2-fixture/run-r2-evaluation.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const EVAL_DIR = path.join(ROOT, "examples", "vaultfire-model-a-eval-v1");
const PIPELINE = path.join(EVAL_DIR, "pipeline.mjs");
const REAL_RECEIVER = path.join(ROOT, "examples", "vaultfire-model-a-receiver-fixture", "receiver-expectations.json");
const BASELINE_MANIFEST = path.join(ROOT, "examples", "vaultfire-model-a", "manifest.json");
const MAPPING = path.join(EVAL_DIR, "case-mapping-v1.json");
const REF_DIR = path.join(EVAL_DIR, "r2", "reference");
const REF_RECEIVER = path.join(REF_DIR, "r2-receiver-expectations.json");
const REF_SUPPLEMENT = path.join(REF_DIR, "r2-a07-supplement.json");
const REF_MANIFEST = path.join(REF_DIR, "r2-run-manifest.json");
const ORIGINAL_PIN = "sha256:a89353aba4adf0ac1f540e0b0dcf4e542a7f3717152e5c1112498eece95845e6";
const MAPPING_PIN = "sha256:6167cd0913dba378218247a9d48917f5ef967350f97a24c0adc14ceff721cebb";
const BASELINE_PIN = "sha256:30a9d2dd525dc593f01ade5a300d1f3572990ea8d1dd49b88c38201f8412ffff";
const ALL_CASE_IDS = ["A01", "A02", "A03a", "A03b", "A04", "A05", "A05b", "A06a", "A06b", "A06c", "A06d", "A06e", "A06f", "A06g", "A06h", "A06i", "A06j", "A06k", "A07", "A07b", "A08", "A08b", "A09", "A09b", "A09c", "A10", "A11", "A11b", "A13", "A13b", "A13c", "A13d", "A12", "A14"];

const sha = (buf) => "sha256:" + createHash("sha256").update(buf).digest("hex");
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
function canonicalize(value) {
  if (value === null) return "null";
  if (value === true) return "true";
  if (value === false) return "false";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalize).join(",") + "]";
  return "{" + Object.keys(value).sort().map((k) => JSON.stringify(k) + ":" + canonicalize(value[k])).join(",") + "}";
}
const digestObject = (obj) => sha(Buffer.from(canonicalize(obj), "utf8"));
const replayDigest = (receiver, handoffId) => {
  const exp = receiver.expected;
  return digestObject({ review_recipient_id: exp.review_recipient_id, request_id: exp.request_id, revision: exp.revision, handoff_id: handoffId });
};
const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
  return sha(fs.readFileSync(file));
}
function runPipeline(args) {
  return spawnSync(process.execPath, [PIPELINE, ...args], { cwd: ROOT, encoding: "utf8", timeout: 180000 });
}
const revPin = () => sha(fs.readFileSync(path.join(EVAL_DIR, "manifest.json")));

function makeR2Fixture(root, opts = {}) {
  const original = readJson(REAL_RECEIVER);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const raw = spki.subarray(spki.length - 32).toString("base64");
  const receiver = structuredClone(original);
  receiver.fixtureRole = "Ephemeral synthetic VF-CG-02-R2 test fixture (not Vaultfire data).";
  receiver.receiverClock.source = "receiver:configured-clock:ephemeral-r2-test";
  receiver.receiverClock.evaluationTime = original.receiverClock.evaluationTime + 3600;
  receiver.expected.request_id = "VF-CG-R2-EPHEMERAL-1";
  receiver.expected.amount_minor = original.expected.amount_minor + 400;
  receiver.expected.artifact_digest = digestObject({
    request_id: receiver.expected.request_id,
    revision: receiver.expected.revision,
    amount_minor: receiver.expected.amount_minor,
    currency_code: receiver.expected.currency_code,
    currency_exponent: receiver.expected.currency_exponent,
    beneficiary_id: receiver.expected.beneficiary_id,
  });
  if (opts.sharedIssuer) {
    receiver.trustedIssuers = structuredClone(original.trustedIssuers);
  } else {
    receiver.trustedIssuers = [{
      issuer_id: "vf-r2-ephemeral-issuer", kid: "vf-r2-ephemeral-k1", alg: "Ed25519",
      public_key_raw_base64: raw, status: "ACTIVE",
    }];
  }
  const preimage = "vf-r2-ephemeral-consumed-handoff";
  const structuredDigest = replayDigest(receiver, preimage);
  const a07bHandoff = `${receiver.expected.review_recipient_id}|${receiver.expected.request_id}|${receiver.expected.revision}|${preimage}`;
  const a07bDigest = replayDigest(receiver, a07bHandoff);
  receiver.consumed_replay_digests = [structuredDigest];
  if (opts.addOriginalReplay) receiver.consumed_replay_digests.push(...original.consumed_replay_digests);
  const otherPreimage = "vf-r2-other-consumed-handoff";
  if (opts.extraConsumedPreimage) receiver.consumed_replay_digests.push(replayDigest(receiver, otherPreimage));

  const receiverPath = path.join(root, "r2-receiver-expectations.json");
  const receiverPin = writeJson(receiverPath, receiver);
  const supplement = {
    schema: "coreguard.vf-model-a.a07-supplement/1",
    experiment: "VF-CG-02-R2",
    receiver_fixture_sha256: receiverPin,
    a07_handoff_preimage: preimage,
    structured_replay_digest: structuredDigest,
    a07b_handoff_id: a07bHandoff,
    a07b_structured_replay_digest: a07bDigest,
    a07b_distinct: true,
  };
  const supplementPath = path.join(root, "r2-a07-supplement.json");
  const supplementPin = writeJson(supplementPath, supplement);
  const baselinePin = sha(fs.readFileSync(BASELINE_MANIFEST));
  const mappingPin = sha(fs.readFileSync(MAPPING));
  const manifest = {
    schema: "coreguard.vf-model-a.r2-run-manifest/1",
    experiment: "VF-CG-02-R2",
    original_evaluation_status: "NOT_EVALUATED",
    lineage: {
      original_fixture_identity: "VF-CG-02-original",
      original_receiver_sha256: ORIGINAL_PIN,
      note: "Lineage only; original fixture unchanged and stays NOT_EVALUATED.",
    },
    r2_fixture_identity: "VF-CG-02-R2-ephemeral",
    r2_receiver_sha256: receiverPin,
    a07_supplement_sha256: supplementPin,
    upstream_revision_manifest_pin: revPin(),
    baseline_manifest_pin: baselinePin,
    case_mapping_sha256: mappingPin,
    receiver_schema: "coreguard.vf-model-a.receiver-expectations/4",
    case_count: 34,
  };
  const manifestPath = path.join(root, "r2-run-manifest.json");
  const manifestPin = writeJson(manifestPath, manifest);
  return {
    receiver, receiverPath, receiverPin, privateKey,
    supplement, supplementPath, supplementPin,
    manifest, manifestPath, manifestPin,
    preimage, otherPreimage, a07bHandoff, a07bHandoffDigest: a07bDigest, structuredDigest,
    baselinePin, mappingPin, revPin: revPin(), originalPin: ORIGINAL_PIN,
  };
}

function r2Flags(fx) {
  return [
    "--r2-manifest", fx.manifestPath, "--r2-manifest-sha256", fx.manifestPin,
    "--a07-supplement", fx.supplementPath, "--a07-supplement-sha256", fx.supplementPin,
    "--original-receiver", REAL_RECEIVER, "--original-receiver-sha256", fx.originalPin,
  ];
}

function commonArgs(fx) {
  return [
    "--receiver", fx.receiverPath, "--receiver-sha256", fx.receiverPin,
    "--case-mapping", MAPPING, "--case-mapping-sha256", fx.mappingPin,
    "--expected-baseline-manifest-sha256", fx.baselinePin,
    "--expected-revision-manifest-sha256", fx.revPin,
  ];
}

function plannedPayloads(receiver, preimage) {
  const exp = receiver.expected;
  const T = receiver.receiverClock.evaluationTime;
  const maxAge = receiver.receiverClock.maxEvidenceAgeSeconds;
  const baseArtifact = {
    request_id: exp.request_id, revision: exp.revision, amount_minor: exp.amount_minor,
    currency_code: exp.currency_code, currency_exponent: exp.currency_exponent, beneficiary_id: exp.beneficiary_id,
  };
  const base = {
    artifact_digest: exp.artifact_digest,
    handoff_id: "",
    handoff_mandate_id: exp.handoff_mandate_id,
    issued_at: T - 1,
    preparer_id: exp.preparer_id,
    preparation_mandate_id: exp.preparation_mandate_id,
    request_id: exp.request_id,
    review_recipient_id: exp.review_recipient_id,
    revision: exp.revision,
  };
  const otherAmount = exp.amount_minor === Number.MAX_SAFE_INTEGER ? exp.amount_minor - 1 : exp.amount_minor + 1;
  const otherExponent = exp.currency_exponent === Number.MAX_SAFE_INTEGER ? exp.currency_exponent - 1 : exp.currency_exponent + 1;
  const out = {};
  for (const id of ALL_CASE_IDS) out[id] = { ...base, handoff_id: `vf-handoff-${exp.request_id}-${id}` };
  out.A03b.review_recipient_id = exp.review_recipient_id + "-other";
  out.A04.revision = exp.revision > 0 ? exp.revision - 1 : exp.revision + 1;
  out.A05.artifact_digest = exp.artifact_digest === "sha256:" + "0".repeat(64) ? "sha256:" + "1".repeat(64) : "sha256:" + "0".repeat(64);
  out.A05b.artifact_digest = digestObject({ ...baseArtifact, amount_minor: otherAmount });
  out.A07.handoff_id = preimage;
  out.A07b.handoff_id = `${exp.review_recipient_id}|${exp.request_id}|${exp.revision}|${preimage}`;
  out.A10.handoff_id = "";
  out.A11.preparer_id = exp.preparer_id + "-other";
  out.A12.issued_at = T - maxAge - 1;
  out.A14.artifact_digest = digestObject({ ...baseArtifact, currency_exponent: otherExponent });
  return out;
}

function makeAttestationsDoc(fx, preimage = fx.preimage) {
  const payloads = plannedPayloads(fx.receiver, preimage);
  const issuer = fx.receiver.trustedIssuers[0];
  const attestations = Object.keys(payloads).filter((id) => id !== "A13").map((caseId) => {
    const payload = payloads[caseId];
    const signature = edSign(null, Buffer.from(canonicalize(payload), "utf8"), fx.privateKey).toString("base64");
    return { case_id: caseId, issuer_id: issuer.issuer_id, kid: issuer.kid, alg: "Ed25519", payload, signature };
  });
  return { schema: "coreguard.vf-model-a.signed-attestations/1", receiver_fixture_sha256: fx.receiverPin, attestations, note: "Ephemeral test-only R2 signer; not Vaultfire signatures." };
}

test("VF-CG-02-R2 reference fixture uses /4, keeps mapping/baseline/original pins, and yields all 33 READY worksheet entries", () => {
  const refManifest = readJson(REF_MANIFEST);
  const refManifestPin = sha(fs.readFileSync(REF_MANIFEST));
  const refReceiverPin = sha(fs.readFileSync(REF_RECEIVER));
  const refSupplementPin = sha(fs.readFileSync(REF_SUPPLEMENT));
  assert.equal(sha(fs.readFileSync(REAL_RECEIVER)), ORIGINAL_PIN, "original receiver fixture is unchanged");
  assert.equal(refManifest.schema, "coreguard.vf-model-a.r2-run-manifest/1");
  assert.equal(refManifest.experiment, "VF-CG-02-R2");
  assert.equal(refManifest.original_evaluation_status, "NOT_EVALUATED");
  assert.equal(refManifest.r2_receiver_sha256, refReceiverPin);
  assert.equal(refManifest.a07_supplement_sha256, refSupplementPin);
  assert.equal(refManifest.upstream_revision_manifest_pin, revPin());
  assert.equal(refManifest.baseline_manifest_pin, BASELINE_PIN);
  assert.equal(refManifest.case_mapping_sha256, MAPPING_PIN);
  assert.equal(refManifest.receiver_schema, "coreguard.vf-model-a.receiver-expectations/4");
  assert.equal(refManifest.case_count, 34);
  assert.equal(refManifest.lineage.original_receiver_sha256, ORIGINAL_PIN);
  assert.notEqual(refManifest.r2_fixture_identity, refManifest.lineage.original_fixture_identity);
  assert.equal(readJson(REF_RECEIVER).schema, "coreguard.vf-model-a.receiver-expectations/4");

  const root = tmpDir("cg-vf-r2-ref-");
  try {
    const out = path.join(root, "worksheet.json");
    const r = runPipeline(["worksheet", ...commonArgs({
      receiverPath: REF_RECEIVER, receiverPin: refReceiverPin, mappingPin: MAPPING_PIN,
      baselinePin: BASELINE_PIN, revPin: revPin(), originalPin: ORIGINAL_PIN,
    }), ...r2Flags({
      manifestPath: REF_MANIFEST, manifestPin: refManifestPin, supplementPath: REF_SUPPLEMENT, supplementPin: refSupplementPin, originalPin: ORIGINAL_PIN,
    }), "--out", out]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /PAYLOAD WORKSHEET: OK \(33 READY, 0 NEEDS_A07_HANDOFF_ID/);
    const ws = readJson(out);
    assert.equal(ws.complete, true);
    assert.equal(ws.entries.length, 33);
    assert.equal(ws.entries.filter((e) => e.status === "READY").length, 33);
    assert.equal(ws.entries.find((e) => e.case_id === "A13"), undefined, "A13 stays deliberately unsigned");
    assert.equal(ws.entries.find((e) => e.case_id === "A07").payload.handoff_id, readJson(REF_SUPPLEMENT).a07_handoff_preimage);
    assert.equal(ws.entries.find((e) => e.case_id === "A07b").payload.handoff_id, readJson(REF_SUPPLEMENT).a07b_handoff_id);
    assert.equal(ws.r2.experiment, "VF-CG-02-R2");
    assert.equal(ws.r2.a07_supplement_sha256, refSupplementPin);
    assert.equal(ws.r2.a07b_handoff_id, readJson(REF_SUPPLEMENT).a07b_handoff_id);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("R2 contract rejects wrong pins, shared issuer, stale replay, wrong mapping/baseline and supplement collisions", () => {
  const root = tmpDir("cg-vf-r2-neg-");
  try {
    const runWorksheet = (fx, over = {}) => runPipeline(["worksheet", ...commonArgs(fx), ...(over.flags ?? r2Flags(fx)), ...(over.extra ?? []), "--out", path.join(root, `ws-${optsN++}.json`)]);
    let optsN = 0;

    // Wrong R2 manifest pin.
    const fx = makeR2Fixture(root);
    let r = runWorksheet(fx, { flags: [...r2Flags(fx)].map((v, i, a) => (i === 3 ? "sha256:" + "0".repeat(64) : v)) });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /R2_MANIFEST_PIN_MISMATCH/);

    // Issuer overlaps the original receiver.
    const sharedDir = path.join(root, "shared-issuer");
    fs.mkdirSync(sharedDir);
    const shared = makeR2Fixture(sharedDir, { sharedIssuer: true });
    r = runWorksheet(shared);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /R2_ISSUER_NOT_DISTINCT/);

    // Consumed replay digest overlaps the original receiver.
    const staleDir = path.join(root, "stale-replay");
    fs.mkdirSync(staleDir);
    const stale = makeR2Fixture(staleDir, { addOriginalReplay: true });
    r = runWorksheet(stale);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /R2_REPLAY_NOT_FRESH/);

    // Supplement preimage does not hash to the receiver consumed digest.
    const fx2 = makeR2Fixture(root);
    const badSupp = structuredClone(fx2.supplement);
    badSupp.a07_handoff_preimage = "vf-r2-wrong-preimage";
    const badSuppPath = path.join(root, "bad-supp.json");
    const badSuppPin = writeJson(badSuppPath, badSupp);
    const badManifest = structuredClone(fx2.manifest);
    badManifest.a07_supplement_sha256 = badSuppPin;
    const badManifestPath = path.join(root, "bad-manifest-supp.json");
    const badManifestPin = writeJson(badManifestPath, badManifest);
    r = runWorksheet({ ...fx2, supplementPath: badSuppPath, supplementPin: badSuppPin, manifestPath: badManifestPath, manifestPin: badManifestPin });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /A07_STRUCTURED_REPLAY_MISMATCH/);

    // A07b structured identity must be distinct and derived exactly.
    const fx3 = makeR2Fixture(root);
    const badA07b = structuredClone(fx3.supplement);
    badA07b.a07b_handoff_id = badA07b.a07_handoff_preimage;
    const badA07bPath = path.join(root, "bad-a07b.json");
    const badA07bPin = writeJson(badA07bPath, badA07b);
    const badA07bManifest = structuredClone(fx3.manifest);
    badA07bManifest.a07_supplement_sha256 = badA07bPin;
    const badA07bManifestPath = path.join(root, "bad-a07b-manifest.json");
    const badA07bManifestPin = writeJson(badA07bManifestPath, badA07bManifest);
    r = runWorksheet({ ...fx3, supplementPath: badA07bPath, supplementPin: badA07bPin, manifestPath: badA07bManifestPath, manifestPin: badA07bManifestPin });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /A07B_PREIMAGE_MISMATCH/);

    // Manifest pins baseline and mapping; wrong values fail closed.
    const fx4 = makeR2Fixture(root);
    const badBase = structuredClone(fx4.manifest);
    badBase.baseline_manifest_pin = "sha256:" + "1".repeat(64);
    const badBasePath = path.join(root, "bad-baseline.json");
    const badBasePin = writeJson(badBasePath, badBase);
    r = runWorksheet({ ...fx4, manifestPath: badBasePath, manifestPin: badBasePin });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /R2_BASELINE_PIN_MISMATCH/);

    const badMap = structuredClone(fx4.manifest);
    badMap.case_mapping_sha256 = "sha256:" + "2".repeat(64);
    const badMapPath = path.join(root, "bad-mapping.json");
    const badMapPin = writeJson(badMapPath, badMap);
    r = runWorksheet({ ...fx4, manifestPath: badMapPath, manifestPin: badMapPin });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /R2_MAPPING_PIN_MISMATCH/);

    // Supplying a different --a07-handoff-id than the pinned supplement fails.
    const fx5 = makeR2Fixture(root);
    r = runWorksheet(fx5, { extra: ["--a07-handoff-id", "vf-r2-other-preimage"] });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /R2_SUPPLEMENT_PREIMAGE_MISMATCH/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("R2 intake accepts the separate receiver, supplement and manifest and rejects pin mismatch", () => {
  const root = tmpDir("cg-vf-r2-intake-");
  try {
    const fx = makeR2Fixture(root);
    for (const [role, file, pin] of [
      ["r2-receiver-expectations", fx.receiverPath, fx.receiverPin],
      ["r2-a07-supplement", fx.supplementPath, fx.supplementPin],
      ["r2-run-manifest", fx.manifestPath, fx.manifestPin],
    ]) {
      const outDir = path.join(root, `intake-${role}`);
      const r = runPipeline(["intake", "--role", role, "--input", file, "--sha256", pin, "--out-dir", outDir]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, new RegExp(`INTAKE OK role=${role} sha256=${pin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
      assert.ok(fs.readFileSync(path.join(outDir, `${role}.json`)).equals(fs.readFileSync(file)));
    }
    const bad = runPipeline(["intake", "--role", "r2-a07-supplement", "--input", fx.supplementPath, "--sha256", "sha256:" + "0".repeat(64), "--out-dir", path.join(root, "bad")]);
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /INTAKE_PIN_MISMATCH/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("R2 evidence requires the A07 attestation to use the pinned supplement preimage", () => {
  const root = tmpDir("cg-vf-r2-a07-");
  try {
    const fx = makeR2Fixture(root, { extraConsumedPreimage: true });
    const doc = makeAttestationsDoc(fx, fx.otherPreimage);
    const attPath = path.join(root, "attestations-other-preimage.json");
    const attPin = writeJson(attPath, doc);
    const outDir = path.join(root, "evidence-out");
    const r = runPipeline(["evidence", ...commonArgs(fx), ...r2Flags(fx), "--attestations", attPath, "--attestations-sha256", attPin, "--out-dir", outDir]);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /R2_A07_PREIMAGE_MISMATCH/);
    assert.equal(fs.existsSync(outDir), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("R2 runner completes evidence -> evaluate -> verify --rerun -> compare end-to-end on an ephemeral synthetic fixture and detects expected-outcome tamper", () => {
  const root = tmpDir("cg-vf-r2-runner-full-");
  const prevExitCode = process.exitCode;
  try {
    const fxRoot = path.join(root, "base");
    fs.mkdirSync(fxRoot);
    const fx = makeR2Fixture(fxRoot);
    const fixtureDir = path.join(root, "fixture");
    fs.mkdirSync(fixtureDir);
    fs.copyFileSync(fx.receiverPath, path.join(fixtureDir, "receiver-expectations.json"));
    fs.copyFileSync(fx.supplementPath, path.join(fixtureDir, "a07-supplement.json"));
    fs.copyFileSync(fx.manifestPath, path.join(fixtureDir, "r2-run-manifest.json"));
    const pins = {
      receiver: fx.receiverPin, supplement: fx.supplementPin, runManifest: fx.manifestPin,
      signer: fx.supplementPin, upstream: fx.revPin, baseline: fx.baselinePin, mapping: fx.mappingPin,
      originalReceiver: fx.originalPin, worksheet: "sha256:" + "0".repeat(64), commitment: "sha256:" + "0".repeat(64), payloadSet: "sha256:" + "0".repeat(64),
    };
    const wsPath = path.join(root, "worksheet.json");
    const rWs = runPipeline(["worksheet", ...commonArgs(fx), ...r2Flags(fx), "--out", wsPath]);
    assert.equal(rWs.status, 0, rWs.stdout + rWs.stderr);
    const ws = readJson(wsPath);
    const issuer = fx.receiver.trustedIssuers[0];
    const attDoc = {
      schema: "coreguard.vf-model-a.signed-attestations/1",
      receiver_fixture_sha256: fx.receiverPin,
      attestations: ws.entries.map((e) => ({
        case_id: e.case_id, issuer_id: issuer.issuer_id, kid: issuer.kid, alg: "Ed25519", payload: e.payload,
        signature: edSign(null, Buffer.from(canonicalize(e.payload), "utf8"), fx.privateKey).toString("base64"),
      })),
      note: "Ephemeral test-only R2 signer; not Vaultfire signatures.",
    };
    const attPath = path.join(root, "attestations.json");
    const attPin = writeJson(attPath, attDoc);

    // First pass uses a placeholder expected table to learn the actual decisions.
    const placeholder = {
      schema: "coreguard.vf-model-a.expected-outcomes/1",
      receiver_fixture_sha256: fx.receiverPin,
      cases: ALL_CASE_IDS.map((id) => ({ case_id: id, expected_decision: "REVIEW_ONLY", expected_reason: "PLACEHOLDER" })),
    };
    const placeholderPath = path.join(root, "expected-placeholder.json");
    const placeholderPin = writeJson(placeholderPath, placeholder);
    const out1 = path.join(root, "out1");
    const rec1 = runR2Evaluation({ fixtureDir, pins, attestationsPath: attPath, attestationsPin: attPin, expectedPath: placeholderPath, expectedPin: placeholderPin, outDir: out1, verifySet: false, quiet: true });
    assert.equal(rec1.status, "COMPLETE_NOT_ALL_MATCH");
    assert.equal(rec1.layers.compared, "YES_NOT_ALL_MATCH");
    const report = readJson(path.join(out1, "freeze", "outputs", "report.json"));
    assert.equal(report.cases.length, 34);
    const expectedCases = report.cases.map((c) => ({ case_id: c.case_id, expected_decision: c.decision, expected_reason: c.reason_code }));
    const a13 = report.cases.find((c) => c.case_id === "A13");
    assert.equal(a13.execution_status, "EXECUTED");
    assert.equal(a13.decision, "HOLD");
    assert.equal(a13.reason_code, "ISSUER_ATTESTATION_MISSING");
    const expectedPath = path.join(root, "expected.json");
    const expectedPin = writeJson(expectedPath, { schema: "coreguard.vf-model-a.expected-outcomes/1", receiver_fixture_sha256: fx.receiverPin, cases: expectedCases });

    process.exitCode = prevExitCode;
    const out2 = path.join(root, "out2");
    const rec2 = runR2Evaluation({ fixtureDir, pins, attestationsPath: attPath, attestationsPin: attPin, expectedPath, expectedPin, outDir: out2, verifySet: false, quiet: true });
    assert.equal(rec2.status, "COMPLETE_ALL_MATCH");
    assert.equal(rec2.layers.evidence, "YES");
    assert.equal(rec2.layers.evaluated, "YES");
    assert.equal(rec2.layers.reproduced, "YES");
    assert.equal(rec2.layers.freeze_shared, "YES");
    assert.equal(rec2.layers.expected_outcomes_locked, "YES_PIN_REVERIFIED_BEFORE_COMPARE");
    assert.equal(rec2.artifacts.expected_outcomes_locked.sha256, expectedPin);
    assert.equal(rec2.comparison_summary.match, 34);
    assert.equal(rec2.comparison_summary.not_evaluated, 0);
    assert.equal(rec2.comparison_summary.mismatch, 0);
    assert.deepEqual(rec2.comparison_non_match_rows, []);
    assert.equal(JSON.stringify(rec2).includes("ALL_CHECKS_MATCH"), false, "run record must not copy expected or actual reason codes");
    assert.ok(fs.existsSync(path.join(out2, "freeze-share.json")));
    assert.ok(fs.existsSync(path.join(out2, "comparison-report.json")));
    assert.ok(fs.readFileSync(path.join(out2, "expected-outcomes.locked.json")).equals(fs.readFileSync(expectedPath)));

    // Changing the pinned expected-outcome file before compare must fail closed.
    const out3 = path.join(root, "out3");
    let caught = null;
    try {
      runR2Evaluation({
        fixtureDir, pins, attestationsPath: attPath, attestationsPin: attPin, expectedPath, expectedPin, outDir: out3,
        verifySet: false, quiet: true,
        beforeCompare: () => fs.appendFileSync(expectedPath, "\n"),
      });
    } catch (error) { caught = error; }
    assert.ok(caught instanceof RunError, "tamper must throw RunError");
    assert.equal(caught.code, "R2R_EXPECTED_CHANGED");
    assert.equal(fs.existsSync(path.join(out3, "comparison-report.json")), false);
    const rec3 = readJson(path.join(out3, "r2-evaluation-run.json"));
    assert.equal(rec3.status, "FAILED");
    assert.equal(rec3.error.code, "R2R_EXPECTED_CHANGED");
    assert.equal(JSON.stringify(rec3).includes("ALL_CHECKS_MATCH"), false);
  } finally {
    process.exitCode = prevExitCode;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("R2 worksheet -> evidence -> evaluate freeze -> verify --rerun stays deterministic and binds A07/A07b distinctly", () => {
  const root = tmpDir("cg-vf-r2-full-");
  try {
    const fx = makeR2Fixture(root);
    const wsPath = path.join(root, "worksheet.json");
    const rWs = runPipeline(["worksheet", ...commonArgs(fx), ...r2Flags(fx), "--out", wsPath]);
    assert.equal(rWs.status, 0, rWs.stdout + rWs.stderr);
    const ws = readJson(wsPath);
    assert.equal(ws.entries.length, 33);
    assert.ok(ws.entries.every((e) => e.status === "READY"));
    const issuer = fx.receiver.trustedIssuers[0];
    const doc = {
      schema: "coreguard.vf-model-a.signed-attestations/1",
      receiver_fixture_sha256: fx.receiverPin,
      attestations: ws.entries.map((e) => ({
        case_id: e.case_id, issuer_id: issuer.issuer_id, kid: issuer.kid, alg: "Ed25519", payload: e.payload,
        signature: edSign(null, Buffer.from(canonicalize(e.payload), "utf8"), fx.privateKey).toString("base64"),
      })),
      note: "Ephemeral test-only R2 signer over the R2 worksheet; not Vaultfire signatures.",
    };
    const attPath = path.join(root, "attestations.json");
    const attPin = writeJson(attPath, doc);

    const evidenceDir = path.join(root, "evidence");
    const rEv = runPipeline(["evidence", ...commonArgs(fx), ...r2Flags(fx), "--attestations", attPath, "--attestations-sha256", attPin, "--out-dir", evidenceDir]);
    assert.equal(rEv.status, 0, rEv.stdout + rEv.stderr);
    const evidencePath = path.join(evidenceDir, "evidence-package.json");
    const evidencePin = sha(fs.readFileSync(evidencePath));
    const pkg = readJson(evidencePath);
    assert.equal(pkg.receiver_fixture_sha256, fx.receiverPin);
    const a07 = pkg.cases.find((c) => c.case_id === "A07").evidence;
    const a07b = pkg.cases.find((c) => c.case_id === "A07b").evidence;
    assert.equal(a07.handoff_id, fx.preimage);
    assert.equal(a07b.handoff_id, fx.a07bHandoff);
    assert.notEqual(a07b.handoff_id, a07.handoff_id);
    assert.equal(digestObject({
      review_recipient_id: fx.receiver.expected.review_recipient_id,
      request_id: fx.receiver.expected.request_id,
      revision: fx.receiver.expected.revision,
      handoff_id: a07b.handoff_id,
    }), fx.a07bHandoffDigest);

    const freezeDir = path.join(root, "freeze");
    const rEval = runPipeline(["evaluate", ...commonArgs(fx), ...r2Flags(fx), "--evidence", evidencePath, "--evidence-sha256", evidencePin, "--out-dir", freezeDir]);
    assert.equal(rEval.status, 0, rEval.stdout + rEval.stderr);
    const freezePath = path.join(freezeDir, "freeze-manifest.json");
    const freezePin = sha(fs.readFileSync(freezePath));
    const freeze = readJson(freezePath);
    assert.equal(freeze.r2.experiment, "VF-CG-02-R2");
    assert.equal(freeze.r2.original_evaluation_status, "NOT_EVALUATED");
    assert.equal(freeze.r2.r2_fixture_identity, "VF-CG-02-R2-ephemeral");
    assert.equal(freeze.r2.lineage.original_receiver_sha256, ORIGINAL_PIN);
    assert.equal(freeze.r2.receiver_sha256, fx.receiverPin);
    assert.equal(freeze.r2.a07_supplement_sha256, fx.supplementPin);
    assert.equal(freeze.r2.a07_handoff_preimage, fx.preimage);
    assert.equal(freeze.r2.structured_replay_digest, fx.structuredDigest);
    assert.equal(freeze.r2.a07b_structured_replay_digest, fx.a07bHandoffDigest);
    assert.equal(freeze.r2.upstream_revision_manifest_pin, fx.revPin);
    assert.equal(freeze.r2.baseline_manifest_pin, fx.baselinePin);
    assert.equal(freeze.r2.case_mapping_sha256, MAPPING_PIN);
    for (const rel of ["inputs/a07-supplement.json", "inputs/r2-run-manifest.json", "inputs/original-receiver-expectations.json"]) {
      assert.ok(freeze.files[rel], `${rel} is pinned in the freeze manifest`);
      assert.ok(fs.existsSync(path.join(freezeDir, rel)));
    }
    const report = readJson(path.join(freezeDir, "outputs", "report.json"));
    assert.equal(report.cases.length, 34);
    assert.equal(report.cases.filter((c) => c.case_id === "A13").length, 1);

    const rVer = runPipeline(["verify", "--freeze-dir", freezeDir, "--expected-freeze-sha256", freezePin, "--rerun"]);
    assert.equal(rVer.status, 0, rVer.stdout + rVer.stderr);
    assert.match(rVer.stdout, /REPRODUCED: report bytes identical/);
    assert.match(rVer.stdout, /FREEZE VERIFIED \(7 files;/);

    // Tampering the frozen supplement must fail the digest check.
    fs.appendFileSync(path.join(freezeDir, "inputs", "a07-supplement.json"), "\n");
    const rTamper = runPipeline(["verify", "--freeze-dir", freezeDir, "--expected-freeze-sha256", freezePin]);
    assert.equal(rTamper.status, 2);
    assert.match(rTamper.stderr, /FREEZE_FILE_DIGEST_MISMATCH/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// The received Vaultfire R2 freeze set is stored byte-for-byte. These pins are
// the raw-byte SHA-256 values stated in the accompanying message; a mismatch
// must stop the handoff, never be reserialized into agreement.
test("received Vaultfire R2 freeze set hashes, signer contract, 23 upstream files and 33-entry worksheet validate", () => {
  const intakeDir = path.join(EVAL_DIR, "r2", "intake", "vaultfire-2027-01-01");
  const pins = {
    "receiver-expectations.json": { sha256: "sha256:881ef97ce8f63fe8a796b3ef2479ea740c08e214d8bc66c72abac7c555cb4527", bytes: 2035 },
    "a07-supplement.json": { sha256: "sha256:b2b453b5e130fa36adc693ac54bd94e7b738b9cce37d8639a383fba307a9b966", bytes: 605 },
    "r2-run-manifest.json": { sha256: "sha256:d28756346c00533ec904f4e02b8ea1a8116c428050851d00cb2a91f502809ea1", bytes: 1083 },
    "signer-contract.json": { sha256: "sha256:d276be31947b7b6bb36f4eb3aff6b7af28e02a07ade0a8d04bd85d6e6d8e090d", bytes: 1213 },
  };
  const raw = {};
  for (const [name, pin] of Object.entries(pins)) {
    const bytes = fs.readFileSync(path.join(intakeDir, name));
    assert.equal(sha(bytes), pin.sha256, `${name} raw-byte pin`);
    assert.equal(bytes.length, pin.bytes, `${name} byte length`);
    raw[name] = bytes;
  }
  const receiver = JSON.parse(raw["receiver-expectations.json"].toString("utf8"));
  const supplement = JSON.parse(raw["a07-supplement.json"].toString("utf8"));
  const manifest = JSON.parse(raw["r2-run-manifest.json"].toString("utf8"));
  const signer = JSON.parse(raw["signer-contract.json"].toString("utf8"));
  const original = readJson(REAL_RECEIVER);

  assert.equal(signer.schema, "vaultfire.vf-cg-02-r2.signer-contract/1");
  assert.equal(signer.experiment, "VF-CG-02-R2");
  assert.equal(signer.receiver_fixture_sha256, pins["receiver-expectations.json"].sha256);
  assert.equal(signer.r2_run_manifest_sha256, pins["r2-run-manifest.json"].sha256);
  const issuer = receiver.trustedIssuers.find((i) => i.issuer_id === signer.issuer_id && i.kid === signer.kid);
  assert.ok(issuer, "signer issuer is in the receiver trust registry");
  assert.equal(signer.algorithm, "Ed25519");
  assert.equal(issuer.alg, "Ed25519");
  assert.equal(issuer.status, "ACTIVE");
  assert.equal(signer.public_key_raw_base64, issuer.public_key_raw_base64);
  const rawKey = Buffer.from(signer.public_key_raw_base64, "base64");
  assert.equal(rawKey.length, 32);
  assert.equal(sha(rawKey), signer.public_key_raw_sha256);
  assert.equal(signer.private_key_transfer, false);
  assert.match(signer.signer_role, /cannot authorize payment, custody, escrow, execution, or settlement/);

  assert.equal(manifest.schema, "coreguard.vf-model-a.r2-run-manifest/1");
  assert.equal(manifest.original_evaluation_status, "NOT_EVALUATED");
  assert.equal(manifest.lineage.original_receiver_sha256, ORIGINAL_PIN);
  assert.equal(manifest.r2_receiver_sha256, pins["receiver-expectations.json"].sha256);
  assert.equal(manifest.a07_supplement_sha256, pins["a07-supplement.json"].sha256);
  assert.equal(manifest.baseline_manifest_pin, BASELINE_PIN);
  assert.equal(manifest.case_mapping_sha256, MAPPING_PIN);
  assert.equal(manifest.case_count, 34);
  assert.equal(receiver.schema, "coreguard.vf-model-a.receiver-expectations/4");
  assert.equal(manifest.receiver_schema, receiver.schema);

  assert.equal(supplement.receiver_fixture_sha256, pins["receiver-expectations.json"].sha256);
  const a07Digest = replayDigest(receiver, supplement.a07_handoff_preimage);
  assert.equal(supplement.structured_replay_digest, a07Digest);
  assert.ok(receiver.consumed_replay_digests.includes(a07Digest));
  const expectedA07b = `${receiver.expected.review_recipient_id}|${receiver.expected.request_id}|${receiver.expected.revision}|${supplement.a07_handoff_preimage}`;
  assert.equal(supplement.a07b_handoff_id, expectedA07b);
  const a07bDigest = replayDigest(receiver, expectedA07b);
  assert.equal(supplement.a07b_structured_replay_digest, a07bDigest);
  assert.notEqual(a07bDigest, a07Digest);
  assert.equal(supplement.a07b_distinct, true);
  assert.equal(receiver.consumed_replay_digests.includes(a07bDigest), false);
  assert.equal(original.consumed_replay_digests.includes(a07Digest), false);
  assert.equal(original.consumed_replay_digests.includes(a07bDigest), false);
  assert.notEqual(manifest.r2_fixture_identity, manifest.lineage.original_fixture_identity);

  const commit = "670c5c9a1eacb851ee0b2377360e47f69fb1ca65";
  const gitShow = (spec) => {
    const r = spawnSync("git", ["cat-file", "-p", spec], { cwd: ROOT, encoding: null });
    assert.equal(r.status, 0, `git cat-file ${spec}`);
    return r.stdout;
  };
  const revisionBytes = gitShow(`${commit}:examples/vaultfire-model-a-eval-v1/manifest.json`);
  assert.equal(sha(revisionBytes), "sha256:681e8f483b316ad5b36fd2e8ce89fa5899b97ae6f116f9e22ce15d4f2a623e61");
  assert.equal(manifest.upstream_revision_manifest_pin, sha(revisionBytes));
  const revision = JSON.parse(revisionBytes.toString("utf8"));
  assert.equal(Object.keys(revision.files).length, 23);
  for (const [name, pin] of Object.entries(revision.files)) {
    const bytes = gitShow(`${commit}:examples/vaultfire-model-a-eval-v1/${name}`);
    assert.equal(sha(bytes), pin, `${name} at ${commit.slice(0, 8)}`);
  }

  const worksheetPath = path.join(intakeDir, "worksheet.json");
  const worksheetBytes = fs.readFileSync(worksheetPath);
  assert.equal(sha(worksheetBytes), "sha256:a377780b85e4065a2b6d56f317dc68f8be445954879b0fb2945732fa99739ecc");
  const worksheet = JSON.parse(worksheetBytes.toString("utf8"));
  assert.equal(worksheet.schema, "coreguard.vf-model-a.unsigned-payload-worksheet/1");
  assert.equal(worksheet.complete, true);
  assert.equal(worksheet.entries.length, 33);
  assert.equal(worksheet.entries.every((e) => e.status === "READY"), true);
  assert.deepEqual(worksheet.pending_case_ids, []);
  assert.equal(worksheet.entries.some((e) => e.case_id === "A13"), false);
  assert.equal(worksheet.r2.a07_handoff_preimage, supplement.a07_handoff_preimage);
  assert.equal(worksheet.r2.a07b_handoff_id, supplement.a07b_handoff_id);
  assert.equal(worksheet.receiver_fixture_sha256, pins["receiver-expectations.json"].sha256);
});

