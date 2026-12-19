/**
 * DETE Phase 2 — true multi-process tests (separate OS processes via
 * scripts/dete-worker.mjs) + simulated external executor semantics.
 * Expectations pinned from the design BEFORE running.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { openLedger, reserve, recordOutcome, reconcile, scanRecovery, executeWithCrashPoints } from "../../packages/agent-commerce/dete.mjs";
import { acquireLock, LockContentionError } from "../../packages/agent-commerce/dete-lock.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const WORKER = join(here, "../../scripts/dete-worker.mjs");
const fp = (s) => `sha256:${createHash("sha256").update(s, "utf8").digest("hex")}`;
const tmp = () => mkdtempSync(join(tmpdir(), "cg-dete-mp-"));

function runWorker(args) {
  const r = spawnSync(process.execPath, [WORKER, ...args], { encoding: "utf8", timeout: 120000 });
  let json = null;
  try { json = JSON.parse((r.stdout || "").trim().split("\n").pop()); } catch {}
  return { status: r.status, json, stderr: r.stderr };
}

test("MP1: two processes, same key — exactly one reservation lands", { concurrency: false }, async () => {
  const dir = tmp();
  try {
    const file = join(dir, "l.jsonl");
    const F = fp("same-request");
    // Launch both truly concurrently
    const procs = [0, 1].map(() => new Promise((resolve) => {
      const p = spawn(process.execPath, [WORKER, file, "op-race", F, "--hold-ms", "300", "--outcome", "executed"], { stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      p.stdout.on("data", (d) => { out += d; });
      p.on("close", (code) => { let j = null; try { j = JSON.parse(out.trim().split("\n").pop()); } catch {} resolve({ code, j, out }); });
    }));
    const results = await Promise.all(procs);
    const oks = results.filter((r) => r.j?.reserveOk === true).length;
    assert.equal(oks, 1, `exactly one winner expected, got ${JSON.stringify(results)}`);
    const ledger = openLedger(file);
    assert.equal(ledger.chainOk, true, "lock must serialize appends into a valid chain");
    assert.equal(ledger.records.filter((x) => x.opKey === "op-race" && x.type === "reserve").length, 1);
    assert.deepEqual(scanRecovery(ledger).confirmed_executed, ["op-race"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("MP2: many processes, distinct keys — all land, chain valid", () => {
  const dir = tmp();
  try {
    const file = join(dir, "l.jsonl");
    for (let i = 0; i < 6; i++) {
      const r = runWorker([file, `op-${i}`, fp(`req-${i}`), "--outcome", "executed"]);
      assert.equal(r.status, 0, `worker ${i}: ${r.stderr}`);
      assert.equal(r.json.reserveOk, true, `worker ${i}`);
    }
    const ledger = openLedger(file);
    assert.equal(ledger.chainOk, true);
    assert.equal(scanRecovery(ledger).confirmed_executed.length, 6);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("MP3: same key, different fingerprint across processes — one wins, other conflicts/duplicates", () => {
  const dir = tmp();
  try {
    const file = join(dir, "l.jsonl");
    const a = runWorker([file, "op-x", fp("A")]);
    const b = runWorker([file, "op-x", fp("B")]);
    assert.equal(a.json.reserveOk, true);
    assert.equal(b.json.reserveOk, false);
    assert.equal(b.json.code, "CONFLICT_FINGERPRINT");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("MP4: lock contention refuses within timeout; stale lock is stolen safely", () => {
  const dir = tmp();
  try {
    const lockFile = join(dir, "x.lock");
    const held = acquireLock(lockFile, { staleMs: 60000 });
    assert.throws(() => acquireLock(lockFile, { timeoutMs: 150, pollMs: 20, staleMs: 60000 }), LockContentionError);
    held.release();
    const again = acquireLock(lockFile, { timeoutMs: 1000 });
    again.release();
    // Stale: hand-craft an old heartbeat, acquisition must steal it
    writeFileSync(lockFile, JSON.stringify({ pid: 999999, acquiredAt: 0, heartbeat: 0 }));
    const stolen = acquireLock(lockFile, { timeoutMs: 2000, pollMs: 20, staleMs: 1000 });
    stolen.release();
    assert.equal(existsSync(lockFile), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("MP5: process dies holding lock after reserve → stale steal → recovery sees UNKNOWN, no dup effect", () => {
  const dir = tmp();
  try {
    const file = join(dir, "l.jsonl");
    const F = fp("die-after-reserve");
    const dead = runWorker([file, "op-die", F, "--crash-after-reserve"]);
    assert.equal(dead.status, 42, "worker must exit via crash path");
    // Lock file may linger with fresh heartbeat; staleMs in worker is 10s —
    // backdate it to simulate elapsed time, then a new process recovers.
    const lockFile = `${file}.lock`;
    try {
      const cur = JSON.parse(readFileSync(lockFile, "utf8"));
      writeFileSync(lockFile, JSON.stringify({ ...cur, heartbeat: Date.now() - 60000 }));
    } catch (e) {
      if (e?.code !== "ENOENT") throw e;
    }
    const ledger = openLedger(file);
    const scan = scanRecovery(ledger);
    assert.deepEqual(scan.unknown, ["op-die"], "reserved-but-no-outcome must classify unknown after restart");
    const retry = reserve(ledger, { opKey: "op-die", fingerprint: F, decision: "ALLOW" });
    assert.equal(retry.ok, false, "recovery must not re-reserve/re-execute");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/** Simulated external executor with its OWN durable state (separate file). */
function makeExternalExecutor(file, { idempotent }) {
  const load = () => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return {}; } };
  return {
    apply(opKey, payload) {
      const state = load();
      if (idempotent && state[opKey]) return { applied: false, deduped: true, count: state[opKey].count };
      const prev = state[opKey];
      const count = (prev?.count ?? 0) + 1;
      state[opKey] = { count, payload };
      writeFileSync(file, JSON.stringify(state));
      return { applied: true, deduped: false, count };
    },
    count(opKey) { return load()[opKey]?.count ?? 0; },
  };
}

test("EXT: crash after effect → UNKNOWN; retry-with-idempotency dedupes; without idempotency duplicates (measured)", () => {
  const dir = tmp();
  try {
    // --- idempotent downstream ---
    const file = join(dir, "l.jsonl");
    const extFile = join(dir, "ext.json");
    const ext = makeExternalExecutor(extFile, { idempotent: true });
    let ledger = openLedger(file);
    assert.throws(() => executeWithCrashPoints(ledger, {
      opKey: "pay-1", fingerprint: fp("pay-1"), decision: "ALLOW",
      effect: () => ext.apply("pay-1", "charge-10"),
      crashAt: "D_after_effect",
    }));
    assert.equal(ext.count("pay-1"), 1);
    ledger = openLedger(file);
    assert.deepEqual(scanRecovery(ledger).unknown, ["pay-1"]);
    // naive retry path (forbidden by protocol, modeled to measure): effect dedupes
    const again = ext.apply("pay-1", "charge-10");
    assert.equal(again.deduped, true);
    assert.equal(ext.count("pay-1"), 1, "idempotent downstream: still exactly one effect");
    // proper path: reconcile with evidence
    assert.equal(reconcile(ledger, { opKey: "pay-1", evidence: "ext-count=1", authorizedBy: "operator" }).ok, true);

    // --- non-idempotent downstream: duplicate effect is REAL (measured) ---
    const file2 = join(dir, "l2.jsonl");
    const ext2 = makeExternalExecutor(join(dir, "ext2.json"), { idempotent: false });
    let l2 = openLedger(file2);
    assert.throws(() => executeWithCrashPoints(l2, {
      opKey: "pay-2", fingerprint: fp("pay-2"), decision: "ALLOW",
      effect: () => ext2.apply("pay-2", "charge-10"),
      crashAt: "D_after_effect",
    }));
    assert.equal(ext2.count("pay-2"), 1);
    ext2.apply("pay-2", "charge-10"); // simulated unsafe retry
    assert.equal(ext2.count("pay-2"), 2, "non-idempotent downstream duplicates — DETE cannot prevent this");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("REC: reconciliation evidence matrix (confirmed / missing / conflicting / unauthorized)", () => {
  const dir = tmp();
  try {
    const file = join(dir, "l.jsonl");
    const ledger = openLedger(file);
    reserve(ledger, { opKey: "r1", fingerprint: fp("r1"), decision: "ALLOW" });
    // reserved-only (uncertain): reconcile without evidence refuses
    assert.equal(reconcile(ledger, { opKey: "r1" }).ok, false);
    assert.equal(reconcile(ledger, { opKey: "r1", evidence: "ext-says-executed" }).ok, false, "authorizer required");
    assert.equal(reconcile(ledger, { opKey: "r1", evidence: "ext-says-executed", authorizedBy: "ops" }).ok, true);
    // duplicate reconciliation refuses (terminal)
    assert.equal(reconcile(ledger, { opKey: "r1", evidence: "again", authorizedBy: "ops" }).ok, false);
    // wrong identity refuses
    assert.equal(reconcile(ledger, { opKey: "ghost", evidence: "x", authorizedBy: "ops" }).ok, false);
    // executed ops are not reconcilable
    reserve(ledger, { opKey: "r2", fingerprint: fp("r2"), decision: "ALLOW" });
    recordOutcome(ledger, { opKey: "r2", outcome: "executed" });
    assert.equal(reconcile(ledger, { opKey: "r2", evidence: "x", authorizedBy: "ops" }).ok, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
