/**
 * DETE single-writer lock v3 (Phase 2.2) — atomic takeover protocol.
 *
 * Why v2 failed adversarial review: contenders could `wx`-create a fresh
 * lock in the window between a stale rename-aside and the winner's create,
 * admitting two owners (measured A2/A3/MP1 failures).
 *
 * v3 takeover (single-winner by construction):
 *   1. Read + double-check staleness (heartbeat stable across two reads).
 *   2. Atomically claim the takeover slot with linkSync(lockFile, claim)
 *      semantics via an exclusive-create *claim file* that embeds the
 *      displaced token: only one contender can create `lockFile.claim`
 *      naming a given displaced token. Losers see EEXIST and back off.
 *   3. The claim winner unlinks the stale lock and wx-creates its own;
 *      any other creator racing that create loses by EEXIST.
 *   4. Fencing: every ledger append re-validates {token, epoch} via
 *      assertOwned() inside the append boundary; records carry both.
 *   Epoch = displaced epoch + 1 (monotonic per lock path).
 *
 * Limits (stated): same-host filesystem only; cooperative writers only;
 * wall-clock staleness; a writer ignoring the lock can corrupt the ledger
 * (detected by chain verification, not prevented). PID is informational
 * only — ownership is the random token; release compares tokens.
 */
import { openSync, writeSync, closeSync, readFileSync, unlinkSync, renameSync, existsSync, ftruncateSync, linkSync } from "node:fs";
import { randomBytes } from "node:crypto";

export class LockContentionError extends Error {}
export class LockLostError extends Error {}

function readLock(lockFile) {
  try { return JSON.parse(readFileSync(lockFile, "utf8")); } catch { return null; }
}
const sleepSpin = (ms) => { const until = Date.now() + ms; while (Date.now() < until) {} };

export function acquireLock(lockFile, { timeoutMs = 5000, pollMs = 25, staleMs = 30000, now = () => Date.now() } = {}) {
  const deadline = now() + timeoutMs;
  for (;;) {
    const ts = now();
    // Fast path: exclusive create.
    try {
      const token = randomBytes(16).toString("hex");
      const fd = openSync(lockFile, "wx");
      writeSync(fd, JSON.stringify({ token, epoch: 0, pid: process.pid, acquiredAt: ts, heartbeat: ts }));
      return makeHandle(lockFile, token, 0, fd, now);
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    const holder = readLock(lockFile);
    if (!holder) {
      if (now() >= deadline) throw new LockContentionError(`DETE lock held: ${lockFile}`);
      continue; // vanished between create-attempt and read: retry create
    }
    const fresh = typeof holder.heartbeat === "number" && ts - holder.heartbeat <= staleMs;
    if (fresh) {
      if (now() >= deadline) throw new LockContentionError(`DETE lock held: ${lockFile}`);
      sleepSpin(Math.min(pollMs, Math.max(0, deadline - now())));
      continue;
    }
    // Stale candidate: claim the takeover slot atomically. The claim file
    // name binds the displaced token — at most one contender creates it.
    const claimFile = `${lockFile}.claim-${holder.token}`;
    try {
      const cfd = openSync(claimFile, "wx");
      writeSync(cfd, JSON.stringify({ by: process.pid, at: ts }));
      closeSync(cfd);
    } catch (e) {
      if (e.code === "EEXIST") {
        if (now() >= deadline) throw new LockContentionError(`DETE lock held: ${lockFile}`);
        sleepSpin(pollMs);
        continue; // another contender owns this takeover
      }
      throw e;
    }
    try {
      // Re-read: displaced lock must still be the same stale one.
      const again = readLock(lockFile);
      if (!again || again.token !== holder.token) continue; // changed under us; loop
      if (typeof again.heartbeat === "number" && now() - again.heartbeat <= staleMs) continue; // revived
      // Remove the stale lock (token-checked), then create ours wx.
      try { unlinkSync(lockFile); } catch {}
      const epoch = (typeof holder.epoch === "number" ? holder.epoch : 0) + 1;
      const token = randomBytes(16).toString("hex");
      try {
        const fd = openSync(lockFile, "wx");
        writeSync(fd, JSON.stringify({ token, epoch, pid: process.pid, acquiredAt: now(), heartbeat: now() }));
        const mine = readLock(lockFile);
        if (!mine || mine.token !== token) {
          try { closeSync(fd); } catch {}
          continue;
        }
        return makeHandle(lockFile, token, epoch, fd, now);
      } catch (e) {
        if (e.code === "EEXIST") continue; // lost create race; loop contends normally
        throw e;
      }
    } finally {
      try { unlinkSync(claimFile); } catch {}
    }
  }
}

function makeHandle(lockFile, token, epoch, fd, now) {
  return {
    path: lockFile,
    token,
    epoch,
    heartbeat() {
      try {
        const payload = JSON.stringify({ token, epoch, pid: process.pid, acquiredAt: now(), heartbeat: now() });
        ftruncateSync(fd, 0);
        writeSync(fd, payload, 0);
      } catch { /* stolen */ }
    },
    assertOwned() {
      const cur = readLock(lockFile);
      if (!cur || cur.token !== token || cur.epoch !== epoch) {
        throw new LockLostError(`DETE lock lost (epoch ${epoch} displaced)`);
      }
      return true;
    },
    release() {
      try {
        const cur = readLock(lockFile);
        if (cur && cur.token === token) unlinkSync(lockFile);
      } catch { /* already gone */ }
      try { closeSync(fd); } catch {}
    },
  };
}

export function withLock(lockFile, fn, opts) {
  const lock = acquireLock(lockFile, opts);
  try { return fn(lock); } finally { lock.release(); }
}
