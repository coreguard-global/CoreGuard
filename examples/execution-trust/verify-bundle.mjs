#!/usr/bin/env node
/**
 * Standalone independent verifier for CG-ET/1 evidence bundles.
 *
 * Deliberately imports nothing from packages/ or CoreGuard services. Only
 * Node built-ins (node:crypto, node:fs) are used, so an external auditor can
 * copy this single file and verify a bundle offline.
 */

import { createHash, createPublicKey, verify as cryptoVerify } from "node:crypto";
import { readFileSync } from "node:fs";

const BUNDLE_PROTOCOL = "CG-ET/1:BUNDLE";
const LOG_PROTOCOL = "CG-ET/1:EVIDENCE-LOG";
const KEY_REGISTRY_PROTOCOL = "CG-ET/1:KEY-REGISTRY";
const CHECKPOINT_SCHEMA = "coreguard.execution-trust.checkpoint/1";
const RECORD_SCHEMA = "coreguard.execution-trust.record/1";
const KEY_STATUSES = ["ACTIVE", "RETIRED", "REVOKED"];
const OUTCOMES = ["SUCCESS", "FAILURE", "UNKNOWN", "CONTRADICTED"];
const RESOLUTIONS = ["STILL_UNKNOWN", "CONFIRMED_SUCCESS", "CONFIRMED_FAILURE", "CONTRADICTED"];

function canonicalJson(value) {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    .join(",")}}`;
}

function sha256Hex(input) {
  return createHash("sha256").update(Buffer.from(String(input), "utf8")).digest("hex");
}

function digestObject(value) {
  return `sha256:${sha256Hex(canonicalJson(value))}`;
}

const GENESIS_HASH = digestObject({ protocol: LOG_PROTOCOL, genesis: true });

function payloadDigest(record) {
  const { signature: _ignored, ...payload } = record;
  return digestObject(payload);
}

function entryHash(seq, previousHash, record) {
  return digestObject({ seq, previousHash, record });
}

function verifySignature(record, keys) {
  const { signature, ...payload } = record;
  if (!signature || signature.alg !== "Ed25519") return { ok: false, code: "SIGNATURE_ALG_UNSUPPORTED" };
  if (typeof signature.keyId !== "string" || typeof signature.value !== "string") return { ok: false, code: "SIGNATURE_MALFORMED" };
  const entry = keys.get(signature.keyId);
  if (!entry) return { ok: false, code: "KEY_UNKNOWN" };
  if (!KEY_STATUSES.includes(entry.status ?? "ACTIVE")) return { ok: false, code: "KEY_STATUS_INVALID" };
  if (entry.status === "REVOKED") return { ok: false, code: "KEY_REVOKED" };
  if (!Number.isInteger(record.issuedAt) || record.issuedAt < 0) return { ok: false, code: "INVALID_ISSUED_AT" };
  if (entry.notBefore !== null && entry.notBefore !== undefined && record.issuedAt < entry.notBefore) return { ok: false, code: "KEY_NOT_YET_VALID" };
  if (entry.notAfter !== null && entry.notAfter !== undefined && record.issuedAt > entry.notAfter) return { ok: false, code: "KEY_EXPIRED" };
  if (entry.status === "RETIRED" && entry.retiredAt !== null && entry.retiredAt !== undefined && record.issuedAt > entry.retiredAt) return { ok: false, code: "KEY_RETIRED" };
  try {
    const key = createPublicKey(entry.publicKey);
    if (key.asymmetricKeyType !== "ed25519") return { ok: false, code: "KEY_TYPE_UNSUPPORTED" };
    const valid = cryptoVerify(null, Buffer.from(canonicalJson(payload), "utf8"), key, Buffer.from(signature.value, "base64url"));
    return valid ? { ok: true } : { ok: false, code: "SIGNATURE_INVALID" };
  } catch {
    return { ok: false, code: "SIGNATURE_ERROR" };
  }
}

function nonEmpty(value) {
  return typeof value === "string" && value.length > 0;
}

function verifyBundleStandalone(bundle) {
  const errors = [];
  const checks = { bundleShape: false, chain: false, signatures: false, continuity: false, proofCarrying: false, replayResistance: false, unknownSemantics: false };
  const fail = () => ({ ok: false, verdict: "INVALID", errors, checks, recordCount: Array.isArray(bundle?.records) ? bundle.records.length : 0, head: GENESIS_HASH });
  if (!bundle || typeof bundle !== "object") {
    errors.push({ code: "BUNDLE_REQUIRED" });
    return fail();
  }
  checks.bundleShape = bundle.protocol === BUNDLE_PROTOCOL && bundle.version === 1 && Array.isArray(bundle.records);
  if (!checks.bundleShape) {
    errors.push({ code: "BUNDLE_PROTOCOL" });
    return fail();
  }
  if (bundle.records.length === 0) errors.push({ code: "EMPTY_BUNDLE" });
  const registry = bundle.keyRegistry;
  if (!registry || registry.protocol !== KEY_REGISTRY_PROTOCOL || !Array.isArray(registry.keys)) {
    errors.push({ code: "KEY_REGISTRY_INVALID" });
    return fail();
  }
  const keys = new Map();
  for (const entry of registry.keys) {
    if (!entry || !nonEmpty(entry.keyId) || !nonEmpty(entry.publicKey)) {
      errors.push({ code: "KEY_ENTRY_INVALID" });
      continue;
    }
    if (!KEY_STATUSES.includes(entry.status ?? "ACTIVE")) {
      errors.push({ code: "KEY_STATUS_INVALID" });
    }
    if (keys.has(entry.keyId)) errors.push({ code: "DUPLICATE_KEY_ID" });
    keys.set(entry.keyId, entry);
  }

  const seenKeys = new Set();
  const seen = new Map();
  const push = (entry) => {
    errors.push(entry);
    if (["UNKNOWN_MUST_STAY_UNKNOWN", "RESOLUTION_STATE_INVALID", "RESOLUTION_NOT_UNKNOWN", "QUORUM_NOT_MET", "QUORUM_INVALID", "EVIDENCE_COUNT_INVALID"].includes(entry.code)) checks.unknownSemantics = false;
    if (["REPLAY_DUPLICATE", "IDEMPOTENCY_KEY_MISSING"].includes(entry.code)) checks.replayResistance = false;
  };

  let previousHash = GENESIS_HASH;
  let chainOk = true;
  let signaturesOk = true;
  for (let i = 0; i < bundle.records.length; i++) {
    const entry = bundle.records[i];
    const record = entry?.record;
    if (!record || typeof record !== "object") {
      push({ code: "ENTRY_INVALID", index: i });
      chainOk = false;
      continue;
    }
    if (record.schema !== RECORD_SCHEMA) push({ code: "RECORD_SCHEMA_INVALID", index: i });
    if (entry.seq !== i) { push({ code: "SEQUENCE_GAP", index: i }); chainOk = false; }
    if (entry.previousHash !== previousHash) { push({ code: "PREVIOUS_HASH_MISMATCH", index: i }); chainOk = false; }
    if (entry.entryHash !== entryHash(i, previousHash, record)) { push({ code: "ENTRY_HASH_MISMATCH", index: i }); chainOk = false; }
    const sig = verifySignature(record, keys);
    if (!sig.ok) { push({ code: sig.code, index: i }); signaturesOk = false; }
    if (!nonEmpty(record.idempotencyKey)) {
      push({ code: "IDEMPOTENCY_KEY_MISSING", index: i });
    } else if (seenKeys.has(record.idempotencyKey)) {
      push({ code: "REPLAY_DUPLICATE", index: i });
    } else {
      seenKeys.add(record.idempotencyKey);
    }
    if (!nonEmpty(record.intentId) || !Number.isInteger(record.issuedAt) || record.issuedAt < 0) {
      push({ code: "FIELD_INVALID", index: i });
    }
    const digest = payloadDigest(record);
    if (record.kind === "AUTHORIZATION") {
      if (!nonEmpty(record.authorizationId) || !nonEmpty(record.asset) || !nonEmpty(record.payee) || !nonEmpty(record.nonce) || !nonEmpty(record.policyVersion)) push({ code: "FIELD_REQUIRED", index: i });
      if (!Number.isInteger(record.amount) || record.amount < 1) push({ code: "AMOUNT_INVALID", index: i });
      if (!Number.isInteger(record.expiresAt) || record.expiresAt < record.issuedAt) push({ code: "INVALID_WINDOW", index: i });
    } else if (record.kind === "EXECUTION_REQUEST") {
      const auth = seen.get(record.authorizationDigest);
      if (!auth || auth.record.kind !== "AUTHORIZATION") push({ code: "MISSING_REFERENCE", index: i });
      else {
        for (const field of ["intentId", "amount", "asset", "payee"]) {
          if (record[field] !== auth.record[field]) push({ code: "REQUEST_BINDING_MISMATCH", index: i });
        }
        if (record.issuedAt > auth.record.expiresAt) push({ code: "AUTHORIZATION_EXPIRED", index: i });
        if (record.issuedAt < auth.record.issuedAt) push({ code: "REQUEST_PRECEDES_AUTHORIZATION", index: i });
      }
      if (!nonEmpty(record.requestId) || !nonEmpty(record.target) || !nonEmpty(record.calldataHash)) push({ code: "FIELD_REQUIRED", index: i });
    } else if (record.kind === "EXECUTION_OBSERVATION" || record.kind === "UNKNOWN_STATE") {
      const request = seen.get(record.requestDigest);
      if (!request || request.record.kind !== "EXECUTION_REQUEST") push({ code: "MISSING_REFERENCE", index: i });
      else {
        if (record.intentId !== request.record.intentId) push({ code: "OBSERVATION_INTENT_MISMATCH", index: i });
        if (record.requestId !== request.record.requestId) push({ code: "OBSERVATION_REQUEST_MISMATCH", index: i });
        if (record.issuedAt < request.record.issuedAt) push({ code: "OBSERVATION_PRECEDES_REQUEST", index: i });
        if (record.authorizationId !== request.record.authorizationId) push({ code: "OBSERVATION_AUTHORIZATION_MISMATCH", index: i });
      }
      if (record.kind === "UNKNOWN_STATE") {
        if (!nonEmpty(record.unknownId) || !nonEmpty(record.requestId) || !nonEmpty(record.authorizationId) || !nonEmpty(record.source)) push({ code: "FIELD_REQUIRED", index: i });
        if (record.outcome !== "UNKNOWN") push({ code: "UNKNOWN_MUST_STAY_UNKNOWN", index: i });
      }
      if (record.kind === "EXECUTION_OBSERVATION") {
        if (!nonEmpty(record.observationId) || !nonEmpty(record.authorizationId)) push({ code: "FIELD_REQUIRED", index: i });
        if (!OUTCOMES.includes(record.outcome)) push({ code: "INVALID_OUTCOME", index: i });
        if ((record.outcome === "SUCCESS" || record.outcome === "FAILURE") && !nonEmpty(record.receiptId)) push({ code: "EVIDENCE_REQUIRED", index: i });
        if (!nonEmpty(record.source)) push({ code: "FIELD_REQUIRED", index: i });
      }
    } else if (record.kind === "RESOLUTION") {
      if (!nonEmpty(record.resolutionId) || !nonEmpty(record.requestId) || !nonEmpty(record.reason)) push({ code: "FIELD_REQUIRED", index: i });
      const unknown = seen.get(record.unknownDigest);
      if (!unknown) push({ code: "MISSING_REFERENCE", index: i });
      else if (!(unknown.record.kind === "UNKNOWN_STATE" || (unknown.record.kind === "EXECUTION_OBSERVATION" && unknown.record.outcome === "UNKNOWN"))) push({ code: "RESOLUTION_NOT_UNKNOWN", index: i });
      else {
        if (record.intentId !== unknown.record.intentId) push({ code: "RESOLUTION_INTENT_MISMATCH", index: i });
        if (record.requestId !== unknown.record.requestId) push({ code: "RESOLUTION_REQUEST_MISMATCH", index: i });
      }
      if (!RESOLUTIONS.includes(record.state) || record.state === "STILL_UNKNOWN") push({ code: "RESOLUTION_STATE_INVALID", index: i });
      if (!Number.isInteger(record.quorum) || record.quorum < 1) push({ code: "QUORUM_INVALID", index: i });
      if (!Number.isInteger(record.evidenceCount) || !Number.isInteger(record.distinctSources) || record.distinctSources > record.evidenceCount) push({ code: "EVIDENCE_COUNT_INVALID", index: i });
      if ((record.state === "CONFIRMED_SUCCESS" || record.state === "CONFIRMED_FAILURE") && record.distinctSources < record.quorum) push({ code: "QUORUM_NOT_MET", index: i });
    } else {
      push({ code: "RECORD_KIND_UNKNOWN", index: i });
    }
    seen.set(digest, { record, index: i });
    previousHash = typeof entry.entryHash === "string" ? entry.entryHash : previousHash;
  }
  checks.chain = chainOk;
  checks.signatures = signaturesOk;
  checks.proofCarrying = !errors.some((e) => ["RECORD_SCHEMA_INVALID", "AUTHORIZATION_DIGEST_MISMATCH", "REQUEST_DIGEST_MISMATCH", "REQUEST_BINDING_MISMATCH", "OBSERVATION_INTENT_MISMATCH", "OBSERVATION_REQUEST_MISMATCH", "OBSERVATION_AUTHORIZATION_MISMATCH", "AUTHORIZATION_EXPIRED", "REQUEST_PRECEDES_AUTHORIZATION", "OBSERVATION_PRECEDES_REQUEST", "FIELD_REQUIRED", "FIELD_INVALID", "AMOUNT_INVALID", "INVALID_WINDOW", "EVIDENCE_REQUIRED", "MISSING_REFERENCE", "REFERENCE_WRONG_KIND"].includes(e.code));
  checks.replayResistance = !errors.some((e) => ["REPLAY_DUPLICATE", "IDEMPOTENCY_KEY_MISSING"].includes(e.code));
  checks.unknownSemantics = !errors.some((e) => ["UNKNOWN_MUST_STAY_UNKNOWN", "RESOLUTION_STATE_INVALID", "RESOLUTION_NOT_UNKNOWN", "RESOLUTION_INTENT_MISMATCH", "RESOLUTION_REQUEST_MISMATCH", "QUORUM_NOT_MET", "QUORUM_INVALID", "EVIDENCE_COUNT_INVALID"].includes(e.code));

  const checkpoint = bundle.checkpoint ?? null;
  if (!checkpoint) {
    // CS-003: without a signed checkpoint continuity is unchecked, not verified.
    push({ code: "CONTINUITY_CHECKPOINT_REQUIRED" });
    checks.continuity = false;
  } else {
    let cpOk = true;
    if (checkpoint.kind !== "CONTINUITY_CHECKPOINT" || checkpoint.schema !== CHECKPOINT_SCHEMA) {
      push({ code: "CHECKPOINT_INVALID" });
      cpOk = false;
    } else {
      const sig = verifySignature(checkpoint, keys);
      if (!sig.ok) { push({ code: sig.code }); cpOk = false; }
      if (!Number.isInteger(checkpoint.seq) || !Number.isInteger(checkpoint.count) || checkpoint.count !== checkpoint.seq + 1) {
        push({ code: "CHECKPOINT_SHAPE_INVALID" });
        cpOk = false;
      } else if (checkpoint.count > bundle.records.length) {
        push({ code: "ROLLBACK_OR_TRUNCATION" });
        cpOk = false;
      } else if (checkpoint.count === 0) {
        if (checkpoint.head !== GENESIS_HASH) { push({ code: "GENESIS_MISMATCH" }); cpOk = false; }
      } else if (bundle.records[checkpoint.count - 1]?.entryHash !== checkpoint.head) {
        push({ code: "FORK_OR_ROLLBACK" });
        cpOk = false;
      }
    }
    checks.continuity = cpOk;
  }

  const ok = errors.length === 0;
  return {
    ok,
    verdict: ok ? "VALID_EVIDENCE_CHAIN" : "INVALID",
    recordCount: bundle.records.length,
    head: previousHash,
    errors,
    checks,
    boundaries: { verifiedNotSafe: true, networkCall: "NOT_PERFORMED" },
  };
}

function main() {
  const args = process.argv.slice(2);
  const idx = args.indexOf("--bundle");
  const bundlePath = idx >= 0 ? args[idx + 1] : null;
  if (!bundlePath) {
    console.error("usage: node examples/execution-trust/verify-bundle.mjs --bundle <bundle.json>");
    process.exitCode = 2;
    return;
  }
  let result;
  try {
    result = verifyBundleStandalone(JSON.parse(readFileSync(bundlePath, "utf8")));
  } catch (error) {
    result = { ok: false, verdict: "INVALID", errors: [{ code: "BUNDLE_UNREADABLE", message: error instanceof Error ? error.message : String(error) }] };
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] && process.argv[1].endsWith("verify-bundle.mjs")) main();

export { verifyBundleStandalone };
