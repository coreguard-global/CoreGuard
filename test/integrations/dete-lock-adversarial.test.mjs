/**
 * DETE Phase 2.1 — adversarial lock review (real OS processes).
 * Expectations are derived from the lock design BEFORE running each scenario.
 * Failures here are findings, not bugs to silence.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { openLedger, scanRecovery } from "../../packages/agent-commerce/dete.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const WORKER = join(here, "../../scripts/dete-lock-attacker.mjs");
const fp = (s) => `sha256:${createHash("sha256").update(s, "utf8").digest("hex")}`;
const tmp = () => mkdtempSync(join(tmpdir(), "cg-dete-adv-"));
const run = (args) => {
  const r = spawnSync(process.execPath, [WORKER, ...args], { encoding: "utf8", timeout: 120000 });
  const lines = (r.stdout || "").trim().split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return { raw: l }; } });
  return { status: r.status, lines, stderr: r.stderr };
};
const spawnAsync = (args) => new Promise((resolve) => {
  const p = spawn(process.execPath, [WORKER, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  p.stdout.on("data", (d) => { out += d; });
  p.on("close", (code) => resolve({ code, lines: out.trim().split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return { raw: l }; } }) }));
});

test("A1: stale owner resumes after steal — its outcome write must be FENCED (Phase 2.2)", async () => {
  const dir = tmp();
  try {
    const ledgerFile = join(dir, "l.jsonl");
    const lockFile = `${ledgerFile}.lock`;
    const F = fp("adv-A1");
    const owner = spawnAsync(["hold-pause", ledgerFile, lockFile, "op-a1", F, "3500", "executed"]);
    // wait until owner reserved, then steal after staleMs (1s) with a second process
    await new Promise((r) => setTimeout(r, 1800));
    const thief = run(["race", ledgerFile, lockFile, "op-a1", F, "0"]);
    const ownerRes = await owner;
    const ledger = openLedger(ledgerFile);
    const recs = ledger.records.filter((x) => x.opKey === "op-a1");
    const summary = {
      thief: thief.lines,
      owner: ownerRes.lines,
      chainOk: ledger.chainOk,
      records: recs.map((r) => `${r.seq}:${r.type}:${r.state}:e${r.epoch ?? "-"}`),
      scan: scanRecovery(ledger),
    };
    console.log("A1_OBSERVED " + JSON.stringify(summary));
    // Fencing: exactly one reserve, chain intact, and the stale owner's
    // resumed write must have been refused (LOCK_LOST_FENCED) — nothing
    // appended by the displaced epoch after the steal.
    assert.equal(recs.filter((r) => r.type === "reserve").length, 1, "duplicate reservation must never land");
    assert.equal(ledger.chainOk, true, "chain must remain valid — no interleaved stale append");
    const ownerOutcome = (ownerRes.lines || []).find((l) => l.step === "resumed-outcome");
    assert.equal(ownerOutcome?.ok, false, "stale owner outcome write must be fenced");
    assert.equal(ownerOutcome?.code, "LOCK_LOST_FENCED");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("A2: simultaneous stale-steal race — at most one winner holds afterwards", async () => {
  const dir = tmp();
  try {
    const ledgerFile = join(dir, "l.jsonl");
    const lockFile = `${ledgerFile}.lock`;
    const F = fp("adv-A2");
    // Plant a stale lock (dead pid, ancient heartbeat)
    writeFileSync(lockFile, JSON.stringify({ pid: 999999, acquiredAt: 0, heartbeat: 0 }));
    const results = await Promise.all([
      spawnAsync(["race", ledgerFile, lockFile, "op-a2", F, "0"]),
      spawnAsync(["race", ledgerFile, lockFile, "op-a2", F, "0"]),
      spawnAsync(["race", ledgerFile, lockFile, "op-a2", F, "0"]),
    ]);
    const winners = results.filter((r) => r.lines.some((l) => l.reserveOk === true)).length;
    console.log("A2_OBSERVED " + JSON.stringify(results.map((r) => r.lines)));
    assert.equal(winners, 1, "exactly one stealer may win the reservation");
    const ledger = openLedger(ledgerFile);
    assert.equal(ledger.chainOk, true);
    assert.equal(ledger.records.filter((x) => x.type === "reserve").length, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("A3: heartbeat holder vs contender — live heartbeat must never be stolen", async () => {
  const dir = tmp();
  try {
    const ledgerFile = join(dir, "l.jsonl");
    const lockFile = `${ledgerFile}.lock`;
    const holder = spawnAsync(["holder", ledgerFile, lockFile, "2500"]);
    holder.then((r) => console.log("A3_HOLDER_FULL " + JSON.stringify(r)));
    await new Promise((r) => setTimeout(r, 400));
    // Contender with short timeout must refuse while holder heartbeats (staleMs=800 in worker)
    const contender = spawnSync(process.execPath, ["-e", `
      import("./packages/agent-commerce/dete-lock.mjs").then(({acquireLock})=>{
        try{ const l=acquireLock(${JSON.stringify(lockFile)},{timeoutMs:600,pollMs:20,staleMs:800}); l.release(); console.log("ACQUIRED"); }
        catch(e){ console.log("REFUSED:"+e.constructor.name); }
      }).catch(e=>{console.log("ERR:"+e.message)});
    `], { cwd: join(here, "../.."), encoding: "utf8", timeout: 60000 });
    const holderRes = await holder;
    console.log("A3_OBSERVED contender=" + contender.stdout.trim() + " holder=" + JSON.stringify(holderRes.lines));
    assert.match(contender.stdout, /REFUSED/, "live-heartbeat lock must not be stealable");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("A4: ownership-checked release never deletes another owner's lock; PID-reuse safety is pid-only", () => {
  const dir = tmp();
  try {
    const lockFile = join(dir, "x.lock");
    // Simulate foreign owner file
    writeFileSync(lockFile, JSON.stringify({ pid: 424242, acquiredAt: 1, heartbeat: Date.now() }));
    // Our release() only unlinks when pid matches ours (this process) — foreign file must survive a foreign release attempt.
    // Exercised indirectly: acquire must refuse (fresh heartbeat), and file remains the foreign owner's.
    const { spawnSync: ss } = { spawnSync };
    const r = ss(process.execPath, ["-e", `
      import("./packages/agent-commerce/dete-lock.mjs").then(({acquireLock})=>{
        const l=acquireLock(${JSON.stringify(lockFile)},{timeoutMs:300,pollMs:20,staleMs:60000});
        console.log("ACQUIRED_UNEXPECTED");
      }).catch(e=>console.log("REFUSED"));
    `], { cwd: join(here, "../.."), encoding: "utf8", timeout: 60000 });
    assert.match(r.stdout, /REFUSED/);
    const surviving = JSON.parse(readFileSync(lockFile, "utf8"));
    assert.equal(surviving.pid, 424242, "foreign lock file must be untouched");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
