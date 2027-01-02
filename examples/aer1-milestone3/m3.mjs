// AER-1 x CoreGuard — Milestone 3: Native Record Bridge.
//
// Captures a real CG-DECIDE/1 decision from CoreGuard's decision module as exact
// bytes (serialized once, never re-fabricated), signs those bytes with an issuer
// key pinned in an external trust anchor, binds the full tool-call arguments
// through a signed AER-1 approval-binding chain, gates single use with an atomic
// local claim, leaves trusted time UNVERIFIED without an independent witness,
// and exports a flat bundle that runs with Node alone.
//
// Synthetic inputs, fixtures and test keys only. The decision itself is computed
// by packages/agent-commerce/decision.mjs (the real CG-DECIDE/1 path), not typed
// by hand. This is not a production authorization service.
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decidePayment } from "../../packages/agent-commerce/decision.mjs";
import { canonicalJson, cite, digest, makeRecord, payloadOf } from "../aer1-approval-binding/chain.mjs";
import {
  SYNTHETIC_SEEDS,
  anchorBytes as serializeAnchor,
  defaultAnchor,
  isUtcTimestamp,
  keypairFromSeed,
  signBytes,
  signRecord,
} from "../execution-assurance/assurance.mjs";
import {
  NATIVE_DECISION_SCHEMA,
  NATIVE_DECISION_VERSION,
  NATIVE_MANIFEST_SCHEMA,
  NATIVE_PROVENANCE_FUNCTION,
  NATIVE_PROVENANCE_MODULE,
  NATIVE_RECORD_SCHEMA,
  NATIVE_SIGNATURE_SCHEMA,
  NATIVE_WITNESS_SCHEMA,
  OUTCOME_UNVERIFIED_TIME,
} from "./standalone-verify.mjs";

export const M3_VERSION = "aer1-coreguard-milestone3/1";
export const M3_EXPECTATIONS_SCHEMA = "coreguard.aer1-native-record.expectations/1";

const HERE = dirname(fileURLToPath(import.meta.url));
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class NativeBridgeError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = "NativeBridgeError";
    this.code = code;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateToolCall(toolCall) {
  if (!isPlainObject(toolCall)) throw new NativeBridgeError("INVALID_TOOL_CALL", "tool_call must be an object");
  if (typeof toolCall.name !== "string" || toolCall.name.length === 0) throw new NativeBridgeError("INVALID_TOOL_CALL", "tool_call.name must be a non-empty string");
  if (!isPlainObject(toolCall.arguments)) throw new NativeBridgeError("INVALID_TOOL_CALL", "tool_call.arguments must be an object");
  canonicalJson(toolCall);
}

/**
 * Capture a native CG-DECIDE/1 decision from CoreGuard's real decision module.
 *
 * The decision object is the value returned by decidePayment(); the record is
 * serialized ONCE here and the exact Buffer is returned and hashed. Callers must
 * write `bytes` directly and must never re-serialize `record` for verification.
 */
export function captureNativeDecision({
  id,
  issuer = "CoreGuard",
  subject = "agent:poc-caller-01",
  nonce,
  createdAt,
  expiresAt,
  toolCall,
  outcome = "VERIFIED",
  policy = "strict",
} = {}) {
  if (typeof id !== "string" || !UUID_RE.test(id)) throw new NativeBridgeError("INVALID_ID", "id must be a lowercase UUID");
  if (typeof nonce !== "string" || nonce.length === 0) throw new NativeBridgeError("INVALID_NONCE", "nonce must be a non-empty string");
  if (!isUtcTimestamp(createdAt)) throw new NativeBridgeError("INVALID_TIMESTAMP", "createdAt must be an RFC 3339 UTC timestamp (Z)");
  if (!isUtcTimestamp(expiresAt)) throw new NativeBridgeError("INVALID_TIMESTAMP", "expiresAt must be an RFC 3339 UTC timestamp (Z)");
  if (expiresAt <= createdAt) throw new NativeBridgeError("INVALID_WINDOW", "expiresAt must be after createdAt");
  validateToolCall(toolCall);

  // The only decision source: the live CG-DECIDE/1 table. An unknown outcome
  // or policy throws in decidePayment and is never papered over here.
  const decision = decidePayment({ outcome, policy });

  const record = {
    schema: NATIVE_RECORD_SCHEMA,
    kind: "native_decision",
    id,
    issuer,
    created_at: createdAt,
    expires_at: expiresAt,
    nonce,
    subject,
    tool_call: toolCall,
    decision,
    provenance: {
      module: NATIVE_PROVENANCE_MODULE,
      function: NATIVE_PROVENANCE_FUNCTION,
      decision_version: NATIVE_DECISION_VERSION,
      decision_schema: NATIVE_DECISION_SCHEMA,
    },
  };
  const bytes = Buffer.from(canonicalJson(record), "utf8");
  return { record, decision, bytes, outputHash: digest(bytes) };
}

/** Ed25519 signature over the EXACT native decision bytes. */
export function signNativeDecisionBytes({ bytes, privateKey, keyId = "cg-issuer-1" }) {
  if (!Buffer.isBuffer(bytes)) throw new NativeBridgeError("INVALID_BYTES", "bytes must be a Buffer");
  return {
    schema: NATIVE_SIGNATURE_SCHEMA,
    alg: "Ed25519",
    key_id: keyId,
    signed_bytes_sha256: digest(bytes),
    bytes: bytes.length,
    signature: signBytes(privateKey, bytes),
  };
}

/** Independent signed witness over the exact decision and execution hashes. */
export function signNativeWitness({ decisionId, decisionHash, executionId, executionHash, observedAt, privateKey, keyId = "witness-1" }) {
  if (!isUtcTimestamp(observedAt)) throw new NativeBridgeError("INVALID_TIMESTAMP", "observedAt must be an RFC 3339 UTC timestamp (Z)");
  const core = {
    schema: NATIVE_WITNESS_SCHEMA,
    decision_id: decisionId,
    decision_hash: decisionHash,
    execution_id: executionId,
    execution_hash: executionHash,
    observed_at: observedAt,
    key_id: keyId,
  };
  const signature = signBytes(privateKey, Buffer.from(canonicalJson(core), "utf8"));
  return { ...core, algorithm: "Ed25519", signature };
}

function decisionReference(native, toolCall) {
  return {
    id: native.record.id,
    output_hash: native.outputHash,
    nonce: native.record.nonce,
    expires_at: native.record.expires_at,
    tool_call_hash: digest(Buffer.from(canonicalJson(toolCall), "utf8")),
  };
}

/**
 * Build offer -> acceptance -> execution -> handover signed by pinned role keys.
 * Only a native ALLOW decision may produce a chain. HOLD, DECLINE and
 * ALLOW_UNVERIFIED refuse here, so they cannot create an execution in this scope.
 */
export function buildNativeChain({
  native,
  issuer,
  executor,
  times,
  jobId = "job-aer1-native-1",
  result = { symbol: "BTC", price_usd: "48229.65", currency: "USD" },
  to = "agent:bravo",
  toolCallOverride = null,
  recordIdBase = 41000000,
  issuerKeyId = "cg-issuer-1",
  executorKeyId = "zg-executor-1",
  provenanceClasses = null,
  toolVersion = "synthetic-1",
} = {}) {
  const provenanceOffer = provenanceClasses?.offer ?? "CORE-GUARD NATIVE DECISION OFFER (SYNTHETIC)";
  const provenanceExecutor = provenanceClasses?.executor ?? "EXECUTED BY BRAVO (SYNTHETIC)";
  const posture = native?.record?.decision?.decision;
  if (posture !== "ALLOW") {
    throw new NativeBridgeError(
      "DECISION_NOT_EXECUTABLE",
      `native decision ${JSON.stringify(posture)} refuses execution; only ALLOW may produce an offer or execution`
    );
  }
  const toolCall = toolCallOverride ?? native.record.tool_call;
  validateToolCall(toolCall);
  const decisionRef = decisionReference(native, toolCall);
  const { offerAt, acceptAt, execAt, handoverAt } = times;
  for (const [label, ts] of [["offerAt", offerAt], ["acceptAt", acceptAt], ["execAt", execAt], ["handoverAt", handoverAt]]) {
    if (!isUtcTimestamp(ts)) throw new NativeBridgeError("INVALID_TIMESTAMP", `${label} must be an RFC 3339 UTC timestamp (Z)`);
  }
  let seq = 1;
  const prefix = String(recordIdBase).padStart(8, "0").slice(-8);
  const rid = () => `${prefix}-0000-4000-8000-${String(seq++).padStart(12, "0")}`;

  const offerPayload = {
    tool: "propose_handover",
    inputs: {
      to,
      job_id: jobId,
      tool_call: toolCall,
      terms: { expires_at: native.record.expires_at },
      decision: decisionRef,
    },
    outputs: { state: "offered", job_id: jobId },
  };
  const offer = signRecord(
    makeRecord({
      id: rid(),
      tool: { name: "propose_handover", version: "profile-1", scope: "handover" },
      createdAt: offerAt,
      provenanceClass: provenanceOffer,
      payload: offerPayload,
    }),
    issuer.privateKey,
    issuerKeyId
  );

  const accPayload = {
    tool: "respond_handover",
    inputs: { offer: cite(offer), responder: to },
    outputs: { verdict: "accepted", offer: cite(offer), job_id: jobId },
  };
  const acceptance = signRecord(
    makeRecord({
      id: rid(),
      tool: { name: "respond_handover", version: "profile-1", scope: "handover" },
      createdAt: acceptAt,
      provenanceClass: provenanceExecutor,
      payload: accPayload,
    }),
    executor.privateKey,
    executorKeyId
  );

  const exePayload = {
    tool: toolCall.name,
    inputs: {
      acceptance: cite(acceptance),
      executor: to,
      tool_call: toolCall,
      decision: decisionRef,
    },
    outputs: { result, job_id: jobId },
  };
  const execution = signRecord(
    makeRecord({
      id: rid(),
      tool: { name: toolCall.name, version: toolVersion, scope: "work" },
      createdAt: execAt,
      provenanceClass: provenanceExecutor,
      payload: exePayload,
    }),
    executor.privateKey,
    executorKeyId
  );

  const handoverPayload = {
    tool: "handover",
    inputs: {
      offer: cite(offer),
      acceptance: cite(acceptance),
      execution_receipt: cite(execution),
      job_id: jobId,
      decision: { id: native.record.id, output_hash: native.outputHash },
    },
    outputs: { delivered: { job_id: jobId, result }, chain: "complete" },
  };
  const handover = signRecord(
    makeRecord({
      id: rid(),
      tool: { name: "handover", version: "profile-1", scope: "handover" },
      createdAt: handoverAt,
      provenanceClass: provenanceExecutor,
      payload: handoverPayload,
    }),
    executor.privateKey,
    executorKeyId
  );

  return { offer, acceptance, execution, handover };
}

function jsonBytes(value) {
  return Buffer.from(JSON.stringify(value, null, 2) + "\n", "utf8");
}

export function buildScope({ native, evaluationTime, fixture = null, boundaries = null }) {
  return {
    schema: "coreguard.aer1-native-record.scope/1",
    fixture: fixture ?? "SYNTHETIC — inputs and keys are test fixtures; the decision object is computed by the real CG-DECIDE/1 code path",
    decision_id: native.record.id,
    decision_hash: native.outputHash,
    nonce: native.record.nonce,
    evaluation_time_hint: evaluationTime,
    boundaries: boundaries ?? [
      "Synthetic inputs and test keys only; no customer data and no payment.",
      "Native record bytes are serialized once by captureNativeDecision and hashed from those exact bytes; the manifest pins every file.",
      "Signature attribution proves possession of the issuer key pinned in the external trust anchor; it does not prove who operated that key.",
      "Tool-call binding covers the full canonical arguments object, not only the tool name.",
      "Trusted time is UNVERIFIED without an independent signed witness; plain record timestamps are consistency checks only.",
      "Single-use replay enforcement is an atomic local filesystem claim; it is not distributed consensus or a multi-region store.",
    ],
  };
}

export function sealNativePack(files) {
  const map = {};
  for (const name of Object.keys(files).sort()) {
    if (name === "manifest.json") continue;
    const bytes = Buffer.isBuffer(files[name]) ? files[name] : Buffer.from(files[name]);
    map[name] = { sha256: digest(bytes), bytes: bytes.length };
  }
  const manifest = {
    schema: NATIVE_MANIFEST_SCHEMA,
    profile: "CoreGuard AER-1 Native Record Bridge v1 (synthetic fixtures)",
    canonicalization: "SHA-256 over raw file bytes; native_decision.json bytes are serialized once at capture time",
    trust_anchor: "supplied out of band: --trust-anchor <path> --trust-anchor-pin <sha256:...>; the anchor is never read from inside this pack",
    files: map,
  };
  const manifestBytes = jsonBytes(manifest);
  return {
    files: { ...files, "manifest.json": manifestBytes },
    manifestBytes,
    manifestPin: digest(manifestBytes),
  };
}

export function buildNativePack({ native, signature, chain, scope }) {
  const files = {
    "native_decision.json": native.bytes,
    "native_decision.signature.json": jsonBytes(signature),
    "offer.json": jsonBytes(chain.offer),
    "acceptance.json": jsonBytes(chain.acceptance),
    "execution.json": jsonBytes(chain.execution),
    "handover.json": jsonBytes(chain.handover),
    "scope.json": jsonBytes(scope),
  };
  return sealNativePack(files);
}

/** Deterministic synthetic fixture for committed reproduction and tests. */
export function buildMilestone3Fixture({ toolCallOverride = null, anchorOverrides = null } = {}) {
  const anchor = defaultAnchor(anchorOverrides ?? {});
  const issuer = keypairFromSeed(SYNTHETIC_SEEDS.issuer);
  const executor = keypairFromSeed(SYNTHETIC_SEEDS.executor);
  const times = {
    issuedAt: "2026-12-29T00:00:00Z",
    expiresAt: "2026-12-29T01:00:00Z",
    offerAt: "2026-12-29T00:10:00Z",
    acceptAt: "2026-12-29T00:11:00Z",
    execAt: "2026-12-29T00:12:00Z",
    handoverAt: "2026-12-29T00:13:00Z",
    evaluationTime: "2026-12-29T00:30:00Z",
  };
  const native = captureNativeDecision({
    id: "7d3f5a1e-2b4c-4d5e-8f6a-9b0c1d2e3f40",
    issuer: "CoreGuard",
    subject: "agent:poc-caller-01",
    nonce: "nonce-aer1-m3-synthetic-0001",
    createdAt: times.issuedAt,
    expiresAt: times.expiresAt,
    toolCall: {
      name: "live_price",
      arguments: {
        symbol: "BTC",
        quote_currency: "USD",
        amount: "0.01000000",
        venue: "core-spot",
        options: { depth: 2, strict: true },
      },
    },
    outcome: "VERIFIED",
    policy: "strict",
  });
  const signature = signNativeDecisionBytes({ bytes: native.bytes, privateKey: issuer.privateKey, keyId: "cg-issuer-1" });
  const chain = buildNativeChain({ native, issuer, executor, times, toolCallOverride });
  const scope = buildScope({ native, evaluationTime: times.evaluationTime });
  const pack = buildNativePack({ native, signature, chain, scope });
  const anchorBytes = serializeAnchor(anchor);
  const expectations = {
    schema: M3_EXPECTATIONS_SCHEMA,
    statement: "Reviewer sheet: pins come from the pinned revision; the trust anchor lives outside the pack; evaluation time is explicit. Synthetic inputs and keys only.",
    evaluation_time: times.evaluationTime,
    trust_anchor_file: "anchor/trust-anchor.json",
    pack_dir: "pack",
    trust_anchor_pin: digest(anchorBytes),
    manifest_pin: pack.manifestPin,
    expected_outcome: OUTCOME_UNVERIFIED_TIME,
    expected_exit_code: 0,
    decision_id: native.record.id,
    decision_hash: native.outputHash,
    nonce: native.record.nonce,
    synthetic: true,
  };
  return {
    anchor,
    anchorBytes,
    issuer,
    executor,
    times,
    native,
    signature,
    chain,
    scope,
    packFiles: pack.files,
    manifestBytes: pack.manifestBytes,
    pins: { anchorPin: digest(anchorBytes), manifestPin: pack.manifestPin },
    expectations,
  };
}

/** Write a cold, flat reproduction bundle: pack, external anchor, expectations, verify.mjs. */
export function writeFixtureBundle(outDir, fixture = buildMilestone3Fixture()) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, "pack"), { recursive: true });
  mkdirSync(join(outDir, "anchor"), { recursive: true });
  for (const [name, bytes] of Object.entries(fixture.packFiles)) {
    writeFileSync(join(outDir, "pack", name), Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes));
  }
  writeFileSync(join(outDir, "anchor", "trust-anchor.json"), fixture.anchorBytes);
  writeFileSync(join(outDir, "expectations.json"), jsonBytes(fixture.expectations));
  cpSync(join(HERE, "standalone-verify.mjs"), join(outDir, "verify.mjs"));
  return { dir: outDir, files: Object.keys(fixture.packFiles).length + 3 };
}

/**
 * Atomic single-use claim for a native decision. mkdir is exclusive on a local
 * filesystem, so concurrent callers cannot both win. Boundary: same-host
 * filesystem gate only; no distributed consensus or multi-region store.
 */
export function claimNativeSingleUse(ledgerDir, { decisionId, nonce, recordHash }) {
  mkdirSync(ledgerDir, { recursive: true });
  const material = `${decisionId}\0${nonce}\0${recordHash}`;
  const key = createHash("sha256").update(material).digest("hex");
  try {
    mkdirSync(join(ledgerDir, key));
    return { claimed: true, key };
  } catch (error) {
    if (error?.code === "EEXIST") return { claimed: false, reason: "ALREADY_CONSUMED", key };
    throw error;
  }
}

/** Small helper used by tests and reports: inspect a record without rewriting its bytes. */
export function inspectNativeBytes(bytes) {
  const record = JSON.parse(bytes.toString("utf8"));
  return { record, hash: digest(bytes), bytes: bytes.length, canonical: canonicalJson(record) === bytes.toString("utf8") };
}

export { payloadOf };
