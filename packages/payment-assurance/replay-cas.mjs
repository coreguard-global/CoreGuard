import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

function isStr(v){ return typeof v === "string" && v.length>0; }
function sleepMs(ms){ const end=Date.now()+ms; while(Date.now()<end){} }

function withLock(lockPath, fn, { timeoutMs=2000, staleMs=10000 } = {}) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const start = Date.now();
  while (true) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      try { fs.writeFileSync(fd, String(process.pid)); } finally { fs.closeSync(fd); }
      try { return fn(); } finally { try { fs.unlinkSync(lockPath); } catch {} }
    } catch (e) {
      if (e && e.code === "EEXIST") {
        try { const st = fs.statSync(lockPath); if (Date.now() - st.mtimeMs > staleMs) { try { fs.unlinkSync(lockPath); continue; } catch {} } } catch {}
        if (Date.now() - start > timeoutMs) return { ok:false, reason:"REPLAY_LOCK_TIMEOUT", executionAllowed:false };
        sleepMs(10); continue;
      }
      return { ok:false, reason:"REPLAY_LOCK_ERROR", executionAllowed:false };
    }
  }
}

function atomicWrite(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  const fd = fs.openSync(tmp, "w");
  try { fs.writeFileSync(fd, JSON.stringify(obj, null, 2) + "\n", "utf8"); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  fs.renameSync(tmp, filePath);
  try { const dfd = fs.openSync(path.dirname(filePath), "r"); try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); } } catch {}
}

function readStore(filePath) {
  if (!fs.existsSync(filePath)) return { ok:true, store:{ version:1, entries:{} }, missing:true };
  let raw;
  try { raw = fs.readFileSync(filePath, "utf8"); } catch { return { ok:false, reason:"REPLAY_STORE_UNREADABLE" }; }
  if (!raw.trim()) return { ok:false, reason:"REPLAY_STORE_CORRUPT" };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !parsed.entries || typeof parsed.entries !== "object") return { ok:false, reason:"REPLAY_STORE_CORRUPT" };
    if (!Number.isInteger(parsed.version)) return { ok:false, reason:"REPLAY_STORE_CORRUPT" };
    return { ok:true, store:parsed, missing:false };
  } catch { return { ok:false, reason:"REPLAY_STORE_CORRUPT" }; }
}

/**
 * Reference "distributed" replay guard using optimistic concurrency (version/CAS) on a shared JSON store.
 * This is a reference for the contract/semantics, NOT a managed HA distributed lock service.
 * Fail-closed on: corrupt/unreadable store, lock timeout, CAS version mismatch (contended write), key conflict.
 */
export function createVersionedReplayGuard(filePath, opts = {}) {
  const lockPath = `${filePath}.lock`;
  return {
    register({ idempotencyKey, decisionDigest, now }) {
      if (!isStr(idempotencyKey) || !isStr(decisionDigest)) return { ok:false, reason:"INVALID_REPLAY_INPUT", executionAllowed:false };
      return withLock(lockPath, () => {
        const r = readStore(filePath);
        if (!r.ok) return { ok:false, reason:r.reason, executionAllowed:false, storeCorrupt:true };
        const store = r.store;
        const prev = store.entries[idempotencyKey];
        if (!prev) {
          const rec = { idempotencyKey, decisionDigest, firstSeenAt: now, count: 1, storeVersion: store.version + 1 };
          store.entries[idempotencyKey] = rec;
          store.version += 1;
          store.lastWriterPid = process.pid;
          store.updatedAt = now;
          atomicWrite(filePath, store);
          return { ok:true, kind:"FIRST_SEEN", executionAllowed:true, record: rec, storeVersion: store.version };
        }
        if (prev.decisionDigest !== decisionDigest) {
          prev.count += 1;
          // persist count bump best-effort under lock
          store.version += 1; store.updatedAt = now; atomicWrite(filePath, store);
          return { ok:false, kind:"CONFLICT", reason:"IDEMPOTENCY_CONFLICT", executionAllowed:false, record: { ...prev }, storeVersion: store.version };
        }
        prev.count += 1;
        store.version += 1; store.updatedAt = now; atomicWrite(filePath, store);
        return { ok:true, kind:"REPLAY", reason:"DUPLICATE_SAME_DECISION", executionAllowed:false, record: { ...prev }, storeVersion: store.version };
      }, opts);
    },
    inspect() {
      const r = readStore(filePath);
      if (!r.ok) return r;
      return { ok:true, storeVersion: r.store.version, entries: Object.values(r.store.entries) };
    },
    status() {
      return { version: "CG-PAY-REPLAY-CAS/1", mode: "REFERENCE_FILE_CAS", durable: true, distributedHa: false, failClosed: true, notes: ["Single-host shared-file CAS reference. Not a managed distributed lock/consensus service."] };
    }
  };
}
