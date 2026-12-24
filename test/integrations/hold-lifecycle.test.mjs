import test from "node:test";
import assert from "node:assert/strict";

import {
  HOLD_LIFECYCLE_VERSION,
  createHoldLifecycle,
  selfCheck,
  status,
} from "../../packages/hold-lifecycle/index.mjs";
import {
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

test("hold lifecycle: version", () => {
  assert.equal(HOLD_LIFECYCLE_VERSION, "CG-HOLD/1");
});

test("hold lifecycle: prototype status is honest", () => {
  const s = status();
  assert.equal(s.runMode, "OFFLINE_PROTOTYPE");
  assert.equal(s.automaticExpiry, "NOT_BUILT");
  assert.equal(s.humanEscalation, "NOT_BUILT");
});

test("agent-gate: hold fields are vocabulary only", () => {
  assert.deepEqual(HOLD_FIELDS, ["holdId", "ownerId", "backupOwnerId", "expiresAt", "escalationAt"]);
  const s = holdLifecycleStatus();
  assert.equal(s.automaticExpiry, "NOT_BUILT");
  assert.equal(s.humanEscalation, "NOT_BUILT");
});