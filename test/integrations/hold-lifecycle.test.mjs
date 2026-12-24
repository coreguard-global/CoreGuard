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

test("hold lifecycle: version", () => {
  assert.equal(HOLD_LIFECYCLE_VERSION, "CG-HOLD/1");
});

test("hold lifecycle: prototype status is honest", () => {
  const s = status();
  assert.equal(s.runMode, "ONLINE_PROTOTYPE");
  assert.equal(s.automaticExpiry, "IMPLEMENTED");
  assert.equal(s.humanEscalation, "IMPLEMENTED");
  assert.equal(s.namedOwner, "IMPLEMENTED");
  assert.equal(s.documentedAuthority, "IMPLEMENTED");
  assert.equal(s.humanQueue, "PRODUCTION");
});

test("agent-gate: hold fields are vocabulary only", () => {
  assert.deepEqual(HOLD_FIELDS, ["holdId", "ownerId", "backupOwnerId", "expiresAt", "escalationAt"]);
  const s = holdLifecycleStatus();
  assert.equal(s.automaticExpiry, "IMPLEMENTED");
  assert.equal(s.humanEscalation, "IMPLEMENTED");
  assert.equal(s.namedOwner, "IMPLEMENTED");
  assert.equal(s.documentedAuthority, "IMPLEMENTED");
});

test("hold lifecycle: response SLA fails closed", () => {
  const lifecycle = createHoldLifecycle({ now: () => "2026-12-24T00:00:00.000Z" });
  const created = lifecycle.createHold({
    jobId: "job-sla",
    amountCents: 50,
    ownerId: "owner-1",
    expiresAt: "2026-12-24T02:00:00.000Z",
    responseSlaMs: 1800000,
  });
  const before = lifecycle.status(created.holdId, "2026-12-24T00:15:00.000Z");
  assert.equal(before.state, "ACTIVE");
  assert.equal(before.slaBreached, false);
  const breached = lifecycle.status(created.holdId, "2026-12-24T00:45:00.000Z");
  assert.equal(breached.state, "EXPIRED");
  assert.equal(breached.decision, "HOLD");
  assert.equal(breached.slaBreached, true);
  const esc = lifecycle.escalateExpired("2026-12-24T00:45:00.000Z");
  assert.equal(esc.escalated, 1);
  assert.equal(esc.events[0].reason, "hold response SLA breached without owner response");
  assert.equal(esc.events[0].humanQueue, true);
});

test("hold lifecycle: human queue tasks are taken and resolved by a documented human", () => {
  const lifecycle = createHoldLifecycle({ now: () => "2026-12-24T00:00:00.000Z" });
  const created = lifecycle.createHold({
    jobId: "job-hq",
    amountCents: 60,
    ownerId: "owner-1",
    expiresAt: "2026-12-24T01:00:00.000Z",
  });
  lifecycle.escalateExpired("2026-12-24T02:00:00.000Z");
  const tasks = lifecycle.listHumanTasks();
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].state, "PENDING");
  const taken = lifecycle.takeHumanTask();
  assert.equal(taken.ok, true);
  assert.equal(taken.task.state, "CLAIMED");
  const empty = lifecycle.takeHumanTask();
  assert.equal(empty.ok, false);
  const undoc = lifecycle.acknowledgeHumanTask({ taskId: taken.task.taskId, actorId: "human-1", action: "CLOSE", disposition: "REFUNDED" });
  assert.equal(undoc.ok, false);
  assert.equal(undoc.code, "UNDOCUMENTED_AUTHORITY");
  assert.equal(lifecycle.documentHumanAuthority("human-1").ok, true);
  const ack = lifecycle.acknowledgeHumanTask({ taskId: taken.task.taskId, actorId: "human-1", action: "CLOSE", disposition: "REFUNDED" });
  assert.equal(ack.ok, true);
  assert.equal(ack.decision, "DENY");
  assert.equal(ack.state, "REFUNDED");
  const hold = lifecycle.getHold(created.holdId);
  assert.equal(hold.state, "REFUNDED");
});

test("hold lifecycle: documented human authority can release without the documented flag", () => {
  const lifecycle = createHoldLifecycle({ now: () => "2026-12-24T00:00:00.000Z" });
  const created = lifecycle.createHold({
    jobId: "job-rel",
    amountCents: 10,
    ownerId: "owner-1",
    expiresAt: "2026-12-24T01:00:00.000Z",
  });
  lifecycle.escalateExpired("2026-12-24T02:00:00.000Z");
  const denied = lifecycle.releaseHold({ holdId: created.holdId, authority: { actorId: "human-1" }, reason: "not documented" });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, "UNDOCUMENTED_AUTHORITY");
  assert.equal(lifecycle.documentHumanAuthority("human-1").ok, true);
  const released = lifecycle.releaseHold({ holdId: created.holdId, authority: { actorId: "human-1" }, reason: "human release" });
  assert.equal(released.ok, true);
  assert.equal(released.state, "RELEASED");
  assert.equal(released.decision, "ALLOW");
});

test("hold lifecycle: human tasks and documented humans persist", () => {
  const dir = mkdtempSync(join(tmpdir(), "cg-hold-"));
  const storePath = join(dir, "holds.json");
  const lc1 = createHoldLifecycle({ storePath, now: () => "2026-12-24T00:00:00.000Z" });
  const created = lc1.createHold({
    jobId: "job-persist-hq",
    amountCents: 100,
    ownerId: "owner-1",
    expiresAt: "2026-12-24T01:00:00.000Z",
  });
  lc1.escalateExpired("2026-12-24T02:00:00.000Z");
  lc1.documentHumanAuthority("human-persist");
  const lc2 = createHoldLifecycle({ storePath, now: () => "2026-12-24T00:00:00.000Z" });
  assert.ok(lc2.getHold(created.holdId));
  const tasks = lc2.listHumanTasks();
  assert.equal(tasks.length, 1);
  const doc = lc2.releaseHold({ holdId: created.holdId, authority: { actorId: "human-persist" }, reason: "human release" });
  assert.equal(doc.ok, true);
  assert.equal(doc.decision, "ALLOW");
  rmSync(dir, { recursive: true, force: true });
});