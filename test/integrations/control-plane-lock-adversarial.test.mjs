import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, openSync, writeFileSync, closeSync, utimesSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createControlPlane } from "../../packages/agent-commerce/control-plane.mjs";

test("P0 adversarial: lock release does not remove a lock owned by another token", () => {
  const dir = mkdtempSync(join(tmpdir(), "cgcp-lock-"));
  try {
    const storePath = join(dir, "cp.json");
    const cp = createControlPlane({ storePath, create: true, lockTimeoutMs: 200, staleLockMs: 60000 });
    cp.upsertAgent({ id: "seed", name: "Seed", status: "active" });
    const lockPath = storePath + ".lock";
    // Simulate foreign lock file (different ownerToken) that is fresh
    const fd = openSync(lockPath, "wx");
    try { writeFileSync(fd, JSON.stringify({ pid: 999999, at: Date.now(), ownerToken: "foreign-token" })); }
    finally { closeSync(fd); }
    // mutate should wait/timeout because lock is fresh and owned by someone else (pid may be dead but age is fresh)
    assert.throws(() => {
      const cp2 = createControlPlane({ storePath, create: false, lockTimeoutMs: 100, staleLockMs: 60000 });
      cp2.upsertAgent({ id: "x", name: "X", status: "active" });
    }, (e) => e && e.code === "STORE_LOCKED");
    // foreign lock should still exist (not deleted by us)
    assert.equal(existsSync(lockPath), true);
    const lock = JSON.parse(readFileSync(lockPath, "utf8"));
    assert.equal(lock.ownerToken, "foreign-token");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("P0 adversarial: stale lock break respects live-pid guard (age alone not enough)", () => {
  const dir = mkdtempSync(join(tmpdir(), "cgcp-livepid-"));
  try {
    const storePath = join(dir, "cp.json");
    const cp = createControlPlane({ storePath, create: true, lockTimeoutMs: 200, staleLockMs: 50 });
    cp.upsertAgent({ id: "seed", name: "Seed", status: "active" });
    const lockPath = storePath + ".lock";
    // Lock owned by current process (alive) but very old mtime
    const fd = openSync(lockPath, "wx");
    try { writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() - 999999, ownerToken: "mine" })); }
    finally { closeSync(fd); }
    const old = new Date(Date.now() - 999999);
    utimesSync(lockPath, old, old);
    // Should NOT break because pid is alive; should timeout as STORE_LOCKED
    assert.throws(() => {
      const cp2 = createControlPlane({ storePath, create: false, lockTimeoutMs: 150, staleLockMs: 50 });
      cp2.upsertAgent({ id: "x", name: "X", status: "active" });
    }, (e) => e && e.code === "STORE_LOCKED");
    assert.equal(existsSync(lockPath), true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
