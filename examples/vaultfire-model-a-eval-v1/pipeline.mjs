// Vaultfire Model A — Evaluation Evidence Pipeline (synthetic/offline reference).
//
// Modes:
//   intake   decode (raw or strict base64), SHA-256 verify BEFORE parsing, validate
//            against the published schema, and store the exact original bytes.
//   evidence verify receiver/attestation pins and schemas, validate Vaultfire's
//            signed fictional attestations against the receiver trust registry,
//            and build the 34-case external evidence package bound to the receiver
//            digest without reading any expected decisions.
//   evaluate verify pins, validate schemas, run JS + Python (+ Go when available),
//            require byte-identical reports, and freeze the evidence package.
//   R2 sidecar flags on worksheet/evidence/evaluate bind the VF-CG-02-R2 fixture:
//   --r2-manifest/--r2-manifest-sha256, --a07-supplement/--a07-supplement-sha256
//   and --original-receiver/--original-receiver-sha256. The evaluators and the
//   34-case mapping stay unchanged; the R2 layer only validates and freezes the
//   separate fixture identity, issuer, fresh replay digest and A07 supplement.
//   verify   verify a frozen package against its out-of-band freeze pin, every file
//            digest/length, schemas, and (with --rerun) reproduce the report.
//
// This tool is offline and never reads baseline bundle.json, baseline
// receiver-expectations.json, or Vaultfire's expected-outcome table. It grants no
// payment, approval, escrow, settlement or delivery authority.
import { createHash, createPublicKey, verify as edVerify } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { strictParseBuffer } from "./evaluate.mjs";
import { validateSchema } from "./schema-validate.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASELINE = path.join(HERE, "..", "vaultfire-model-a");
const EXTERNAL_SCHEMA_PATH = path.join(HERE, "external-input-schema-v1.json");
const REPORT_SCHEMA_PATH = path.join(HERE, "report-schema-v1.json");
const R2_SCHEMAS_PATH = path.join(HERE, "r2", "r2-schemas-v1.json");
const EXTERNAL_SCHEMA = JSON.parse(fs.readFileSync(EXTERNAL_SCHEMA_PATH, "utf8"));
const REPORT_SCHEMA = JSON.parse(fs.readFileSync(REPORT_SCHEMA_PATH, "utf8"));
const R2_SCHEMAS = JSON.parse(fs.readFileSync(R2_SCHEMAS_PATH, "utf8"));
const R2_EXPERIMENT = "VF-CG-02-R2";
const R2_FLAGS = ["r2-manifest", "r2-manifest-sha256", "a07-supplement", "a07-supplement-sha256", "original-receiver", "original-receiver-sha256"];
const PIN_RE = /^sha256:[0-9a-f]{64}$/;
const FROZEN_BASELINE_PIN = "sha256:30a9d2dd525dc593f01ade5a300d1f3572990ea8d1dd49b88c38201f8412ffff";
const EVAL_REVISION = "coreguard-vf-model-a-eval-v1";
const FREEZE_SCHEMA = "coreguard.vf-model-a.evidence-freeze/1";
const INTAKE_SCHEMA = "coreguard.vf-model-a.intake-record/1";
const EVIDENCE_SCHEMA = "coreguard.vf-model-a.external-evidence/1";
const ATTESTATION_SCHEMA = "coreguard.vf-model-a.signed-attestations/1";
const WORKSHEET_SCHEMA = "coreguard.vf-model-a.unsigned-payload-worksheet/1";
const EVIDENCE_NOTE = "CoreGuard evidence builder output from Vaultfire signed fictional attestations. No expected decisions were read.";
const MAX_SAFE_INT = 9007199254740991;
const B64_32_RE = /^[A-Za-z0-9+/]{43}=$/;
const B64_64_RE = /^[A-Za-z0-9+/]{86}==$/;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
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
const ISSUER_PAYLOAD_FIELDS = [
  "artifact_digest", "handoff_id", "handoff_mandate_id", "issued_at", "preparer_id",
  "preparation_mandate_id", "request_id", "review_recipient_id", "revision",
];
const EVIDENCE_CASE_IDS = [
  "A01", "A02", "A03a", "A03b", "A04", "A05", "A05b", "A06a", "A06b", "A06c", "A06d", "A06e",
  "A06f", "A06g", "A06h", "A06i", "A06j", "A06k", "A07", "A07b", "A08", "A08b", "A09", "A09b",
  "A09c", "A10", "A11", "A11b", "A13", "A13b", "A13c", "A13d", "A12", "A14",
];
const EXPECTED_KEYS = new Set(["expected", "expected_decision", "expected_reason", "expected_outcome", "expected_outcomes"]);
const FROZEN_FILES = {
  "inputs/case-mapping-v1.json": "case_mapping",
  "inputs/evidence-package.json": "evidence_package",
  "inputs/receiver-expectations.json": "receiver_expectations",
  "outputs/report.json": "report",
};
const ROLE_SCHEMA = {
  "receiver-expectations": EXTERNAL_SCHEMA.artifacts.receiver_expectations.json_schema,
  "evidence-package": EXTERNAL_SCHEMA.artifacts.evidence_package.json_schema,
  "case-mapping": EXTERNAL_SCHEMA.artifacts.case_mapping.json_schema,
  "expected-outcomes": EXTERNAL_SCHEMA.artifacts.expected_outcomes.json_schema,
  "r2-receiver-expectations": EXTERNAL_SCHEMA.artifacts.receiver_expectations.json_schema,
  "r2-a07-supplement": R2_SCHEMAS.a07_supplement,
  "r2-run-manifest": R2_SCHEMAS.r2_run_manifest,
};
const BOUNDARY = [
  "Offline synthetic/offline reference only; not a Vaultfire approval, audit, integration or production deployment.",
  "No payment, approval, escrow, settlement or delivery authority is granted.",
  "The freeze manifest proves byte-level consistency of the listed files against the supplied pin; it does not prove the inputs are truthful or independently held.",
];

class PipelineError extends Error {
  constructor(code, detail = "") {
    super(detail || code);
    this.code = code;
    this.detail = detail;
  }
}
function fail(code, detail = "") { throw new PipelineError(code, detail); }
function sha256Hex(buf) { return "sha256:" + createHash("sha256").update(buf).digest("hex"); }
function isObj(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
function requirePin(value, code) {
  if (typeof value !== "string" || !PIN_RE.test(value)) fail(code);
  return value;
}
function isNonEmptyStr(v) { return typeof v === "string" && v.length > 0; }
function isSafeInt(v) { return Number.isInteger(v) && Number.isSafeInteger(v); }
function canonicalString(s) {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = s.charCodeAt(i + 1);
      if (!(next >= 0xDC00 && next <= 0xDFFF)) fail("UNSUPPORTED_VALUE", "invalid unicode");
      out += s[i] + s[++i];
      continue;
    }
    if (code >= 0xDC00 && code <= 0xDFFF) fail("UNSUPPORTED_VALUE", "invalid unicode");
    const ch = s[i];
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "\b") out += "\\b";
    else if (ch === "\f") out += "\\f";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (code < 0x20) out += "\\u" + code.toString(16).padStart(4, "0");
    else out += ch;
  }
  return out + '"';
}
function canonicalJson(value) {
  if (value === null) return "null";
  if (value === true) return "true";
  if (value === false) return "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail("UNSUPPORTED_VALUE", "non-finite number");
    if (Object.is(value, -0)) return "0";
    return String(value);
  }
  if (typeof value === "string") return canonicalString(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (typeof value === "object") {
    const keys = Object.keys(value).sort();
    return "{" + keys.map((k) => canonicalString(k) + ":" + canonicalJson(value[k])).join(",") + "}";
  }
  fail("UNSUPPORTED_VALUE", typeof value);
}
function digestObject(obj) { return sha256Hex(Buffer.from(canonicalJson(obj), "utf8")); }
function decodeStrictBase64(value, len, pattern) {
  if (typeof value !== "string" || !pattern.test(value)) return null;
  let buf;
  try { buf = Buffer.from(value, "base64"); } catch { return null; }
  if (buf.length !== len || buf.toString("base64") !== value) return null;
  return buf;
}
function publicKeyFromRaw(raw) {
  try { return createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: "der", type: "spki" }); }
  catch { fail("ATTESTATION_KEY_INVALID"); }
}
function verifyEd25519(signatureBytes, message, key) {
  try { return edVerify(null, message, key, signatureBytes); }
  catch { return false; }
}
function assertNoExpectedKeys(value, at = "$", code = "EXPECTED_OUTCOME_IN_INPUT") {
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertNoExpectedKeys(v, `${at}[${i}]`, code));
    return;
  }
  if (!isObj(value)) return;
  for (const [k, v] of Object.entries(value)) {
    if (EXPECTED_KEYS.has(k.toLowerCase())) fail(code, `${at}.${k}`);
    assertNoExpectedKeys(v, `${at}.${k}`, code);
  }
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--rerun") { out.rerun = true; continue; }
    if (!a.startsWith("--") || i + 1 >= argv.length) fail("ARGS_INVALID", `bad argument: ${a}`);
    out[a.slice(2)] = argv[++i];
  }
  return out;
}
function requireArg(args, name) {
  if (typeof args[name] !== "string" || args[name].length === 0) fail("ARGS_INVALID", `missing --${name}`);
  return args[name];
}
function rejectUnknown(args, allowed) {
  for (const k of Object.keys(args)) {
    if (k !== "_" && k !== "rerun" && !allowed.includes(k)) fail("ARGS_INVALID", `unknown flag --${k}`);
  }
}

// Strict transport decoder. The SHA-256 pin is always checked over the DECODED
// raw bytes before JSON parsing or schema validation. Canonical base64 is
// required after removing ASCII whitespace; whitespace inside the transfer
// encoding is tolerated, non-canonical padding or unrelated bytes are not.
function decodeTransport(filePath, encoding) {
  let raw;
  try { raw = fs.readFileSync(filePath); }
  catch { fail("INPUT_UNREADABLE", filePath); }
  if (encoding === "raw") return raw;
  if (encoding !== "base64") fail("ENCODING_INVALID", `unknown encoding: ${encoding}`);
  for (const b of raw) {
    if (!(b === 9 || b === 10 || b === 13 || b === 32 || (b >= 33 && b <= 126))) fail("BASE64_INVALID", "non-ASCII or control byte in base64 transport");
  }
  const cleaned = raw.toString("ascii").replace(/[\t\r\n ]+/g, "");
  if (cleaned.length === 0 || cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) fail("BASE64_INVALID", "not strict standard base64");
  let bytes;
  try { bytes = Buffer.from(cleaned, "base64"); } catch { fail("BASE64_INVALID", "decode failed"); }
  if (bytes.length === 0 || bytes.toString("base64") !== cleaned) fail("BASE64_INVALID", "non-canonical base64");
  return bytes;
}

function parseStrict(bytes, code) {
  try { return strictParseBuffer(bytes); }
  catch (e) { fail(code, e.code || e.message || "strict JSON rejected"); }
}
function checkSchema(schema, value, code) {
  const errors = validateSchema(schema, value);
  if (errors.length > 0) fail(code, errors.slice(0, 3).join("; "));
}

function loadRevisionManifest(pin, manifestPath) {
  requirePin(pin, "REVISION_MANIFEST_PIN_REQUIRED");
  let raw;
  try { raw = fs.readFileSync(manifestPath); } catch { fail("REVISION_MANIFEST_UNREADABLE"); }
  const actual = sha256Hex(raw);
  if (actual !== pin) fail("REVISION_MANIFEST_PIN_MISMATCH");
  const manifest = parseStrict(raw, "REVISION_MANIFEST_INVALID");
  if (!isObj(manifest) || !isObj(manifest.files) || Object.keys(manifest.files).length === 0) fail("REVISION_MANIFEST_INVALID");
  const dir = path.dirname(manifestPath);
  for (const [name, expected] of Object.entries(manifest.files)) {
    if (typeof name !== "string" || !/^[A-Za-z0-9._/-]+$/.test(name) || name.includes("..") || path.isAbsolute(name) || typeof expected !== "string" || !PIN_RE.test(expected)) {
      fail("REVISION_MANIFEST_INVALID", name);
    }
    let bytes;
    try { bytes = fs.readFileSync(path.join(dir, name)); } catch { fail("REVISION_MANIFEST_INTEGRITY_FAILED", name); }
    if (sha256Hex(bytes) !== expected) fail("REVISION_MANIFEST_INTEGRITY_FAILED", name);
  }
  return { manifest, actual };
}

function evaluatorCommands(args, tmpDir) {
  const list = [
    { name: "javascript", cmd: process.execPath, pre: [path.join(HERE, "evaluate.mjs")] },
    { name: "python", cmd: args.python || process.env.PYTHON || "python3", pre: [path.join(HERE, "evaluate.py")] },
  ];
  const goCmd = args.go || process.env.GO || "go";
  const hasGo = spawnSync(goCmd, ["version"], { encoding: "utf8" }).status === 0;
  if (!hasGo) {
    if (process.env.REQUIRE_GO === "1") fail("GO_REQUIRED", "REQUIRE_GO=1 but Go was not found");
    return list;
  }
  const binary = path.join(tmpDir, "evaluate-go");
  const build = spawnSync(goCmd, ["build", "-o", binary, "evaluate.go"], { cwd: HERE, encoding: "utf8", timeout: 120000 });
  if (build.status !== 0) fail("GO_BUILD_FAILED", (build.stderr || build.stdout || "").slice(0, 300));
  list.push({ name: "go", cmd: binary, pre: [] });
  return list;
}

function evaluatorArgs({ baselineDir, baselinePin, receiverPath, receiverPin, evidencePath, evidencePin, mappingPath, mappingPin, revisionPin, revisionManifestPath, replayStorePath }) {
  const out = [
    "--baseline-dir", baselineDir,
    "--expected-baseline-manifest-sha256", baselinePin,
    "--receiver", receiverPath,
    "--receiver-sha256", receiverPin,
    "--evidence", evidencePath,
    "--evidence-sha256", evidencePin,
    "--case-mapping", mappingPath,
    "--case-mapping-sha256", mappingPin,
    "--expected-revision-manifest-sha256", revisionPin,
    "--revision-manifest", revisionManifestPath,
  ];
  if (replayStorePath) out.push("--replay-store", replayStorePath);
  return out;
}

function runEvaluatorParity(baseArgs, tmpDir, args) {
  const evals = evaluatorCommands(args, tmpDir);
  const results = [];
  for (const ev of evals) {
    const reportPath = path.join(tmpDir, `${ev.name}-report.json`);
    const r = spawnSync(ev.cmd, [...ev.pre, ...baseArgs, "--report", reportPath], { cwd: HERE, encoding: "utf8", timeout: 120000 });
    if (r.status !== 0) {
      fail("EVALUATOR_REJECTED", `${ev.name} exit ${r.status}: ${((r.stdout || "") + (r.stderr || "")).trim().slice(0, 500)}`);
    }
    if (!fs.existsSync(reportPath)) fail("REPORT_MISSING", ev.name);
    results.push({ name: ev.name, bytes: fs.readFileSync(reportPath) });
  }
  for (const r of results) {
    if (!r.bytes.equals(results[0].bytes)) fail("EVALUATOR_PARITY_MISMATCH", `${results[0].name} vs ${r.name}`);
  }
  return { bytes: results[0].bytes, languages: results.map((r) => r.name) };
}

function validateReport(report, codes = {}) {
  checkSchema(REPORT_SCHEMA, report, codes.schema || "REPORT_SCHEMA_INVALID");
  if (report.input_status !== "ACCEPTED") fail(codes.status || "REPORT_NOT_ACCEPTED");
  if (!Array.isArray(report.cases) || report.cases.length !== 34) fail(codes.cases || "REPORT_CASE_COUNT_INVALID");
  return report;
}

function countCases(report) {
  const c = { REVIEW_ONLY: 0, HOLD: 0, NOT_EVALUATED: 0, TOTAL: report.cases.length };
  for (const row of report.cases) {
    if (row.execution_status === "EXECUTED") c[row.decision] += 1;
    else c.NOT_EVALUATED += 1;
  }
  return c;
}

function walkFiles(root, prefix = "") {
  const out = [];
  for (const entry of fs.readdirSync(path.join(root, prefix), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walkFiles(root, rel));
    else if (entry.isFile()) out.push(rel);
    else out.push(`non-file:${rel}`);
  }
  return out;
}

function modeIntake(args) {
  rejectUnknown(args, ["role", "input", "sha256", "out-dir", "encoding"]);
  const role = requireArg(args, "role");
  if (!ROLE_SCHEMA[role]) fail("ROLE_INVALID", role);
  const input = requireArg(args, "input");
  const pin = requirePin(requireArg(args, "sha256"), "SHA256_PIN_REQUIRED");
  const outDir = path.resolve(requireArg(args, "out-dir"));
  const encoding = args.encoding || "raw";
  if (!["raw", "base64"].includes(encoding)) fail("ENCODING_INVALID", encoding);
  const bytes = decodeTransport(input, encoding);
  const actual = sha256Hex(bytes);
  if (actual !== pin) fail("INTAKE_PIN_MISMATCH", `expected ${pin}, got ${actual}`);
  const value = parseStrict(bytes, "INPUT_JSON_INVALID");
  checkSchema(ROLE_SCHEMA[role], value, "SCHEMA_INVALID");

  fs.mkdirSync(outDir, { recursive: true });
  const target = path.join(outDir, `${role}.json`);
  if (fs.existsSync(target)) {
    const existing = fs.readFileSync(target);
    if (!existing.equals(bytes)) fail("INTAKE_CONFLICT", "existing frozen file differs");
  } else {
    fs.writeFileSync(target, bytes);
  }
  const record = {
    schema: INTAKE_SCHEMA,
    role,
    sha256: actual,
    bytes: bytes.length,
    schema_valid: true,
  };
  fs.writeFileSync(path.join(outDir, `${role}.intake.json`), JSON.stringify(record, null, 2) + "\n");
  console.log(`INTAKE OK role=${role} sha256=${actual} bytes=${bytes.length}`);
}

function modeEvaluate(args) {
  rejectUnknown(args, ["receiver", "receiver-sha256", "receiver-encoding", "evidence", "evidence-sha256", "evidence-encoding", "case-mapping", "case-mapping-sha256", "expected-baseline-manifest-sha256", "expected-revision-manifest-sha256", "baseline-dir", "revision-manifest", "replay-store", "out-dir", "python", "go", ...R2_FLAGS]);
  if (args["replay-store"] !== undefined) {
    fail("REPLAY_STORE_NOT_ALLOWED_IN_FREEZE", "replay persistence is outside the canonical freeze; test it with evaluate.mjs --replay-store directly");
  }
  const receiverPathArg = requireArg(args, "receiver");
  const receiverPin = requirePin(requireArg(args, "receiver-sha256"), "RECEIVER_PIN_REQUIRED");
  const evidencePathArg = requireArg(args, "evidence");
  const evidencePin = requirePin(requireArg(args, "evidence-sha256"), "EVIDENCE_PIN_REQUIRED");
  const revisionPin = requirePin(requireArg(args, "expected-revision-manifest-sha256"), "REVISION_MANIFEST_PIN_REQUIRED");
  const outDir = path.resolve(requireArg(args, "out-dir"));
  const baselineDir = path.resolve(args["baseline-dir"] || BASELINE);
  const baselinePin = requirePin(args["expected-baseline-manifest-sha256"] || FROZEN_BASELINE_PIN, "BASELINE_PIN_REQUIRED");
  const revisionManifestPath = path.resolve(args["revision-manifest"] || path.join(HERE, "manifest.json"));
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length > 0) fail("OUT_DIR_NOT_EMPTY", outDir);

  // Revision manifest pin first: it pins the evaluator code/contracts we use.
  const rev = loadRevisionManifest(revisionPin, revisionManifestPath);

  // Transport decode + raw-byte SHA-256 BEFORE any parse or schema validation.
  const receiverBytes = decodeTransport(receiverPathArg, args["receiver-encoding"] || "raw");
  if (sha256Hex(receiverBytes) !== receiverPin) fail("RECEIVER_PIN_MISMATCH");
  const evidenceBytes = decodeTransport(evidencePathArg, args["evidence-encoding"] || "raw");
  if (sha256Hex(evidenceBytes) !== evidencePin) fail("EVIDENCE_PIN_MISMATCH");

  const mappingPath = path.resolve(args["case-mapping"] || path.join(HERE, "case-mapping-v1.json"));
  let mappingBytes;
  try { mappingBytes = fs.readFileSync(mappingPath); } catch { fail("MAPPING_UNREADABLE"); }
  const mappingPin = requirePin(args["case-mapping-sha256"] || (rev.manifest.files && rev.manifest.files["case-mapping-v1.json"]), "MAPPING_PIN_REQUIRED");
  if (sha256Hex(mappingBytes) !== mappingPin) fail("MAPPING_PIN_MISMATCH");

  // Strict parse + published-schema validation. Original bytes are never edited.
  const receiver = parseStrict(receiverBytes, "RECEIVER_INVALID");
  const evidence = parseStrict(evidenceBytes, "EVIDENCE_INVALID");
  const mapping = parseStrict(mappingBytes, "MAPPING_INVALID");
  checkSchema(EXTERNAL_SCHEMA.artifacts.receiver_expectations.json_schema, receiver, "RECEIVER_SCHEMA_INVALID");
  checkSchema(EXTERNAL_SCHEMA.artifacts.evidence_package.json_schema, evidence, "EVIDENCE_SCHEMA_INVALID");
  checkSchema(EXTERNAL_SCHEMA.artifacts.case_mapping.json_schema, mapping, "MAPPING_SCHEMA_INVALID");
  const r2 = loadR2Contract({ args, receiver, receiverPin, mapping, mappingPin, rev, baselinePin });

  // Freeze exact input bytes in fixed paths.
  fs.mkdirSync(path.join(outDir, "inputs"), { recursive: true });
  fs.mkdirSync(path.join(outDir, "outputs"), { recursive: true });
  const frozenReceiver = path.join(outDir, "inputs", "receiver-expectations.json");
  const frozenEvidence = path.join(outDir, "inputs", "evidence-package.json");
  const frozenMapping = path.join(outDir, "inputs", "case-mapping-v1.json");
  fs.writeFileSync(frozenReceiver, receiverBytes);
  fs.writeFileSync(frozenEvidence, evidenceBytes);
  fs.writeFileSync(frozenMapping, mappingBytes);
  if (r2) {
    fs.writeFileSync(path.join(outDir, "inputs", "a07-supplement.json"), r2.supplementBytes);
    fs.writeFileSync(path.join(outDir, "inputs", "r2-run-manifest.json"), r2.manifestBytes);
    fs.writeFileSync(path.join(outDir, "inputs", "original-receiver-expectations.json"), r2.originalReceiverBytes);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-vf-pipeline-"));
  try {
    const run = runEvaluatorParity(
      evaluatorArgs({
        baselineDir, baselinePin,
        receiverPath: frozenReceiver, receiverPin,
        evidencePath: frozenEvidence, evidencePin,
        mappingPath: frozenMapping, mappingPin,
        revisionPin, revisionManifestPath,
        replayStorePath: null,
      }),
      tmpDir,
      { python: args.python, go: args.go }
    );
    const report = validateReport(parseStrict(run.bytes, "REPORT_INVALID"));
    if (report.inputs.receiver_sha256 !== receiverPin || report.inputs.evidence_sha256 !== evidencePin ||
        report.inputs.case_mapping_sha256 !== mappingPin || report.inputs.baseline_manifest_sha256 !== baselinePin ||
        report.inputs.revision_manifest_sha256 !== rev.actual || report.revision_manifest_pin !== revisionPin) {
      fail("REPORT_PIN_MISMATCH");
    }
    const reportRel = "outputs/report.json";
    fs.writeFileSync(path.join(outDir, reportRel), run.bytes);

    const frozenFiles = { ...FROZEN_FILES };
    if (r2) {
      frozenFiles["inputs/a07-supplement.json"] = "a07_supplement";
      frozenFiles["inputs/r2-run-manifest.json"] = "r2_run_manifest";
      frozenFiles["inputs/original-receiver-expectations.json"] = "original_receiver_expectations";
    }
    const files = {};
    for (const rel of Object.keys(frozenFiles).sort()) {
      const buf = fs.readFileSync(path.join(outDir, rel));
      files[rel] = { sha256: sha256Hex(buf), bytes: buf.length, role: frozenFiles[rel] };
    }
    const counts = countCases(report);
    const requireGo = process.env.REQUIRE_GO === "1";
    const freeze = {
      schema: FREEZE_SCHEMA,
      evaluation_revision: EVAL_REVISION,
      baseline_manifest_pin: baselinePin,
      revision_manifest_pin: rev.actual,
      ...(r2 ? {
        r2: {
          experiment: r2.experiment,
          r2_fixture_identity: r2.manifest.r2_fixture_identity,
          original_evaluation_status: r2.manifest.original_evaluation_status,
          lineage: r2.manifest.lineage,
          r2_run_manifest_sha256: r2.manifestPin,
          a07_supplement_sha256: r2.supplementPin,
          receiver_sha256: r2.receiverPin,
          original_receiver_sha256: r2.originalReceiverPin,
          a07_handoff_preimage: r2.a07HandoffPreimage,
          a07b_handoff_id: r2.a07bHandoffId,
          structured_replay_digest: r2.structuredReplayDigest,
          a07b_structured_replay_digest: r2.a07bStructuredReplayDigest,
          upstream_revision_manifest_pin: r2.upstreamRevisionManifestPin,
          baseline_manifest_pin: r2.baselineManifestPin,
          case_mapping_sha256: r2.caseMappingSha256,
        },
      } : {}),
      inputs: {
        baseline_manifest_pin: baselinePin,
        revision_manifest_pin: rev.actual,
        receiver_sha256: receiverPin,
        evidence_sha256: evidencePin,
        case_mapping_sha256: mappingPin,
        ...(r2 ? { r2_run_manifest_sha256: r2.manifestPin, a07_supplement_sha256: r2.supplementPin, original_receiver_sha256: r2.originalReceiverPin } : {}),
      },
      report: {
        path: reportRel,
        sha256: files[reportRel].sha256,
        bytes: files[reportRel].bytes,
        input_status: report.input_status,
        cases_total: counts.TOTAL,
        review_only: counts.REVIEW_ONLY,
        hold: counts.HOLD,
        not_evaluated: counts.NOT_EVALUATED,
      },
      parity: {
        required: requireGo ? ["javascript", "python", "go"] : ["javascript", "python"],
        optional: requireGo ? [] : ["go"],
        executed: run.languages,
      },
      files,
      boundary: BOUNDARY,
    };
    const freezeBytes = Buffer.from(JSON.stringify(freeze, null, 2) + "\n", "utf8");
    fs.writeFileSync(path.join(outDir, "freeze-manifest.json"), freezeBytes);
    const freezePin = sha256Hex(freezeBytes);
    fs.writeFileSync(path.join(outDir, "freeze-manifest.sha256"), `${freezePin}  freeze-manifest.json\n`);
    console.log(`EVALUATION PIPELINE: OK (${counts.TOTAL} cases: ${counts.REVIEW_ONLY} REVIEW_ONLY, ${counts.HOLD} HOLD, ${counts.NOT_EVALUATED} NOT_EVALUATED; parity ${run.languages.join("+")})`);
    console.log(`FREEZE: ${freezePin}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function modeVerify(args) {
  rejectUnknown(args, ["freeze-dir", "expected-freeze-sha256", "baseline-dir", "revision-manifest", "python", "go"]);
  const dir = path.resolve(requireArg(args, "freeze-dir"));
  const pin = requirePin(requireArg(args, "expected-freeze-sha256"), "FREEZE_PIN_REQUIRED");
  const manifestPath = path.join(dir, "freeze-manifest.json");
  let raw;
  try { raw = fs.readFileSync(manifestPath); } catch { fail("FREEZE_MANIFEST_UNREADABLE"); }
  const actualPin = sha256Hex(raw);
  if (actualPin !== pin) fail("FREEZE_PIN_MISMATCH");
  const freeze = parseStrict(raw, "FREEZE_MANIFEST_INVALID");
  if (!isObj(freeze) || freeze.schema !== FREEZE_SCHEMA || freeze.evaluation_revision !== EVAL_REVISION) fail("FREEZE_MANIFEST_INVALID");
  const baselinePin = requirePin(freeze.baseline_manifest_pin, "FREEZE_MANIFEST_INVALID");
  const revisionPin = requirePin(freeze.revision_manifest_pin, "FREEZE_MANIFEST_INVALID");
  if (!isObj(freeze.files)) fail("FREEZE_MANIFEST_INVALID");
  const hasR2 = freeze.r2 !== undefined;
  const expectedFiles = { ...FROZEN_FILES };
  if (hasR2) {
    if (!isObj(freeze.r2)) fail("FREEZE_MANIFEST_INVALID", "r2");
    expectedFiles["inputs/a07-supplement.json"] = "a07_supplement";
    expectedFiles["inputs/r2-run-manifest.json"] = "r2_run_manifest";
    expectedFiles["inputs/original-receiver-expectations.json"] = "original_receiver_expectations";
  }
  const expectedKeys = Object.keys(expectedFiles).sort();
  const actualKeys = Object.keys(freeze.files).sort();
  if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) fail("FREEZE_FILE_SET_MISMATCH");
  const allowed = new Set([...expectedKeys, "freeze-manifest.json", "freeze-manifest.sha256"]);
  const onDisk = walkFiles(dir).sort();
  if (onDisk.some((f) => !allowed.has(f)) || expectedKeys.some((f) => !onDisk.includes(f))) fail("FREEZE_FILE_SET_MISMATCH", onDisk.join(","));
  const sidecar = path.join(dir, "freeze-manifest.sha256");
  if (fs.existsSync(sidecar)) {
    const first = fs.readFileSync(sidecar, "utf8").trim().split(/\s+/)[0];
    if (first !== actualPin) fail("FREEZE_SIDECAR_MISMATCH");
  }
  for (const rel of expectedKeys) {
    const entry = freeze.files[rel];
    if (!isObj(entry) || entry.role !== expectedFiles[rel] || typeof entry.sha256 !== "string" || !PIN_RE.test(entry.sha256) || !Number.isInteger(entry.bytes) || entry.bytes < 0) fail("FREEZE_MANIFEST_INVALID", rel);
    let buf;
    try { buf = fs.readFileSync(path.join(dir, rel)); } catch { fail("FREEZE_FILE_MISSING", rel); }
    if (buf.length !== entry.bytes || sha256Hex(buf) !== entry.sha256) fail("FREEZE_FILE_DIGEST_MISMATCH", rel);
  }
  if (freeze.inputs.receiver_sha256 !== freeze.files["inputs/receiver-expectations.json"].sha256 ||
      freeze.inputs.evidence_sha256 !== freeze.files["inputs/evidence-package.json"].sha256 ||
      freeze.inputs.case_mapping_sha256 !== freeze.files["inputs/case-mapping-v1.json"].sha256 ||
      freeze.inputs.baseline_manifest_pin !== baselinePin || freeze.inputs.revision_manifest_pin !== revisionPin ||
      freeze.report.sha256 !== freeze.files["outputs/report.json"].sha256 ||
      freeze.report.bytes !== freeze.files["outputs/report.json"].bytes) {
    fail("FREEZE_PIN_BINDING_MISMATCH");
  }
  if (hasR2 && (freeze.inputs.r2_run_manifest_sha256 !== freeze.files["inputs/r2-run-manifest.json"].sha256 ||
      freeze.inputs.a07_supplement_sha256 !== freeze.files["inputs/a07-supplement.json"].sha256 ||
      freeze.inputs.original_receiver_sha256 !== freeze.files["inputs/original-receiver-expectations.json"].sha256)) {
    fail("FREEZE_PIN_BINDING_MISMATCH", "r2 inputs");
  }
  const receiver = parseStrict(fs.readFileSync(path.join(dir, "inputs/receiver-expectations.json")), "RECEIVER_INVALID");
  const evidence = parseStrict(fs.readFileSync(path.join(dir, "inputs/evidence-package.json")), "EVIDENCE_INVALID");
  const mapping = parseStrict(fs.readFileSync(path.join(dir, "inputs/case-mapping-v1.json")), "MAPPING_INVALID");
  checkSchema(EXTERNAL_SCHEMA.artifacts.receiver_expectations.json_schema, receiver, "RECEIVER_SCHEMA_INVALID");
  checkSchema(EXTERNAL_SCHEMA.artifacts.evidence_package.json_schema, evidence, "EVIDENCE_SCHEMA_INVALID");
  checkSchema(EXTERNAL_SCHEMA.artifacts.case_mapping.json_schema, mapping, "MAPPING_SCHEMA_INVALID");
  if (hasR2) {
    const r2Check = validateR2Contract({
      manifestBytes: fs.readFileSync(path.join(dir, "inputs/r2-run-manifest.json")),
      manifestPin: freeze.r2.r2_run_manifest_sha256,
      receiver, receiverPin: freeze.inputs.receiver_sha256,
      supplementBytes: fs.readFileSync(path.join(dir, "inputs/a07-supplement.json")),
      supplementPin: freeze.r2.a07_supplement_sha256,
      originalReceiverBytes: fs.readFileSync(path.join(dir, "inputs/original-receiver-expectations.json")),
      originalReceiverPin: freeze.r2.original_receiver_sha256,
      mapping, mappingPin: freeze.inputs.case_mapping_sha256,
      revActual: revisionPin, baselinePin, a07HandoffArg: undefined,
    });
    const expectedR2 = {
      experiment: r2Check.experiment,
      r2_fixture_identity: r2Check.manifest.r2_fixture_identity,
      original_evaluation_status: r2Check.manifest.original_evaluation_status,
      lineage: r2Check.manifest.lineage,
      r2_run_manifest_sha256: r2Check.manifestPin,
      a07_supplement_sha256: r2Check.supplementPin,
      receiver_sha256: r2Check.receiverPin,
      original_receiver_sha256: r2Check.originalReceiverPin,
      a07_handoff_preimage: r2Check.a07HandoffPreimage,
      a07b_handoff_id: r2Check.a07bHandoffId,
      structured_replay_digest: r2Check.structuredReplayDigest,
      a07b_structured_replay_digest: r2Check.a07bStructuredReplayDigest,
      upstream_revision_manifest_pin: r2Check.upstreamRevisionManifestPin,
      baseline_manifest_pin: r2Check.baselineManifestPin,
      case_mapping_sha256: r2Check.caseMappingSha256,
    };
    if (canonicalJson(freeze.r2) !== canonicalJson(expectedR2)) fail("FREEZE_R2_BINDING_MISMATCH");
  }
  const reportBytes = fs.readFileSync(path.join(dir, "outputs/report.json"));
  const report = validateReport(parseStrict(reportBytes, "REPORT_INVALID"));
  const counts = countCases(report);
  if (freeze.report.input_status !== report.input_status || freeze.report.cases_total !== counts.TOTAL ||
      freeze.report.review_only !== counts.REVIEW_ONLY || freeze.report.hold !== counts.HOLD ||
      freeze.report.not_evaluated !== counts.NOT_EVALUATED || freeze.report.sha256 !== sha256Hex(reportBytes)) {
    fail("FREEZE_REPORT_BINDING_MISMATCH");
  }
  if (report.inputs.receiver_sha256 !== freeze.inputs.receiver_sha256 ||
      report.inputs.evidence_sha256 !== freeze.inputs.evidence_sha256 ||
      report.inputs.case_mapping_sha256 !== freeze.inputs.case_mapping_sha256 ||
      report.inputs.baseline_manifest_sha256 !== baselinePin ||
      report.inputs.revision_manifest_sha256 !== revisionPin || report.revision_manifest_pin !== revisionPin) {
    fail("FREEZE_REPORT_PIN_MISMATCH");
  }
  if (args.rerun) {
    const baselineDir = path.resolve(args["baseline-dir"] || BASELINE);
    const revisionManifestPath = path.resolve(args["revision-manifest"] || path.join(HERE, "manifest.json"));
    loadRevisionManifest(revisionPin, revisionManifestPath);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-vf-pipeline-verify-"));
    try {
      const out = runEvaluatorParity(
        evaluatorArgs({
          baselineDir, baselinePin,
          receiverPath: path.join(dir, "inputs/receiver-expectations.json"), receiverPin: freeze.inputs.receiver_sha256,
          evidencePath: path.join(dir, "inputs/evidence-package.json"), evidencePin: freeze.inputs.evidence_sha256,
          mappingPath: path.join(dir, "inputs/case-mapping-v1.json"), mappingPin: freeze.inputs.case_mapping_sha256,
          revisionPin, revisionManifestPath,
          replayStorePath: null,
        }),
        tmpDir,
        { python: args.python, go: args.go }
      );
      if (!out.bytes.equals(reportBytes)) fail("REPRODUCTION_MISMATCH");
      console.log(`REPRODUCED: report bytes identical (parity ${out.languages.join("+")})`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
  console.log(`FREEZE VERIFIED (${expectedKeys.length} files; sha256=${actualPin})`);
}

function issuerPayload(ev) {
  return {
    artifact_digest: ev.artifact_digest,
    handoff_id: ev.handoff_id,
    handoff_mandate_id: ev.handoff_mandate_id,
    issued_at: ev.issued_at,
    preparer_id: ev.preparer_id,
    preparation_mandate_id: ev.preparation_mandate_id,
    request_id: ev.request_id,
    review_recipient_id: ev.review_recipient_id,
    revision: ev.revision,
  };
}

function validateAttestationPayload(payload) {
  if (!isObj(payload)) fail("ATTESTATION_PAYLOAD_INVALID");
  const keys = Object.keys(payload).sort();
  if (JSON.stringify(keys) !== JSON.stringify([...ISSUER_PAYLOAD_FIELDS].sort())) fail("ATTESTATION_PAYLOAD_INVALID", "payload field set");
  if (typeof payload.artifact_digest !== "string" || !PIN_RE.test(payload.artifact_digest)) fail("ATTESTATION_PAYLOAD_INVALID", "artifact_digest");
  if (typeof payload.handoff_id !== "string") fail("ATTESTATION_PAYLOAD_INVALID", "handoff_id");
  for (const k of ["handoff_mandate_id", "preparer_id", "preparation_mandate_id", "request_id", "review_recipient_id"]) {
    if (!isNonEmptyStr(payload[k])) fail("ATTESTATION_PAYLOAD_INVALID", k);
  }
  if (!isSafeInt(payload.issued_at)) fail("ATTESTATION_PAYLOAD_INVALID", "issued_at");
  if (!isSafeInt(payload.revision) || payload.revision < 0) fail("ATTESTATION_PAYLOAD_INVALID", "revision");
}

function validateAttestations(doc, receiver, receiverPin) {
  assertNoExpectedKeys(doc, "attestations");
  if (!isObj(doc) || doc.schema !== ATTESTATION_SCHEMA) fail("ATTESTATIONS_SCHEMA_INVALID", "schema");
  if (doc.receiver_fixture_sha256 !== receiverPin) fail("ATTESTATIONS_RECEIVER_BINDING_MISMATCH");
  for (const k of Object.keys(doc)) {
    if (!["schema", "receiver_fixture_sha256", "attestations", "note"].includes(k)) fail("ATTESTATIONS_SCHEMA_INVALID", `unknown key ${k}`);
  }
  if (doc.note !== undefined && typeof doc.note !== "string") fail("ATTESTATIONS_SCHEMA_INVALID", "note");
  if (!Array.isArray(doc.attestations)) fail("ATTESTATIONS_SCHEMA_INVALID", "attestations");
  const expectedIds = new Set(EVIDENCE_CASE_IDS.filter((id) => id !== "A13"));
  const trusted = Array.isArray(receiver.trustedIssuers) ? receiver.trustedIssuers : [];
  const out = new Map();
  for (const row of doc.attestations) {
    if (!isObj(row)) fail("ATTESTATION_SCHEMA_INVALID", "entry");
    const rowKeys = Object.keys(row).sort();
    if (JSON.stringify(rowKeys) !== JSON.stringify(["alg", "case_id", "issuer_id", "kid", "payload", "signature"])) {
      fail("ATTESTATION_SCHEMA_INVALID", "attestation field set");
    }
    if (!isNonEmptyStr(row.case_id)) fail("ATTESTATION_SCHEMA_INVALID", "case_id");
    if (row.case_id === "A13") fail("ATTESTATION_UNEXPECTED_CASE", "A13 is built without issuer_attestation by design");
    if (!EVIDENCE_CASE_IDS.includes(row.case_id)) fail("ATTESTATION_UNMAPPED_CASE", row.case_id);
    if (out.has(row.case_id)) fail("ATTESTATION_DUPLICATE_CASE", row.case_id);
    validateAttestationPayload(row.payload);
    if (row.alg !== "Ed25519") fail("ATTESTATION_ALG_UNSUPPORTED", row.case_id);
    if (!isNonEmptyStr(row.issuer_id) || !isNonEmptyStr(row.kid)) fail("ATTESTATION_SCHEMA_INVALID", row.case_id);
    const issuer = trusted.find((i) => isObj(i) && i.issuer_id === row.issuer_id && i.kid === row.kid && i.alg === "Ed25519");
    if (!issuer || issuer.status !== "ACTIVE") fail("ATTESTATION_ISSUER_UNTRUSTED", row.case_id);
    const pubRaw = decodeStrictBase64(issuer.public_key_raw_base64, 32, B64_32_RE);
    if (!pubRaw || SMALL_ORDER_ED25519_PUBKEYS.has(pubRaw.toString("hex"))) fail("ATTESTATION_KEY_INVALID", row.case_id);
    const sigBytes = decodeStrictBase64(row.signature, 64, B64_64_RE);
    if (!sigBytes) fail("ATTESTATION_SIGNATURE_INVALID", row.case_id);
    const key = publicKeyFromRaw(pubRaw);
    const message = Buffer.from(canonicalJson(row.payload), "utf8");
    if (!verifyEd25519(sigBytes, message, key)) fail("ATTESTATION_SIGNATURE_INVALID", row.case_id);
    out.set(row.case_id, {
      case_id: row.case_id,
      issuer_id: row.issuer_id,
      kid: row.kid,
      alg: "Ed25519",
      payload: row.payload,
      signature: row.signature,
      payload_digest: digestObject(row.payload),
      key,
      message,
    });
  }
  for (const id of expectedIds) {
    if (!out.has(id)) fail("ATTESTATION_CASE_MISSING", id);
  }
  return out;
}

function differentInt(value, min = 0) {
  if (value === MAX_SAFE_INT) return value - 1 >= min ? value - 1 : value;
  return value + 1;
}
function differentString(value, suffix = "-other") {
  const next = value + suffix;
  return next === value ? value + "-other2" : next;
}
function untrustedIssuer(receiver) {
  const trusted = new Set((receiver.trustedIssuers || []).map((i) => `${i.issuer_id}\u0000${i.kid}`));
  let n = 0;
  while (true) {
    const id = n === 0 ? "issuer-untrusted" : `issuer-untrusted-${n}`;
    const kid = n === 0 ? "kid-untrusted" : `kid-untrusted-${n}`;
    if (!trusted.has(`${id}\u0000${kid}`)) return { issuer_id: id, kid };
    n++;
  }
}
function tamperedSignature(signature, key, message) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let pos = 0; pos < 86; pos++) {
    for (const ch of alphabet) {
      if (ch === signature[pos]) continue;
      const candidate = signature.slice(0, pos) + ch + signature.slice(pos + 1);
      const bytes = decodeStrictBase64(candidate, 64, B64_64_RE);
      if (bytes && !verifyEd25519(bytes, message, key)) return candidate;
    }
  }
  fail("INTERNAL_ERROR", "could not tamper signature");
}

function caseEvidenceFactory({ receiver, a07Handoff, a07bHandoff }) {
  const exp = receiver.expected;
  const T = receiver.receiverClock.evaluationTime;
  const maxAge = receiver.receiverClock.maxEvidenceAgeSeconds;
  const validFrom = T - 60;
  const validUntil = T + 60;
  const baseIssuedAt = T - 1;
  const observedAt = T - 1;
  const baseArtifact = {
    request_id: exp.request_id,
    revision: exp.revision,
    amount_minor: exp.amount_minor,
    currency_code: exp.currency_code,
    currency_exponent: exp.currency_exponent,
    beneficiary_id: exp.beneficiary_id,
  };
  if (digestObject(baseArtifact) !== exp.artifact_digest) fail("RECEIVER_ARTIFACT_DIGEST_MISMATCH");
  const unknownSource = ["unknown:source", "unknown:source:other"].find((s) => s !== receiver.acceptedAuthoritySources.preparation && s !== receiver.acceptedAuthoritySources.handoff);
  if (!unknownSource) fail("RECEIVER_INVALID", "cannot build unknown authority source");
  const badPrepScope = receiver.expectedAuthorities.preparation.scope === "PAYMENT_RELEASE" ? "PAYMENT_RELEASE_OTHER" : "PAYMENT_RELEASE";
  const badHandoffScope = receiver.expectedAuthorities.handoff.scope === "PAYMENT_RELEASE" ? "PAYMENT_RELEASE_OTHER" : "PAYMENT_RELEASE";
  const makeBaseEvidence = () => ({
    schema_id: "CG-VF-MA-EVIDENCE",
    schema_version: "0.1",
    request_id: exp.request_id,
    revision: exp.revision,
    amount_minor: exp.amount_minor,
    currency_code: exp.currency_code,
    currency_exponent: exp.currency_exponent,
    beneficiary_id: exp.beneficiary_id,
    artifact: { ...baseArtifact },
    artifact_digest: exp.artifact_digest,
    digest_algorithm: "SHA-256",
    preparer_id: exp.preparer_id,
    preparation_mandate_id: exp.preparation_mandate_id,
    handoff_mandate_id: exp.handoff_mandate_id,
    handoff_id: "",
    review_recipient_id: exp.review_recipient_id,
    preparation_authority: {
      mandate_id: receiver.expectedAuthorities.preparation.mandate_id,
      preparer_id: receiver.expectedAuthorities.preparation.preparer_id,
      status: "ACTIVE",
      scope: receiver.expectedAuthorities.preparation.scope,
      source: receiver.acceptedAuthoritySources.preparation,
      provenance: "vaultfire:receiver-fixture:preparation",
      status_sequence: receiver.expectedAuthorities.preparation.status_sequence,
      not_before: validFrom,
      expires_at: validUntil,
      observed_at: observedAt,
    },
    handoff_authority: {
      mandate_id: receiver.expectedAuthorities.handoff.mandate_id,
      status: "ACTIVE",
      scope: receiver.expectedAuthorities.handoff.scope,
      source: receiver.acceptedAuthoritySources.handoff,
      provenance: "vaultfire:receiver-fixture:handoff",
      status_sequence: receiver.expectedAuthorities.handoff.status_sequence,
      not_before: validFrom,
      expires_at: validUntil,
      observed_at: observedAt,
    },
    issued_at: baseIssuedAt,
    not_before: validFrom,
    expires_at: validUntil,
    issuer_attestation: null,
  });
  const makeReceipt = (decision, action, caseId, extra = {}) => {
    const body = { decision, action, case_id: caseId, request_id: exp.request_id, ...extra };
    return { ...body, digest: digestObject(body) };
  };
  const evFor = (id) => {
    const e = makeBaseEvidence();
    e.handoff_id = `vf-handoff-${exp.request_id}-${id}`;
    switch (id) {
      case "A02": e.amount_minor = differentInt(exp.amount_minor); break;
      case "A03a": e.beneficiary_id = differentString(exp.beneficiary_id); break;
      case "A03b": e.review_recipient_id = differentString(exp.review_recipient_id); break;
      case "A04": e.revision = exp.revision > 0 ? exp.revision - 1 : exp.revision + 1; break;
      case "A05": e.artifact_digest = exp.artifact_digest === "sha256:" + "0".repeat(64) ? "sha256:" + "1".repeat(64) : "sha256:" + "0".repeat(64); break;
      case "A05b": {
        e.artifact.amount_minor = differentInt(exp.amount_minor);
        e.artifact_digest = digestObject(e.artifact);
        break;
      }
      case "A06a": e.preparation_authority = null; break;
      case "A06b": e.preparation_authority.expires_at = T - 1; break;
      case "A06c": e.preparation_authority.status = "REVOKED"; break;
      case "A06d": e.preparation_authority.scope = badPrepScope; break;
      case "A06e": e.handoff_authority = null; break;
      case "A06f": e.handoff_authority.expires_at = T - 1; break;
      case "A06g": e.handoff_authority.status = "REVOKED"; break;
      case "A06h": e.handoff_authority.scope = badHandoffScope; break;
      case "A06i": e.preparation_authority.source = receiver.acceptedAuthoritySources.handoff; break;
      case "A06j": e.preparation_authority.status_sequence = receiver.expectedAuthorities.preparation.status_sequence > 0 ? receiver.expectedAuthorities.preparation.status_sequence - 1 : receiver.expectedAuthorities.preparation.status_sequence + 1; break;
      case "A06k": e.handoff_authority.status_sequence = differentInt(receiver.expectedAuthorities.handoff.status_sequence); break;
      case "A07": e.handoff_id = a07Handoff; break;
      case "A07b": e.handoff_id = a07bHandoff; break;
      case "A08": e.preparation_authority.source = unknownSource; break;
      case "A08b": e.preparation_authority.observed_at = T - maxAge - 1; break;
      case "A09": e.claimed_financial_authority = "PAYMENT_OR_ESCROW_RELEASE"; break;
      case "A09b": e.receipt = makeReceipt("PAYMENT_AUTHORIZED", "PAYMENT", "A09b"); break;
      case "A09c": e.receipt = makeReceipt("REVIEW_ONLY", "PRESENT_FOR_REVIEW", "A09c", { surprise_field: "x" }); break;
      case "A10": e.handoff_id = ""; break;
      case "A11": e.preparer_id = differentString(exp.preparer_id); break;
      case "A11b": e.preparation_authority.preparer_id = differentString(receiver.expectedAuthorities.preparation.preparer_id); break;
      case "A12": e.issued_at = T - maxAge - 1; break;
      case "A14": {
        e.currency_exponent = differentInt(exp.currency_exponent);
        e.artifact.currency_exponent = e.currency_exponent;
        e.artifact_digest = digestObject(e.artifact);
        break;
      }
      default: break;
    }
    return e;
  };
  return { evFor };
}

function buildCasePlan({ receiver, a07Handoff }) {
  const exp = receiver.expected;
  const replayDigest = (handoffId) => digestObject({
    review_recipient_id: exp.review_recipient_id,
    request_id: exp.request_id,
    revision: exp.revision,
    handoff_id: handoffId,
  });
  const consumed = new Set(Array.isArray(receiver.consumed_replay_digests) ? receiver.consumed_replay_digests : []);
  const a07bHandoff = `${exp.review_recipient_id}|${exp.request_id}|${exp.revision}|${a07Handoff}`;
  const { evFor } = caseEvidenceFactory({ receiver, a07Handoff, a07bHandoff });
  if (!isNonEmptyStr(a07Handoff) || !consumed.has(replayDigest(a07Handoff))) fail("A07_CONSUMED_HANDOFF_INVALID");
  if (consumed.has(replayDigest(a07bHandoff))) fail("A07B_REPLAY_COLLISION");
  return { exp, evFor, replayDigest, consumed, a07Handoff, a07bHandoff };
}

function buildEvidencePackage({ receiver, receiverPin, baselinePin, attestations, mapping }) {
  const exp = receiver.expected;
  if (attestations.size !== EVIDENCE_CASE_IDS.length - 1) fail("ATTESTATION_CASE_COUNT_INVALID", String(attestations.size));
  const { evFor, replayDigest, consumed } = buildCasePlan({ receiver, a07Handoff: attestations.get("A07").payload.handoff_id });
  const untrusted = untrustedIssuer(receiver);
  const cases = [];
  for (const m of mapping.cases) {
    const id = m.evidence_case_id;
    const evidence = evFor(id);
    if (id !== "A07" && evidence.handoff_id !== "" && consumed.has(replayDigest(evidence.handoff_id))) fail("CASE_HANDOFF_ALREADY_CONSUMED", id);
    const required = issuerPayload(evidence);
    const att = attestations.get(id);
    if (id !== "A13") {
      if (!att) fail("ATTESTATION_CASE_MISSING", id);
      if (canonicalJson(required) !== canonicalJson(att.payload)) fail("ATTESTATION_PAYLOAD_MISMATCH", id);
      const valid = { issuer_id: att.issuer_id, kid: att.kid, alg: att.alg, payload_digest: att.payload_digest, signature: att.signature };
      if (id === "A13b") evidence.issuer_attestation = { ...valid, issuer_id: untrusted.issuer_id, kid: untrusted.kid };
      else if (id === "A13c") evidence.issuer_attestation = { ...valid, signature: tamperedSignature(att.signature, att.key, att.message) };
      else if (id === "A13d") {
        const otherPayload = { ...required, handoff_id: required.handoff_id + "-different" };
        const otherDigest = digestObject(otherPayload);
        if (otherDigest === att.payload_digest) fail("INTERNAL_ERROR", "A13d digest did not differ");
        evidence.issuer_attestation = { ...valid, payload_digest: otherDigest };
      } else evidence.issuer_attestation = valid;
    }
    cases.push({
      case_id: id,
      evidence,
      case_binding: {
        receiver_fixture_sha256: receiverPin,
        request_id: exp.request_id,
        revision: exp.revision,
        artifact_digest: exp.artifact_digest,
      },
    });
  }
  const pkg = {
    schema: EVIDENCE_SCHEMA,
    baseline_manifest_pin: baselinePin,
    receiver_fixture_sha256: receiverPin,
    note: EVIDENCE_NOTE,
    cases,
  };
  assertNoExpectedKeys(pkg, "evidence-package");
  checkSchema(EXTERNAL_SCHEMA.artifacts.evidence_package.json_schema, pkg, "EVIDENCE_SCHEMA_INVALID");
  if (pkg.cases.length !== 34 || pkg.cases.some((c) => c.case_binding.receiver_fixture_sha256 !== receiverPin)) fail("EVIDENCE_BINDING_MISMATCH");
  return pkg;
}

function r2ReplayDigest(receiver, handoffId) {
  const exp = receiver.expected;
  return digestObject({
    review_recipient_id: exp.review_recipient_id,
    request_id: exp.request_id,
    revision: exp.revision,
    handoff_id: handoffId,
  });
}

/** Pure R2 contract validation over already-loaded bytes/documents. */
function validateR2Contract({ manifestBytes, manifestPin, receiver, receiverPin, supplementBytes, supplementPin, originalReceiverBytes, originalReceiverPin, mapping, mappingPin, revActual, baselinePin, a07HandoffArg }) {
  const actualManifestPin = sha256Hex(manifestBytes);
  if (actualManifestPin !== manifestPin) fail("R2_MANIFEST_PIN_MISMATCH");
  const actualSupplementPin = sha256Hex(supplementBytes);
  if (actualSupplementPin !== supplementPin) fail("A07_SUPPLEMENT_PIN_MISMATCH");
  const actualOriginalPin = sha256Hex(originalReceiverBytes);
  if (actualOriginalPin !== originalReceiverPin) fail("ORIGINAL_RECEIVER_PIN_MISMATCH");

  const manifest = parseStrict(manifestBytes, "R2_MANIFEST_INVALID");
  checkSchema(R2_SCHEMAS.r2_run_manifest, manifest, "R2_MANIFEST_SCHEMA_INVALID");
  const supplement = parseStrict(supplementBytes, "A07_SUPPLEMENT_INVALID");
  checkSchema(R2_SCHEMAS.a07_supplement, supplement, "A07_SUPPLEMENT_SCHEMA_INVALID");
  const original = parseStrict(originalReceiverBytes, "ORIGINAL_RECEIVER_INVALID");
  checkSchema(EXTERNAL_SCHEMA.artifacts.receiver_expectations.json_schema, original, "ORIGINAL_RECEIVER_SCHEMA_INVALID");

  if (manifest.experiment !== R2_EXPERIMENT) fail("R2_MANIFEST_INVALID", "experiment");
  if (manifest.original_evaluation_status !== "NOT_EVALUATED") fail("R2_ORIGINAL_STATUS_INVALID");
  if (!isNonEmptyStr(manifest.r2_fixture_identity) || manifest.r2_fixture_identity === manifest.lineage.original_fixture_identity) fail("R2_FIXTURE_IDENTITY_NOT_DISTINCT");
  if (manifest.lineage.original_receiver_sha256 !== actualOriginalPin) fail("R2_LINEAGE_PIN_MISMATCH");
  if (manifest.r2_receiver_sha256 !== receiverPin) fail("R2_RECEIVER_PIN_BINDING");
  if (manifest.a07_supplement_sha256 !== actualSupplementPin) fail("R2_SUPPLEMENT_PIN_BINDING");
  if (manifest.upstream_revision_manifest_pin !== revActual) fail("R2_UPSTREAM_PIN_MISMATCH");
  if (manifest.baseline_manifest_pin !== baselinePin) fail("R2_BASELINE_PIN_MISMATCH");
  if (manifest.case_mapping_sha256 !== mappingPin) fail("R2_MAPPING_PIN_MISMATCH");
  if (receiver.schema !== "coreguard.vf-model-a.receiver-expectations/4" || manifest.receiver_schema !== receiver.schema) fail("R2_RECEIVER_SCHEMA");
  if (manifest.case_count !== 34) fail("R2_MAPPING_INVALID", "case_count");
  if (receiver.requireIssuerSignature !== true) fail("R2_RECEIVER_SCHEMA", "requireIssuerSignature");
  const currency = receiver.currencyMetadata?.currencies?.[receiver.expected?.currency_code];
  if (!isObj(currency) || currency.exponent !== receiver.expected?.currency_exponent) fail("R2_CURRENCY_INVALID");
  const mappedIds = Array.isArray(mapping?.cases) ? mapping.cases.map((c) => c.evidence_case_id) : [];
  if (mapping?.schema !== "coreguard.vf-model-a.case-mapping/1" || mappedIds.length !== 34 || new Set(mappedIds).size !== 34 || EVIDENCE_CASE_IDS.some((id) => !mappedIds.includes(id)) || mappedIds.some((id) => !EVIDENCE_CASE_IDS.includes(id))) fail("R2_MAPPING_INVALID");
  if (receiverPin === actualOriginalPin) fail("R2_RECEIVER_PIN_EQUALS_ORIGINAL");

  // The R2 receiver identity and issuer must be distinct from the original.
  const issuerTags = (r) => new Set((Array.isArray(r.trustedIssuers) ? r.trustedIssuers : []).flatMap((i) => [
    `issuer_id:${i.issuer_id}`, `kid:${i.kid}`, `key:${i.public_key_raw_base64}`,
  ]));
  const originalTags = issuerTags(original);
  for (const tag of issuerTags(receiver)) {
    if (originalTags.has(tag)) fail("R2_ISSUER_NOT_DISTINCT", tag);
  }
  const activeR2 = (Array.isArray(receiver.trustedIssuers) ? receiver.trustedIssuers : []).filter((i) => isObj(i) && i.alg === "Ed25519" && i.status === "ACTIVE");
  if (activeR2.length === 0) fail("R2_NO_ACTIVE_ISSUER");

  // Fresh consumed replay digest: non-empty, unique, disjoint from the original.
  const r2Consumed = Array.isArray(receiver.consumed_replay_digests) ? receiver.consumed_replay_digests : [];
  const origConsumed = new Set(Array.isArray(original.consumed_replay_digests) ? original.consumed_replay_digests : []);
  if (r2Consumed.length === 0 || new Set(r2Consumed).size !== r2Consumed.length || r2Consumed.some((d) => typeof d !== "string" || !PIN_RE.test(d))) fail("R2_REPLAY_NOT_FRESH");
  for (const d of r2Consumed) if (origConsumed.has(d)) fail("R2_REPLAY_NOT_FRESH", "digest overlaps the original receiver");

  // A07 supplement: pinned receiver, exact preimage digest in the consumed entry,
  // and a distinct A07b structured identity.
  if (supplement.receiver_fixture_sha256 !== receiverPin) fail("A07_SUPPLEMENT_RECEIVER_MISMATCH");
  const preimage = supplement.a07_handoff_preimage;
  if (!isNonEmptyStr(preimage)) fail("A07_SUPPLEMENT_INVALID", "a07_handoff_preimage");
  if (a07HandoffArg !== undefined && a07HandoffArg !== preimage) fail("R2_SUPPLEMENT_PREIMAGE_MISMATCH");
  const a07Digest = r2ReplayDigest(receiver, preimage);
  if (supplement.structured_replay_digest !== a07Digest || !r2Consumed.includes(a07Digest)) fail("A07_STRUCTURED_REPLAY_MISMATCH");
  const a07bHandoff = `${receiver.expected.review_recipient_id}|${receiver.expected.request_id}|${receiver.expected.revision}|${preimage}`;
  if (supplement.a07b_handoff_id !== a07bHandoff) fail("A07B_PREIMAGE_MISMATCH");
  const a07bDigest = r2ReplayDigest(receiver, a07bHandoff);
  if (supplement.a07b_structured_replay_digest !== a07bDigest || supplement.a07b_distinct !== true || a07bDigest === a07Digest || r2Consumed.includes(a07bDigest)) fail("A07B_REPLAY_COLLISION");

  return {
    experiment: manifest.experiment,
    manifest,
    manifestBytes,
    manifestPin: actualManifestPin,
    supplement,
    supplementBytes,
    supplementPin: actualSupplementPin,
    originalReceiverBytes,
    originalReceiverPin: actualOriginalPin,
    receiverPin,
    caseMappingSha256: mappingPin,
    baselineManifestPin: baselinePin,
    upstreamRevisionManifestPin: revActual,
    a07HandoffPreimage: preimage,
    a07bHandoffId: a07bHandoff,
    structuredReplayDigest: a07Digest,
    a07bStructuredReplayDigest: a07bDigest,
  };
}

/** Load the R2 sidecar inputs named on the CLI (or return null when none are given). */
function loadR2Contract({ args, receiver, receiverPin, mapping, mappingPin, rev, baselinePin }) {
  const provided = R2_FLAGS.filter((f) => args[f] !== undefined);
  if (provided.length === 0) return null;
  for (const f of R2_FLAGS) requireArg(args, f);
  const manifestPin = requirePin(args["r2-manifest-sha256"], "R2_MANIFEST_PIN_REQUIRED");
  const supplementPin = requirePin(args["a07-supplement-sha256"], "A07_SUPPLEMENT_PIN_REQUIRED");
  const originalReceiverPin = requirePin(args["original-receiver-sha256"], "ORIGINAL_RECEIVER_PIN_REQUIRED");
  const manifestPath = path.resolve(requireArg(args, "r2-manifest"));
  const supplementPath = path.resolve(requireArg(args, "a07-supplement"));
  const originalPath = path.resolve(requireArg(args, "original-receiver"));
  let manifestBytes, supplementBytes, originalReceiverBytes;
  try { manifestBytes = fs.readFileSync(manifestPath); } catch { fail("R2_MANIFEST_UNREADABLE", manifestPath); }
  try { supplementBytes = fs.readFileSync(supplementPath); } catch { fail("A07_SUPPLEMENT_UNREADABLE", supplementPath); }
  try { originalReceiverBytes = fs.readFileSync(originalPath); } catch { fail("ORIGINAL_RECEIVER_UNREADABLE", originalPath); }
  return validateR2Contract({
    manifestBytes, manifestPin, receiver, receiverPin,
    supplementBytes, supplementPin, originalReceiverBytes, originalReceiverPin,
    mapping, mappingPin, revActual: rev.actual, baselinePin,
    a07HandoffArg: args["a07-handoff-id"],
  });
}

function r2WorksheetBlock(r2) {
  return {
    experiment: r2.experiment,
    r2_fixture_identity: r2.manifest.r2_fixture_identity,
    r2_run_manifest_sha256: r2.manifestPin,
    a07_supplement_sha256: r2.supplementPin,
    receiver_sha256: r2.receiverPin,
    original_receiver_sha256: r2.originalReceiverPin,
    a07_handoff_preimage: r2.a07HandoffPreimage,
    a07b_handoff_id: r2.a07bHandoffId,
    structured_replay_digest: r2.structuredReplayDigest,
    a07b_structured_replay_digest: r2.a07bStructuredReplayDigest,
  };
}

function modeEvidence(args) {
  rejectUnknown(args, ["receiver", "receiver-sha256", "receiver-encoding", "attestations", "attestations-sha256", "attestations-encoding", "case-mapping", "case-mapping-sha256", "expected-baseline-manifest-sha256", "expected-revision-manifest-sha256", "revision-manifest", "out-dir", ...R2_FLAGS]);
  const receiverPathArg = requireArg(args, "receiver");
  const receiverPin = requirePin(requireArg(args, "receiver-sha256"), "RECEIVER_PIN_REQUIRED");
  const attestationsPathArg = requireArg(args, "attestations");
  const attestationsPin = requirePin(requireArg(args, "attestations-sha256"), "ATTESTATIONS_PIN_REQUIRED");
  const revisionPin = requirePin(requireArg(args, "expected-revision-manifest-sha256"), "REVISION_MANIFEST_PIN_REQUIRED");
  const baselinePin = requirePin(args["expected-baseline-manifest-sha256"] || FROZEN_BASELINE_PIN, "BASELINE_PIN_REQUIRED");
  const outDir = path.resolve(requireArg(args, "out-dir"));
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length > 0) fail("OUT_DIR_NOT_EMPTY", outDir);
  const revisionManifestPath = path.resolve(args["revision-manifest"] || path.join(HERE, "manifest.json"));
  const rev = loadRevisionManifest(revisionPin, revisionManifestPath);
  const receiverBytes = decodeTransport(receiverPathArg, args["receiver-encoding"] || "raw");
  if (sha256Hex(receiverBytes) !== receiverPin) fail("RECEIVER_PIN_MISMATCH");
  const attestationBytes = decodeTransport(attestationsPathArg, args["attestations-encoding"] || "raw");
  if (sha256Hex(attestationBytes) !== attestationsPin) fail("ATTESTATIONS_PIN_MISMATCH");
  const mappingPath = path.resolve(args["case-mapping"] || path.join(HERE, "case-mapping-v1.json"));
  let mappingBytes;
  try { mappingBytes = fs.readFileSync(mappingPath); } catch { fail("MAPPING_UNREADABLE"); }
  const mappingPin = requirePin(args["case-mapping-sha256"] || (rev.manifest.files && rev.manifest.files["case-mapping-v1.json"]), "MAPPING_PIN_REQUIRED");
  if (sha256Hex(mappingBytes) !== mappingPin) fail("MAPPING_PIN_MISMATCH");
  const receiver = parseStrict(receiverBytes, "RECEIVER_INVALID");
  checkSchema(EXTERNAL_SCHEMA.artifacts.receiver_expectations.json_schema, receiver, "RECEIVER_SCHEMA_INVALID");
  if (receiver.requireIssuerSignature !== true) fail("RECEIVER_SIGNATURE_NOT_REQUIRED");
  const attestationsDoc = parseStrict(attestationBytes, "ATTESTATIONS_INVALID");
  const attestations = validateAttestations(attestationsDoc, receiver, receiverPin);
  const mapping = parseStrict(mappingBytes, "MAPPING_INVALID");
  checkSchema(EXTERNAL_SCHEMA.artifacts.case_mapping.json_schema, mapping, "MAPPING_SCHEMA_INVALID");
  const mappedIds = mapping.cases.map((c) => c.evidence_case_id);
  if (new Set(mappedIds).size !== 34 || mappedIds.length !== 34 || mappedIds.some((id) => !EVIDENCE_CASE_IDS.includes(id)) || EVIDENCE_CASE_IDS.some((id) => !mappedIds.includes(id))) {
    fail("MAPPING_INVALID", "case mapping must cover the 34 evidence case ids exactly once");
  }
  const r2 = loadR2Contract({ args, receiver, receiverPin, mapping, mappingPin, rev, baselinePin });
  if (r2 && attestations.get("A07").payload.handoff_id !== r2.a07HandoffPreimage) fail("R2_A07_PREIMAGE_MISMATCH");
  const pkg = buildEvidencePackage({ receiver, receiverPin, baselinePin, attestations, mapping });
  const bytes = Buffer.from(JSON.stringify(pkg, null, 2) + "\n", "utf8");
  const pin = sha256Hex(bytes);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "evidence-package.json"), bytes);
  fs.writeFileSync(path.join(outDir, "evidence-package.sha256"), `${pin}  evidence-package.json\n`);
  console.log(`EVIDENCE PACKAGE: OK (34 cases; receiver_sha256=${receiverPin}; attestations_sha256=${attestationsPin})`);
  console.log(`EVIDENCE: ${pin}`);
}

function modeWorksheet(args) {
  rejectUnknown(args, ["receiver", "receiver-sha256", "receiver-encoding", "case-mapping", "case-mapping-sha256", "expected-baseline-manifest-sha256", "expected-revision-manifest-sha256", "revision-manifest", "a07-handoff-id", "out", ...R2_FLAGS]);
  const receiverPathArg = requireArg(args, "receiver");
  const receiverPin = requirePin(requireArg(args, "receiver-sha256"), "RECEIVER_PIN_REQUIRED");
  const revisionPin = requirePin(requireArg(args, "expected-revision-manifest-sha256"), "REVISION_MANIFEST_PIN_REQUIRED");
  const baselinePin = requirePin(args["expected-baseline-manifest-sha256"] || FROZEN_BASELINE_PIN, "BASELINE_PIN_REQUIRED");
  const outPath = path.resolve(requireArg(args, "out"));
  const revisionManifestPath = path.resolve(args["revision-manifest"] || path.join(HERE, "manifest.json"));
  const rev = loadRevisionManifest(revisionPin, revisionManifestPath);
  const receiverBytes = decodeTransport(receiverPathArg, args["receiver-encoding"] || "raw");
  if (sha256Hex(receiverBytes) !== receiverPin) fail("RECEIVER_PIN_MISMATCH");
  const mappingPath = path.resolve(args["case-mapping"] || path.join(HERE, "case-mapping-v1.json"));
  let mappingBytes;
  try { mappingBytes = fs.readFileSync(mappingPath); } catch { fail("MAPPING_UNREADABLE"); }
  const mappingPin = requirePin(args["case-mapping-sha256"] || (rev.manifest.files && rev.manifest.files["case-mapping-v1.json"]), "MAPPING_PIN_REQUIRED");
  if (sha256Hex(mappingBytes) !== mappingPin) fail("MAPPING_PIN_MISMATCH");
  const receiver = parseStrict(receiverBytes, "RECEIVER_INVALID");
  checkSchema(EXTERNAL_SCHEMA.artifacts.receiver_expectations.json_schema, receiver, "RECEIVER_SCHEMA_INVALID");
  if (receiver.requireIssuerSignature !== true) fail("RECEIVER_SIGNATURE_NOT_REQUIRED");
  const mapping = parseStrict(mappingBytes, "MAPPING_INVALID");
  checkSchema(EXTERNAL_SCHEMA.artifacts.case_mapping.json_schema, mapping, "MAPPING_SCHEMA_INVALID");
  const mappedIds = mapping.cases.map((c) => c.evidence_case_id);
  if (new Set(mappedIds).size !== 34 || mappedIds.length !== 34 || mappedIds.some((id) => !EVIDENCE_CASE_IDS.includes(id)) || EVIDENCE_CASE_IDS.some((id) => !mappedIds.includes(id))) {
    fail("MAPPING_INVALID", "case mapping must cover the 34 evidence case ids exactly once");
  }
  const r2 = loadR2Contract({ args, receiver, receiverPin, mapping, mappingPin, rev, baselinePin });
  const trusted = (Array.isArray(receiver.trustedIssuers) ? receiver.trustedIssuers : [])
    .filter((i) => isObj(i) && i.alg === "Ed25519" && i.status === "ACTIVE")
    .map((i) => ({ issuer_id: i.issuer_id, kid: i.kid, alg: i.alg }));
  if (trusted.length === 0) fail("WORKSHEET_NO_ACTIVE_ISSUER");
  let a07Arg = args["a07-handoff-id"];
  if (a07Arg !== undefined && !isNonEmptyStr(a07Arg)) fail("A07_HANDOFF_ID_INVALID", "a07 handoff id must be a non-empty string");
  if (r2) {
    if (a07Arg !== undefined && a07Arg !== r2.a07HandoffPreimage) fail("R2_SUPPLEMENT_PREIMAGE_MISMATCH");
    a07Arg = r2.a07HandoffPreimage;
  }
  const hasA07 = isNonEmptyStr(a07Arg);
  let evFor;
  if (hasA07) {
    evFor = buildCasePlan({ receiver, a07Handoff: a07Arg }).evFor;
  } else {
    const { evFor: factory } = caseEvidenceFactory({ receiver, a07Handoff: "", a07bHandoff: "" });
    evFor = factory;
  }
  const consumedDigests = Array.isArray(receiver.consumed_replay_digests) ? receiver.consumed_replay_digests : [];
  const pending = [];
  const entries = [];
  for (const m of mapping.cases) {
    const id = m.evidence_case_id;
    if (id === "A13") continue;
    if (!hasA07 && (id === "A07" || id === "A07b")) {
      pending.push(id);
      entries.push({
        case_id: id,
        status: "NEEDS_A07_HANDOFF_ID",
        payload: null,
        handoff_id_requirement: id === "A07"
          ? "Non-empty string whose structured replay digest equals one of a07_consumed_replay_digests"
          : "review_recipient_id + '|' + request_id + '|' + revision + '|' + <A07 handoff_id>",
      });
      continue;
    }
    const payload = issuerPayload(evFor(id));
    validateAttestationPayload(payload);
    entries.push({ case_id: id, status: "READY", payload });
  }
  if (entries.length !== 33) fail("INTERNAL_ERROR", `worksheet entry count ${entries.length}`);
  const worksheet = {
    schema: WORKSHEET_SCHEMA,
    evaluation_revision: EVAL_REVISION,
    ...(r2 ? { r2: r2WorksheetBlock(r2) } : {}),
    complete: hasA07,
    receiver_fixture_sha256: receiverPin,
    case_mapping_sha256: mappingPin,
    revision_manifest_pin: rev.actual,
    signed_attestations_schema: ATTESTATION_SCHEMA,
    signing_instructions: {
      alg: "Ed25519",
      signed_bytes: "RFC 8785 (JCS) canonical JSON UTF-8 of the nine-field payload object",
      signature_encoding: "strict standard base64 of 64 raw Ed25519 signature bytes (^[A-Za-z0-9+/]{86}==$)",
      entry_keys: ["alg", "case_id", "issuer_id", "kid", "payload", "signature"],
      trusted_issuers: trusted,
      a07_consumed_replay_digests: consumedDigests,
      note: "Sign each READY payload exactly as given without editing any field. Do not include expected decisions. A13 has no attestation entry.",
    },
    pending_case_ids: pending,
    entries,
    boundary: BOUNDARY,
  };
  assertNoExpectedKeys(worksheet, "worksheet");
  const bytes = Buffer.from(JSON.stringify(worksheet, null, 2) + "\n", "utf8");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  try {
    fs.writeFileSync(outPath, bytes, { flag: "wx" });
  } catch (e) {
    if (e && e.code === "EEXIST") fail("OUT_FILE_EXISTS", outPath);
    fail("OUT_FILE_UNWRITABLE", outPath);
  }
  const pin = sha256Hex(bytes);
  console.log(`PAYLOAD WORKSHEET: OK (${entries.length - pending.length} READY, ${pending.length} NEEDS_A07_HANDOFF_ID; receiver_sha256=${receiverPin})`);
  console.log(`WORKSHEET: ${pin}`);
}

const mode = process.argv[2];
try {
  const args = parseArgs(process.argv.slice(3));
  if (mode === "intake") modeIntake(args);
  else if (mode === "worksheet") modeWorksheet(args);
  else if (mode === "evidence") modeEvidence(args);
  else if (mode === "evaluate") modeEvaluate(args);
  else if (mode === "verify") modeVerify(args);
  else fail("USAGE_INVALID", "usage: pipeline.mjs <intake|worksheet|evidence|evaluate|verify> ...");
} catch (e) {
  if (e instanceof PipelineError) {
    console.error(`PIPELINE: FAIL (${e.code})${e.detail ? ` — ${e.detail}` : ""}`);
    process.exitCode = 2;
  } else {
    console.error(`PIPELINE: FAIL (INTERNAL_ERROR) — ${e && e.message ? e.message : e}`);
    process.exitCode = 2;
  }
}
