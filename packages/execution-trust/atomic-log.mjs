/**
 * Atomic evidence log: validate + append under one cross-process lock.
 *
 * Storage is a single JSON document replaced atomically (temp file + fsync +
 * rename + directory fsync). The writer lock is a same-inode POSIX flock via
 * the Python helper when available, with an atomic directory fallback.
 */

import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import {
  ExecutionTrustError,
  KeyRegistry,
  canonicalJson,
  digestObject,
  payloadDigest,
  verifyRecordSignature,
} from "./crypto.mjs";
import { withFileLock } from "./lock.mjs";

export const LOG_PROTOCOL = "CG-ET/1:EVIDENCE-LOG";
export const LOG_VERSION = 1;
export const GENESIS_HASH = digestObject({ protocol: LOG_PROTOCOL, genesis: true });

export function computeEntryHash(seq, previousHash, record) {
  return digestObject({ seq, previousHash, record });
}

/**
 * Verify a sequence of log entries: exact sequence, unbroken previousHash
 * chain, recomputed entry hashes, unique idempotency keys and signatures.
 */
export function verifyEvidenceChain(entries, { keyRegistry = null, requireSignatures = true } = {}) {
  const errors = [];
  if (!Array.isArray(entries)) {
    return { ok: false, errors: [{ code: "LOG_INVALID", message: "records must be an array" }], count: 0, head: GENESIS_HASH };
  }
  const seenKeys = new Map();
  let previousHash = GENESIS_HASH;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || typeof entry !== "object" || !entry.record || typeof entry.record !== "object") {
      errors.push({ code: "ENTRY_INVALID", index: i, message: "entry must carry a record object" });
      continue;
    }
    if (entry.seq !== i) {
      errors.push({ code: "SEQUENCE_GAP", index: i, expected: i, got: entry.seq });
    }
    if (entry.previousHash !== previousHash) {
      errors.push({ code: "PREVIOUS_HASH_MISMATCH", index: i, expected: previousHash, got: entry.previousHash });
    }
    const expectedHash = computeEntryHash(i, previousHash, entry.record);
    if (entry.entryHash !== expectedHash) {
      errors.push({ code: "ENTRY_HASH_MISMATCH", index: i, expected: expectedHash, got: entry.entryHash });
    }
    const key = entry.record.idempotencyKey;
    if (typeof key !== "string" || key.length === 0) {
      errors.push({ code: "IDEMPOTENCY_KEY_MISSING", index: i });
    } else if (seenKeys.has(key)) {
      errors.push({ code: "REPLAY_DUPLICATE", index: i, firstIndex: seenKeys.get(key), key });
    } else {
      seenKeys.set(key, i);
    }
    if (requireSignatures || keyRegistry) {
      if (!keyRegistry) {
        errors.push({ code: "REGISTRY_REQUIRED", index: i });
      } else {
        const checked = verifyRecordSignature(entry.record, keyRegistry);
        if (!checked.ok) {
          errors.push({ code: checked.code, index: i, keyId: entry.record.signature?.keyId ?? null, message: checked.message });
        }
      }
    }
    previousHash = typeof entry.entryHash === "string" ? entry.entryHash : previousHash;
  }
  const head = entries.length === 0 ? GENESIS_HASH : entries[entries.length - 1].entryHash;
  return { ok: errors.length === 0, errors, count: entries.length, head };
}

function writeStateAtomic(filePath, state) {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.${basename(filePath)}.tmp.${process.pid}.${randomBytes(8).toString("hex")}`);
  const body = `${JSON.stringify(state)}\n`;
  let fd = null;
  try {
    fd = openSync(tmp, "wx", 0o600);
    writeSync(fd, body);
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(tmp, filePath);
    try {
      const dirFd = openSync(dir, "r");
      try { fsyncSync(dirFd); } finally { closeSync(dirFd); }
    } catch {}
  } catch (error) {
    if (fd !== null) { try { closeSync(fd); } catch {} }
    try { rmSync(tmp, { force: true }); } catch {}
    throw new ExecutionTrustError("LOG_WRITE_FAILED", error instanceof Error ? error.message : String(error));
  }
}

function readStateFile(filePath) {
  if (!existsSync(filePath)) {
    return { protocol: LOG_PROTOCOL, version: LOG_VERSION, records: [] };
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    throw new ExecutionTrustError("LOG_CORRUPT", `cannot parse log: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!parsed || parsed.protocol !== LOG_PROTOCOL || !Array.isArray(parsed.records)) {
    throw new ExecutionTrustError("LOG_CORRUPT", "log protocol or records array is invalid");
  }
  return parsed;
}

export class AtomicEvidenceLog {
  constructor(filePath, { keyRegistry = null, lockPath = null } = {}) {
    if (typeof filePath !== "string" || filePath.length === 0) {
      throw new ExecutionTrustError("LOG_PATH_REQUIRED", "log file path required");
    }
    this.filePath = filePath;
    this.lockPath = lockPath ?? `${filePath}.lock`;
    this.keyRegistry = keyRegistry;
  }

  _verify(entries) {
    return verifyEvidenceChain(entries, {
      keyRegistry: this.keyRegistry,
      requireSignatures: Boolean(this.keyRegistry),
    });
  }

  /** Read a verified snapshot under the lock. */
  async read() {
    return withFileLock(this.lockPath, async () => {
      const state = readStateFile(this.filePath);
      const integrity = this._verify(state.records);
      if (!integrity.ok) {
        throw new ExecutionTrustError("LOG_CORRUPT", "evidence chain failed verification", integrity.errors);
      }
      return {
        protocol: LOG_PROTOCOL,
        version: LOG_VERSION,
        records: state.records,
        count: state.records.length,
        head: integrity.head,
      };
    });
  }

  /**
   * Validate + append atomically.
   *
   * Duplicate idempotencyKey with identical signed payload -> DUPLICATE_IGNORED
   * (no second write, no second effect). Same key with different payload ->
   * IDEMPOTENCY_CONFLICT (throws). Every rule is evaluated under the lock.
   */
  async append(record, { validate = null } = {}) {
    if (!record || typeof record !== "object") {
      throw new ExecutionTrustError("RECORD_REQUIRED", "record object required");
    }
    return withFileLock(this.lockPath, async () => {
      const state = readStateFile(this.filePath);
      const integrity = this._verify(state.records);
      if (!integrity.ok) {
        throw new ExecutionTrustError("LOG_CORRUPT", "refusing to append to a corrupt log", integrity.errors);
      }
      if (this.keyRegistry) {
        const signatureCheck = verifyRecordSignature(record, this.keyRegistry);
        if (!signatureCheck.ok) {
          throw new ExecutionTrustError(signatureCheck.code, signatureCheck.message);
        }
      }
      if (typeof validate === "function") {
        const verdict = validate(record, state.records);
        if (verdict !== true && verdict !== undefined && verdict !== null) {
          if (verdict && verdict.ok === false) {
            throw new ExecutionTrustError("RECORD_REJECTED", "record validator rejected the record", verdict);
          }
          if (verdict === false) {
            throw new ExecutionTrustError("RECORD_REJECTED", "record validator rejected the record");
          }
        }
      }
      const key = record.idempotencyKey;
      if (typeof key !== "string" || key.length === 0) {
        throw new ExecutionTrustError("IDEMPOTENCY_KEY_MISSING", "record.idempotencyKey required");
      }
      const existingIndex = state.records.findIndex((entry) => entry.record.idempotencyKey === key);
      if (existingIndex >= 0) {
        const existing = state.records[existingIndex];
        if (payloadDigest(existing.record) === payloadDigest(record)) {
          return {
            status: "DUPLICATE_IGNORED",
            duplicate: true,
            record: existing.record,
            entry: existing,
            seq: existing.seq,
            previousHash: existing.previousHash,
            entryHash: existing.entryHash,
            count: state.records.length,
            head: state.records[state.records.length - 1].entryHash,
          };
        }
        throw new ExecutionTrustError("IDEMPOTENCY_CONFLICT", `idempotencyKey already used with another payload: ${key}`);
      }

      const seq = state.records.length;
      const previousHash = seq === 0 ? GENESIS_HASH : state.records[seq - 1].entryHash;
      const entry = {
        seq,
        previousHash,
        record,
        entryHash: computeEntryHash(seq, previousHash, record),
      };
      state.records.push(entry);
      writeStateAtomic(this.filePath, state);
      return {
        status: "APPENDED",
        duplicate: false,
        record,
        entry,
        seq,
        previousHash,
        entryHash: entry.entryHash,
        count: state.records.length,
        head: entry.entryHash,
      };
    });
  }
}

/**
 * Persistent crash recovery for an atomic log.
 *
 * Atomic replace means a crash leaves either the previous complete file or a
 * temp file — never a half-written main file. Recovery removes orphan temp
 * files, verifies the committed chain, and returns CORRUPT (fail closed) if
 * the main file itself is damaged.
 */
export async function recoverAtomicLog(filePath, { keyRegistry = null, lockPath = null } = {}) {
  const lock = lockPath ?? `${filePath}.lock`;
  return withFileLock(lock, async () => {
    let cleaned = 0;
    try {
      const dir = dirname(filePath);
      const base = basename(filePath);
      for (const name of readdirSync(dir)) {
        if (name.startsWith(`.${base}.tmp.`)) {
          try { rmSync(join(dir, name), { force: true }); cleaned += 1; } catch {}
        }
      }
    } catch {}
    let state;
    try {
      state = readStateFile(filePath);
    } catch (error) {
      return {
        ok: false,
        status: error instanceof ExecutionTrustError ? error.code : "LOG_CORRUPT",
        cleanedTempFiles: cleaned,
        errors: [{ code: error instanceof ExecutionTrustError ? error.code : "LOG_CORRUPT", message: error instanceof Error ? error.message : String(error) }],
      };
    }
    const integrity = verifyEvidenceChain(state.records, {
      keyRegistry,
      requireSignatures: Boolean(keyRegistry),
    });
    if (!integrity.ok) {
      return { ok: false, status: "CORRUPT", cleanedTempFiles: cleaned, errors: integrity.errors };
    }
    return {
      ok: true,
      status: "RECOVERED",
      cleanedTempFiles: cleaned,
      count: integrity.count,
      head: integrity.head,
      records: state.records,
      canonical: canonicalJson({ protocol: LOG_PROTOCOL, records: state.records }),
    };
  });
}

/** Create a log reader/writer bound to a fixed key registry. */
export function openEvidenceLog(filePath, keyRegistry = null, options = {}) {
  const registry = keyRegistry instanceof KeyRegistry ? keyRegistry : keyRegistry ? KeyRegistry.fromJSON(keyRegistry) : null;
  return new AtomicEvidenceLog(filePath, { keyRegistry: registry, ...options });
}
