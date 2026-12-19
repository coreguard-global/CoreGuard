#!/usr/bin/env node
// Adversarial lock worker (Phase 2.1). Modes:
//   hold-pause <ledger> <lock> <opKey> <fphex> <pauseMs> <outcome>
//     acquire, reserve, pause WITHOUT heartbeat (simulating a hung owner),
//     then resume and attempt outcome write (stale-owner write attempt).
//   race <ledger> <lock> <opKey> <fphex> <holdMs>
//     acquire (stealing if stale), hold briefly, reserve, outcome executed.
//   holder <ledger> <lock> <holdMs>   acquire + heartbeat loop, then exit
import { createHash } from "node:crypto";
import { openLedger, reserve, recordOutcome } from "../packages/agent-commerce/dete.mjs";
import { acquireLock, LockLostError } from "../packages/agent-commerce/dete-lock.mjs";

const [mode, ledgerFile, lockFile, opKey, fp, a, b] = process.argv.slice(2);
const sleep = (ms) => { const t = Date.now(); while (Date.now() - t < ms) {} };
const out = (o) => process.stdout.write(JSON.stringify({ pid: process.pid, mode, ...o }) + "\n");

if (mode === "hold-pause") {
  const lock = acquireLock(lockFile, { timeoutMs: 10000, staleMs: 1000 });
  const ledger = openLedger(ledgerFile, { lock });
  const r = reserve(ledger, { opKey, fingerprint: fp, decision: "ALLOW" });
  out({ step: "reserved", ok: r.ok, epoch: lock.epoch });
  sleep(Number(a)); // NO heartbeat: lock goes stale while we are paused
  let o;
  try { o = recordOutcome(ledger, { opKey, outcome: b || "executed" }); }
  catch (e) { o = { ok: false, code: e instanceof LockLostError ? "LOCK_LOST_FENCED" : e.message }; }
  out({ step: "resumed-outcome", ok: o.ok, code: o.code ?? null });
  lock.release();
} else if (mode === "race") {
  const lock = acquireLock(lockFile, { timeoutMs: 15000, pollMs: 10, staleMs: 800 });
  const ledger = openLedger(ledgerFile, { lock });
  const r = reserve(ledger, { opKey, fingerprint: fp, decision: "ALLOW" });
  const o = r.ok ? recordOutcome(ledger, { opKey, outcome: "executed" }) : null;
  out({ step: "done", reserveOk: r.ok, code: r.code ?? null, outcomeOk: o?.ok ?? null });
  lock.heartbeat();
  lock.release();
} else if (mode === "holder") {
  const lock = acquireLock(lockFile, { timeoutMs: 10000, staleMs: 1000 });
  const end = Date.now() + Number(opKey); // holder mode: <holdMs> arrives in the opKey slot
  out({ step: "acquired" });
  while (Date.now() < end) { lock.heartbeat(); sleep(100); }
  out({ step: "releasing" });
  lock.release();
} else {
  console.error("unknown mode");
  process.exit(2);
}
