/**
 * @coreguard/execution-trust
 * Independent Execution Trust Infrastructure reference package.
 */

export {
  EXECUTION_TRUST_PROTOCOL,
  KEY_REGISTRY_PROTOCOL,
  ExecutionTrustError,
  canonicalJson,
  sha256Hex,
  digestObject,
  createSigner,
  publicIdentity,
  KeyRegistry,
  verifyRecordSignature,
  signRecord,
  payloadDigest,
} from "./crypto.mjs";

export {
  RECORD_SCHEMA,
  RECORD_KINDS,
  OBSERVATION_OUTCOMES,
  RESOLUTION_STATES,
  requireNonEmptyString,
  requireInteger,
  normalizeOutcome,
  recordDigest,
  createAuthorization,
  createExecutionRequest,
  createObservation,
  createUnknownState,
  isUnknownRecord,
  validateRequestBinding,
  validateAuthorizationBinding,
} from "./records.mjs";

export {
  LOG_PROTOCOL,
  LOG_VERSION,
  GENESIS_HASH,
  computeEntryHash,
  verifyEvidenceChain,
  AtomicEvidenceLog,
  recoverAtomicLog,
  openEvidenceLog,
} from "./atomic-log.mjs";

export {
  RESOLUTION_DECISIONS,
  resolveUnknown,
  createResolution,
} from "./unknown.mjs";

export {
  BUNDLE_PROTOCOL,
  CHECKPOINT_SCHEMA,
  createCheckpoint,
  verifyContinuity,
  verifyBundle,
} from "./verifier.mjs";

export {
  REPLAY_SHARD_PROTOCOL,
  DistributedReplayFence,
} from "./distributed-replay.mjs";

export {
  TIMESTAMP_PROOF_PROTOCOL,
  WITNESS_REGISTRY_PROTOCOL,
  WITNESS_RECEIPT_SCHEMA,
  TIMESTAMP_PROOF_VERDICT,
  WitnessRegistry,
  createWitnessRegistry,
  createWitnessSigner,
  signWitnessReceipt,
  verifyWitnessReceipt,
  createTimestampProof,
  anchorCheckpoint,
  attachTimestampProof,
  verifyTimestampProof,
} from "./timestamps.mjs";

export {
  ExecutionTrustEngine,
  createEngine,
  registryFor,
} from "./engine.mjs";

export {
  createTrustServer,
  startTrustServer,
} from "./server.mjs";

export {
  acquireFileLock,
  withFileLock,
  acquireFileLockSync,
  withFileLockSync,
} from "./lock.mjs";
