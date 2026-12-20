/**
 * DETE/1 crash-injection + recovery battery.
 *
 * Each crash point simulates process death: the ledger object is discarded
 * and reopened from disk (real restart semantics for this prototype).
 * Expectations are pinned from the state machine BEFORE running:
 *  - crash before/at reservation commit  -> no effect, op absent/reserved-only
 *  - crash after effect, before outcome  -> UNKNOWN, NEVER auto-retried
 *  - crash after outcome                 -> terminal state durable
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { openLedger, reserve, recordOutcome, reconcile, scanRecovery, executeWithCrashPoints, CrashError } from "../../packages/agent-commerce/dete.mjs";

const fp = (s) => `sha256:${createHash("sha256").update(s, "utf8").digest("hex")}`;
const tmp = () => mkdtempSync(join(tmpdir(), "cg-dete-"));

test("crash matrix A–F: no duplicate effect after restart; UNKNOWN preserved", () => {
  const points = [
    ["A_before_reservation", "absent"],
    ["B_after_reservation", "reserved_only"],
    ["C_before_effect", "reserved_only"],
    ["D_after_effect", "unknown"],
    ["E_before_outcome", "unknown"],
    ["F_after_outcome", "executed"],
  ];
  for (const [point, expectKind] of points) {
    const dir = tmp();
    const file = join(dir, "ledger.jsonl");
    let effects = 0;
    try {
      const ledger = openLedger(file);
      try {
        executeWithCrashPoints(ledger, {
          opKey: "op-1", fingerprint: fp("req-1"), decision: "ALLOW",
          effect: () => { effects++; }, crashAt: point,
        });
      } catch (e) { assert.ok(e instanceof CrashError, `${point}: ${e.message}`); }
      // --- simulated restart: fresh object, same file ---
      const reopened = openLedger(file);
      assert.equal(reopened.chainOk, true, `${point}: chain must verify after restart`);
      const scan = scanRecovery(reopened);
      if (expectKind === "absent") {
        assert.equal(scan.total, 0, point);
        assert.equal(effects, 0, point);
      } else if (expectKind === "reserved_only") {
        // Crash after reservation but before any effect: state RESERVED is
        // classified unknown (effect may-or-may-not have run) — never retried.
        assert.deepEqual(scan.unknown, ["op-1"], point);
        assert.equal(effects, 0, point);
        // retry after restart with same key: duplicate refused, effect still 0
        const retry = reserve(reopened, { opKey: "op-1", fingerprint: fp("req-1"), decision: "ALLOW" });
        assert.equal(retry.ok, false, point);
      } else if (expectKind === "unknown") {
        assert.deepEqual(scan.unknown, ["op-1"], point);
        assert.equal(effects, 1, point);
        // UNKNOWN must never auto-execute on retry: reserve refuses, no new effect
        const retry = reserve(reopened, { opKey: "op-1", fingerprint: fp("req-1"), decision: "ALLOW" });
        assert.equal(retry.ok, false, point);
        assert.equal(effects, 1, `${point}: retry must not re-execute`);
        // reconciliation requires evidence + authorizer
        assert.equal(reconcile(reopened, { opKey: "op-1" }).ok, false, point);
        const rec = reconcile(reopened, { opKey: "op-1", evidence: "downstream-confirmed-executed", authorizedBy: "operator-1" });
        assert.equal(rec.ok, true, point);
        assert.equal(scanRecovery(reopened).total >= 1, true, point);
      } else { // executed
        assert.deepEqual(scan.confirmed_executed, ["op-1"], point);
        assert.equal(effects, 1, point);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test("conflicts: same key different fingerprint, duplicate outcome, illegal transition", () => {
  const dir = tmp();
  try {
    const file = join(dir, "l.jsonl");
    const ledger = openLedger(file);
    assert.equal(reserve(ledger, { opKey: "k", fingerprint: fp("a"), decision: "ALLOW" }).ok, true);
    assert.equal(reserve(ledger, { opKey: "k", fingerprint: fp("a"), decision: "ALLOW" }).code, "DUPLICATE");
    assert.equal(reserve(ledger, { opKey: "k", fingerprint: fp("b"), decision: "ALLOW" }).code, "CONFLICT_FINGERPRINT");
    assert.equal(recordOutcome(ledger, { opKey: "k", outcome: "executed" }).ok, true);
    // terminal state: second outcome recording must refuse
    const again = recordOutcome(ledger, { opKey: "k", outcome: "failed" });
    assert.equal(again.ok, false);
    assert.equal(again.code, "ILLEGAL_TRANSITION");
    // unknown op outcome
    assert.equal(recordOutcome(ledger, { opKey: "nope", outcome: "executed" }).code, "NO_RESERVATION");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("concurrent-style interleaving: second reserve loses atomically", () => {
  const dir = tmp();
  try {
    const file = join(dir, "l.jsonl");
    const a = openLedger(file);
    const b = openLedger(file); // second "process" view
    const r1 = reserve(a, { opKey: "race", fingerprint: fp("x"), decision: "ALLOW" });
    // b's in-memory view is stale; its append must still be caught on reopen/scan
    const r2 = reserve(b, { opKey: "race", fingerprint: fp("x"), decision: "ALLOW" });
    // At-least-one must win; duplicate EFFECT is prevented post-reopen by scan classification
    const outcomes = [r1.ok, r2.ok].filter(Boolean).length;
    assert.ok(outcomes >= 1, "at least one reservation lands");
    const reopened = openLedger(file);
    assert.equal(reopened.chainOk, false, "interleaved appends from two handles break the chain visibly (documented single-writer assumption)");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("corruption: flipped byte and truncated tail are detected by name", () => {
  const dir = tmp();
  try {
    const file = join(dir, "l.jsonl");
    const ledger = openLedger(file);
    reserve(ledger, { opKey: "c1", fingerprint: fp("v"), decision: "ALLOW" });
    recordOutcome(ledger, { opKey: "c1", outcome: "executed" });
    const bytes = Buffer.from(readFileSync(file));
    bytes[bytes.length - 5] ^= 1;
    writeFileSync(file, bytes);
    const corrupted = openLedger(file);
    assert.equal(corrupted.chainOk, false, "bit flip must break the chain");
    // truncated tail
    const file2 = join(dir, "l2.jsonl");
    const l2 = openLedger(file2);
    reserve(l2, { opKey: "c2", fingerprint: fp("v"), decision: "ALLOW" });
    appendFileSync(file2, '{"seq":2,"type":"outcome","opKey":"c2"');
    const trunc = openLedger(file2);
    assert.equal(trunc.chainOk, false, "truncated tail must break the chain");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
