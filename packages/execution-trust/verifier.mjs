/**
 * Independent verification of a CG-ET/1 evidence bundle.
 *
 * The verifier trusts only the bundle itself (records, public key registry,
 * optional signed continuity checkpoint) and node:crypto. It performs no
 * network calls and imports no service code. VERIFIED means the evidence chain
 * and its bindings are internally valid; it does not mean "safe".
 */

import {
  ExecutionTrustError,
  KeyRegistry,
  digestObject,
  verifyRecordSignature,
} from "./crypto.mjs";
import { GENESIS_HASH, verifyEvidenceChain } from "./atomic-log.mjs";
import { verifyTimestampProof } from "./timestamps.mjs";
import {
  OBSERVATION_OUTCOMES,
  RECORD_SCHEMA,
  RESOLUTION_STATES,
  isUnknownRecord,
  recordDigest,
  validateRequestBinding,
} from "./records.mjs";

export const BUNDLE_PROTOCOL = "CG-ET/1:BUNDLE";
export const CHECKPOINT_SCHEMA = "coreguard.execution-trust.checkpoint/1";

export function createCheckpoint(signer, entries, { issuedAt } = {}) {
  if (!Array.isArray(entries)) {
    throw new ExecutionTrustError("ENTRIES_REQUIRED", "entries array required");
  }
  if (!Number.isInteger(issuedAt) || issuedAt < 0) {
    throw new ExecutionTrustError("ISSUED_AT_INVALID", "checkpoint issuedAt must be a non-negative integer");
  }
  const head = entries.length === 0 ? GENESIS_HASH : entries[entries.length - 1].entryHash;
  const body = {
    schema: CHECKPOINT_SCHEMA,
    kind: "CONTINUITY_CHECKPOINT",
    seq: entries.length - 1,
    count: entries.length,
    head,
    issuedAt,
  };
  const checkpointId = `chk_${digestObject(body).slice("sha256:".length, "sha256:".length + 16)}`;
  return signer.signRecord({ ...body, checkpointId });
}

export function verifyContinuity(entries, { checkpoint = null, keyRegistry = null } = {}) {
  const errors = [];
  const chain = verifyEvidenceChain(entries, {
    keyRegistry,
    requireSignatures: Boolean(keyRegistry),
  });
  errors.push(...chain.errors);
  if (!checkpoint) {
    // CS-003: continuity is unchecked without a checkpoint and must not be
    // reported as verified. Callers that need history freshness retain a
    // signed checkpoint outside the bundle.
    errors.push({ code: "CONTINUITY_CHECKPOINT_REQUIRED", message: "no continuity checkpoint supplied; history freshness was not checked" });
    return { ok: false, errors, checked: false, truncated: false, head: chain.head };
  }
  if (checkpoint.kind !== "CONTINUITY_CHECKPOINT" || checkpoint.schema !== CHECKPOINT_SCHEMA) {
    errors.push({ code: "CHECKPOINT_INVALID", message: "not a continuity checkpoint" });
    return { ok: false, errors, checked: true, truncated: false, head: chain.head };
  }
  if (!Number.isInteger(checkpoint.seq) || !Number.isInteger(checkpoint.count) || checkpoint.count !== checkpoint.seq + 1) {
    errors.push({ code: "CHECKPOINT_SHAPE_INVALID", message: "checkpoint seq/count inconsistent" });
  }
  if (!keyRegistry) {
    errors.push({ code: "REGISTRY_REQUIRED", message: "checkpoint verification needs a key registry" });
  } else {
    const sig = verifyRecordSignature(checkpoint, keyRegistry);
    if (!sig.ok) errors.push({ code: sig.code, message: `checkpoint: ${sig.message}` });
  }
  let truncated = false;
  const count = Number.isInteger(checkpoint.count) ? checkpoint.count : 0;
  if (count > entries.length) {
    truncated = true;
    errors.push({ code: "ROLLBACK_OR_TRUNCATION", message: `checkpoint has ${count} records but bundle has ${entries.length}` });
  } else if (count === 0) {
    if (checkpoint.head !== GENESIS_HASH) {
      errors.push({ code: "GENESIS_MISMATCH", message: "empty checkpoint head must equal GENESIS_HASH" });
    }
  } else {
    const localHead = entries[count - 1]?.entryHash ?? null;
    if (localHead !== checkpoint.head) {
      errors.push({ code: "FORK_OR_ROLLBACK", message: "bundle diverges from the signed checkpoint head" });
    }
  }
  return { ok: errors.length === 0, errors, checked: true, truncated, head: chain.head, checkpointCount: count };
}

function checkRecordShape(record, index, errors) {
  if (record.schema !== RECORD_SCHEMA) {
    errors.push({ code: "RECORD_SCHEMA_INVALID", index, message: `record schema must be ${RECORD_SCHEMA}` });
  }
  const requireString = (field) => {
    if (typeof record[field] !== "string" || record[field].length === 0) {
      errors.push({ code: "FIELD_REQUIRED", index, field, message: `${field} required` });
    }
  };
  const requireInt = (field) => {
    if (!Number.isInteger(record[field]) || record[field] < 0) {
      errors.push({ code: "FIELD_INVALID", index, field, message: `${field} must be a non-negative integer` });
    }
  };
  requireString("intentId");
  requireString("idempotencyKey");
  requireInt("issuedAt");
  if (record.kind === "AUTHORIZATION") {
    for (const field of ["authorizationId", "asset", "payee", "nonce", "policyVersion"]) requireString(field);
    requireInt("amount");
    requireString("intentId");
    requireInt("expiresAt");
    if (record.amount < 1) errors.push({ code: "AMOUNT_INVALID", index });
    if (record.expiresAt < record.issuedAt) errors.push({ code: "INVALID_WINDOW", index });
  } else if (record.kind === "EXECUTION_REQUEST") {
    for (const field of ["requestId", "authorizationId", "authorizationDigest", "asset", "payee", "target", "calldataHash"]) {
      requireString(field);
    }
    requireInt("amount");
    if (record.amount < 1) errors.push({ code: "AMOUNT_INVALID", index });
  } else if (record.kind === "EXECUTION_OBSERVATION") {
    for (const field of ["observationId", "requestId", "requestDigest", "authorizationId", "source"]) {
      requireString(field);
    }
    if (!OBSERVATION_OUTCOMES.includes(record.outcome)) {
      errors.push({ code: "INVALID_OUTCOME", index, outcome: record.outcome });
    }
    requireInt("observedAt");
    if ((record.outcome === "SUCCESS" || record.outcome === "FAILURE") && (typeof record.receiptId !== "string" || record.receiptId.length === 0)) {
      errors.push({ code: "EVIDENCE_REQUIRED", index, message: "SUCCESS/FAILURE requires a receiptId" });
    }
  } else if (record.kind === "UNKNOWN_STATE") {
    for (const field of ["unknownId", "requestId", "requestDigest", "authorizationId", "source"]) {
      requireString(field);
    }
    if (record.outcome !== "UNKNOWN") {
      errors.push({ code: "UNKNOWN_MUST_STAY_UNKNOWN", index, outcome: record.outcome });
    }
    requireInt("observedAt");
  } else if (record.kind === "RESOLUTION") {
    for (const field of ["resolutionId", "requestId", "unknownDigest", "state", "reason"]) requireString(field);
    if (!RESOLUTION_STATES.includes(record.state) || record.state === "STILL_UNKNOWN") {
      errors.push({ code: "RESOLUTION_STATE_INVALID", index, state: record.state });
    }
    for (const field of ["quorum", "evidenceCount", "distinctSources"]) requireInt(field);
    if (!Number.isInteger(record.quorum) || record.quorum < 1) errors.push({ code: "QUORUM_INVALID", index });
    if (record.distinctSources > record.evidenceCount) errors.push({ code: "EVIDENCE_COUNT_INVALID", index });
    if ((record.state === "CONFIRMED_SUCCESS" || record.state === "CONFIRMED_FAILURE") && record.distinctSources < record.quorum) {
      errors.push({ code: "QUORUM_NOT_MET", index });
    }
  } else {
    errors.push({ code: "RECORD_KIND_UNKNOWN", index, kind: record.kind });
  }
}

/**
 * Verify a complete evidence bundle independently.
 * Returns { ok, verdict, errors, checks, recordCount, head, boundaries }.
 *
 * Optional timestamp verification:
 * - bundle.timestampProof is verified when present
 * - options.requireTimestamp fails closed when the proof is missing
 * - options.witnessRegistry overrides the registry embedded in the proof
 * - options.now, options.requiredWitnesses, options.timestampDeadline and
 *   options.maxClockSkew are passed to verifyTimestampProof
 */
export function verifyBundle(bundle, {
  trustedKeyRegistry = null,
  requireTrustedRegistry = false,
  requireTimestamp = false,
  witnessRegistry,
  requiredWitnesses,
  now,
  maxClockSkew,
  timestampDeadline,
} = {}) {
  const errors = [];
  const checks = {
    bundleShape: false,
    signatures: false,
    chain: false,
    continuity: false,
    proofCarrying: false,
    replayResistance: false,
    unknownSemantics: false,
    trustAnchor: false,
  };
  if (!bundle || typeof bundle !== "object") {
    return { ok: false, verdict: "INVALID", errors: [{ code: "BUNDLE_REQUIRED", message: "bundle object required" }], checks, recordCount: 0, head: GENESIS_HASH, boundaries: boundaries() };
  }
  checks.bundleShape = bundle.protocol === BUNDLE_PROTOCOL && bundle.version === 1 && Array.isArray(bundle.records);
  if (!checks.bundleShape) {
    errors.push({ code: "BUNDLE_PROTOCOL", message: `expected ${BUNDLE_PROTOCOL} version 1 with records[]` });
    return { ok: false, verdict: "INVALID", errors, checks, recordCount: 0, head: GENESIS_HASH, boundaries: boundaries() };
  }
  if (bundle.records.length === 0) {
    errors.push({ code: "EMPTY_BUNDLE", message: "bundle has no records" });
  }
  let registry;
  try {
    registry = KeyRegistry.fromJSON(bundle.keyRegistry);
  } catch (error) {
    errors.push({ code: "KEY_REGISTRY_INVALID", message: error instanceof Error ? error.message : String(error) });
    return { ok: false, verdict: "INVALID", errors, checks, recordCount: bundle.records.length, head: GENESIS_HASH, boundaries: boundaries() };
  }

  // CS-004: a bundle-supplied key registry is self-asserted. A relying party
  // that pins trust roots passes its own registry; every bundle key must match
  // a pinned key by id and public key material.
  if (trustedKeyRegistry !== null || requireTrustedRegistry) {
    if (trustedKeyRegistry === null) {
      errors.push({ code: "TRUSTED_KEY_REQUIRED", message: "a caller-pinned key registry is required for this verification" });
    } else {
      let pinned;
      try {
        pinned = KeyRegistry.fromJSON(trustedKeyRegistry);
      } catch (error) {
        errors.push({ code: "TRUSTED_REGISTRY_INVALID", message: error instanceof Error ? error.message : String(error) });
        pinned = null;
      }
      if (pinned) {
        let matched = true;
        for (const entry of registry.entries.values()) {
          const anchor = pinned.get(entry.keyId);
          if (!anchor || anchor.publicKey !== entry.publicKey) {
            matched = false;
            errors.push({ code: "TRUSTED_KEY_MISMATCH", keyId: entry.keyId, message: `bundle key ${entry.keyId} is not the pinned trust anchor` });
          } else if (anchor.status === "REVOKED") {
            matched = false;
            errors.push({ code: "TRUSTED_KEY_REVOKED", keyId: entry.keyId, message: `pinned key ${entry.keyId} is revoked` });
          }
        }
        checks.trustAnchor = matched;
      }
    }
  }

  const chain = verifyEvidenceChain(bundle.records, { keyRegistry: registry, requireSignatures: true });
  errors.push(...chain.errors);
  checks.chain = chain.ok;
  checks.signatures = !chain.errors.some((e) => /^SIGNATURE|^KEY_/.test(e.code));

  const continuity = verifyContinuity(bundle.records, { checkpoint: bundle.checkpoint ?? null, keyRegistry: registry });
  errors.push(...continuity.errors);
  checks.continuity = continuity.ok;

  const hasTimestampProof = bundle.timestampProof !== undefined && bundle.timestampProof !== null;
  const wantTimestampCheck = hasTimestampProof || requireTimestamp === true;
  const timestampEvaluation = verifyTimestampProof(bundle.timestampProof, {
    checkpoint: bundle.checkpoint ?? null,
    witnessRegistry: witnessRegistry ?? bundle.witnessRegistry,
    required: requiredWitnesses,
    now,
    maxClockSkew,
    deadline: timestampDeadline,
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

  const seen = new Map();
  let proofCarryingOk = true;
  let unknownOk = true;
  let replayOk = true;
  const addError = (entry) => {
    errors.push(entry);
    if (["RECORD_SCHEMA_INVALID", "AUTHORIZATION_DIGEST_MISMATCH", "REQUEST_DIGEST_MISMATCH", "REQUEST_BINDING_MISMATCH", "OBSERVATION_INTENT_MISMATCH", "OBSERVATION_REQUEST_MISMATCH", "OBSERVATION_AUTHORIZATION_MISMATCH", "AUTHORIZATION_EXPIRED", "REQUEST_PRECEDES_AUTHORIZATION", "OBSERVATION_PRECEDES_REQUEST", "FIELD_REQUIRED", "FIELD_INVALID", "AMOUNT_INVALID", "INVALID_WINDOW", "EVIDENCE_REQUIRED", "MISSING_REFERENCE", "REFERENCE_WRONG_KIND"].includes(entry.code)) {
      proofCarryingOk = false;
    }
    if (["UNKNOWN_MUST_STAY_UNKNOWN", "RESOLUTION_STATE_INVALID", "RESOLUTION_NOT_UNKNOWN", "RESOLUTION_INTENT_MISMATCH", "RESOLUTION_REQUEST_MISMATCH", "QUORUM_NOT_MET", "QUORUM_INVALID", "EVIDENCE_COUNT_INVALID"].includes(entry.code)) {
      unknownOk = false;
    }
    if (["REPLAY_DUPLICATE", "IDEMPOTENCY_KEY_MISSING"].includes(entry.code)) replayOk = false;
  };

  for (let index = 0; index < bundle.records.length; index++) {
    const entry = bundle.records[index];
    const record = entry?.record;
    if (!record || typeof record !== "object") {
      addError({ code: "ENTRY_INVALID", index, message: "entry.record missing" });
      continue;
    }
    const shapeErrors = [];
    checkRecordShape(record, index, shapeErrors);
    for (const e of shapeErrors) addError(e);
    const digest = recordDigest(record);
    if (record.kind === "EXECUTION_REQUEST") {
      const auth = seen.get(record.authorizationDigest);
      if (!auth) {
        addError({ code: "MISSING_REFERENCE", index, field: "authorizationDigest" });
      } else if (auth.record.kind !== "AUTHORIZATION") {
        addError({ code: "REFERENCE_WRONG_KIND", index, expected: "AUTHORIZATION" });
      } else {
        const binding = validateRequestBinding(auth.record, record);
        for (const e of binding.errors) addError({ ...e, index });
      }
    } else if (record.kind === "EXECUTION_OBSERVATION" || record.kind === "UNKNOWN_STATE") {
      const request = seen.get(record.requestDigest);
      if (!request) {
        addError({ code: "MISSING_REFERENCE", index, field: "requestDigest" });
      } else if (request.record.kind !== "EXECUTION_REQUEST") {
        addError({ code: "REFERENCE_WRONG_KIND", index, expected: "EXECUTION_REQUEST" });
      } else {
        if (record.intentId !== request.record.intentId) {
          addError({ code: "OBSERVATION_INTENT_MISMATCH", index });
        }
        if (record.requestId !== request.record.requestId) {
          addError({ code: "OBSERVATION_REQUEST_MISMATCH", index });
        }
        if (record.issuedAt < request.record.issuedAt) {
          addError({ code: "OBSERVATION_PRECEDES_REQUEST", index });
        }
        const auth = seen.get(request.record.authorizationDigest);
        if (!auth) {
          addError({ code: "MISSING_REFERENCE", index, field: "authorization" });
        } else if (record.authorizationId !== request.record.authorizationId) {
          addError({ code: "OBSERVATION_AUTHORIZATION_MISMATCH", index });
        }
      }
    } else if (record.kind === "RESOLUTION") {
      const unknown = seen.get(record.unknownDigest);
      if (!unknown) {
        addError({ code: "MISSING_REFERENCE", index, field: "unknownDigest" });
      } else if (!isUnknownRecord(unknown.record)) {
        addError({ code: "RESOLUTION_NOT_UNKNOWN", index });
      } else {
        if (record.intentId !== unknown.record.intentId) addError({ code: "RESOLUTION_INTENT_MISMATCH", index });
        if (record.requestId !== unknown.record.requestId) addError({ code: "RESOLUTION_REQUEST_MISMATCH", index });
      }
    }
    seen.set(digest, { record, index, entry });
  }

  if (!proofCarryingOk) checks.proofCarrying = false;
  else checks.proofCarrying = true;
  checks.replayResistance = replayOk;
  checks.unknownSemantics = unknownOk;

  const ok = errors.length === 0;
  const result = {
    ok,
    verdict: ok ? "VALID_EVIDENCE_CHAIN" : "INVALID",
    protocol: BUNDLE_PROTOCOL,
    recordCount: bundle.records.length,
    head: chain.head,
    errors,
    checks,
    boundaries: boundaries(),
  };
  if (wantTimestampCheck) result.timestamp = timestamp;
  return result;
}

function boundaries() {
  return {
    verifiedNotSafe: true,
    networkCall: "NOT_PERFORMED",
    note: "VERIFIED means the evidence chain and bindings are valid. It is not a safety or settlement claim.",
  };
}
