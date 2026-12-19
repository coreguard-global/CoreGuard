/**
 * DETE/1 — Durable Execution Trust Engine (prototype).
 *
 * Append-only JSONL ledger with fsync-before-effect reservation.
 * Guarantees are scoped honestly (see docs/dete/DURABILITY_ASSUMPTIONS.md):
 *   - at-most-once *effect attempt* per operation key within one ledger,
 *     enforced by durable reservation BEFORE the simulated side effect;
 *   - NO exactly-once claim across external systems: a crash after the
 *     effect but before outcome persistence yields UNKNOWN, never a retry;
 *   - recovery NEVER auto-retries UNKNOWN — reconciliation requires
 *     explicit evidence or an authorized reconcile action.
 *
 * Ledger record: {seq, type, opKey, fingerprint, decision, outcome?,
 *                 prevHash, hash} — hash-chained, tamper-evident.
 * Durability: append + fsync(file) + fsync(dir); read-back verify after
 * reservation before effect. Assumes POSIX fsync semantics; on filesystems
 * where fsync is a no-op this degrades to best-effort (checkpoint/replay
 * of the file still detects tampering/truncation via the hash chain).
 */

import { createHash } from "node:crypto";
import { openSync, readSync, writeSync, fsyncSync, closeSync, readFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export const DETE_VERSION = "CG-DETE/1";
const DOMAIN = "coreguard-dete/1";

export const DETE_STATES = Object.freeze([
  "CREATED", "AUTHORIZED", "RESERVED", "EXECUTING", "EXECUTED",
  "FAILED", "UNKNOWN", "RECONCILE_REQUIRED", "RECONCILED",
]);

const TRANSITIONS = Object.freeze({
  CREATED: ["AUTHORIZED", "FAILED"],
  AUTHORIZED: ["RESERVED", "FAILED"],
  RESERVED: ["EXECUTING", "FAILED"],
  EXECUTING: ["EXECUTED", "FAILED", "UNKNOWN"],
  UNKNOWN: ["RECONCILE_REQUIRED"],
  RECONCILE_REQUIRED: ["RECONCILED"],
  EXECUTED: [],
  FAILED: [],
  RECONCILED: [],
});

const sha256hex = (s) => createHash("sha256").update(s, "utf8").digest("hex");
const canonical = (v) =>
  Array.isArray(v) ? `[${v.map(canonical).join(",")}]`
    : v !== null && typeof v === "object"
      ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`
      : JSON.stringify(v);
const recordHash = (seq, type, body, prevHash) =>
  `sha256:${sha256hex(`${DOMAIN}\n${seq}\n${type}\n${prevHash}\n${canonical(body)}`)}`;

function fsyncDir(dir) {
  try { const fd = openSync(dir, "r"); try { fsyncSync(fd); } finally { closeSync(fd); } } catch { /* best effort on exotic fs */ }
}

/** Open (creating if needed) a durable ledger at `file`. Crash-safe append. */
export function openLedger(file, { lock = null } = {}) {
  mkdirSync(dirname(file), { recursive: true });
  const fd = openSync(file, "a+");
  const records = [];
  let parseErrors = 0;
  {
    // Read initial contents through the already-open fd (alert 371): one
    // snapshot from one handle — no exists-then-read-by-path race. The fd
    // stays append-positioned for writes (O_APPEND via "a+").
    const chunks = [];
    const buf = Buffer.alloc(64 * 1024);
    let offset = 0;
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, offset);
      if (n <= 0) break;
      chunks.push(Buffer.from(buf.subarray(0, n)));
      offset += n;
    }
    const text = Buffer.concat(chunks).toString("utf8");
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try { records.push(JSON.parse(line)); } catch { parseErrors++; }
    }
  }
  let chainOk = parseErrors === 0;
  let prev = "GENESIS";
  records.forEach((r, i) => {
    const expect = recordHash(r.seq, r.type, { opKey: r.opKey, fingerprint: r.fingerprint, decision: r.decision ?? null, outcome: r.outcome ?? null, state: r.state, epoch: r.epoch ?? null, holderToken: r.holderToken ?? null }, prev);
    if (r.seq !== i + 1 || r.prevHash !== prev || r.hash !== expect) chainOk = false;
    prev = r.hash;
  });
  return { file, fd, records, chainOk, parseErrors, tailHash: prev, lock };
}

function appendRecord(ledger, type, body) {
  // Fencing boundary (serialized with the append): a ledger opened under a
  // lock handle re-validates ownership *inside* the append, immediately
  // before writing. A stale owner's append throws LockLostError here and
  // nothing is written. Records carry {epoch, holderToken} for verifiers.
  if (ledger.lock) ledger.lock.assertOwned();
  const seq = ledger.records.length + 1;
  const rec = { seq, type, ...body, prevHash: ledger.tailHash };
  if (ledger.lock) { rec.epoch = ledger.lock.epoch; rec.holderToken = ledger.lock.token; }
  rec.hash = recordHash(seq, type, { opKey: rec.opKey, fingerprint: rec.fingerprint, decision: rec.decision ?? null, outcome: rec.outcome ?? null, state: rec.state, epoch: rec.epoch ?? null, holderToken: rec.holderToken ?? null }, rec.prevHash);
  const line = JSON.stringify(rec) + "\n";
  const buf = Buffer.from(line, "utf8");
  let off = 0;
  while (off < buf.length) off += writeSync(ledger.fd, buf, off, buf.length - off);
  fsyncSync(ledger.fd);
  fsyncDir(dirname(ledger.file));
  ledger.records.push(rec);
  ledger.tailHash = rec.hash;
  return rec;
}

function stateOf(ledger, opKey) {
  let state = null;
  for (const r of ledger.records) if (r.opKey === opKey) state = r.state;
  return state;
}
function canTransition(from, to) {
  if (from === null) return to === "CREATED" || to === "AUTHORIZED" || to === "RESERVED";
  return (TRANSITIONS[from] ?? []).includes(to);
}

/**
 * reserve(ledger, {opKey, fingerprint, decision})
 * Atomically appends RESERVED (once). Duplicate key → {ok:false, code:
 * DUPLICATE}; same key different fingerprint → CONFLICT. The reservation
 * is fsynced AND read-back-verified before returning ok:true — callers
 * must not perform effects before this returns.
 */
export function reserve(ledger, { opKey, fingerprint, decision }) {
  if (!opKey || !fingerprint) throw new Error("DETE: opKey and fingerprint required");
  const prior = ledger.records.filter((r) => r.opKey === opKey);
  if (prior.length) {
    return { ok: false, code: prior[0].fingerprint === fingerprint ? "DUPLICATE" : "CONFLICT_FINGERPRINT", state: stateOf(ledger, opKey) };
  }
  if (!canTransition(null, "RESERVED")) throw new Error("DETE: transition");
  const rec = appendRecord(ledger, "reserve", { opKey, fingerprint, decision: decision ?? null, outcome: null, state: "RESERVED" });
  // read-back verify: re-read tail line from disk
  const disk = readFileSync(ledger.file, "utf8").trim().split("\n").pop();
  const back = JSON.parse(disk);
  if (back.hash !== rec.hash) return { ok: false, code: "READBACK_MISMATCH" };
  return { ok: true, seq: rec.seq, hash: rec.hash };
}

/** recordOutcome(ledger, {opKey, outcome: "executed"|"failed"|"unknown"}) */
export function recordOutcome(ledger, { opKey, outcome }) {
  const cur = stateOf(ledger, opKey);
  if (cur === null) return { ok: false, code: "NO_RESERVATION" };
  const target = outcome === "executed" ? "EXECUTED" : outcome === "failed" ? "FAILED" : "UNKNOWN";
  if (!canTransition(cur, target) && cur !== "RESERVED") {
    // RESERVED -> EXECUTING is implicit fast-path for the executor
    if (!(cur === "RESERVED" && (target === "EXECUTED" || target === "FAILED" || target === "UNKNOWN"))) {
      return { ok: false, code: "ILLEGAL_TRANSITION", from: cur, to: target };
    }
  }
  const fp = ledger.records.find((r) => r.opKey === opKey)?.fingerprint ?? null;
  const rec = appendRecord(ledger, "outcome", { opKey, fingerprint: fp, decision: null, outcome, state: target });
  return { ok: true, seq: rec.seq, state: target };
}

/**
 * reconcile(ledger, {opKey, evidence, authorizedBy})
 * Only from RECONCILE_REQUIRED/UNKNOWN with explicit evidence + authorizer.
 * UNKNOWN never auto-retries.
 */
export function reconcile(ledger, { opKey, evidence, authorizedBy }) {
  const cur = stateOf(ledger, opKey);
  // RESERVED without outcome is uncertain-effect (crash after reservation):
  // reconcilable with evidence, exactly like UNKNOWN.
  if (cur !== "UNKNOWN" && cur !== "RECONCILE_REQUIRED" && cur !== "RESERVED" && cur !== "EXECUTING") {
    return { ok: false, code: "NOT_RECONCILABLE", state: cur };
  }
  if (!evidence || !authorizedBy) return { ok: false, code: "EVIDENCE_REQUIRED" };
  const fp = ledger.records.find((r) => r.opKey === opKey)?.fingerprint ?? null;
  const rec = appendRecord(ledger, "reconcile", { opKey, fingerprint: fp, decision: null, outcome: evidence, state: "RECONCILED" });
  return { ok: true, seq: rec.seq, state: "RECONCILED" };
}

/** Recovery scan: classify every reserved op by durable evidence only. */
export function scanRecovery(ledger) {
  const byOp = new Map();
  for (const r of ledger.records) {
    const cur = byOp.get(r.opKey) ?? { opKey: r.opKey, state: null, outcomes: [] };
    cur.state = r.state;
    if (r.type === "outcome") cur.outcomes.push(r.outcome);
    byOp.set(r.opKey, cur);
  }
  const summary = { confirmed_executed: [], confirmed_not_executed: [], unknown: [], reserved_only: [], conflicting: [] };
  for (const op of byOp.values()) {
    const distinct = new Set(op.outcomes);
    if (distinct.size > 1) summary.conflicting.push(op.opKey);
    else if (op.state === "EXECUTED") summary.confirmed_executed.push(op.opKey);
    else if (op.state === "FAILED") summary.confirmed_not_executed.push(op.opKey);
    else if (op.state === "UNKNOWN" || op.state === "RECONCILE_REQUIRED") summary.unknown.push(op.opKey);
    else if (op.state === "RESERVED" || op.state === "EXECUTING") {
      // Reserved but no outcome recorded: the effect MAY have happened
      // (crash after effect). Classified unknown — never safe to retry.
      summary.unknown.push(op.opKey);
      op.uncertainEffect = true;
    }
    else summary.reserved_only.push(op.opKey);
  }
  return { chainOk: ledger.chainOk, total: byOp.size, ...summary };
}

/**
 * Simulated executor with crash points A–G. `effect` is called only after
 * a durable, read-back-verified reservation. crashAt throws CrashError to
 * simulate process death (caller discards the ledger object and reopens).
 */
export class CrashError extends Error {}
export function executeWithCrashPoints(ledger, { opKey, fingerprint, decision, effect, crashAt = null }) {
  const crash = (pt) => { if (crashAt === pt) throw new CrashError(`crash@${pt}`); };
  crash("A_before_reservation");
  const r = reserve(ledger, { opKey, fingerprint, decision });
  if (!r.ok) return r;
  crash("B_after_reservation");
  crash("C_before_effect");
  let outcome = "executed";
  try { effect(); } catch { outcome = "failed"; }
  crash("D_after_effect");
  crash("E_before_outcome");
  const rec = recordOutcome(ledger, { opKey, outcome });
  crash("F_after_outcome");
  return { ok: rec.ok, outcome, seq: rec.seq };
}

export function selfCheck() {
  const checks = [
    { name: "exactlyOneTransitionTable", pass: Object.keys(TRANSITIONS).length === DETE_STATES.length },
    { name: "unknown cannot reach executed directly", pass: !TRANSITIONS.UNKNOWN.includes("EXECUTED") },
    { name: "executed/failed are terminal", pass: TRANSITIONS.EXECUTED.length === 0 && TRANSITIONS.FAILED.length === 0 },
  ];
  return Object.freeze({ ok: checks.every((c) => c.pass), checks });
}
