// Verify Vaultfire's four-file VF-CG-02-R2 freeze set and the derived 33-entry
// unsigned worksheet. Raw-byte SHA-256 pins are checked BEFORE any JSON parse.
// This verifier lives outside the pinned eval-v1 manifest so the upstream
// revision manifest pin (and all 23 files it lists) stays unchanged.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { strictParseBuffer } from "../vaultfire-model-a-eval-v1/evaluate.mjs";
import { canonicalizeJcs } from "../var1-offline-assurance/rfc8785-jcs.mjs";
import { validateSchema } from "../vaultfire-model-a-eval-v1/schema-validate.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const EVAL_DIR = path.join(ROOT, "examples", "vaultfire-model-a-eval-v1");
const PIPELINE = path.join(EVAL_DIR, "pipeline.mjs");
const ORIGINAL_RECEIVER = path.join(ROOT, "examples", "vaultfire-model-a-receiver-fixture", "receiver-expectations.json");
const BASELINE_MANIFEST = path.join(ROOT, "examples", "vaultfire-model-a", "manifest.json");
const REVISION_MANIFEST = path.join(EVAL_DIR, "manifest.json");
const MAPPING = path.join(EVAL_DIR, "case-mapping-v1.json");
const EXTERNAL_SCHEMA = JSON.parse(fs.readFileSync(path.join(EVAL_DIR, "external-input-schema-v1.json"), "utf8"));
const R2_SCHEMAS = JSON.parse(fs.readFileSync(path.join(EVAL_DIR, "r2", "r2-schemas-v1.json"), "utf8"));
const SIGNER_SCHEMA = JSON.parse(fs.readFileSync(path.join(HERE, "signer-contract-schema-v1.json"), "utf8"));
const PIN_RE = /^sha256:[0-9a-f]{64}$/;
const B64_32_RE = /^[A-Za-z0-9+/]{43}=$/;
const SMALL_ORDER_ED25519_PUBKEYS = new Set([
  "0000000000000000000000000000000000000000000000000000000000000000",
  "0100000000000000000000000000000000000000000000000000000000000000",
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
  "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa",
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85",
  "0000000000000000000000000000000000000000000000000000000000000080",
]);
const EVIDENCE_CASE_IDS = [
  "A01", "A02", "A03a", "A03b", "A04", "A05", "A05b", "A06a", "A06b", "A06c", "A06d", "A06e",
  "A06f", "A06g", "A06h", "A06i", "A06j", "A06k", "A07", "A07b", "A08", "A08b", "A09", "A09b",
  "A09c", "A10", "A11", "A11b", "A13", "A13b", "A13c", "A13d", "A12", "A14",
];
const EXPECTED = {
  upstreamCommit: "670c5c9a1eacb851ee0b2377360e47f69fb1ca65",
  upstreamRevisionManifestPin: "sha256:681e8f483b316ad5b36fd2e8ce89fa5899b97ae6f116f9e22ce15d4f2a623e61",
  upstreamRevisionFileCount: 23,
  baselineManifestPin: "sha256:30a9d2dd525dc593f01ade5a300d1f3572990ea8d1dd49b88c38201f8412ffff",
  caseMappingSha256: "sha256:6167cd0913dba378218247a9d48917f5ef967350f97a24c0adc14ceff721cebb",
  originalReceiver: { sha256: "sha256:a89353aba4adf0ac1f540e0b0dcf4e542a7f3717152e5c1112498eece95845e6", bytes: 1996 },
  files: {
    "receiver-expectations.json": { sha256: "sha256:881ef97ce8f63fe8a796b3ef2479ea740c08e214d8bc66c72abac7c555cb4527", bytes: 2035, role: "r2_receiver_expectations" },
    "a07-supplement.json": { sha256: "sha256:b2b453b5e130fa36adc693ac54bd94e7b738b9cce37d8639a383fba307a9b966", bytes: 605, role: "r2_a07_supplement" },
    "r2-run-manifest.json": { sha256: "sha256:d28756346c00533ec904f4e02b8ea1a8116c428050851d00cb2a91f502809ea1", bytes: 1083, role: "r2_run_manifest" },
    "signer-contract.json": { sha256: "sha256:d276be31947b7b6bb36f4eb3aff6b7af28e02a07ade0a8d04bd85d6e6d8e090d", bytes: 1213, role: "r2_signer_contract" },
  },
  worksheet: { sha256: "sha256:a377780b85e4065a2b6d56f317dc68f8be445954879b0fb2945732fa99739ecc", bytes: 21982 },
  payloadCommitment: { sha256: "sha256:fcc6ec2fd9786c51235258ce3792572f74e6bdc4f409616279bf117b0f046755", bytes: 6092 },
  payloadSetSha256: "sha256:07ff5c57379b5de3ab5f2be391781a8c00ebbf9f96abfe5f4c2155d401c5b330",
};

class VerifyError extends Error {
  constructor(code, detail = "") { super(detail || code); this.code = code; this.detail = detail; }
}
function fail(code, detail = "") { throw new VerifyError(code, detail); }
function sha256Hex(buf) { return "sha256:" + createHash("sha256").update(buf).digest("hex"); }
function parseStrict(bytes, code) {
  try { return strictParseBuffer(bytes); } catch (e) { fail(code, e.code || e.message || "strict JSON rejected"); }
}
function checkSchema(schema, value, code) {
  const errors = validateSchema(schema, value);
  if (errors.length > 0) fail(code, errors.slice(0, 3).join("; "));
}
function isObj(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
// Canonicalization uses the repo's strict RFC 8785 (JCS) implementation:
// UTF-16 code-unit key order, ECMAScript number serialization, minimal string
// escaping, lone-surrogate and non-finite rejection, no whitespace.
function digestObject(obj) { return sha256Hex(Buffer.from(canonicalizeJcs(obj), "utf8")); }
function decodeStrictBase64(value, len, pattern) {
  if (typeof value !== "string" || !pattern.test(value)) return null;
  let buf;
  try { buf = Buffer.from(value, "base64"); } catch { return null; }
  if (buf.length !== len || buf.toString("base64") !== value) return null;
  return buf;
}
function assertNoExpectedKeys(value, at = "$") {
  if (Array.isArray(value)) { value.forEach((v, i) => assertNoExpectedKeys(v, `${at}[${i}]`)); return; }
  if (!isObj(value)) return;
  for (const [k, v] of Object.entries(value)) {
    if (["expected", "expected_decision", "expected_reason", "expected_outcome", "expected_outcomes"].includes(k.toLowerCase())) fail("R2_EXPECTED_OUTCOME_IN_INPUT", `${at}.${k}`);
    assertNoExpectedKeys(v, `${at}.${k}`);
  }
}
function readPinned(file, expected, code) {
  let bytes;
  try { bytes = fs.readFileSync(file); } catch { fail("R2_INPUT_UNREADABLE", file); }
  const actual = sha256Hex(bytes);
  if (bytes.length !== expected.bytes || actual !== expected.sha256) fail(code, `${path.basename(file)} has ${bytes.length} bytes ${actual}`);
  return bytes;
}
function replayDigest(receiver, handoffId) {
  const exp = receiver.expected;
  return digestObject({
    review_recipient_id: exp.review_recipient_id,
    request_id: exp.request_id,
    revision: exp.revision,
    handoff_id: handoffId,
  });
}
function validateUpstreamRevision() {
  const bytes = readPinned(REVISION_MANIFEST, { sha256: EXPECTED.upstreamRevisionManifestPin, bytes: fs.statSync(REVISION_MANIFEST).size }, "R2_UPSTREAM_MANIFEST_PIN_MISMATCH");
  const manifest = parseStrict(bytes, "R2_UPSTREAM_MANIFEST_INVALID");
  if (!isObj(manifest) || !isObj(manifest.files)) fail("R2_UPSTREAM_MANIFEST_INVALID");
  const names = Object.keys(manifest.files);
  if (names.length !== EXPECTED.upstreamRevisionFileCount) fail("R2_UPSTREAM_FILE_COUNT_MISMATCH", String(names.length));
  for (const name of names) {
    if (typeof name !== "string" || !/^[A-Za-z0-9._/-]+$/.test(name) || name.includes("..") || path.isAbsolute(name) || typeof manifest.files[name] !== "string" || !PIN_RE.test(manifest.files[name])) fail("R2_UPSTREAM_MANIFEST_INVALID", name);
    let fileBytes;
    try { fileBytes = fs.readFileSync(path.join(EVAL_DIR, name)); } catch { fail("R2_UPSTREAM_FILE_MISSING", name); }
    if (sha256Hex(fileBytes) !== manifest.files[name]) fail("R2_UPSTREAM_FILE_DIGEST_MISMATCH", name);
  }
  return { bytes, manifest, pin: sha256Hex(bytes), fileCount: names.length };
}

function regenerateWorksheet(fixtureDir) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cg-vf-r2-regen-"));
  try {
    const out = path.join(tmp, "worksheet.json");
    const args = [
      PIPELINE, "worksheet",
      "--receiver", path.join(fixtureDir, "receiver-expectations.json"),
      "--receiver-sha256", EXPECTED.files["receiver-expectations.json"].sha256,
      "--case-mapping", MAPPING,
      "--case-mapping-sha256", EXPECTED.caseMappingSha256,
      "--expected-baseline-manifest-sha256", EXPECTED.baselineManifestPin,
      "--expected-revision-manifest-sha256", EXPECTED.upstreamRevisionManifestPin,
      "--r2-manifest", path.join(fixtureDir, "r2-run-manifest.json"),
      "--r2-manifest-sha256", EXPECTED.files["r2-run-manifest.json"].sha256,
      "--a07-supplement", path.join(fixtureDir, "a07-supplement.json"),
      "--a07-supplement-sha256", EXPECTED.files["a07-supplement.json"].sha256,
      "--original-receiver", ORIGINAL_RECEIVER,
      "--original-receiver-sha256", EXPECTED.originalReceiver.sha256,
      "--out", out,
    ];
    const r = spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8", timeout: 60000 });
    if (r.error || r.status !== 0) fail("R2_WORKSHEET_NOT_REPRODUCIBLE", (r.stderr || (r.error && r.error.message) || "pipeline failed").trim().replace(/^PIPELINE: FAIL /, ""));
    let regenerated;
    try { regenerated = fs.readFileSync(out); } catch { fail("R2_WORKSHEET_NOT_REPRODUCIBLE", "regenerated worksheet unreadable"); }
    return regenerated;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function payloadSetDocument(worksheet) {
  return {
    schema: "coreguard.vf-model-a.r2-payload-set/1",
    experiment: "VF-CG-02-R2",
    receiver_fixture_sha256: worksheet.receiver_fixture_sha256,
    case_mapping_sha256: worksheet.case_mapping_sha256,
    revision_manifest_pin: worksheet.revision_manifest_pin,
    a13_status: "UNSIGNED_BY_DESIGN",
    entries: worksheet.entries.map((e) => ({ case_id: e.case_id, payload: e.payload })),
  };
}
function payloadCommitmentFromWorksheet(worksheet) {
  const payloads = worksheet.entries.map((e) => ({
    case_id: e.case_id,
    payload_jcs_sha256: sha256Hex(Buffer.from(canonicalizeJcs(e.payload), "utf8")),
  }));
  const payloadSetSha256 = sha256Hex(Buffer.from(canonicalizeJcs(payloadSetDocument(worksheet)), "utf8"));
  return { payloads, payloadSetSha256 };
}

function verify({ fixtureDir, worksheetPath, commitmentPath }) {
  const upstream = validateUpstreamRevision();
  const originalBytes = readPinned(ORIGINAL_RECEIVER, EXPECTED.originalReceiver, "R2_ORIGINAL_RECEIVER_PIN_MISMATCH");
  const mappingBytes = readPinned(MAPPING, { sha256: EXPECTED.caseMappingSha256, bytes: fs.statSync(MAPPING).size }, "R2_MAPPING_PIN_MISMATCH");
  const baselineBytes = readPinned(BASELINE_MANIFEST, { sha256: EXPECTED.baselineManifestPin, bytes: fs.statSync(BASELINE_MANIFEST).size }, "R2_BASELINE_PIN_MISMATCH");

  // Raw-byte pins for all four inputs are checked before any parse.
  const raw = {};
  for (const name of Object.keys(EXPECTED.files)) {
    raw[name] = readPinned(path.join(fixtureDir, name), EXPECTED.files[name], "R2_INPUT_PIN_MISMATCH");
  }
  const receiver = parseStrict(raw["receiver-expectations.json"], "R2_RECEIVER_INVALID");
  checkSchema(EXTERNAL_SCHEMA.artifacts.receiver_expectations.json_schema, receiver, "R2_RECEIVER_SCHEMA_INVALID");
  const supplement = parseStrict(raw["a07-supplement.json"], "R2_A07_SUPPLEMENT_INVALID");
  checkSchema(R2_SCHEMAS.a07_supplement, supplement, "R2_A07_SUPPLEMENT_SCHEMA_INVALID");
  const manifest = parseStrict(raw["r2-run-manifest.json"], "R2_RUN_MANIFEST_INVALID");
  checkSchema(R2_SCHEMAS.r2_run_manifest, manifest, "R2_RUN_MANIFEST_SCHEMA_INVALID");
  const signer = parseStrict(raw["signer-contract.json"], "R2_SIGNER_CONTRACT_INVALID");
  checkSchema(SIGNER_SCHEMA, signer, "R2_SIGNER_CONTRACT_SCHEMA_INVALID");
  const original = parseStrict(originalBytes, "R2_ORIGINAL_RECEIVER_INVALID");
  const mapping = parseStrict(mappingBytes, "R2_MAPPING_INVALID");
  checkSchema(EXTERNAL_SCHEMA.artifacts.receiver_expectations.json_schema, original, "R2_ORIGINAL_RECEIVER_SCHEMA_INVALID");
  checkSchema(EXTERNAL_SCHEMA.artifacts.case_mapping.json_schema, mapping, "R2_MAPPING_SCHEMA_INVALID");

  if (manifest.schema !== "coreguard.vf-model-a.r2-run-manifest/1" || manifest.experiment !== "VF-CG-02-R2") fail("R2_MANIFEST_INVALID");
  if (manifest.original_evaluation_status !== "NOT_EVALUATED") fail("R2_ORIGINAL_STATUS_INVALID");
  if (manifest.lineage.original_receiver_sha256 !== EXPECTED.originalReceiver.sha256) fail("R2_LINEAGE_PIN_MISMATCH");
  if (manifest.r2_receiver_sha256 !== EXPECTED.files["receiver-expectations.json"].sha256) fail("R2_RECEIVER_PIN_BINDING");
  if (manifest.a07_supplement_sha256 !== EXPECTED.files["a07-supplement.json"].sha256) fail("R2_SUPPLEMENT_PIN_BINDING");
  if (manifest.upstream_revision_manifest_pin !== upstream.pin) fail("R2_UPSTREAM_PIN_MISMATCH");
  if (manifest.baseline_manifest_pin !== EXPECTED.baselineManifestPin) fail("R2_BASELINE_PIN_MISMATCH");
  if (manifest.case_mapping_sha256 !== EXPECTED.caseMappingSha256) fail("R2_MAPPING_PIN_MISMATCH");
  if (manifest.receiver_schema !== "coreguard.vf-model-a.receiver-expectations/4" || receiver.schema !== manifest.receiver_schema) fail("R2_RECEIVER_SCHEMA");
  if (manifest.case_count !== 34) fail("R2_CASE_COUNT_INVALID");
  if (manifest.r2_fixture_identity === manifest.lineage.original_fixture_identity) fail("R2_FIXTURE_IDENTITY_NOT_DISTINCT");
  if (receiver.requireIssuerSignature !== true) fail("R2_RECEIVER_SCHEMA", "requireIssuerSignature");

  const mappedIds = mapping.cases.map((c) => c.evidence_case_id);
  if (mapping.schema !== "coreguard.vf-model-a.case-mapping/1" || mappedIds.length !== 34 || new Set(mappedIds).size !== 34 || EVIDENCE_CASE_IDS.some((id) => !mappedIds.includes(id)) || mappedIds.some((id) => !EVIDENCE_CASE_IDS.includes(id))) fail("R2_MAPPING_INVALID");

  const exp = receiver.expected;
  const artifact = {
    request_id: exp.request_id,
    revision: exp.revision,
    amount_minor: exp.amount_minor,
    currency_code: exp.currency_code,
    currency_exponent: exp.currency_exponent,
    beneficiary_id: exp.beneficiary_id,
  };
  if (digestObject(artifact) !== exp.artifact_digest) fail("R2_ARTIFACT_DIGEST_MISMATCH");

  // R2 receiver must be distinct from the original in identity, issuer and replay.
  if (manifest.r2_receiver_sha256 === manifest.lineage.original_receiver_sha256) fail("R2_RECEIVER_PIN_EQUALS_ORIGINAL");
  const tags = (r) => new Set((r.trustedIssuers || []).flatMap((i) => [`issuer_id:${i.issuer_id}`, `kid:${i.kid}`, `key:${i.public_key_raw_base64}`]));
  const originalTags = tags(original);
  for (const tag of tags(receiver)) if (originalTags.has(tag)) fail("R2_ISSUER_NOT_DISTINCT", tag);
  const active = (receiver.trustedIssuers || []).filter((i) => i.alg === "Ed25519" && i.status === "ACTIVE");
  if (active.length === 0) fail("R2_NO_ACTIVE_ISSUER");
  const r2Consumed = receiver.consumed_replay_digests || [];
  const originalConsumed = new Set(original.consumed_replay_digests || []);
  if (r2Consumed.length === 0 || new Set(r2Consumed).size !== r2Consumed.length || r2Consumed.some((d) => !PIN_RE.test(d))) fail("R2_REPLAY_NOT_FRESH");
  for (const d of r2Consumed) if (originalConsumed.has(d)) fail("R2_REPLAY_NOT_FRESH");

  // A07 supplement must bind the receiver and the consumed preimage; A07b must be distinct.
  if (supplement.schema !== "coreguard.vf-model-a.a07-supplement/1" || supplement.experiment !== "VF-CG-02-R2") fail("R2_A07_SUPPLEMENT_SCHEMA_INVALID");
  if (supplement.receiver_fixture_sha256 !== manifest.r2_receiver_sha256) fail("A07_SUPPLEMENT_RECEIVER_MISMATCH");
  const a07Digest = replayDigest(receiver, supplement.a07_handoff_preimage);
  if (supplement.structured_replay_digest !== a07Digest || !r2Consumed.includes(a07Digest)) fail("A07_STRUCTURED_REPLAY_MISMATCH");
  const expectedA07b = `${exp.review_recipient_id}|${exp.request_id}|${exp.revision}|${supplement.a07_handoff_preimage}`;
  if (supplement.a07b_handoff_id !== expectedA07b) fail("A07B_PREIMAGE_MISMATCH");
  const a07bDigest = replayDigest(receiver, expectedA07b);
  if (supplement.a07b_structured_replay_digest !== a07bDigest || supplement.a07b_distinct !== true || a07bDigest === a07Digest || r2Consumed.includes(a07bDigest)) fail("A07B_REPLAY_COLLISION");

  // Signer contract is the fourth pinned clarification: it must agree with the
  // receiver's active issuer, the raw key bytes and the run manifest.
  if (signer.schema !== "vaultfire.vf-cg-02-r2.signer-contract/1" || signer.experiment !== "VF-CG-02-R2") fail("R2_SIGNER_CONTRACT_SCHEMA_INVALID");
  if (signer.receiver_fixture_sha256 !== manifest.r2_receiver_sha256) fail("R2_SIGNER_CONTRACT_RECEIVER_MISMATCH");
  if (signer.r2_run_manifest_sha256 !== EXPECTED.files["r2-run-manifest.json"].sha256) fail("R2_SIGNER_CONTRACT_MANIFEST_MISMATCH");
  if (!signer.status.startsWith("ACTIVE")) fail("R2_SIGNER_CONTRACT_STATUS_INVALID");
  if (signer.private_key_transfer !== false) fail("R2_SIGNER_CONTRACT_PRIVATE_KEY_POLICY");
  const signerIssuer = active.find((i) => i.issuer_id === signer.issuer_id && i.kid === signer.kid && i.alg === signer.algorithm);
  if (!signerIssuer || signerIssuer.public_key_raw_base64 !== signer.public_key_raw_base64) fail("R2_SIGNER_CONTRACT_ISSUER_MISMATCH");
  const publicKey = decodeStrictBase64(signer.public_key_raw_base64, 32, B64_32_RE);
  if (!publicKey || SMALL_ORDER_ED25519_PUBKEYS.has(publicKey.toString("hex"))) fail("R2_SIGNER_CONTRACT_KEY_INVALID");
  if (signer.public_key_raw_sha256 !== sha256Hex(publicKey)) fail("R2_SIGNER_CONTRACT_KEY_HASH_MISMATCH");

  // The worksheet must be the exact code-derived artifact with 33 READY payloads.
  const worksheetExpected = EXPECTED.worksheet;
  const worksheetBytes = readPinned(worksheetPath, worksheetExpected, "R2_WORKSHEET_PIN_MISMATCH");
  const regenerated = regenerateWorksheet(fixtureDir);
  if (!regenerated.equals(worksheetBytes)) fail("R2_WORKSHEET_NOT_REPRODUCIBLE", "checked-in worksheet differs from the pinned pipeline output");
  const worksheet = parseStrict(worksheetBytes, "R2_WORKSHEET_INVALID");
  if (worksheet.schema !== "coreguard.vf-model-a.unsigned-payload-worksheet/1") fail("R2_WORKSHEET_SCHEMA_INVALID");
  if (worksheet.complete !== true) fail("R2_WORKSHEET_INCOMPLETE");
  if (worksheet.receiver_fixture_sha256 !== manifest.r2_receiver_sha256) fail("R2_WORKSHEET_RECEIVER_MISMATCH");
  if (worksheet.case_mapping_sha256 !== EXPECTED.caseMappingSha256) fail("R2_WORKSHEET_MAPPING_MISMATCH");
  if (worksheet.revision_manifest_pin !== upstream.pin) fail("R2_WORKSHEET_UPSTREAM_PIN_MISMATCH");
  if (!isObj(worksheet.r2) || worksheet.r2.r2_run_manifest_sha256 !== EXPECTED.files["r2-run-manifest.json"].sha256 || worksheet.r2.a07_supplement_sha256 !== EXPECTED.files["a07-supplement.json"].sha256 || worksheet.r2.receiver_sha256 !== EXPECTED.files["receiver-expectations.json"].sha256 || worksheet.r2.original_receiver_sha256 !== EXPECTED.originalReceiver.sha256 || worksheet.r2.a07_handoff_preimage !== supplement.a07_handoff_preimage || worksheet.r2.a07b_handoff_id !== expectedA07b) fail("R2_WORKSHEET_R2_BINDING_MISMATCH");
  assertNoExpectedKeys(worksheet, "worksheet");
  if (!Array.isArray(worksheet.entries) || worksheet.entries.length !== 33) fail("R2_WORKSHEET_ENTRY_COUNT");
  if (worksheet.entries.some((e) => e.case_id === "A13")) fail("R2_WORKSHEET_A13_PRESENT");
  if (worksheet.entries.some((e) => e.status !== "READY" || !isObj(e.payload))) fail("R2_WORKSHEET_NOT_READY");
  if (JSON.stringify(worksheet.entries.map((e) => e.case_id)) !== JSON.stringify(mappedIds.filter((id) => id !== "A13"))) fail("R2_WORKSHEET_ORDER_MISMATCH");
  const byId = Object.fromEntries(worksheet.entries.map((e) => [e.case_id, e.payload]));
  if (byId.A07.handoff_id !== supplement.a07_handoff_preimage) fail("R2_WORKSHEET_A07_MISMATCH");
  if (byId.A07b.handoff_id !== expectedA07b) fail("R2_WORKSHEET_A07B_MISMATCH");
  if (byId.A10.handoff_id !== "") fail("R2_WORKSHEET_A10_MISMATCH");
  if (byId.A13) fail("R2_WORKSHEET_A13_PRESENT");

  // Canonical payload commitment: per-payload JCS digests and one set digest,
  // so Vaultfire can compare its withheld derivation before payloads are sent.
  const commitmentBytes = readPinned(commitmentPath, EXPECTED.payloadCommitment, "R2_PAYLOAD_COMMITMENT_PIN_MISMATCH");
  const commitment = parseStrict(commitmentBytes, "R2_PAYLOAD_COMMITMENT_INVALID");
  if (commitment.schema !== "coreguard.vf-model-a.r2-payload-commitment/2" || commitment.experiment !== "VF-CG-02-R2") fail("R2_PAYLOAD_COMMITMENT_SCHEMA_INVALID");
  if (!isObj(commitment.derivation)) fail("R2_PAYLOAD_COMMITMENT_DERIVATION_MISSING");
  if (commitment.derivation.canonicalizer !== "RFC 8785 (JCS), UTF-8, strict" ||
      commitment.derivation.payload_set_schema !== "coreguard.vf-model-a.r2-payload-set/1" ||
      commitment.derivation.order !== "case-mapping-v1.json order with A13 removed (same as worksheet entries)") fail("R2_PAYLOAD_COMMITMENT_DERIVATION_INVALID");
  if (commitment.worksheet_sha256 !== worksheetExpected.sha256 || commitment.worksheet_bytes !== worksheetExpected.bytes) fail("R2_PAYLOAD_COMMITMENT_WORKSHEET_MISMATCH");
  if (commitment.receiver_fixture_sha256 !== manifest.r2_receiver_sha256 || commitment.case_mapping_sha256 !== EXPECTED.caseMappingSha256 || commitment.revision_manifest_pin !== upstream.pin) fail("R2_PAYLOAD_COMMITMENT_BINDING_MISMATCH");
  if (commitment.a13_status !== "UNSIGNED_BY_DESIGN" || commitment.entry_count !== 33) fail("R2_PAYLOAD_COMMITMENT_A13_MISMATCH");
  const computed = payloadCommitmentFromWorksheet(worksheet);
  if (commitment.payload_set_sha256 !== computed.payloadSetSha256 || commitment.payload_set_sha256 !== EXPECTED.payloadSetSha256) fail("R2_PAYLOAD_SET_DIGEST_MISMATCH");
  if (!Array.isArray(commitment.payloads) || JSON.stringify(commitment.payloads) !== JSON.stringify(computed.payloads)) fail("R2_PAYLOAD_PER_CASE_DIGEST_MISMATCH");

  return {
    schema: "coreguard.vf-model-a.r2-freeze-set/1",
    experiment: "VF-CG-02-R2",
    status: "FROZEN_INPUTS_AWAITING_SIGNATURES",
    upstream_commit: EXPECTED.upstreamCommit,
    upstream_revision_manifest_pin: upstream.pin,
    upstream_revision_file_count: upstream.fileCount,
    baseline_manifest_pin: EXPECTED.baselineManifestPin,
    case_mapping_sha256: EXPECTED.caseMappingSha256,
    original_receiver_sha256: EXPECTED.originalReceiver.sha256,
    original_receiver_bytes: EXPECTED.originalReceiver.bytes,
    files: EXPECTED.files,
    signer: {
      issuer_id: signer.issuer_id,
      kid: signer.kid,
      algorithm: signer.algorithm,
      public_key_raw_sha256: signer.public_key_raw_sha256,
      status: signer.status,
      private_key_transfer: signer.private_key_transfer,
    },
    worksheet: {
      path: "unsigned-payload-worksheet.json",
      sha256: worksheetExpected.sha256,
      bytes: worksheetExpected.bytes,
      entries: worksheet.entries.length,
      ready: worksheet.entries.length,
      a13_unsigned: true,
      regenerated_byte_identical: true,
    },
    payload_commitment: {
      path: "payload-commitment.json",
      sha256: EXPECTED.payloadCommitment.sha256,
      bytes: EXPECTED.payloadCommitment.bytes,
      canonicalization: commitment.derivation.canonicalizer,
      payload_set_schema: commitment.derivation.payload_set_schema,
      derivation: commitment.derivation,
      a13_status: commitment.a13_status,
      payload_set_sha256: EXPECTED.payloadSetSha256,
      per_case_digests: commitment.payloads.length,
    },
    boundary: [
      "Offline synthetic/offline reference only; not a Vaultfire approval, audit, integration or production deployment.",
      "No payment, approval, escrow, settlement or delivery authority is granted.",
      "The file pins prove byte-level consistency against the supplied pins; they do not prove the synthetic inputs are truthful or independently held.",
      "A13 stays unsigned by design. Vaultfire's signed attestation bytes have not been supplied yet.",
    ],
  };
}

function parseArgs(argv) {
  // Flags: --fixture-dir, --worksheet, --write-freeze-set, --write-payload-commitment.
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--") || i + 1 >= argv.length) throw new VerifyError("ARGS_INVALID", a);
    out[a.slice(2)] = argv[++i];
  }
  return out;
}

try {
  const args = parseArgs(process.argv.slice(2));
  for (const k of Object.keys(args)) {
    if (!["worksheet", "write-freeze-set", "write-payload-commitment"].includes(k) && k !== "fixture-dir") throw new VerifyError("ARGS_INVALID", `unknown flag --${k}`);
  }
  const fixtureDir = path.resolve(args["fixture-dir"] || HERE);
  const worksheetPath = path.resolve(args.worksheet || path.join(fixtureDir, "unsigned-payload-worksheet.json"));
  const commitmentPath = path.join(fixtureDir, "payload-commitment.json");
  const record = verify({ fixtureDir, worksheetPath, commitmentPath });
  if (args["write-payload-commitment"]) {
    const target = path.resolve(args["write-payload-commitment"]);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    try { fs.writeFileSync(target, fs.readFileSync(commitmentPath), { flag: "wx" }); }
    catch (e) { if (e && e.code === "EEXIST") fail("R2_PAYLOAD_COMMITMENT_EXISTS", target); fail("R2_PAYLOAD_COMMITMENT_UNWRITABLE", target); }
  }
  if (args["write-freeze-set"]) {
    const target = path.resolve(args["write-freeze-set"]);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    try { fs.writeFileSync(target, Buffer.from(JSON.stringify(record, null, 2) + "\n", "utf8"), { flag: "wx" }); }
    catch (e) { if (e && e.code === "EEXIST") fail("R2_FREEZE_SET_EXISTS", target); fail("R2_FREEZE_SET_UNWRITABLE", target); }
  }
  console.log(`R2 FREEZE SET: OK (4 inputs; upstream ${record.upstream_revision_file_count} files; ${record.worksheet.ready} READY payloads; worksheet=${record.worksheet.sha256}; payload_set=${record.payload_commitment.payload_set_sha256}; reproducible=true)`);
} catch (e) {
  if (e instanceof VerifyError) {
    console.error(`R2 VERIFY: FAIL (${e.code})${e.detail ? ` — ${e.detail}` : ""}`);
    process.exitCode = 2;
  } else {
    console.error(`R2 VERIFY: FAIL (INTERNAL_ERROR) — ${e && e.message ? e.message : e}`);
    process.exitCode = 2;
  }
}
