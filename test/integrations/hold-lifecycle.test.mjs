import test from "node:test";
import assert from "node:assert/strict";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  HOLD_LIFECYCLE_VERSION,
  createHoldLifecycle,
  selfCheck,
  status,
} from "../../packages/hold-lifecycle/index.mjs";
import {
  AGENT_GATE_VERSION,
  AGENT_POLICY_VERSION,
  VERDICT,
  evaluate,
  HOLD_FIELDS,
  holdLifecycleStatus,
} from "../../packages/agent-gate/index.mjs";

test("hold lifecycle: self-check passes", () => {
  const lifecycle = createHoldLifecycle();
  const r = lifecycle.selfCheck();
  assert.equal(r.ok, true, JSON.stringify(r.cases.filter(([, p]) => !p)));
});

test("hold lifecycle: expired hold fails closed and escalates", () => {
  const lifecycle = createHoldLifecycle({ now: () => "2026-12-24T00:00:00.000Z" });
  const created = lifecycle.createHold({
    jobId: "job-x",
    amountCents: 50,
    ownerId: "owner-1",
    expiresAt: "2026-12-24T01:00:00.000Z",
    applicationId: "app-1",
  });
  assert.equal(created.ok, true);
  const expired = lifecycle.status(created.holdId, "2026-12-24T02:00:00.000Z");
  assert.equal(expired.state, "EXPIRED");
  assert.equal(expired.decision, "HOLD");
  assert.equal(expired.failClosed, true);
  const esc = lifecycle.escalateExpired("2026-12-24T02:00:00.000Z");
  assert.equal(esc.escalated, 1);
  assert.equal(esc.events[0].humanQueue, true);
  assert.equal(lifecycle.pendingEscalations().length, 1);
});

test("hold lifecycle: application cannot release its own hold", () => {
  const lifecycle = createHoldLifecycle({ now: () => "2026-12-24T00:00:00.000Z" });
  const created = lifecycle.createHold({
    jobId: "job-y",
    amountCents: 75,
    ownerId: "owner-2",
    expiresAt: "2026-12-24T01:00:00.000Z",
    applicationId: "app-2",
  });
  const denied = lifecycle.releaseHold({
    holdId: created.holdId,
    authority: { actorId: "app-2", documented: true },
    reason: "app tries to release",
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, "APPLICATION_CANNOT_RELEASE_OWN_HOLD");
});

test("hold lifecycle: documented owner can release after escalation", () => {
  const lifecycle = createHoldLifecycle({ now: () => "2026-12-24T00:00:00.000Z" });
  const created = lifecycle.createHold({
    jobId: "job-z",
    amountCents: 90,
    ownerId: "owner-3",
    expiresAt: "2026-12-24T01:00:00.000Z",
    applicationId: "app-3",
  });
  lifecycle.escalateExpired("2026-12-24T02:00:00.000Z");
  const released = lifecycle.releaseHold({
    holdId: created.holdId,
    authority: { actorId: "owner-3", documented: true },
    reason: "owner approved after review",
  });
  assert.equal(released.ok, true);
  assert.equal(released.state, "RELEASED");
  assert.equal(released.decision, "ALLOW");
});

test("hold lifecycle: persists holds across instances", () => {
  const dir = mkdtempSync(join(tmpdir(), "cg-hold-"));
  const storePath = join(dir, "holds.json");
  const lc1 = createHoldLifecycle({ storePath, now: () => "2026-12-24T00:00:00.000Z" });
  const created = lc1.createHold({
    jobId: "job-persist",
    amountCents: 100,
    ownerId: "owner-1",
    expiresAt: "2026-12-24T01:00:00.000Z",
  });
  const lc2 = createHoldLifecycle({ storePath, now: () => "2026-12-24T00:00:00.000Z" });
  assert.ok(lc2.getHold(created.holdId));
  rmSync(dir, { recursive: true, force: true });
});

test("hold lifecycle: timer escalates expired holds", async () => {
  const lc = createHoldLifecycle({ now: () => new Date().toISOString() });
  const created = lc.createHold({
    jobId: "job-timer",
    amountCents: 100,
    ownerId: "owner-1",
    expiresAt: new Date(Date.now() - 1000).toISOString(),
  });
  lc.startTimer(20);
  await new Promise((resolve) => setTimeout(resolve, 100));
  lc.stopTimer();
  const s = lc.status(created.holdId, new Date().toISOString());
  assert.equal(s.state, "ESCALATED");
});

test("agent-gate: creates a hold when the gate holds", () => {
  const lc = createHoldLifecycle({ now: () => "2026-11-10T12:00:00.000Z" });
  const policy = {
    version: AGENT_POLICY_VERSION,
    network: "testnet",
    agents: ["agent-shopping-07"],
    assets: ["XLM"],
    recipients: ["GAIH3ULLFQ4DGSECF2AR555KZ4KNDGEKN4AFI4SU2M7B43MGK3QJZNSR"],
    perTxMax: "100",
    windowMax: "250",
    windowSpent: "0",
    windowId: "2026-11",
    requireMemo: true,
  };
  const intent = {
    agentId: "agent-shopping-07",
    source: "GDJ3CRNLNDZ4AVWGPUG7DBC5BIAGMIONOONZGB5FSYAY44ZHOIPRKY7U",
    destination: "GAIH3ULLFQ4DGSECF2AR555KZ4KNDGEKN4AFI4SU2M7B43MGK3QJZNSR",
    amount: "80",
    asset: "XLM",
    network: "testnet",
    memo: null,
    createdAt: "2026-11-10T11:59:00.000Z",
    expiresAt: "2026-11-10T12:05:00.000Z",
    nonce: 1,
  };
  const result = evaluate({
    intent,
    policy,
    now: "2026-11-10T12:00:00.000Z",
    holdLifecycle: lc,
    holdRequest: {
      jobId: "job-gate",
      amountCents: 8000,
      ownerId: "owner-1",
      expiresAt: "2026-11-10T12:05:00.000Z",
      applicationId: "agent-gate",
    },
  });
  assert.equal(result.verdict, VERDICT.HOLD);
  assert.ok(result.hold && result.hold.holdId);
  assert.ok(lc.getHold(result.hold.holdId));
});

test("hold lifecycle: a documented stranger is not an authority", () => {
  const lifecycle = createHoldLifecycle({ now: () => "2026-12-24T00:00:00.000Z" });
  const created = lifecycle.createHold({
    jobId: "job-stranger",
    amountCents: 100,
    ownerId: "owner-1",
    backupOwnerId: "owner-2",
    expiresAt: "2026-12-24T01:00:00.000Z",
    applicationId: "app-1",
  });
  const stranger = lifecycle.releaseHold({
    holdId: created.holdId,
    authority: { actorId: "stranger", documented: true },
    reason: "self-asserted authority",
  });
  assert.equal(stranger.ok, false);
  assert.equal(stranger.code, "UNAUTHORIZED_ACTOR");
  assert.equal(lifecycle.getHold(created.holdId).state, "ACTIVE");

  const backup = lifecycle.releaseHold({
    holdId: created.holdId,
    authority: { actorId: "owner-2", documented: true },
    reason: "backup owner approved",
  });
  assert.equal(backup.ok, true);
  assert.equal(backup.state, "RELEASED");
});

test("hold lifecycle: a released hold cannot be closed into a different disposition", () => {
  const lifecycle = createHoldLifecycle({ now: () => "2026-12-24T00:00:00.000Z" });
  const created = lifecycle.createHold({
    jobId: "job-close",
    amountCents: 100,
    ownerId: "owner-1",
    expiresAt: "2026-12-24T01:00:00.000Z",
  });
  const released = lifecycle.releaseHold({
    holdId: created.holdId,
    authority: { actorId: "owner-1", documented: true },
  });
  assert.equal(released.ok, true);
  const closed = lifecycle.closeHold({
    holdId: created.holdId,
    authority: { actorId: "owner-1", documented: true },
    disposition: "REFUNDED",
  });
  assert.equal(closed.ok, false);
  assert.equal(closed.code, "HOLD_ALREADY_CLOSED");
  assert.equal(lifecycle.getHold(created.holdId).state, "RELEASED");
});

test("hold lifecycle: creating the same hold twice fails closed instead of overwriting it", () => {
  const lifecycle = createHoldLifecycle({ now: () => "2026-12-24T00:00:00.000Z" });
  const request = {
    jobId: "job-dup",
    amountCents: 100,
    ownerId: "owner-1",
    expiresAt: "2026-12-24T01:00:00.000Z",
  };
  const first = lifecycle.createHold(request);
  assert.equal(first.ok, true);
  lifecycle.releaseHold({ holdId: first.holdId, authority: { actorId: "owner-1", documented: true } });
  const second = lifecycle.createHold(request);
  assert.equal(second.ok, false);
  assert.equal(second.code, "HOLD_ID_COLLISION");
  assert.equal(lifecycle.getHold(first.holdId).state, "RELEASED");
});

test("hold lifecycle: version", () => {
  assert.equal(HOLD_LIFECYCLE_VERSION, "CG-HOLD/1");
});

test("hold lifecycle: prototype status is honest", () => {
  const s = status();
  assert.equal(s.runMode, "OFFLINE_PROTOTYPE");
  assert.equal(s.automaticExpiry, "IMPLEMENTED_IN_PROCESS");
  assert.equal(s.humanEscalation, "IMPLEMENTED_IN_PROCESS");
  assert.equal(s.authorityModel, "SELF_ASSERTED_PROTOTYPE_HARDENING_NOT_AUTHENTICATION");
});

test("agent-gate: hold fields are vocabulary only", () => {
  assert.deepEqual(HOLD_FIELDS, ["holdId", "ownerId", "backupOwnerId", "expiresAt", "escalationAt"]);
  const s = holdLifecycleStatus();
  assert.equal(s.automaticExpiry, "NOT_BUILT");
  assert.equal(s.humanEscalation, "NOT_BUILT");
});