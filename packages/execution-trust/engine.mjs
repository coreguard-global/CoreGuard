/**
 * ExecutionTrustEngine: ties signed records, atomic log, UNKNOWN resolution
 * and evidence bundles into one API surface for SDK, server, CLI and pilots.
 */

import {
  ExecutionTrustError,
  KeyRegistry,
  createSigner,
} from "./crypto.mjs";
import {
  createAuthorization,
  createExecutionRequest,
  createObservation,
  createUnknownState,
  recordDigest,
} from "./records.mjs";
import { resolveUnknown, createResolution } from "./unknown.mjs";
import { AtomicEvidenceLog } from "./atomic-log.mjs";
import { BUNDLE_PROTOCOL, createCheckpoint, verifyBundle } from "./verifier.mjs";

export class ExecutionTrustEngine {
  constructor({ log, signer, keyRegistry, clock = () => Math.floor(Date.now() / 1000) } = {}) {
    if (!log || typeof log.append !== "function" || typeof log.read !== "function") {
      throw new ExecutionTrustError("LOG_REQUIRED", "AtomicEvidenceLog instance required");
    }
    if (!signer || typeof signer.signRecord !== "function") {
      throw new ExecutionTrustError("SIGNER_REQUIRED", "signer required");
    }
    this.log = log;
    this.signer = signer;
    this.keyRegistry = keyRegistry;
    this.clock = clock;
  }

  _issuedAt(fields = {}) {
    return fields.issuedAt ?? this.clock();
  }

  async authorize(fields = {}) {
    const record = createAuthorization(this.signer, { ...fields, issuedAt: this._issuedAt(fields) });
    const appended = await this.log.append(record);
    return { ...appended, record: appended.record ?? record };
  }

  async requestExecution(fields = {}) {
    const record = createExecutionRequest(this.signer, { ...fields, issuedAt: this._issuedAt(fields) });
    const appended = await this.log.append(record);
    return { ...appended, record: appended.record ?? record };
  }

  async observe(fields = {}) {
    const record = createObservation(this.signer, { ...fields, issuedAt: this._issuedAt(fields) });
    const appended = await this.log.append(record);
    return { ...appended, record: appended.record ?? record };
  }

  async markUnknown(fields = {}) {
    const record = createUnknownState(this.signer, { ...fields, issuedAt: this._issuedAt(fields) });
    const appended = await this.log.append(record);
    return { ...appended, record: appended.record ?? record };
  }

  async resolveUnknown({ unknownRecord, candidates = [], quorum = 2, issuedAt = undefined } = {}) {
    const resolution = resolveUnknown({ unknownRecord, candidates, quorum });
    if (resolution.state === "STILL_UNKNOWN") {
      return { status: "STILL_UNKNOWN", resolution, record: null, appended: null };
    }
    const record = createResolution(this.signer, {
      unknownRecord,
      resolution,
      issuedAt: issuedAt ?? this.clock(),
    });
    const appended = await this.log.append(record);
    return { status: resolution.state, resolution, record: appended.record ?? record, appended };
  }

  async checkpoint(issuedAt = undefined) {
    const state = await this.log.read();
    return createCheckpoint(this.signer, state.records, { issuedAt: issuedAt ?? this.clock() });
  }

  async exportBundle({ withCheckpoint = true, issuedAt = undefined } = {}) {
    const state = await this.log.read();
    const bundle = {
      protocol: BUNDLE_PROTOCOL,
      version: 1,
      keyRegistry: this.keyRegistry.toJSON(),
      records: state.records,
      checkpoint: null,
    };
    if (withCheckpoint) {
      bundle.checkpoint = createCheckpoint(this.signer, state.records, { issuedAt: issuedAt ?? this.clock() });
    }
    return bundle;
  }

  verify(bundle) {
    return verifyBundle(bundle);
  }

  async summary() {
    const state = await this.log.read();
    const kinds = {};
    const outcomes = {};
    for (const entry of state.records) {
      const record = entry.record;
      kinds[record.kind] = (kinds[record.kind] ?? 0) + 1;
      if (record.outcome) outcomes[record.outcome] = (outcomes[record.outcome] ?? 0) + 1;
    }
    return {
      protocol: "CG-ET/1",
      count: state.count,
      head: state.head,
      kinds,
      outcomes,
      boundaries: { networkCall: "NOT_PERFORMED" },
    };
  }
}

/** Convenience factory for tests, demos and pilots. */
export function createEngine({ filePath, signer = null, keyRegistry = null, keyId = "execution-trust-key-1", status = "ACTIVE", now = undefined } = {}) {
  const actualSigner = signer ?? createSigner({ keyId, status });
  const registry = keyRegistry instanceof KeyRegistry
    ? keyRegistry
    : keyRegistry
      ? KeyRegistry.fromJSON(keyRegistry)
      : new KeyRegistry([actualSigner.registryEntry()]);
  const log = new AtomicEvidenceLog(filePath, { keyRegistry: registry });
  return new ExecutionTrustEngine({
    log,
    signer: actualSigner,
    keyRegistry: registry,
    clock: typeof now === "function" ? now : () => now ?? Math.floor(Date.now() / 1000),
  });
}

/** Create a verifier-only key registry from exported public identities. */
export function registryFor(identities = []) {
  return new KeyRegistry(identities.map((identity) => (typeof identity.registryEntry === "function" ? identity.registryEntry() : identity)));
}

export { recordDigest };
