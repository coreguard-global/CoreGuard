#!/usr/bin/env node
// Multi-process worker for DETE Phase-2 tests (separate OS process per run).
// Usage: node scripts/dete-worker.mjs <ledgerFile> <opKey> <fingerprint>
//        [--hold-ms N] [--crash-after-reserve] [--outcome executed|failed|unknown]
// Prints one JSON line: {pid, result...}. Exit 0 = reserved+outcome done.
import { createHash } from "node:crypto";
import { openLedger, reserve, recordOutcome } from "../packages/agent-commerce/dete.mjs";
import { acquireLock } from "../packages/agent-commerce/dete-lock.mjs";

const [file, opKey, fingerprint, ...rest] = process.argv.slice(2);
const opt = (name, dflt) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : dflt; };
const holdMs = Number(opt("--hold-ms", "0") || 0);
const outcome = opt("--outcome", null);
const crashAfterReserve = rest.includes("--crash-after-reserve");

const lock = acquireLock(`${file}.lock`, { timeoutMs: 15000, staleMs: 10000 });
try {
  const ledger = openLedger(file, { lock });
  const r = reserve(ledger, { opKey, fingerprint, decision: "ALLOW" });
  if (crashAfterReserve) { process.stdout.write(JSON.stringify({ pid: process.pid, reserved: r.ok, dying: true }) + "\n"); process.exit(42); }
  if (holdMs > 0) { const t = Date.now(); while (Date.now() - t < holdMs) { lock.heartbeat(); } }
  let o = null;
  if (r.ok && outcome) o = recordOutcome(ledger, { opKey, outcome });
  process.stdout.write(JSON.stringify({ pid: process.pid, reserveOk: r.ok, code: r.code ?? null, outcomeOk: o ? o.ok : null }) + "\n");
} finally {
  lock.release();
}
