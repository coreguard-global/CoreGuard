#!/usr/bin/env node
// Crash-boundary worker (Phase 2.3). Modes kill the process at exact points:
//   reserve-crash <ledger> <lock> <op> <fp> <point>
//     points: before-reserve | after-reserve-before-effect | during-append(approx: after write, before fsync via env hook not available -> simulated by kill after reserve returns but before outcome)
//   takeover-holder <ledger> <lock> <ms>   acquire + heartbeat loop (victim)
//   takeover-stealer <ledger> <lock> <op> <fp>  acquire (steal if stale) + reserve
import { createHash } from "node:crypto";
import { openLedger, reserve, recordOutcome } from "../packages/agent-commerce/dete.mjs";
import { acquireLock } from "../packages/agent-commerce/dete-lock.mjs";

const [mode, ledgerFile, lockFile, opKey, fp, a] = process.argv.slice(2);
const out = (o) => process.stdout.write(JSON.stringify({ pid: process.pid, mode, ...o }) + "\n");
const die = (pt) => { out({ step: "dying", point: pt }); process.exit(42); };

if (mode === "reserve-crash") {
  const lock = acquireLock(lockFile, { timeoutMs: 10000, staleMs: 1000 });
  const ledger = openLedger(ledgerFile, { lock });
  if (a === "before-reserve") die(a);
  const r = reserve(ledger, { opKey, fingerprint: fp, decision: "ALLOW" });
  out({ step: "reserved", ok: r.ok, epoch: lock.epoch, tokenPrefix: lock.token.slice(0, 8) });
  if (a === "after-reserve") die(a);
  // slow path to widen windows: hold lock, heartbeat, then outcome
  const end = Date.now() + 800;
  while (Date.now() < end) { lock.heartbeat(); const t = Date.now(); while (Date.now() - t < 50) {} }
  const o = recordOutcome(ledger, { opKey, outcome: "executed" });
  out({ step: "outcome", ok: o.ok });
  lock.release();
} else if (mode === "takeover-holder") {
  const lock = acquireLock(lockFile, { timeoutMs: 10000, staleMs: 700 });
  out({ step: "acquired", epoch: lock.epoch });
  const end = Date.now() + Number(a || opKey);
  while (Date.now() < end) { lock.heartbeat(); const t = Date.now(); while (Date.now() - t < 80) {} }
  out({ step: "releasing" });
  lock.release();
} else if (mode === "takeover-stealer") {
  const lock = acquireLock(lockFile, { timeoutMs: 15000, pollMs: 10, staleMs: 700 });
  const ledger = openLedger(ledgerFile, { lock });
  const r = reserve(ledger, { opKey, fingerprint: fp, decision: "ALLOW" });
  out({ step: "stole+reserved", ok: r.ok, epoch: lock.epoch });
  lock.release();
} else { console.error("unknown mode"); process.exit(2); }
