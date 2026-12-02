import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  RECON_SPEC, RECON_BOUNDARY, RECON_OUTCOMES,
  createMemoryReconStore, createSqliteReconStore, createReconciliationGate, reconciliationKeyOf,
} from "../../packages/x402/reconciliation.mjs";

const SOURCE = fileURLToPath(new URL("../../packages/x402/reconciliation.mjs", import.meta.url));
const ctx = { token: "ok" };
const key = (purchaseId = "purchase-0001", intentDigest = "sha256:" + "1".repeat(64)) => ({
  network: "eip155:8453", asset: "USDC", payer: "0xpayer", scheme: "exact",
  purchaseId, authorizationNonce: "nonce-" + purchaseId, intentDigest,
});

function gate(opts = {}) {
  let now = 1000;
  const g = createReconciliationGate({
    authenticate: (c) => (c && c.token === "ok" ? { owner: "buyer-A" } : null),
    clock: () => now,
    reservationTtlSeconds: 90,
    artifactRetentionSeconds: 150,
    ...opts,
  });
  return { g, tick: (s) => { now += s; } };
}

test("CG-X402-RECON/0 declares draft boundary and has no network/signing primitives", () => {
  assert.equal(RECON_SPEC, "CG-X402-RECON/0");
  assert.match(RECON_BOUNDARY, /VERIFIED != SAFE/);
  assert.match(RECON_BOUNDARY, /no signing, no network, no settlement, no finality claim/);
  assert.deepEqual([...RECON_OUTCOMES], ["settled", "not_settled", "unknown"]);
  const src = readFileSync(SOURCE, "utf8");
  assert.doesNotMatch(src, /\bfetch\s*\(/);
  assert.doesNotMatch(src, /\bhttps?\.request\s*\(/);
});

test("reconciliation key is canonical and fail-closed on bad input", () => {
  const a = reconciliationKeyOf(key());
  const b = reconciliationKeyOf({ ...key(), extra: undefined });
  assert.equal(a.digest, b.digest);
  assert.match(a.digest, /^sha256:[0-9a-f]{64}$/);
  assert.throws(() => reconciliationKeyOf({ ...key(), intentDigest: "bad" }), /intentDigest/);
  assert.throws(() => reconciliationKeyOf({ ...key(), purchaseId: "" }), /purchaseId/);
});

test("unknown timeout then reconcile: unknown is not failure, never re-sign", () => {
  const { g } = gate();
  const k = key("p-unknown");
  assert.equal(g.reserve({ ctx, key: k }).code, "RESERVED");
  assert.equal(g.markSubmitted({ ctx, key: k, submissionRef: "tx-candidate-1" }).code, "OUTCOME_RECORDED");
  const unk = g.recordOutcome({ ctx, key: k, outcome: "unknown", observedRefs: { txHash: "0xabc", requestId: "req-1" } });
  assert.equal(unk.code, "UNKNOWN_RECONCILE_REQUIRED");
  assert.equal(unk.outcome, "unknown");
  assert.equal(unk.resignPermitted, false);
  assert.equal(unk.reconcileRequired, true);
  assert.equal(unk.observedRefs.txHash, "0xabc");
  const again = g.reserve({ ctx, key: k });
  assert.equal(again.code, "UNKNOWN_RECONCILE_REQUIRED");
  assert.equal(again.resignPermitted, false);
});

test("settled replay returns recorded result; not_settled is not a re-sign permission", () => {
  const { g } = gate();
  const k1 = key("p-settled");
  g.reserve({ ctx, key: k1 }); g.markSubmitted({ ctx, key: k1 });
  const settled = g.recordOutcome({ ctx, key: k1, outcome: "settled", observedRefs: { txHash: "0xsettled" }, record: { receipt: "r1" } });
  assert.equal(settled.code, "REPLAY_SETTLED");
  assert.equal(settled.resignPermitted, false);
  const replay = g.reserve({ ctx, key: k1 });
  assert.equal(replay.code, "REPLAY_SETTLED");
  assert.equal(replay.record.receipt, "r1");

  const k2 = key("p-not-settled");
  g.reserve({ ctx, key: k2 });
  const ns = g.recordOutcome({ ctx, key: k2, outcome: "not_settled", observedRefs: { reason: "facilitator_rejected" } });
  assert.equal(ns.code, "REPLAY_NOT_SETTLED");
  assert.equal(ns.resignPermitted, false);
  assert.equal(ns.reconcileRequired, true);
});

test("intent mismatch and unauthenticated are fail-closed", () => {
  const { g } = gate();
  const k = key("p-mismatch");
  g.reserve({ ctx, key: k });
  const bad = g.reserve({ ctx, key: { ...k, intentDigest: "sha256:" + "2".repeat(64) } });
  assert.equal(bad.code, "INTENT_MISMATCH");
  assert.equal(bad.resignPermitted, false);
  assert.equal(g.reserve({ ctx: { token: "bad" }, key: k }).code, "UNAUTHENTICATED");
  assert.equal(g.reserve({ ctx, key: { ...k, purchaseId: "" } }).code, "INVALID_INPUT");
});

test("terminal outcome conflict is never silently overwritten", () => {
  const { g } = gate();
  const k = key("p-conflict");
  g.reserve({ ctx, key: k });
  g.recordOutcome({ ctx, key: k, outcome: "settled", observedRefs: { txHash: "0x1" } });
  const conflict = g.recordOutcome({ ctx, key: k, outcome: "not_settled" });
  assert.equal(conflict.code, "RECORD_CONFLICT");
  assert.equal(conflict.outcome, "settled");
});

test("reservation lapse / retention expiry: no lying PENDING, no re-sign permission", () => {
  const { g, tick } = gate({ reservationTtlSeconds: 10, artifactRetentionSeconds: 20 });
  const k = key("p-lapse");
  assert.equal(g.reserve({ ctx, key: k }).code, "RESERVED");
  tick(11);
  const lapsed = g.reserve({ ctx, key: k });
  assert.equal(lapsed.code, "RESERVATION_LAPSED");
  assert.equal(lapsed.replay, false);
  assert.equal(lapsed.resignPermitted, false);
  tick(10);
  const expired = g.reserve({ ctx, key: k });
  assert.equal(expired.code, "EXPIRED");
  assert.equal(expired.resignPermitted, false);
});

test("different purchase ids stay independent; same key replay is idempotent", () => {
  const { g } = gate();
  const a = key("p-a"); const b = key("p-b", key("p-a").intentDigest);
  assert.equal(g.reserve({ ctx, key: a }).code, "RESERVED");
  assert.equal(g.reserve({ ctx, key: b }).code, "RESERVED");
  g.recordOutcome({ ctx, key: a, outcome: "settled", observedRefs: { txHash: "0xa" } });
  assert.equal(g.reserve({ ctx, key: a }).code, "REPLAY_SETTLED");
  assert.equal(g.reserve({ ctx, key: b }).code, "PENDING");
});


test("sqlite store persists unknown outcome across restart simulation", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-recon-"));
  const db = path.join(dir, "recon.db");
  try {
    const store1 = createSqliteReconStore({ dbPath: db });
    const g1 = createReconciliationGate({
      store: store1,
      authenticate: (c) => (c?.token === "ok" ? { owner: "buyer-A" } : null),
      clock: () => 1000,
      reservationTtlSeconds: 90,
      artifactRetentionSeconds: 150,
    });
    const k = key("p-restart");
    assert.equal(g1.reserve({ ctx, key: k }).code, "RESERVED");
    assert.equal(g1.markSubmitted({ ctx, key: k, submissionRef: "tx-cand" }).code, "OUTCOME_RECORDED");
    const unk = g1.recordOutcome({ ctx, key: k, outcome: "unknown", observedRefs: { txHash: "0xabc" } });
    assert.equal(unk.code, "UNKNOWN_RECONCILE_REQUIRED");
    store1.close();

    const store2 = createSqliteReconStore({ dbPath: db });
    const g2 = createReconciliationGate({
      store: store2,
      authenticate: (c) => (c?.token === "ok" ? { owner: "buyer-A" } : null),
      clock: () => 1010, // within retention
      reservationTtlSeconds: 90,
      artifactRetentionSeconds: 150,
    });
    const again = g2.reserve({ ctx, key: k });
    assert.equal(again.code, "UNKNOWN_RECONCILE_REQUIRED");
    assert.equal(again.resignPermitted, false);
    assert.equal(again.observedRefs.txHash, "0xabc");
    store2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("sqlite store is fail-closed after retention expiry across restart", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-recon-"));
  const db = path.join(dir, "recon.db");
  try {
    const store1 = createSqliteReconStore({ dbPath: db });
    const g1 = createReconciliationGate({
      store: store1,
      authenticate: (c) => (c?.token === "ok" ? { owner: "buyer-A" } : null),
      clock: () => 1000,
      reservationTtlSeconds: 90,
      artifactRetentionSeconds: 150,
    });
    const k = key("p-restart-exp");
    g1.reserve({ ctx, key: k });
    g1.recordOutcome({ ctx, key: k, outcome: "unknown", observedRefs: { txHash: "0xdef" } });
    store1.close();

    const store2 = createSqliteReconStore({ dbPath: db });
    const g2 = createReconciliationGate({
      store: store2,
      authenticate: (c) => (c?.token === "ok" ? { owner: "buyer-A" } : null),
      clock: () => 2000, // past retention
      reservationTtlSeconds: 90,
      artifactRetentionSeconds: 150,
    });
    const again = g2.reserve({ ctx, key: k });
    assert.equal(again.code, "EXPIRED");
    assert.equal(again.resignPermitted, false);
    store2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("sqlite insertIfAbsent is atomic under concurrent reserve (same process async race)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-recon-"));
  const db = path.join(dir, "recon.db");
  try {
    const store = createSqliteReconStore({ dbPath: db });
    const g = createReconciliationGate({
      store,
      authenticate: (c) => (c?.token === "ok" ? { owner: "buyer-A" } : null),
      clock: () => 1000,
      reservationTtlSeconds: 90,
      artifactRetentionSeconds: 150,
    });
    const k = key("p-race");
    const results = await Promise.all(Array.from({ length: 32 }, () => Promise.resolve().then(() => g.reserve({ ctx, key: k }))));
    const reserved = results.filter(r => r.code === "RESERVED");
    const pending = results.filter(r => r.code === "PENDING");
    assert.equal(reserved.length, 1);
    assert.equal(pending.length, 31);
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test("markSubmitted after reservation expiry is fail-closed (no lapsed submission)", () => {
  const { g, tick } = gate({ reservationTtlSeconds: 10, artifactRetentionSeconds: 20 });
  const k = key("p-lapsed-submit");
  assert.equal(g.reserve({ ctx, key: k }).code, "RESERVED");
  tick(11);
  const lapsed = g.markSubmitted({ ctx, key: k, submissionRef: "tx-late" });
  assert.equal(lapsed.code, "RESERVATION_LAPSED");
  assert.equal(lapsed.resignPermitted, false);
});

test("recordOutcome after retention expiry is EXPIRED (no late silent terminalization)", () => {
  const { g, tick } = gate({ reservationTtlSeconds: 10, artifactRetentionSeconds: 20 });
  const k = key("p-late-outcome");
  assert.equal(g.reserve({ ctx, key: k }).code, "RESERVED");
  g.markSubmitted({ ctx, key: k, submissionRef: "tx1" });
  assert.equal(g.recordOutcome({ ctx, key: k, outcome: "unknown", observedRefs: { txHash: "0xunk" } }).code, "UNKNOWN_RECONCILE_REQUIRED");
  tick(21);
  const expired = g.recordOutcome({ ctx, key: k, outcome: "settled", observedRefs: { txHash: "0xlate" } });
  assert.equal(expired.code, "EXPIRED");
  assert.equal(expired.resignPermitted, false);
  assert.equal(expired.reconcileRequired, true);
});


test("recordDigest is exposed and changes with canonical outcome record; terminal conflict wins over silent rewrite", () => {
  const { g } = gate();
  const k = key("p-record-digest");
  g.reserve({ ctx, key: k }); g.markSubmitted({ ctx, key: k, submissionRef: "tx1" });
  const settled = g.recordOutcome({ ctx, key: k, outcome: "settled", observedRefs: { txHash: "0x1" }, record: { receipt: "r1" } });
  assert.match(settled.recordDigest, /^sha256:[0-9a-f]{64}$/);
  const replay = g.reserve({ ctx, key: k });
  assert.equal(replay.code, "REPLAY_SETTLED");
  assert.equal(replay.recordDigest, settled.recordDigest);
  const conflict = g.recordOutcome({ ctx, key: k, outcome: "not_settled" });
  assert.equal(conflict.code, "RECORD_CONFLICT");
  assert.equal(conflict.outcome, "settled");
  assert.equal(conflict.recordDigest, settled.recordDigest);
});

test("sqlite restart preserves settled replay and recordDigest", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-recon-settled-"));
  const db = path.join(dir, "recon.db");
  try {
    const k = key("p-restart-settled");
    const s1 = createSqliteReconStore({ dbPath: db });
    const g1 = createReconciliationGate({ store: s1, authenticate: (c)=>c?.token==="ok"?{owner:"buyer-A"}:null, clock: ()=>1000, reservationTtlSeconds: 90, artifactRetentionSeconds: 150 });
    g1.reserve({ ctx, key: k }); g1.markSubmitted({ ctx, key: k, submissionRef: "tx1" });
    const settled = g1.recordOutcome({ ctx, key: k, outcome: "settled", observedRefs: { txHash: "0xsettled" }, record: { receipt: "r1" } });
    const d1 = settled.recordDigest; s1.close();
    const s2 = createSqliteReconStore({ dbPath: db });
    const g2 = createReconciliationGate({ store: s2, authenticate: (c)=>c?.token==="ok"?{owner:"buyer-A"}:null, clock: ()=>1010, reservationTtlSeconds: 90, artifactRetentionSeconds: 150 });
    const replay = g2.reserve({ ctx, key: k });
    assert.equal(replay.code, "REPLAY_SETTLED");
    assert.equal(replay.recordDigest, d1);
    s2.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
