/**
 * Cross-process lock for the atomic evidence log.
 *
 * POSIX: a persistent lock file is held with fcntl.flock(LOCK_EX) inside a
 * small Python helper. The lock path is never unlinked, so every waiter locks
 * the same inode; parent death closes stdin and the kernel releases the lock.
 *
 * Fallback (e.g. Windows/Python unavailable): an atomic mkdir lock directory
 * with owner token + same-inode stale recovery. Both paths provide mutual
 * exclusion; the fallback never removes a lock it did not create.
 */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  writeSync,
  fsyncSync,
  readFileSync,
  readSync,
  statSync,
  renameSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ExecutionTrustError } from "./crypto.mjs";

const HELPER = fileURLToPath(new URL("../../implementations/python/execution_trust_flock.py", import.meta.url));

function resolvePythonCandidates() {
  if (process.env.COREGUARD_PYTHON) return [process.env.COREGUARD_PYTHON];
  return process.platform === "win32" ? ["python", "python3"] : ["python3", "python"];
}

function waitForFlock(child, timeoutMs) {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill("SIGKILL"); } catch {}
      const error = new Error("flock helper timeout");
      error.code = "LOCK_TIMEOUT";
      reject(error);
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      child.stdout?.removeAllListeners();
      child.stderr?.removeAllListeners();
      child.removeAllListeners();
    };
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.stderr?.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    child.stdout?.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
      if (!settled && stdout.includes("LOCKED\n")) {
        settled = true;
        clearTimeout(timer);
        resolve({ stderr: () => stderr });
      }
    });
    child.on("exit", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`flock helper exited early (${code}): ${stderr.trim()}`));
    });
  });
}

async function tryFlock(lockPath, timeoutMs, python) {
  const child = spawn(python, [HELPER, lockPath], { stdio: ["pipe", "pipe", "pipe"] });
  try {
    await waitForFlock(child, timeoutMs);
  } catch (error) {
    try { child.kill("SIGKILL"); } catch {}
    throw error;
  }
  let released = false;
  return {
    kind: "flock",
    lockPath,
    async release() {
      if (released) return;
      released = true;
      await new Promise((resolve) => {
        const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} resolve(); }, 2000);
        child.once("exit", () => { clearTimeout(timer); resolve(); });
        try { child.stdin.write("UNLOCK\n"); child.stdin.end(); } catch { try { child.kill("SIGKILL"); } catch {} }
      });
    },
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquireDirectoryLock(lockPath, { timeoutMs = 10_000, staleMs = 30_000 } = {}) {
  const dir = `${lockPath}.d`;
  const ownerFile = join(dir, "owner.json");
  const token = `${process.pid}-${randomBytes(12).toString("hex")}`;
  const started = Date.now();
  mkdirSync(dirname(dir), { recursive: true });

  while (true) {
    try {
      mkdirSync(dir, { recursive: false, mode: 0o700 });
      const fd = openSync(ownerFile, "wx", 0o600);
      try {
        writeSync(fd, JSON.stringify({ token, pid: process.pid, acquiredAt: Date.now() }));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      const heldStat = statSync(dir);
      let released = false;
      return {
        kind: "directory",
        lockPath,
        async release() {
          if (released) return;
          released = true;
          try {
            const current = statSync(dir);
            if (current.ino !== heldStat.ino || current.dev !== heldStat.dev) return;
            const owner = JSON.parse(readFileSync(ownerFile, "utf8"));
            if (owner.token !== token) return;
          } catch {
            return;
          }
          try { rmSync(dir, { recursive: true, force: true }); } catch {}
        },
      };
    } catch (error) {
      if (!error || error.code !== "EEXIST") {
        throw new ExecutionTrustError("LOCK_ERROR", error instanceof Error ? error.message : String(error));
      }
      try {
        const stat = statSync(dir);
        const owner = existsSync(ownerFile) ? JSON.parse(readFileSync(ownerFile, "utf8")) : null;
        const ownerAlive = owner && Number.isInteger(owner.pid) ? (() => {
          try { process.kill(owner.pid, 0); return true; } catch { return false; }
        })() : false;
        const old = Date.now() - stat.mtimeMs > staleMs;
        const orphaned = !existsSync(ownerFile) && Date.now() - stat.mtimeMs > 2000;
        if ((old && !ownerAlive) || orphaned) {
          // Same-inode stale recovery: only rename the directory we inspected.
          const current = statSync(dir);
          if (current.ino === stat.ino && current.dev === stat.dev) {
            const stale = join(dirname(dir), `.stale-${lockPath.split(/[\\/]/).pop()}-${token}`);
            try { renameSync(dir, stale); rmSync(stale, { recursive: true, force: true }); } catch {}
          }
          continue;
        }
      } catch {}
      if (Date.now() - started > timeoutMs) {
        throw new ExecutionTrustError("LOCK_TIMEOUT", `could not acquire lock within ${timeoutMs}ms`);
      }
      await sleep(10);
    }
  }
}

/**
 * Acquire the cross-process lock. Returns { kind, lockPath, release }.
 * Callers MUST release in a finally block.
 */
export async function acquireFileLock(lockPath, { timeoutMs = 10_000, staleMs = 30_000 } = {}) {
  mkdirSync(dirname(lockPath), { recursive: true });
  const requireFlock = process.env.COREGUARD_REQUIRE_FLOCK === "1";
  if (process.platform !== "win32") {
    let lastError = null;
    for (const python of resolvePythonCandidates()) {
      try {
        return await tryFlock(lockPath, timeoutMs, python);
      } catch (error) {
        lastError = error;
        const code = error && typeof error === "object" ? error.code : null;
        if (code === "ENOENT") continue;
        if (code === "LOCK_TIMEOUT") {
          throw new ExecutionTrustError("LOCK_TIMEOUT", `could not acquire flock within ${timeoutMs}ms`);
        }
        // A helper that started but exited early may mean fcntl is unavailable;
        // fall through to the atomic directory lock unless flock is required.
        break;
      }
    }
    if (requireFlock) {
      throw new ExecutionTrustError(
        "FLOCK_REQUIRED",
        lastError ? lastError.message : "flock helper unavailable and COREGUARD_REQUIRE_FLOCK=1"
      );
    }
  } else if (requireFlock) {
    throw new ExecutionTrustError("FLOCK_REQUIRED", "flock is not available on this platform");
  }
  return acquireDirectoryLock(lockPath, { timeoutMs, staleMs });
}

export async function withFileLock(lockPath, fn, options = {}) {
  const lock = await acquireFileLock(lockPath, options);
  try {
    return await fn(lock);
  } finally {
    await lock.release();
  }
}

// ---------------------------------------------------------------------------
// Synchronous lock API for synchronous local-reference stores (same helper,
// same persistent lock-file inode). The helper process holds flock; this
// process waits on the helper's stdout pipe with Atomics.wait so the event
// loop is not needed. Parent death closes stdin and the kernel releases flock.
// ---------------------------------------------------------------------------

const SYNC_WAIT = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms) {
  Atomics.wait(SYNC_WAIT, 0, 0, ms);
}

function readPipeSync(fd, timeoutAt, marker = null) {
  const buf = Buffer.alloc(1024);
  let out = "";
  for (;;) {
    try {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) return { eof: true, out };
      out += buf.subarray(0, n).toString("utf8");
      if (marker !== null && out.includes(marker)) return { eof: false, out };
      if (marker === null) continue;
    } catch (error) {
      if (error?.code !== "EAGAIN") throw error;
    }
    if (Date.now() > timeoutAt) return { timeout: true, out };
    sleepSync(2);
  }
}

function tryFlockSync(lockPath, timeoutMs, python) {
  const child = spawn(python, [HELPER, lockPath], { stdio: ["pipe", "pipe", "pipe"] });
  child.on("error", () => {});
  if (!child.pid) {
    try { child.kill("SIGKILL"); } catch {}
    const error = new Error("flock helper unavailable");
    error.code = "ENOENT";
    throw error;
  }
  const outFd = child.stdout?._handle?.fd;
  const inFd = child.stdin?._handle?.fd;
  if (!Number.isInteger(outFd) || !Number.isInteger(inFd)) {
    try { child.kill("SIGKILL"); } catch {}
    throw new ExecutionTrustError("LOCK_ERROR", "flock helper pipes unavailable");
  }
  const ready = readPipeSync(outFd, Date.now() + timeoutMs, "LOCKED\n");
  if (!ready.out.includes("LOCKED\n")) {
    try { child.kill("SIGKILL"); } catch {}
    if (ready.timeout) {
      const error = new Error("flock helper timeout");
      error.code = "LOCK_TIMEOUT";
      throw error;
    }
    const error = new Error("flock helper exited early");
    error.code = "LOCK_HELPER_FAILED";
    throw error;
  }
  let released = false;
  const releaseSync = () => {
    if (released) return;
    released = true;
    try { writeSync(inFd, "UNLOCK\n"); } catch { /* helper may already be gone */ }
    const done = readPipeSync(outFd, Date.now() + 2000, null);
    if (!done.eof) { try { child.kill("SIGKILL"); } catch {} }
    try { child.stdout?.destroy(); child.stderr?.destroy(); child.stdin?.destroy(); child.unref(); } catch {}
  };
  return {
    kind: "flock",
    lockPath,
    releaseSync,
    async release() { releaseSync(); },
  };
}

function acquireDirectoryLockSync(lockPath, { timeoutMs = 10_000, staleMs = 30_000 } = {}) {
  const dir = `${lockPath}.d`;
  const ownerFile = join(dir, "owner.json");
  const token = `${process.pid}-${randomBytes(12).toString("hex")}`;
  const started = Date.now();
  mkdirSync(dirname(dir), { recursive: true });
  for (;;) {
    try {
      mkdirSync(dir, { recursive: false, mode: 0o700 });
      const fd = openSync(ownerFile, "wx", 0o600);
      try {
        writeSync(fd, JSON.stringify({ token, pid: process.pid, acquiredAt: Date.now() }));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      const heldStat = statSync(dir);
      let released = false;
      const releaseSync = () => {
        if (released) return;
        released = true;
        try {
          const current = statSync(dir);
          if (current.ino !== heldStat.ino || current.dev !== heldStat.dev) return;
          const owner = JSON.parse(readFileSync(ownerFile, "utf8"));
          if (owner.token !== token) return;
        } catch { return; }
        try { rmSync(dir, { recursive: true, force: true }); } catch {}
      };
      return { kind: "directory", lockPath, releaseSync, async release() { releaseSync(); } };
    } catch (error) {
      if (!error || error.code !== "EEXIST") {
        throw new ExecutionTrustError("LOCK_ERROR", error instanceof Error ? error.message : String(error));
      }
      try {
        const stat = statSync(dir);
        const owner = existsSync(ownerFile) ? JSON.parse(readFileSync(ownerFile, "utf8")) : null;
        const ownerAlive = owner && Number.isInteger(owner.pid) ? (() => {
          try { process.kill(owner.pid, 0); return true; } catch { return false; }
        })() : false;
        const old = Date.now() - stat.mtimeMs > staleMs;
        const orphaned = !existsSync(ownerFile) && Date.now() - stat.mtimeMs > 2000;
        if ((old && !ownerAlive) || orphaned) {
          const current = statSync(dir);
          if (current.ino === stat.ino && current.dev === stat.dev) {
            const stale = join(dirname(dir), `.stale-${lockPath.split(/[\\/]/).pop()}-${token}`);
            try { renameSync(dir, stale); rmSync(stale, { recursive: true, force: true }); } catch {}
          }
          continue;
        }
      } catch {}
      if (Date.now() - started > timeoutMs) {
        throw new ExecutionTrustError("LOCK_TIMEOUT", `could not acquire lock within ${timeoutMs}ms`);
      }
      sleepSync(10);
    }
  }
}

/** Synchronous same-inode flock lock for synchronous stores. */
export function acquireFileLockSync(lockPath, { timeoutMs = 10_000, staleMs = 30_000 } = {}) {
  mkdirSync(dirname(lockPath), { recursive: true });
  const requireFlock = process.env.COREGUARD_REQUIRE_FLOCK === "1";
  if (process.platform !== "win32") {
    let lastError = null;
    for (const python of resolvePythonCandidates()) {
      try {
        return tryFlockSync(lockPath, timeoutMs, python);
      } catch (error) {
        lastError = error;
        const code = error && typeof error === "object" ? error.code : null;
        if (code === "ENOENT") continue;
        if (code === "LOCK_TIMEOUT") {
          throw new ExecutionTrustError("LOCK_TIMEOUT", `could not acquire flock within ${timeoutMs}ms`);
        }
        break;
      }
    }
    if (requireFlock) {
      throw new ExecutionTrustError(
        "FLOCK_REQUIRED",
        lastError ? lastError.message : "flock helper unavailable and COREGUARD_REQUIRE_FLOCK=1"
      );
    }
  } else if (requireFlock) {
    throw new ExecutionTrustError("FLOCK_REQUIRED", "flock is not available on this platform");
  }
  return acquireDirectoryLockSync(lockPath, { timeoutMs, staleMs });
}

export function withFileLockSync(lockPath, fn, options = {}) {
  const lock = acquireFileLockSync(lockPath, options);
  try {
    return fn(lock);
  } finally {
    lock.releaseSync();
  }
}
