// AER-1 x CoreGuard — local runtime capture path.
//
// Separate from the deterministic synthetic Milestone 3 fixture. This path is
// meant to be driven by a real local runtime request on an operator machine:
//   1. validation of a non-sensitive local request,
//   2. emission at the runtime decision point (decidePayment via
//      captureNativeDecision), serialized once into exact bytes,
//   3. issuer signature over those exact bytes with an operator-supplied key,
//   4. atomic single-use claim before any execution,
//   5. one real local tool call (local_file_sha256) inside a root boundary,
//   6. a signed AER-1 execution receipt carrying the actual tool result.
//
// Boundaries: local operator keys and local filesystem only. No production
// service, no KMS/HSM, no independent identity attestation, no customer data,
// no distributed replay store. Trusted time stays UNVERIFIED without a witness.
import { createPrivateKey, createPublicKey } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  M3_EXPECTATIONS_SCHEMA,
  NativeBridgeError,
  buildNativeChain,
  buildNativePack,
  buildScope,
  captureNativeDecision,
  claimNativeSingleUse,
  inspectNativeBytes,
  signNativeDecisionBytes,
} from "./m3.mjs";
import { anchorBytes as serializeAnchor, signBytes } from "../execution-assurance/assurance.mjs";
import {
  ANCHOR_SCHEMA,
  OUTCOME_UNVERIFIED_TIME,
  canonicalJson,
  digest,
  isUtcTimestamp,
} from "./standalone-verify.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

export const RUNTIME_REQUEST_SCHEMA = "coreguard.aer1-native-runtime.request/1";
export const RUNTIME_TOOL_NAME = "local_file_sha256";
export const RUNTIME_EMISSION_PATH = "examples/aer1-milestone3/runtime-capture.mjs runNativeRuntimeCapture -> packages/agent-commerce/decision.mjs decidePayment";
export const RUNTIME_BOUNDARIES = Object.freeze([
  "Local runtime capture on an operator machine; no customer data and no payment.",
  "Native record bytes are emitted once at the runtime decision point and hashed from those exact bytes; the manifest pins every file.",
  "Issuer and executor keys are operator-generated local Ed25519 keys pinned in an external trust anchor; there is no KMS/HSM, certificate chain or independent identity attestation.",
  "Only an ALLOW decision may execute; HOLD, DECLINE and ALLOW_UNVERIFIED refuse before the single-use claim and before the tool call.",
  "The single-use claim is an atomic local filesystem directory; it is not distributed consensus or a multi-region store.",
  "The executed tool call is local_file_sha256 confined to a root directory; one decision covers one execution.",
  "Signature attribution proves possession of the local pinned keys, not who operated them.",
  "Trusted time is UNVERIFIED without an independent signed witness; plain record timestamps are consistency checks only.",
  "Verification covers these records only; it does not prove or prevent effects in external execution systems.",
]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function keyBytesOk(publicB64u) {
  try {
    return Buffer.from(publicB64u, "base64url").length === 32;
  } catch {
    return false;
  }
}

/** Load an operator-supplied Ed25519 private key (PKCS#8 PEM). No embedded or test-key fallback. */
export function loadEd25519PrivateKeyFromPem(pemPath) {
  if (typeof pemPath !== "string" || pemPath.length === 0) throw new NativeBridgeError("INVALID_KEY_PATH", "a PEM key path is required");
  let keyObj;
  try {
    keyObj = createPrivateKey(readFileSync(pemPath, "utf8"));
  } catch (error) {
    throw new NativeBridgeError("INVALID_KEY", `cannot load Ed25519 private key from ${pemPath}: ${error?.message ?? String(error)}`);
  }
  if (keyObj.asymmetricKeyType !== "ed25519") throw new NativeBridgeError("INVALID_KEY", `key at ${pemPath} is not an Ed25519 private key`);
  const spki = createPublicKey(keyObj).export({ format: "der", type: "spki" });
  const raw = spki.subarray(spki.length - 32);
  return { privateKey: keyObj, publicKeyB64u: raw.toString("base64url") };
}

/** Build the external trust anchor for local runtime keys. It is never placed inside the pack. */
export function buildLocalAnchor({
  issuerKeyId,
  issuerPublicKey,
  executorKeyId,
  executorPublicKey,
  notBefore,
  notAfter,
  issuedAt = notBefore,
  anchorId = "cg-local-runtime-anchor-1",
} = {}) {
  for (const [label, value] of [["issuerKeyId", issuerKeyId], ["executorKeyId", executorKeyId]]) {
    if (typeof value !== "string" || value.length === 0) throw new NativeBridgeError("INVALID_ANCHOR", `${label} must be a non-empty string`);
  }
  if (issuerKeyId === executorKeyId) throw new NativeBridgeError("INVALID_ANCHOR", "issuer and executor key ids must differ");
  for (const [label, value] of [["issuerPublicKey", issuerPublicKey], ["executorPublicKey", executorPublicKey]]) {
    if (typeof value !== "string" || !keyBytesOk(value)) throw new NativeBridgeError("INVALID_ANCHOR", `${label} must be a base64url Ed25519 public key`);
  }
  for (const [label, value] of [["notBefore", notBefore], ["notAfter", notAfter], ["issuedAt", issuedAt]]) {
    if (!isUtcTimestamp(value)) throw new NativeBridgeError("INVALID_TIMESTAMP", `${label} must be an RFC 3339 UTC timestamp (Z)`);
  }
  if (notAfter <= notBefore) throw new NativeBridgeError("INVALID_WINDOW", "notAfter must be after notBefore");
  return {
    schema: ANCHOR_SCHEMA,
    anchor_id: anchorId,
    statement: "Local runtime capture trust anchor. Pins operator-generated local public keys. Not a production trust root; no KMS/HSM or external identity attestation.",
    issued_at: issuedAt,
    keys: [
      { key_id: issuerKeyId, role: "issuer", algorithm: "Ed25519", public_key: issuerPublicKey, status: "active", not_before: notBefore, not_after: notAfter },
      { key_id: executorKeyId, role: "executor", algorithm: "Ed25519", public_key: executorPublicKey, status: "active", not_before: notBefore, not_after: notAfter },
    ],
    revoked_key_ids: [],
  };
}

function validateRequest(request) {
  if (!isPlainObject(request)) throw new NativeBridgeError("INVALID_REQUEST", "runtime request must be an object");
  if (request.schema !== undefined && request.schema !== RUNTIME_REQUEST_SCHEMA) {
    throw new NativeBridgeError("INVALID_REQUEST", `runtime request schema must be ${RUNTIME_REQUEST_SCHEMA}`);
  }
  for (const field of ["id", "nonce", "createdAt", "expiresAt", "outcome", "policy"]) {
    if (typeof request[field] !== "string" || request[field].length === 0) throw new NativeBridgeError("INVALID_REQUEST", `${field} must be a non-empty string`);
  }
  if (!isUtcTimestamp(request.createdAt)) throw new NativeBridgeError("INVALID_TIMESTAMP", "createdAt must be an RFC 3339 UTC timestamp (Z)");
  if (!isUtcTimestamp(request.expiresAt)) throw new NativeBridgeError("INVALID_TIMESTAMP", "expiresAt must be an RFC 3339 UTC timestamp (Z)");
  if (request.expiresAt <= request.createdAt) throw new NativeBridgeError("INVALID_WINDOW", "expiresAt must be after createdAt");
  if (!isPlainObject(request.toolCall)) throw new NativeBridgeError("INVALID_TOOL_CALL", "toolCall must be an object");
  if (request.toolCall.name !== RUNTIME_TOOL_NAME) {
    throw new NativeBridgeError("UNSUPPORTED_TOOL", `this local runtime path supports only ${RUNTIME_TOOL_NAME}, got ${JSON.stringify(request.toolCall.name)}`);
  }
  if (!isPlainObject(request.toolCall.arguments)) throw new NativeBridgeError("INVALID_TOOL_CALL", "toolCall.arguments must be an object");
  const argKeys = Object.keys(request.toolCall.arguments);
  if (argKeys.length !== 1 || argKeys[0] !== "path") {
    throw new NativeBridgeError("INVALID_TOOL_CALL", "local_file_sha256 takes exactly one argument: path");
  }
  const target = request.toolCall.arguments.path;
  if (typeof target !== "string" || target.length === 0 || isAbsolute(target) || target.split(/[\\/]+/).includes("..")) {
    throw new NativeBridgeError("TOOL_PATH_OUTSIDE_ROOT", "tool path must be a non-empty relative path inside the root boundary");
  }
  if (request.jobId !== undefined && (typeof request.jobId !== "string" || request.jobId.length === 0)) {
    throw new NativeBridgeError("INVALID_REQUEST", "jobId must be a non-empty string when supplied");
  }
  if (request.to !== undefined && (typeof request.to !== "string" || request.to.length === 0)) {
    throw new NativeBridgeError("INVALID_REQUEST", "to must be a non-empty string when supplied");
  }
  if (request.recordIdBase !== undefined && !Number.isInteger(request.recordIdBase)) {
    throw new NativeBridgeError("INVALID_REQUEST", "recordIdBase must be an integer when supplied");
  }
}

function insideRoot(rootReal, targetPath) {
  const rel = relative(rootReal, targetPath);
  return rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel) && !rel.startsWith(sep + "..");
}

/** Real local tool call: SHA-256 of one file confined to the supplied root directory. */
export function localFileSha256Tool({ rootDir, args } = {}) {
  if (typeof rootDir !== "string" || rootDir.length === 0) throw new NativeBridgeError("INVALID_TOOL_ROOT", "tool root directory is required");
  if (!isPlainObject(args) || typeof args.path !== "string" || args.path.length === 0) throw new NativeBridgeError("INVALID_TOOL_CALL", "local_file_sha256 needs a path string");
  if (isAbsolute(args.path)) throw new NativeBridgeError("TOOL_PATH_OUTSIDE_ROOT", "tool path must be relative to the root boundary");
  let rootReal;
  let targetReal;
  try {
    rootReal = realpathSync(rootDir);
    const candidate = resolve(rootReal, args.path);
    if (!insideRoot(rootReal, candidate)) throw new NativeBridgeError("TOOL_PATH_OUTSIDE_ROOT", `path ${JSON.stringify(args.path)} leaves the tool root boundary`);
    targetReal = realpathSync(candidate);
    if (!insideRoot(rootReal, targetReal)) throw new NativeBridgeError("TOOL_PATH_OUTSIDE_ROOT", `path ${JSON.stringify(args.path)} resolves outside the tool root boundary`);
  } catch (error) {
    if (error instanceof NativeBridgeError) throw error;
    throw new NativeBridgeError("TOOL_FAILED", `cannot resolve tool path: ${error?.message ?? String(error)}`);
  }
  let stat;
  try {
    stat = statSync(targetReal);
  } catch (error) {
    throw new NativeBridgeError("TOOL_FAILED", `cannot stat tool path: ${error?.message ?? String(error)}`);
  }
  if (!stat.isFile()) throw new NativeBridgeError("TOOL_FAILED", "tool path is not a regular file");
  let bytes;
  try {
    bytes = readFileSync(targetReal);
  } catch (error) {
    throw new NativeBridgeError("TOOL_FAILED", `cannot read tool path: ${error?.message ?? String(error)}`);
  }
  const rel = relative(rootReal, targetReal).split(sep).join("/");
  return {
    tool: RUNTIME_TOOL_NAME,
    path: rel,
    bytes: bytes.length,
    sha256: digest(bytes),
    root_boundary: "confined",
  };
}

/**
 * Run one native authorization-to-execution capture at the local runtime point.
 * Emission uses decidePayment via captureNativeDecision and keeps the exact bytes.
 * Only ALLOW executes; the single-use claim is taken before the tool call.
 */
export function runNativeRuntimeCapture({
  request,
  issuerKey,
  executorKey,
  issuerKeyId,
  executorKeyId,
  ledgerDir,
  toolRoot = null,
  now,
  anchorId = "cg-local-runtime-anchor-1",
  anchorValidity = null,
  toolExecutor = null,
  recordIdBase = 42000000,
} = {}) {
  validateRequest(request);
  if (!issuerKey?.privateKey || !keyBytesOk(issuerKey.publicKeyB64u)) throw new NativeBridgeError("INVALID_KEY", "issuerKey must be a loaded Ed25519 keypair");
  if (!executorKey?.privateKey || !keyBytesOk(executorKey.publicKeyB64u)) throw new NativeBridgeError("INVALID_KEY", "executorKey must be a loaded Ed25519 keypair");
  if (issuerKey.publicKeyB64u === executorKey.publicKeyB64u) throw new NativeBridgeError("INVALID_KEY", "issuer and executor keys must differ");
  if (typeof ledgerDir !== "string" || ledgerDir.length === 0) throw new NativeBridgeError("INVALID_LEDGER", "ledger directory is required");
  if (!toolExecutor && (typeof toolRoot !== "string" || toolRoot.length === 0)) throw new NativeBridgeError("INVALID_TOOL_ROOT", "tool root directory is required");
  if (!isUtcTimestamp(now)) throw new NativeBridgeError("INVALID_TIMESTAMP", "now must be an RFC 3339 UTC timestamp (Z)");
  if (now < request.createdAt) throw new NativeBridgeError("EVALUATION_BEFORE_ISSUE", "capture time precedes the request createdAt");
  if (now > request.expiresAt) throw new NativeBridgeError("DECISION_EXPIRED", "capture time is after the request expiresAt");

  // 1. Runtime emission point: decidePayment() runs here, and the record bytes
  // are serialized once. Nothing below re-serializes native.record.
  const native = captureNativeDecision({
    id: request.id,
    issuer: request.issuer ?? "CoreGuard Local Runtime",
    subject: request.subject ?? "agent:local-runtime-capture",
    nonce: request.nonce,
    createdAt: request.createdAt,
    expiresAt: request.expiresAt,
    toolCall: request.toolCall,
    outcome: request.outcome,
    policy: request.policy,
  });
  const decision = native.record.decision.decision;
  if (decision !== "ALLOW") {
    throw new NativeBridgeError(
      "DECISION_NOT_EXECUTABLE",
      `native decision ${JSON.stringify(decision)} refuses execution; only ALLOW may execute (no claim, no tool call)`
    );
  }

  // 2. Atomic single-use claim before any execution.
  const claim = claimNativeSingleUse(ledgerDir, {
    decisionId: native.record.id,
    nonce: native.record.nonce,
    recordHash: native.outputHash,
  });
  if (!claim.claimed) {
    throw new NativeBridgeError("ALREADY_CONSUMED", `decision ${native.record.id} was already consumed; one decision covers one execution`);
  }

  // 3. One real tool call covered by the decision.
  let result;
  try {
    result = toolExecutor
      ? toolExecutor(request.toolCall.arguments)
      : localFileSha256Tool({ rootDir: toolRoot, args: request.toolCall.arguments });
  } catch (error) {
    if (error instanceof NativeBridgeError) throw error;
    throw new NativeBridgeError("TOOL_FAILED", error?.message ?? String(error));
  }

  // 4. Issuer signature over the exact decision bytes.
  const signature = signNativeDecisionBytes({ bytes: native.bytes, privateKey: issuerKey.privateKey, keyId: issuerKeyId });

  // 5. External trust anchor for the local keys, and the signed AER-1 chain
  // built from the actual tool result.
  const anchor = buildLocalAnchor({
    issuerKeyId,
    issuerPublicKey: issuerKey.publicKeyB64u,
    executorKeyId,
    executorPublicKey: executorKey.publicKeyB64u,
    notBefore: anchorValidity?.notBefore ?? request.createdAt,
    notAfter: anchorValidity?.notAfter ?? request.expiresAt,
    issuedAt: anchorValidity?.issuedAt ?? request.createdAt,
    anchorId,
  });
  const anchorBytes = serializeAnchor(anchor);
  const times = {
    issuedAt: request.createdAt,
    expiresAt: request.expiresAt,
    offerAt: now,
    acceptAt: now,
    execAt: now,
    handoverAt: now,
    evaluationTime: now,
  };
  const chain = buildNativeChain({
    native,
    issuer: issuerKey,
    executor: executorKey,
    times,
    jobId: request.jobId ?? "job-aer1-runtime-local-1",
    result,
    to: request.to ?? "agent:local-executor",
    recordIdBase: request.recordIdBase ?? recordIdBase,
    issuerKeyId,
    executorKeyId,
    provenanceClasses: {
      offer: "CORE-GUARD LOCAL RUNTIME DECISION OFFER",
      executor: "EXECUTED BY LOCAL AER-1 EXECUTOR (LOCAL RUNTIME CAPTURE)",
    },
    toolVersion: "local-runtime-1",
  });
  const scope = buildScope({
    native,
    evaluationTime: now,
    fixture: "LOCAL RUNTIME CAPTURE — decision emitted at the local CoreGuard runtime path; operator-generated local keys; not production, not KMS/HSM",
    boundaries: [...RUNTIME_BOUNDARIES],
  });
  const pack = buildNativePack({ native, signature, chain, scope });
  const expectations = {
    schema: M3_EXPECTATIONS_SCHEMA,
    statement: "Runtime capture reviewer sheet: pins come from this local run; the trust anchor lives outside the pack; evaluation time is explicit. Local keys and local tool execution only, not production.",
    evaluation_time: now,
    trust_anchor_file: "anchor/trust-anchor.json",
    pack_dir: "pack",
    trust_anchor_pin: digest(anchorBytes),
    manifest_pin: pack.manifestPin,
    expected_outcome: OUTCOME_UNVERIFIED_TIME,
    expected_exit_code: 0,
    decision_id: native.record.id,
    decision_hash: native.outputHash,
    nonce: native.record.nonce,
    synthetic: false,
    provenance_kind: "local_runtime_capture",
  };
  return {
    request,
    issuerKeyId,
    executorKeyId,
    native,
    decision,
    signature,
    anchor,
    anchorBytes,
    times,
    chain,
    scope,
    result,
    claim,
    packFiles: pack.files,
    manifestBytes: pack.manifestBytes,
    pins: { anchorPin: digest(anchorBytes), manifestPin: pack.manifestPin },
    expectations,
    inspected: inspectNativeBytes(native.bytes),
  };
}

/** Write the runtime capture bundle. The anchor stays outside pack/; verify.mjs is self-contained. */
export function writeRuntimeBundle(outDir, capture, requestBytes = null) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, "pack"), { recursive: true });
  mkdirSync(join(outDir, "anchor"), { recursive: true });
  for (const [name, bytes] of Object.entries(capture.packFiles)) {
    writeFileSync(join(outDir, "pack", name), Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes));
  }
  writeFileSync(join(outDir, "anchor", "trust-anchor.json"), capture.anchorBytes);
  writeFileSync(join(outDir, "expectations.json"), Buffer.from(JSON.stringify(capture.expectations, null, 2) + "\n", "utf8"));
  const reqBytes = requestBytes ?? Buffer.from(JSON.stringify(capture.request, null, 2) + "\n", "utf8");
  writeFileSync(join(outDir, "runtime-request.json"), reqBytes);
  cpSync(join(HERE, "standalone-verify.mjs"), join(outDir, "verify.mjs"));
  return { dir: outDir, files: Object.keys(capture.packFiles).length + 4 };
}

export function runtimeRequestCanonicalBytes(request) {
  return Buffer.from(JSON.stringify(request, null, 2) + "\n", "utf8");
}

export { canonicalJson, signBytes };
