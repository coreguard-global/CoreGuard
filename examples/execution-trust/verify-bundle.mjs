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
const TIMESTAMP_PROOF_PROTOCOL = "CG-ET/1:TIMESTAMP-PROOF";
const WITNESS_REGISTRY_PROTOCOL = "CG-ET/1:WITNESS-REGISTRY";
const WITNESS_RECEIPT_SCHEMA = "coreguard.execution-trust.witness-receipt/1";
const TIMESTAMP_PROOF_VERDICT = "VALID_TIMESTAMP_PROOF";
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

function isNonNegativeInteger(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function checkpointBinding(checkpoint) {
  return {
    checkpointId: checkpoint.checkpointId,
    checkpointDigest: payloadDigest(checkpoint),
    head: checkpoint.head,
    seq: checkpoint.seq,
    count: checkpoint.count,
  };
}

function validateCheckpointShape(checkpoint) {
  if (!checkpoint || typeof checkpoint !== "object") return { ok: false, code: "CHECKPOINT_REQUIRED" };
  if (checkpoint.kind !== "CONTINUITY_CHECKPOINT" || checkpoint.schema !== CHECKPOINT_SCHEMA) return { ok: false, code: "CHECKPOINT_INVALID" };
  if (!nonEmpty(checkpoint.checkpointId)) return { ok: false, code: "CHECKPOINT_INVALID" };
  if (!Number.isInteger(checkpoint.seq) || !Number.isInteger(checkpoint.count) || checkpoint.count !== checkpoint.seq + 1) {
    return { ok: false, code: "CHECKPOINT_SHAPE_INVALID" };
  }
  if (checkpoint.count === 0 ? checkpoint.head !== GENESIS_HASH : !nonEmpty(checkpoint.head)) return { ok: false, code: "CHECKPOINT_INVALID" };
  return { ok: true };
}

function parseWitnessRegistryStandalone(input) {
  const errors = [];
  const registry = new Map();
  const keys = new Map();
  const publicKeys = new Set();
  if (!input || typeof input !== "object" || input.protocol !== WITNESS_REGISTRY_PROTOCOL || input.version !== 1 || !Array.isArray(input.witnesses)) {
    errors.push({ code: "WITNESS_REGISTRY_INVALID", message: "witness registry protocol/shape mismatch" });
    return { ok: false, errors, registry, keys };
  }
  for (const entry of input.witnesses) {
    if (!entry || typeof entry !== "object" || !nonEmpty(entry.witnessId) || !nonEmpty(entry.keyId) || !nonEmpty(entry.publicKey)) {
      errors.push({ code: "INVALID_WITNESS_ENTRY" });
      continue;
    }
    const status = entry.status ?? "ACTIVE";
    if (!KEY_STATUSES.includes(status)) {
      errors.push({ code: "KEY_STATUS_INVALID", witnessId: entry.witnessId });
      continue;
    }
    if (registry.has(entry.witnessId)) errors.push({ code: "DUPLICATE_WITNESS_ID", witnessId: entry.witnessId });
    if (keys.has(entry.keyId)) errors.push({ code: "DUPLICATE_KEY_ID", keyId: entry.keyId });
    if (publicKeys.has(entry.publicKey)) errors.push({ code: "DUPLICATE_PUBLIC_KEY", witnessId: entry.witnessId });
    publicKeys.add(entry.publicKey);
    const normalized = {
      witnessId: entry.witnessId,
      keyId: entry.keyId,
      publicKey: entry.publicKey,
      status,
      notBefore: entry.notBefore ?? 0,
      notAfter: entry.notAfter ?? null,
      retiredAt: entry.retiredAt ?? null,
      revokedAt: entry.revokedAt ?? null,
    };
    registry.set(normalized.witnessId, normalized);
    keys.set(normalized.keyId, normalized);
  }
  return { ok: errors.length === 0, errors, registry, keys };
}

function timestampBoundaries() {
  return {
    verifiedNotSafe: true,
    networkCall: "NOT_PERFORMED",
    note: "Witness receipts prove distinct registered keys signed the checkpoint digest at the stated time. Freshness depends on verifier clock and external registry pinning.",
  };
}

function verifyTimestampProofStandalone(proof, options = {}) {
  const errors = [];
  const base = {
    ok: false,
    verdict: "INVALID",
    errors,
    acceptedWitnessIds: [],
    rejectedWitnesses: [],
    required: null,
    threshold: null,
    issuedAt: null,
    expiresAt: null,
    checkpointDigest: null,
    head: null,
    seq: null,
    count: null,
    fresh: false,
    deadlineMet: null,
    boundaries: timestampBoundaries(),
  };
  if (!proof || typeof proof !== "object") {
    errors.push({ code: "TIMESTAMP_PROOF_REQUIRED", message: "timestamp proof object required" });
    return base;
  }
  if (proof.protocol !== TIMESTAMP_PROOF_PROTOCOL || proof.version !== 1 || !Array.isArray(proof.receipts)) {
    errors.push({ code: "TIMESTAMP_PROOF_INVALID", message: `expected ${TIMESTAMP_PROOF_PROTOCOL} version 1 with receipts[]` });
    return base;
  }
  base.required = proof.required ?? null;
  base.threshold = proof.required ?? null;
  base.issuedAt = proof.issuedAt ?? null;
  base.expiresAt = proof.expiresAt ?? null;
  base.checkpointDigest = proof.checkpointDigest ?? null;
  base.head = proof.head ?? null;
  base.seq = proof.seq ?? null;
  base.count = proof.count ?? null;

  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (!isNonNegativeInteger(now)) errors.push({ code: "NOW_INVALID", message: "now must be a non-negative integer" });
  const maxClockSkew = options.maxClockSkew ?? 60;
  if (!isNonNegativeInteger(maxClockSkew)) errors.push({ code: "CLOCK_SKEW_INVALID", message: "maxClockSkew must be a non-negative integer" });

  const parsed = parseWitnessRegistryStandalone(options.witnessRegistry ?? proof.witnessRegistry);
  if (!parsed.ok) errors.push(...parsed.errors);

  const checkpoint = options.checkpoint;
  if (!checkpoint || typeof checkpoint !== "object") {
    errors.push({ code: "CHECKPOINT_REQUIRED", message: "checkpoint required to verify a timestamp proof" });
  } else {
    const shape = validateCheckpointShape(checkpoint);
    if (!shape.ok) {
      errors.push({ code: shape.code, message: "checkpoint shape invalid" });
    } else {
      const expected = checkpointBinding(checkpoint);
      if (proof.checkpointDigest !== expected.checkpointDigest) errors.push({ code: "CHECKPOINT_DIGEST_MISMATCH", message: "timestamp proof checkpoint digest mismatch" });
      if (proof.checkpointId !== expected.checkpointId) errors.push({ code: "CHECKPOINT_ID_MISMATCH", message: "timestamp proof checkpointId mismatch" });
      if (proof.head !== expected.head) errors.push({ code: "CHECKPOINT_HEAD_MISMATCH", message: "timestamp proof head mismatch" });
      if (proof.seq !== expected.seq || proof.count !== expected.count) errors.push({ code: "CHECKPOINT_SHAPE_MISMATCH", message: "timestamp proof seq/count mismatch" });
    }
  }

  if (!Number.isInteger(proof.required) || proof.required < 1) {
    errors.push({ code: "INVALID_THRESHOLD", message: "proof required threshold must be an integer >= 1" });
  }
  let effectiveRequired = Number.isInteger(proof.required) && proof.required >= 1 ? proof.required : null;
  if (options.required !== undefined) {
    if (!Number.isInteger(options.required) || options.required < 1) {
      errors.push({ code: "INVALID_THRESHOLD", message: "required option must be an integer >= 1" });
      effectiveRequired = null;
    } else {
      effectiveRequired = effectiveRequired === null ? options.required : Math.max(effectiveRequired, options.required);
    }
  }
  base.required = effectiveRequired;

  if (!isNonNegativeInteger(proof.issuedAt)) errors.push({ code: "INVALID_ISSUED_AT", message: "proof issuedAt must be a non-negative integer" });
  if (!isNonNegativeInteger(proof.expiresAt) || (isNonNegativeInteger(proof.issuedAt) && proof.expiresAt <= proof.issuedAt)) {
    errors.push({ code: "INVALID_EXPIRY", message: "proof expiresAt must be greater than issuedAt" });
  }
  if (isNonNegativeInteger(proof.issuedAt) && isNonNegativeInteger(now) && proof.issuedAt > now + maxClockSkew) {
    errors.push({ code: "TIMESTAMP_IN_FUTURE", message: "proof issuedAt is ahead of verifier clock" });
  }
  if (isNonNegativeInteger(proof.expiresAt) && isNonNegativeInteger(now) && now > proof.expiresAt) {
    errors.push({ code: "TIMESTAMP_PROOF_EXPIRED", message: "timestamp proof has expired" });
  }
  let deadlineMet = null;
  if (options.deadline !== undefined && options.deadline !== null) {
    if (!isNonNegativeInteger(options.deadline)) {
      errors.push({ code: "DEADLINE_INVALID", message: "deadline must be a non-negative integer" });
    } else {
      deadlineMet = isNonNegativeInteger(proof.issuedAt) ? proof.issuedAt <= options.deadline : false;
      if (!deadlineMet) errors.push({ code: "DEADLINE_NOT_SATISFIED", message: "timestamp proof was issued after the deadline" });
    }
  }
  base.deadlineMet = deadlineMet;

  const accepted = new Set();
  const rejectedWitnesses = [];
  const seenWitnesses = new Set();

  for (let index = 0; index < proof.receipts.length; index++) {
    const receipt = proof.receipts[index];
    const receiptErrors = [];
    const signatureCheck = verifySignature(receipt && typeof receipt === "object" ? receipt : {}, parsed.keys);
    if (!receipt || typeof receipt !== "object") {
        errors.push({ code: "RECEIPT_INVALID", index, message: "receipt must be an object" });
        rejectedWitnesses.push({ index, witnessId: null, errors: [{ code: "RECEIPT_INVALID" }] });
        continue;
      }
      const witnessId = nonEmpty(receipt.witnessId) ? receipt.witnessId : null;
      if (!witnessId) receiptErrors.push({ code: "RECEIPT_INVALID", message: "receipt witnessId required" });
      if (receipt.schema !== WITNESS_RECEIPT_SCHEMA || receipt.kind !== "WITNESS_TIMESTAMP") {
        receiptErrors.push({ code: "RECEIPT_INVALID", message: "receipt schema/kind mismatch" });
      }
      const entry = witnessId ? parsed.registry.get(witnessId) : null;
      if (!witnessId) {
        // recorded above
      } else if (!entry) {
        receiptErrors.push({ code: "WITNESS_UNKNOWN", message: `unknown witness: ${witnessId}` });
      } else {
        if (seenWitnesses.has(witnessId)) {
          receiptErrors.push({ code: "DUPLICATE_WITNESS", message: `duplicate witness receipt: ${witnessId}` });
        } else {
          seenWitnesses.add(witnessId);
        }
        for (const field of ["checkpointId", "checkpointDigest", "head", "seq", "count"]) {
          if (receipt[field] !== proof[field]) {
            receiptErrors.push({
              code:
                field === "head"
                  ? "CHECKPOINT_HEAD_MISMATCH"
                  : field === "checkpointDigest"
                    ? "CHECKPOINT_DIGEST_MISMATCH"
                    : "RECEIPT_FIELD_MISMATCH",
              message: `receipt ${field} does not match proof`,
            });
          }
        }
        if (receipt.required !== proof.required) receiptErrors.push({ code: "RECEIPT_FIELD_MISMATCH", message: "receipt required threshold mismatch" });
        if (receipt.issuedAt !== proof.issuedAt || receipt.expiresAt !== proof.expiresAt) {
          receiptErrors.push({ code: "RECEIPT_FIELD_MISMATCH", message: "receipt issuedAt/expiresAt mismatch" });
        }
        if (!receipt.signature || receipt.signature.keyId !== entry.keyId) {
          receiptErrors.push({ code: "WITNESS_KEY_MISMATCH", message: "receipt keyId does not match witness key" });
        } else if (!signatureCheck.ok) {
          receiptErrors.push({ code: signatureCheck.code, message: "witness receipt signature invalid" });
        }
        if (isNonNegativeInteger(receipt.issuedAt)) {
          if (isNonNegativeInteger(now) && receipt.issuedAt > now + maxClockSkew) {
            receiptErrors.push({ code: "RECEIPT_IN_FUTURE", message: "receipt issuedAt is in the future" });
          }
          if (
            options.deadline !== undefined &&
            options.deadline !== null &&
            isNonNegativeInteger(options.deadline) &&
            receipt.issuedAt > options.deadline
          ) {
            receiptErrors.push({ code: "DEADLINE_NOT_SATISFIED", message: "receipt issuedAt is after the deadline" });
          }
        } else {
          receiptErrors.push({ code: "INVALID_ISSUED_AT", message: "receipt issuedAt invalid" });
        }
      }
      if (receiptErrors.length === 0) {
        accepted.add(witnessId);
      } else {
        rejectedWitnesses.push({ index, witnessId, errors: receiptErrors });
        for (const entryError of receiptErrors) {
          errors.push({ ...entryError, index, witnessId });
        }
      }
  }

  if (effectiveRequired !== null && accepted.size < effectiveRequired) {
    errors.push({
      code: "INSUFFICIENT_QUORUM",
      message: `need ${effectiveRequired} distinct valid witnesses, got ${accepted.size}`,
      accepted: accepted.size,
      required: effectiveRequired,
    });
  }
  const ok = errors.length === 0;
  return {
    ...base,
    ok,
    verdict: ok ? TIMESTAMP_PROOF_VERDICT : "INVALID",
    acceptedWitnessIds: [...accepted].sort(),
    rejectedWitnesses,
    fresh: ok && isNonNegativeInteger(proof.expiresAt) && now <= proof.expiresAt,
    digest: digestObject({ protocol: proof.protocol, checkpointDigest: proof.checkpointDigest, issuedAt: proof.issuedAt, required: proof.required }),
  };
}

function verifyBundleStandalone(bundle, options = {}) {
  const errors = [];
  const checks = { bundleShape: false, chain: false, signatures: false, continuity: false, proofCarrying: false, replayResistance: false, unknownSemantics: false, trustAnchor: false };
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

  // Mirror CS-004 from packages/execution-trust/verifier.mjs: a bundle-supplied
  // key registry is self-asserted; a pinned registry must match by id and key.
  const trustedKeyRegistry = options.trustedKeyRegistry ?? null;
  if (trustedKeyRegistry !== null || options.requireTrustedRegistry) {
    if (trustedKeyRegistry === null) {
      errors.push({ code: "TRUSTED_KEY_REQUIRED" });
    } else {
      const pinned = new Map();
      let pinnedValid = trustedKeyRegistry && trustedKeyRegistry.protocol === KEY_REGISTRY_PROTOCOL && Array.isArray(trustedKeyRegistry.keys);
      if (pinnedValid) {
        for (const entry of trustedKeyRegistry.keys) {
          if (!entry || !nonEmpty(entry.keyId) || !nonEmpty(entry.publicKey)) { pinnedValid = false; break; }
          pinned.set(entry.keyId, entry);
        }
      }
      if (!pinnedValid) {
        errors.push({ code: "TRUSTED_REGISTRY_INVALID" });
      } else {
        let matched = true;
        for (const entry of keys.values()) {
          const anchor = pinned.get(entry.keyId);
          if (!anchor || anchor.publicKey !== entry.publicKey) {
            matched = false;
            errors.push({ code: "TRUSTED_KEY_MISMATCH", keyId: entry.keyId });
          } else if (anchor.status === "REVOKED") {
            matched = false;
            errors.push({ code: "TRUSTED_KEY_REVOKED", keyId: entry.keyId });
          }
        }
        checks.trustAnchor = matched;
      }
    }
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

  const hasTimestampProof = bundle.timestampProof !== undefined && bundle.timestampProof !== null;
  const wantTimestampCheck = hasTimestampProof || options.requireTimestamp === true;
  const timestampEvaluation = verifyTimestampProofStandalone(bundle.timestampProof, {
    checkpoint: bundle.checkpoint ?? null,
    witnessRegistry: options.witnessRegistry ?? bundle.witnessRegistry,
    required: options.requiredWitnesses,
    now: options.now,
    maxClockSkew: options.maxClockSkew,
    deadline: options.timestampDeadline,
  });
  let timestamp = null;
  if (wantTimestampCheck) {
    checks.timestamp = false;
    if (!hasTimestampProof) {
      const missing = [{ code: "TIMESTAMP_PROOF_REQUIRED", message: "bundle has no timestampProof but a timestamp is required" }];
      errors.push(...missing);
      timestamp = {
        ok: false,
        verdict: "INVALID",
        errors: missing,
        acceptedWitnessIds: [],
        rejectedWitnesses: [],
        boundaries: { verifiedNotSafe: true, networkCall: "NOT_PERFORMED" },
      };
    } else {
      timestamp = timestampEvaluation;
      for (const entry of timestamp.errors) errors.push(entry);
      checks.timestamp = timestamp.ok;
    }
  }

  const ok = errors.length === 0;
  const result = {
    ok,
    verdict: ok ? "VALID_EVIDENCE_CHAIN" : "INVALID",
    recordCount: bundle.records.length,
    head: previousHash,
    errors,
    checks,
    boundaries: { verifiedNotSafe: true, networkCall: "NOT_PERFORMED" },
  };
  if (wantTimestampCheck) result.timestamp = timestamp;
  return result;
}

function parseArgs(argv) {
  const args = {
    bundle: null,
    requireTimestamp: false,
    witnessRegistry: null,
    now: null,
    deadline: null,
    required: null,
    maxClockSkew: null,
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--bundle") args.bundle = argv[++i];
    else if (argv[i] === "--require-timestamp") args.requireTimestamp = true;
    else if (argv[i] === "--witness-registry") args.witnessRegistry = argv[++i];
    else if (argv[i] === "--now") args.now = Number(argv[++i]);
    else if (argv[i] === "--deadline") args.deadline = Number(argv[++i]);
    else if (argv[i] === "--required") args.required = Number(argv[++i]);
    else if (argv[i] === "--max-clock-skew") args.maxClockSkew = Number(argv[++i]);
    else if (argv[i] === "--help" || argv[i] === "-h") args.help = true;
  }
  return args;
}

function usage() {
  return [
    "usage: node examples/execution-trust/verify-bundle.mjs --bundle <bundle.json> [options]",
    "",
    "options:",
    "  --require-timestamp          fail when the bundle has no timestampProof",
    "  --witness-registry <file>    external witness registry JSON (overrides the embedded one)",
    "  --now <unix-seconds>         verifier clock for timestamp freshness",
    "  --deadline <unix-seconds>    latest acceptable timestamp proof issuance time",
    "  --required <n>               minimum distinct witnesses required",
    "  --max-clock-skew <seconds>   allowed future clock skew (default 60)",
  ].join("\n");
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.bundle) {
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  let result;
  try {
    const bundle = JSON.parse(readFileSync(args.bundle, "utf8"));
    const options = {};
    if (args.requireTimestamp) options.requireTimestamp = true;
    if (args.witnessRegistry) options.witnessRegistry = JSON.parse(readFileSync(args.witnessRegistry, "utf8"));
    if (args.now !== null) options.now = args.now;
    if (args.deadline !== null) options.timestampDeadline = args.deadline;
    if (args.required !== null) options.requiredWitnesses = args.required;
    if (args.maxClockSkew !== null) options.maxClockSkew = args.maxClockSkew;
    result = verifyBundleStandalone(bundle, options);
  } catch (error) {
    result = { ok: false, verdict: "INVALID", errors: [{ code: "BUNDLE_UNREADABLE", message: error instanceof Error ? error.message : String(error) }] };
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] && process.argv[1].endsWith("verify-bundle.mjs")) main();

export { verifyBundleStandalone, verifyTimestampProofStandalone };
