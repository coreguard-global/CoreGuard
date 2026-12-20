/**
 * DETE Phase 2.3 — crash-boundary verification (real OS processes).
 * Each scenario kills a worker at a named point, reopens the ledger,
 * and asserts chain/epoch/classification truth. Expectations pinned
 * from the protocol BEFORE running.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { openLedger, scanRecovery } from "../../packages/agent-commerce/dete.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const WORKER = join(here, "../../scripts/dete-crash-worker.mjs");
const fp = (s) => `sha256:${createHash("sha256").update(s, "utf8").digest("hex")}`;
const tmp = () => mkdtempSync(join(tmpdir(), "cg-dete-cb-"));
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

test("CB1: crash before reserve → nothing durable, retry allowed", () => {
  const dir = tmp();
  try {
    const file = join(dir, "l.jsonl"), lock = `${file}.lock`;
    const r = run(["reserve-crash", file, lock, "op-c1", fp("c1"), "before-reserve"]);
    assert.equal(r.status, 42);
    const ledger = openLedger(file);
    assert.equal(ledger.chainOk, true);
    assert.equal(ledger.records.length, 0);
    assert.equal(scanRecovery(ledger).total, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("CB2: crash after reserve (before outcome) → UNKNOWN on recovery, retry refused", () => {
  const dir = tmp();
  try {
    const file = join(dir, "l.jsonl"), lock = `${file}.lock`;
    const r = run(["reserve-crash", file, lock, "op-c2", fp("c2"), "after-reserve"]);
    assert.equal(r.status, 42);
    assert.equal(r.lines[0]?.ok, true, "reservation itself succeeded");
    // lock file lingers with dead holder: backdate heartbeat to allow steal path next open not needed (openLedger w/o lock is read-only scan)
    const ledger = openLedger(file);
    assert.equal(ledger.chainOk, true);
    const scan = scanRecovery(ledger);
    assert.deepEqual(scan.unknown, ["op-c2"]);
    assert.deepEqual(scan.confirmed_executed, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("CB3: kill holder mid-hold → stealer takes over at epoch+1; old epoch can never append again", async () => {
  const dir = tmp();
  try {
    const file = join(dir, "l.jsonl"), lock = `${file}.lock`;
    const holder = spawnAsync(["takeover-holder", file, lock, "60000"]);
    await new Promise((r) => setTimeout(r, 500)); // holder acquired + heartbeating
    // SIGKILL the holder process via a helper shell? spawnAsync hides pid; use pkill on pattern instead:
    // (holder pid unknown here by design of helper — use lock file pid)
    // Poll briefly: under load the holder may not have written the lock yet.
    let holderPid = null;
    for (let i = 0; i < 50 && holderPid === null; i++) {
      try { holderPid = JSON.parse(readFileSync(lock, "utf8")).pid ?? null; } catch { holderPid = null; }
      if (holderPid === null) await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(holderPid !== null, "holder lock file never became readable");
    process.kill(holderPid, "SIGKILL");
    await holder;
    // Backdate heartbeat (time passage), then stealer takes over at epoch+1.
    const cur = JSON.parse(readFileSync(lock, "utf8"));
    writeFileSync(lock, JSON.stringify({ ...cur, heartbeat: Date.now() - 60000 }));
    const stealer = run(["takeover-stealer", file, lock, "op-c3", fp("c3")]);
    assert.equal(stealer.status, 0, stealer.stderr);
    const ledger = openLedger(file);
    assert.equal(ledger.chainOk, true);
    const mine = ledger.records.filter((x) => x.opKey === "op-c3");
    assert.equal(mine.length, 1);
    assert.equal(mine[0].epoch, cur.epoch + 1, "stealer must carry epoch+1");
    console.log("CB3_OBSERVED holderPid=" + holderPid + " stealer=" + JSON.stringify(stealer.lines));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("CB4: truncated tail + flipped byte → chainOk=false, parseErrors counted, no crash on open", () => {
  const dir = tmp();
  try {
    const file = join(dir, "l.jsonl"), lock = `${file}.lock`;
    const seed = run(["reserve-crash", file, lock, "op-c4", fp("c4"), "after-reserve"]);
    assert.equal(seed.status, 42);
    appendFileSync(file, '{"seq":2,"type":"outcome","opKey":"op-c4"'); // truncated, no newline
    const ledger = openLedger(file);
    assert.equal(ledger.chainOk, false);
    assert.ok(ledger.parseErrors >= 1);
    // flip a byte in the good record
    const file2 = join(dir, "l2.jsonl"), lock2 = `${file2}.lock`;
    run(["reserve-crash", file2, lock2, "op-c5", fp("c5"), "after-reserve"]);
    const bytes = Buffer.from(readFileSync(file2));
    bytes[bytes.length - 10] ^= 1;
    writeFileSync(file2, bytes);
    assert.equal(openLedger(file2).chainOk, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("CB5: non-cooperative writer (ignores lock) — corruption is DETECTED, not prevented (honest boundary)", () => {
  const dir = tmp();
  try {
    const file = join(dir, "l.jsonl"), lock = `${file}.lock`;
    const r = run(["reserve-crash", file, lock, "op-c6", fp("c6"), "after-reserve"]);
    assert.equal(r.status, 42);
    // Rogue writer appends a forged record directly, no lock, no epoch:
    const lines = readFileSync(file, "utf8").trim().split("\n");
    const last = JSON.parse(lines[lines.length - 1]);
    const forged = { seq: 2, type: "outcome", opKey: "op-c6", fingerprint: fp("c6"), decision: null, outcome: "executed", state: "EXECUTED", prevHash: last.hash, hash: "sha256:" + "0".repeat(64) };
    appendFileSync(file, JSON.stringify(forged) + "\n");
    const ledger = openLedger(file);
    assert.equal(ledger.chainOk, false, "forged append must break chain verification");
    assert.equal(existsSync(lock), true, "lock file still present from dead holder (stale path applies)");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
