/**
 * Distributed trusted timestamps for CG-ET/1 checkpoints.
 *
 * A timestamp proof is a set of independent Ed25519 witness receipts over the
 * exact signed continuity checkpoint digest. Verification is offline and fail
 * closed: it requires a configured witness registry, a threshold of distinct
 * valid witnesses, a fresh non-expired proof, and (when supplied) a deadline.
 *
 * Boundaries: this is an offline reference protocol. It makes no network call,
 * does not operate a public transparency log, and does not prove that a witness
 * key belongs to a real-world organization. The verifier operator must pin or
 * publish the witness registry out of band.
 */

import {
  ExecutionTrustError,
  KeyRegistry,
  createSigner,
  digestObject,
  payloadDigest,
  verifyRecordSignature,
} from "./crypto.mjs";
import { CHECKPOINT_SCHEMA } from "./verifier.mjs";
import { GENESIS_HASH } from "./atomic-log.mjs";

export const TIMESTAMP_PROOF_PROTOCOL = "CG-ET/1:TIMESTAMP-PROOF";
export const WITNESS_REGISTRY_PROTOCOL = "CG-ET/1:WITNESS-REGISTRY";
export const WITNESS_RECEIPT_SCHEMA = "coreguard.execution-trust.witness-receipt/1";
export const TIMESTAMP_PROOF_VERDICT = "VALID_TIMESTAMP_PROOF";
const WITNESS_STATUSES = ["ACTIVE", "RETIRED", "REVOKED"];

function isNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}

function isNonNegativeInteger(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function normalizeWitnessEntry(entry) {
  if (!entry || typeof entry !== "object") {
    throw new ExecutionTrustError("INVALID_WITNESS_ENTRY", "witness entry must be an object");
  }
  const { witnessId, keyId, publicKey } = entry;
  if (!isNonEmptyString(witnessId)) {
    throw new ExecutionTrustError("INVALID_WITNESS_ID", "witnessId must be a non-empty string");
  }
  if (!isNonEmptyString(keyId)) {
    throw new ExecutionTrustError("INVALID_KEY_ID", "witness keyId must be a non-empty string");
  }
  if (!isNonEmptyString(publicKey)) {
    throw new ExecutionTrustError("INVALID_PUBLIC_KEY", "witness publicKey must be a non-empty string");
  }
  const status = entry.status ?? "ACTIVE";
  if (!WITNESS_STATUSES.includes(status)) {
    throw new ExecutionTrustError("INVALID_KEY_STATUS", `unknown witness key status: ${status}`);
  }
  return {
    witnessId,
    keyId,
    publicKey,
    status,
    notBefore: entry.notBefore ?? 0,
    notAfter: entry.notAfter ?? null,
    retiredAt: entry.retiredAt ?? null,
    revokedAt: entry.revokedAt ?? null,
  };
}

/**
 * Registry of independent witness identities. Enforces unique witnessId,
 * unique keyId and unique publicKey so one operator cannot fill the quorum.
 */
export class WitnessRegistry {
  constructor(entries = []) {
    this.entries = new Map();
    this.keyIds = new Map();
    this.publicKeys = new Set();
    for (const entry of entries) this.addWitness(entry);
  }

  addWitness(entry) {
    const normalized = normalizeWitnessEntry(entry);
    if (this.entries.has(normalized.witnessId)) {
      throw new ExecutionTrustError("DUPLICATE_WITNESS_ID", `duplicate witnessId: ${normalized.witnessId}`);
    }
    if (this.keyIds.has(normalized.keyId)) {
      throw new ExecutionTrustError("DUPLICATE_KEY_ID", `duplicate witness keyId: ${normalized.keyId}`);
    }
    if (this.publicKeys.has(normalized.publicKey)) {
      throw new ExecutionTrustError("DUPLICATE_PUBLIC_KEY", "witness public keys must be unique");
    }
    this.entries.set(normalized.witnessId, normalized);
    this.keyIds.set(normalized.keyId, normalized.witnessId);
    this.publicKeys.add(normalized.publicKey);
    return this;
  }

  get(witnessId) {
    return this.entries.get(witnessId) ?? null;
  }

  getByKeyId(keyId) {
    const witnessId = this.keyIds.get(keyId);
    return witnessId ? this.entries.get(witnessId) ?? null : null;
  }

  list() {
    return [...this.entries.values()].map((entry) => ({ ...entry }));
  }

  keyRegistry() {
    return new KeyRegistry(
      this.list().map((entry) => ({
        keyId: entry.keyId,
        publicKey: entry.publicKey,
        status: entry.status,
        notBefore: entry.notBefore,
        notAfter: entry.notAfter,
        retiredAt: entry.retiredAt,
        revokedAt: entry.revokedAt,
      }))
    );
  }

  toJSON() {
    return {
      protocol: WITNESS_REGISTRY_PROTOCOL,
      version: 1,
      witnesses: this.list(),
    };
  }

  static fromJSON(input) {
    if (!input || typeof input !== "object" || input.protocol !== WITNESS_REGISTRY_PROTOCOL) {
      throw new ExecutionTrustError("INVALID_WITNESS_REGISTRY", "witness registry protocol mismatch");
    }
    if (!Array.isArray(input.witnesses)) {
      throw new ExecutionTrustError("INVALID_WITNESS_REGISTRY", "witness registry witnesses must be an array");
    }
    return new WitnessRegistry(input.witnesses);
  }
}

export function createWitnessRegistry(entries = []) {
  return new WitnessRegistry(entries);
}

function resolveWitnessRegistry(input) {
  if (input instanceof WitnessRegistry) return input;
  if (Array.isArray(input)) return new WitnessRegistry(input);
  return WitnessRegistry.fromJSON(input);
}

/** Create an Ed25519 witness signer bound to a unique witnessId. */
export function createWitnessSigner({
  witnessId,
  keyId,
  status = "ACTIVE",
  notBefore = 0,
  notAfter = null,
  retiredAt = null,
  revokedAt = null,
} = {}) {
  if (!isNonEmptyString(witnessId)) {
    throw new ExecutionTrustError("INVALID_WITNESS_ID", "witnessId must be a non-empty string");
  }
  const base = createSigner({ keyId, status, notBefore, notAfter, retiredAt, revokedAt });
  return {
    witnessId,
    keyId: base.keyId,
    publicKey: base.publicKey,
    registryEntry() {
      return { witnessId, ...base.registryEntry() };
    },
    signRecord(record) {
      return base.signRecord(record);
    },
    signWitnessReceipt(receipt) {
      return base.signRecord(receipt);
    },
  };
}

export function signWitnessReceipt(signer, receipt) {
  if (!signer || typeof signer.signWitnessReceipt !== "function") {
    throw new ExecutionTrustError("WITNESS_SIGNER_REQUIRED", "witness signer with signWitnessReceipt() required");
  }
  return signer.signWitnessReceipt(receipt);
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
  if (!checkpoint || typeof checkpoint !== "object") {
    throw new ExecutionTrustError("CHECKPOINT_REQUIRED", "checkpoint object required for timestamp proof");
  }
  if (checkpoint.kind !== "CONTINUITY_CHECKPOINT" || checkpoint.schema !== CHECKPOINT_SCHEMA) {
    throw new ExecutionTrustError("CHECKPOINT_INVALID", "not a continuity checkpoint");
  }
  if (!isNonEmptyString(checkpoint.checkpointId)) {
    throw new ExecutionTrustError("CHECKPOINT_INVALID", "checkpoint checkpointId required");
  }
  if (!Number.isInteger(checkpoint.seq) || !Number.isInteger(checkpoint.count) || checkpoint.count !== checkpoint.seq + 1) {
    throw new ExecutionTrustError("CHECKPOINT_SHAPE_INVALID", "checkpoint seq/count inconsistent");
  }
  if (checkpoint.count === 0 ? checkpoint.head !== GENESIS_HASH : !isNonEmptyString(checkpoint.head)) {
    throw new ExecutionTrustError("CHECKPOINT_INVALID", "checkpoint head invalid");
  }
}

/**
 * Create a threshold witness timestamp proof over a signed checkpoint.
 * Every signer must be registered with a matching witnessId, keyId and key.
 */
export function createTimestampProof({
  checkpoint,
  registry,
  witnesses,
  signers,
  issuedAt,
  expiresAt,
  required,
} = {}) {
  validateCheckpointShape(checkpoint);
  const witnessSigners = witnesses ?? signers;
  if (!Array.isArray(witnessSigners) || witnessSigners.length === 0) {
    throw new ExecutionTrustError("WITNESSES_REQUIRED", "at least one witness signer is required");
  }
  if (!isNonNegativeInteger(issuedAt)) {
    throw new ExecutionTrustError("ISSUED_AT_INVALID", "issuedAt must be a non-negative integer");
  }
  if (!isNonNegativeInteger(expiresAt) || expiresAt <= issuedAt) {
    throw new ExecutionTrustError("EXPIRY_INVALID", "expiresAt must be an integer greater than issuedAt");
  }
  const resolvedRegistry = resolveWitnessRegistry(registry ?? []);
  if (!Number.isInteger(required) || required < 1) {
    throw new ExecutionTrustError("INVALID_THRESHOLD", "required witness threshold must be an integer >= 1");
  }

  const binding = checkpointBinding(checkpoint);
  const seenWitnesses = new Set();
  const receipts = [];
  for (const signer of witnessSigners) {
    if (!signer || !isNonEmptyString(signer.witnessId) || !isNonEmptyString(signer.keyId)) {
      throw new ExecutionTrustError("WITNESS_SIGNER_INVALID", "witness signer must declare witnessId and keyId");
    }
    if (seenWitnesses.has(signer.witnessId)) {
      throw new ExecutionTrustError("DUPLICATE_WITNESS", `duplicate witness signer: ${signer.witnessId}`);
    }
    seenWitnesses.add(signer.witnessId);
    const entry = resolvedRegistry.get(signer.witnessId);
    if (!entry) {
      throw new ExecutionTrustError("WITNESS_UNKNOWN", `witness not in registry: ${signer.witnessId}`);
    }
    if (entry.keyId !== signer.keyId) {
      throw new ExecutionTrustError("WITNESS_KEY_MISMATCH", `witness ${signer.witnessId} keyId does not match registry`);
    }
    if (isNonEmptyString(signer.publicKey) && signer.publicKey !== entry.publicKey) {
      throw new ExecutionTrustError("WITNESS_KEY_MISMATCH", `witness ${signer.witnessId} public key does not match registry`);
    }
    const receiptBody = {
      schema: WITNESS_RECEIPT_SCHEMA,
      kind: "WITNESS_TIMESTAMP",
      ...binding,
      witnessId: signer.witnessId,
      required,
      issuedAt,
      expiresAt,
    };
    receipts.push(signWitnessReceipt(signer, receiptBody));
  }
  if (receipts.length < required) {
    throw new ExecutionTrustError(
      "INSUFFICIENT_WITNESSES",
      `required ${required} distinct witnesses but only ${receipts.length} signers were supplied`
    );
  }

  const proof = {
    protocol: TIMESTAMP_PROOF_PROTOCOL,
    version: 1,
    required,
    issuedAt,
    expiresAt,
    ...binding,
    witnessRegistry: resolvedRegistry.toJSON(),
    receipts,
  };
  const selfCheck = verifyTimestampProof(proof, {
    checkpoint,
    witnessRegistry: resolvedRegistry,
    now: issuedAt,
    required,
  });
  if (!selfCheck.ok) {
    const first = selfCheck.errors[0];
    throw new ExecutionTrustError(
      first?.code ?? "TIMESTAMP_PROOF_SELF_CHECK_FAILED",
      `timestamp proof failed self-check: ${first?.message ?? "unknown error"}`,
      selfCheck.errors
    );
  }
  return proof;
}

export const anchorCheckpoint = createTimestampProof;

/** Attach a timestamp proof to an evidence bundle without mutating it. */
export function attachTimestampProof(bundle, proof) {
  if (!bundle || typeof bundle !== "object") {
    throw new ExecutionTrustError("BUNDLE_REQUIRED", "bundle object required");
  }
  if (!proof || typeof proof !== "object" || proof.protocol !== TIMESTAMP_PROOF_PROTOCOL) {
    throw new ExecutionTrustError("TIMESTAMP_PROOF_INVALID", "timestamp proof required");
  }
  return { ...bundle, timestampProof: proof };
}

function failResult(errors, extra = {}) {
  return {
    ok: false,
    verdict: "INVALID",
    errors,
    acceptedWitnessIds: [],
    rejectedWitnesses: [],
    required: extra.required ?? null,
    threshold: extra.threshold ?? null,
    issuedAt: extra.issuedAt ?? null,
    expiresAt: extra.expiresAt ?? null,
    checkpointDigest: extra.checkpointDigest ?? null,
    head: extra.head ?? null,
    seq: extra.seq ?? null,
    count: extra.count ?? null,
    fresh: false,
    deadlineMet: extra.deadlineMet ?? null,
    boundaries: boundaries(),
  };
}

function boundaries() {
  return {
    verifiedNotSafe: true,
    networkCall: "NOT_PERFORMED",
    note: "Witness receipts prove distinct registered keys signed the checkpoint digest at the stated time. Freshness depends on verifier clock and external registry pinning.",
  };
}

/**
 * Verify a single witness receipt. Returns { ok, errors, witnessId, keyId }.
 */
export function verifyWitnessReceipt(receipt, witnessRegistry, options = {}) {
  const errors = [];
  let registry;
  try {
    registry = resolveWitnessRegistry(witnessRegistry);
  } catch (error) {
    return {
      ok: false,
      errors: [{ code: "WITNESS_REGISTRY_INVALID", message: error instanceof Error ? error.message : String(error) }],
      witnessId: null,
      keyId: null,
    };
  }
  if (!receipt || typeof receipt !== "object") {
    errors.push({ code: "RECEIPT_INVALID", message: "receipt must be an object" });
    return { ok: false, errors, witnessId: null, keyId: null };
  }
  if (receipt.schema !== WITNESS_RECEIPT_SCHEMA || receipt.kind !== "WITNESS_TIMESTAMP") {
    errors.push({ code: "RECEIPT_INVALID", message: "receipt schema/kind mismatch" });
  }
  const witnessId = receipt.witnessId;
  if (!isNonEmptyString(witnessId)) {
    errors.push({ code: "RECEIPT_INVALID", message: "receipt witnessId required" });
    return { ok: false, errors, witnessId: null, keyId: null };
  }
  const entry = registry.get(witnessId);
  if (!entry) {
    errors.push({ code: "WITNESS_UNKNOWN", message: `unknown witness: ${witnessId}`, witnessId });
    return { ok: false, errors, witnessId, keyId: null };
  }
  const signature = receipt.signature;
  if (!signature || typeof signature !== "object" || !isNonEmptyString(signature.keyId)) {
    errors.push({ code: "SIGNATURE_MALFORMED", message: "receipt signature missing", witnessId });
    return { ok: false, errors, witnessId, keyId: null };
  }
  if (signature.keyId !== entry.keyId) {
    errors.push({ code: "WITNESS_KEY_MISMATCH", message: `receipt keyId does not match witness ${witnessId}`, witnessId });
    return { ok: false, errors, witnessId, keyId: signature.keyId };
  }
  const signatureCheck = verifyRecordSignature(receipt, registry.keyRegistry());
  if (!signatureCheck.ok) {
    errors.push({ code: signatureCheck.code, message: signatureCheck.message, witnessId });
  }
  if (options.checkpoint) {
    const expected = checkpointBinding(options.checkpoint);
    for (const field of ["checkpointId", "checkpointDigest", "head", "seq", "count"]) {
      if (receipt[field] !== expected[field]) {
        errors.push({
          code: field === "head" ? "CHECKPOINT_HEAD_MISMATCH" : field === "checkpointDigest" ? "CHECKPOINT_DIGEST_MISMATCH" : "CHECKPOINT_FIELD_MISMATCH",
          message: `receipt ${field} does not match checkpoint`,
          witnessId,
        });
      }
    }
  }
  if (options.maxClockSkew !== undefined || options.now !== undefined) {
    const now = options.now ?? Math.floor(Date.now() / 1000);
    const maxClockSkew = options.maxClockSkew ?? 60;
    if (!isNonNegativeInteger(receipt.issuedAt)) {
      errors.push({ code: "RECEIPT_INVALID", message: "receipt issuedAt invalid", witnessId });
    } else if (receipt.issuedAt > now + maxClockSkew) {
      errors.push({ code: "RECEIPT_IN_FUTURE", message: "receipt issuedAt is in the future", witnessId });
    }
  }
  return { ok: errors.length === 0, errors, witnessId, keyId: signature.keyId };
}

/**
 * Verify a timestamp proof against a checkpoint, fail closed.
 *
 * Options:
 * - checkpoint: the signed continuity checkpoint to bind (required)
 * - witnessRegistry: trusted registry; overrides proof.witnessRegistry (recommended)
 * - required: minimum distinct witnesses; effective threshold is the max of this and proof.required
 * - now: verifier clock in Unix seconds (defaults to current time)
 * - maxClockSkew: allowed future skew in seconds (default 60)
 * - deadline: latest acceptable proof issuance time in Unix seconds
 */
export function verifyTimestampProof(proof, options = {}) {
  const errors = [];
  if (!proof || typeof proof !== "object") {
    return failResult([{ code: "TIMESTAMP_PROOF_REQUIRED", message: "timestamp proof object required" }]);
  }
  if (proof.protocol !== TIMESTAMP_PROOF_PROTOCOL || proof.version !== 1 || !Array.isArray(proof.receipts)) {
    return failResult([
      { code: "TIMESTAMP_PROOF_INVALID", message: `expected ${TIMESTAMP_PROOF_PROTOCOL} version 1 with receipts[]` },
    ]);
  }

  const info = {
    required: proof.required ?? null,
    threshold: proof.required ?? null,
    issuedAt: proof.issuedAt ?? null,
    expiresAt: proof.expiresAt ?? null,
    checkpointDigest: proof.checkpointDigest ?? null,
    head: proof.head ?? null,
    seq: proof.seq ?? null,
    count: proof.count ?? null,
  };

  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (!isNonNegativeInteger(now)) {
    errors.push({ code: "NOW_INVALID", message: "now must be a non-negative integer" });
  }
  const maxClockSkew = options.maxClockSkew ?? 60;
  if (!isNonNegativeInteger(maxClockSkew)) {
    errors.push({ code: "CLOCK_SKEW_INVALID", message: "maxClockSkew must be a non-negative integer" });
  }

  let registry = null;
  try {
    registry = resolveWitnessRegistry(options.witnessRegistry ?? proof.witnessRegistry);
  } catch (error) {
    errors.push({ code: "WITNESS_REGISTRY_INVALID", message: error instanceof Error ? error.message : String(error) });
  }

  const checkpoint = options.checkpoint;
  if (!checkpoint || typeof checkpoint !== "object") {
    errors.push({ code: "CHECKPOINT_REQUIRED", message: "checkpoint required to verify a timestamp proof" });
  } else {
    let expected = null;
    try {
      validateCheckpointShape(checkpoint);
      expected = checkpointBinding(checkpoint);
    } catch (error) {
      errors.push({
        code: error instanceof ExecutionTrustError ? error.code : "CHECKPOINT_INVALID",
        message: error instanceof Error ? error.message : String(error),
      });
    }
    if (expected) {
      if (proof.checkpointDigest !== expected.checkpointDigest) {
        errors.push({ code: "CHECKPOINT_DIGEST_MISMATCH", message: "timestamp proof checkpoint digest mismatch" });
      }
      if (proof.checkpointId !== expected.checkpointId) {
        errors.push({ code: "CHECKPOINT_ID_MISMATCH", message: "timestamp proof checkpointId mismatch" });
      }
      if (proof.head !== expected.head) {
        errors.push({ code: "CHECKPOINT_HEAD_MISMATCH", message: "timestamp proof head mismatch" });
      }
      if (proof.seq !== expected.seq || proof.count !== expected.count) {
        errors.push({ code: "CHECKPOINT_SHAPE_MISMATCH", message: "timestamp proof seq/count mismatch" });
      }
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
  info.required = effectiveRequired;

  if (!isNonNegativeInteger(proof.issuedAt)) {
    errors.push({ code: "INVALID_ISSUED_AT", message: "proof issuedAt must be a non-negative integer" });
  }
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
      if (!deadlineMet) {
        errors.push({ code: "DEADLINE_NOT_SATISFIED", message: "timestamp proof was issued after the deadline" });
      }
    }
  }

  const accepted = new Set();
  const rejectedWitnesses = [];
  const seenWitnesses = new Set();
  const effectiveRegistry = registry ?? new WitnessRegistry();
  const witnessKeys = effectiveRegistry.keyRegistry();

  for (let index = 0; index < proof.receipts.length; index++) {
    const receipt = proof.receipts[index];
    const receiptErrors = [];
    const signatureCheck = verifyRecordSignature(receipt, witnessKeys);
    if (!receipt || typeof receipt !== "object") {
      errors.push({ code: "RECEIPT_INVALID", index, message: "receipt must be an object" });
      rejectedWitnesses.push({ index, witnessId: null, errors: [{ code: "RECEIPT_INVALID" }] });
      continue;
    }
    const witnessId = isNonEmptyString(receipt.witnessId) ? receipt.witnessId : null;
    if (!witnessId) {
      receiptErrors.push({ code: "RECEIPT_INVALID", message: "receipt witnessId required" });
    }
    if (receipt.schema !== WITNESS_RECEIPT_SCHEMA || receipt.kind !== "WITNESS_TIMESTAMP") {
      receiptErrors.push({ code: "RECEIPT_INVALID", message: "receipt schema/kind mismatch" });
    }
    const entry = witnessId ? effectiveRegistry.get(witnessId) : null;
    if (!witnessId) {
      // already recorded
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
      if (receipt.required !== proof.required) {
        receiptErrors.push({ code: "RECEIPT_FIELD_MISMATCH", message: "receipt required threshold mismatch" });
      }
      if (receipt.issuedAt !== proof.issuedAt || receipt.expiresAt !== proof.expiresAt) {
        receiptErrors.push({ code: "RECEIPT_FIELD_MISMATCH", message: "receipt issuedAt/expiresAt mismatch" });
      }
      if (!receipt.signature || receipt.signature.keyId !== entry.keyId) {
        receiptErrors.push({ code: "WITNESS_KEY_MISMATCH", message: "receipt keyId does not match witness key" });
      } else if (!signatureCheck.ok) {
        receiptErrors.push({ code: signatureCheck.code, message: signatureCheck.message });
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
    ok,
    verdict: ok ? TIMESTAMP_PROOF_VERDICT : "INVALID",
    errors,
    acceptedWitnessIds: [...accepted].sort(),
    rejectedWitnesses,
    required: effectiveRequired,
    threshold: proof.required ?? null,
    issuedAt: proof.issuedAt ?? null,
    expiresAt: proof.expiresAt ?? null,
    checkpointDigest: proof.checkpointDigest ?? null,
    head: proof.head ?? null,
    seq: proof.seq ?? null,
    count: proof.count ?? null,
    fresh: ok && isNonNegativeInteger(proof.expiresAt) && now <= proof.expiresAt,
    deadlineMet,
    boundaries: boundaries(),
    digest: digestObject({ protocol: proof.protocol, checkpointDigest: proof.checkpointDigest, issuedAt: proof.issuedAt, required: proof.required }),
  };
}
