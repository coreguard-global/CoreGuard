// Append-only JSONL audit sink for the local reference. The caller owns the
// path and its access controls. This is local evidence, not a tamper-evident
// production audit service.
//
// P0 hardening: validate + append happen under one cross-process same-inode
// POSIX flock (with the execution-trust directory fallback where flock is not
// available). The lock file is persistent and is never unlinked.
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeSync,
} from "node:fs";
import path from "node:path";

import { withFileLockSync } from "../../packages/execution-trust/lock.mjs";
import { KmsReferenceError } from "./provider-interface.mjs";

function parseAuditLines(raw) {
  const events = [];
  for (const line of raw.split("\n")) {
    if (!line) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      throw new KmsReferenceError("AUDIT_LOG_CORRUPT", "audit log contains invalid JSON");
    }
  }
  return events;
}

export function createJsonlAuditSink(filePath, { validate = null, lockPath = null, timeoutMs = 10_000 } = {}) {
  if (typeof filePath !== "string" || filePath.length === 0) throw new TypeError("audit filePath required");
  if (validate !== null && typeof validate !== "function") throw new TypeError("audit validate must be a function");
  if (lockPath !== null && (typeof lockPath !== "string" || lockPath.length === 0)) throw new TypeError("audit lockPath must be a non-empty string or null");
  const effectiveLockPath = lockPath ?? `${filePath}.lock`;
  return (event) => {
    if (event === null || typeof event !== "object" || Array.isArray(event)) {
      throw new KmsReferenceError("AUDIT_EVENT_INVALID", "audit event must be an object");
    }
    let line;
    try {
      line = JSON.stringify(event);
    } catch {
      throw new KmsReferenceError("AUDIT_EVENT_INVALID", "audit event is not JSON-serializable");
    }
    if (typeof line !== "string") throw new KmsReferenceError("AUDIT_EVENT_INVALID", "audit event is not JSON-serializable");
    return withFileLockSync(effectiveLockPath, () => {
      const existing = readAuditLog(filePath); // fail closed before append if existing log is corrupt
      if (validate) {
        let verdict;
        try {
          verdict = validate(event, existing);
        } catch {
          throw new KmsReferenceError("AUDIT_EVENT_REJECTED", "audit validator rejected the event");
        }
        if (verdict === false || (verdict && typeof verdict === "object" && verdict.ok === false)) {
          throw new KmsReferenceError("AUDIT_EVENT_REJECTED", "audit validator rejected the event");
        }
      }
      mkdirSync(path.dirname(filePath), { recursive: true });
      const fd = openSync(filePath, "a", 0o600);
      try {
        writeSync(fd, line + "\n");
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      return event;
    }, { timeoutMs });
  };
}

export function readAuditLog(filePath) {
  if (!existsSync(filePath)) return [];
  return parseAuditLines(readFileSync(filePath, "utf8"));
}
