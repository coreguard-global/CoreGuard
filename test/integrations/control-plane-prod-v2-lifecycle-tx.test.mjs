import test from "node:test";
import assert from "node:assert/strict";
import { openSqliteStorage } from "../../packages/agent-commerce/prod/sqlite-storage.mjs";
import { applyV2LifecycleTransition } from "../../packages/agent-commerce/prod/v2-lifecycle-tx.mjs";

function seed(db, { outboxStatus = "NOT_DISPATCHED" } = {}) {
  db.ensureTenant({ id: "t1", name: "T1" });
  db.ensureTenant({ id: "t2", name: "T2" });
  db.createCgOperation({ tenantId: "t1", opId: "op1", status: "PENDING", payloadDigest: "sha256:op1", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" });
  db.createCgOperationAttempt({ tenantId: "t1", opId: "op1", attemptId: "at1", status: "PENDING", payloadDigest: "sha256:op1", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" });
  db.createCgOutbox({ tenantId: "t1", opId: "op1", attemptId: "at1", outboxId: "obx1", idempotencyKey: "idem-1", status: outboxStatus, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" });
}

test("valid non-confirming outbox transition (atomic)", () => {
  const db = openSqliteStorage(":memory:");
  seed(db);
  const res = applyV2LifecycleTransition(db, { tenantId: "t1", outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "NOT_DISPATCHED", toStatus: "DISPATCH_PENDING" } });
  assert.equal(res.outbox.status, "DISPATCH_PENDING");
  assert.equal(db.getCgOutbox("t1", "obx1").status, "DISPATCH_PENDING");
  db.close();
});

test("valid non-confirming operation/attempt transitions", () => {
  const db = openSqliteStorage(":memory:");
  seed(db);
  const res = applyV2LifecycleTransition(db, {
    tenantId: "t1",
    operation: { opId: "op1", expectedStatus: "PENDING", toStatus: "ABORTED_FINAL" },
    attempt: { attemptId: "at1", opId: "op1", expectedStatus: "PENDING", toStatus: "REJECTED" },
  });
  assert.equal(res.operation.status, "ABORTED_FINAL");
  assert.equal(res.attempt.status, "REJECTED");
  db.close();
});

test("invalid transition rejected and no partial update", () => {
  const db = openSqliteStorage(":memory:");
  seed(db, { outboxStatus: "NOT_DISPATCHED" });
  assert.throws(() => applyV2LifecycleTransition(db, {
    tenantId: "t1",
    outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "NOT_DISPATCHED", toStatus: "DISPATCHED_UNKNOWN" }, // invalid
  }), (e) => e.code === 'V2_INVALID_TRANSITION');
  assert.equal(db.getCgOutbox("t1", "obx1").status, "NOT_DISPATCHED");
  db.close();
});

test("terminal reopen / redispatch rejected", () => {
  const db = openSqliteStorage(":memory:");
  seed(db);
  applyV2LifecycleTransition(db, { tenantId: "t1", operation: { opId: "op1", expectedStatus: "PENDING", toStatus: "ABORTED_FINAL" } });
  assert.throws(() => applyV2LifecycleTransition(db, { tenantId: "t1", operation: { opId: "op1", expectedStatus: "ABORTED_FINAL", toStatus: "PENDING" } }), (e) => e.code === 'V2_INVALID_TRANSITION');
  applyV2LifecycleTransition(db, { tenantId: "t1", outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "NOT_DISPATCHED", toStatus: "DISPATCH_PENDING" } });
  db.tx(() => { db.updateCgOutbox("t1", "obx1", { status: "DISPATCHED_UNKNOWN" }); }); // simulate prior state; not confirmation
  assert.throws(() => applyV2LifecycleTransition(db, { tenantId: "t1", outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "DISPATCHED_UNKNOWN", toStatus: "DISPATCH_PENDING" } }), (e) => e.code === 'V2_INVALID_TRANSITION');
  db.close();
});

test("boolean evidence cannot authorize success/confirmation", () => {
  const db = openSqliteStorage(":memory:");
  seed(db);
  applyV2LifecycleTransition(db, { tenantId: "t1", outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "NOT_DISPATCHED", toStatus: "DISPATCH_PENDING" } });
  assert.throws(() => applyV2LifecycleTransition(db, { tenantId: "t1", outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "DISPATCH_PENDING", toStatus: "EXTERNAL_SUCCESS_CONFIRMED" }, authoritativeEvidence: true }), (e) => e.code === 'V2_EVIDENCE_UNVERIFIABLE');
  assert.equal(db.getCgOutbox("t1", "obx1").status, "DISPATCH_PENDING");
  db.close();
});

test("arbitrary evidence object cannot authorize success", () => {
  const db = openSqliteStorage(":memory:");
  seed(db);
  applyV2LifecycleTransition(db, { tenantId: "t1", outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "NOT_DISPATCHED", toStatus: "DISPATCH_PENDING" } });
  assert.throws(() => applyV2LifecycleTransition(db, { tenantId: "t1", outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "DISPATCH_PENDING", toStatus: "EXTERNAL_SUCCESS_CONFIRMED" }, authoritativeEvidence: { verified: true, provider: "p" } }), (e) => e.code === 'V2_EVIDENCE_UNVERIFIABLE');
  assert.equal(db.getCgOutbox("t1", "obx1").status, "DISPATCH_PENDING");
  db.close();
});

test("UNKNOWN cannot become confirmed success and timeout cannot become confirmed failure without authoritative evidence", () => {
  const db = openSqliteStorage(":memory:");
  seed(db);
  applyV2LifecycleTransition(db, { tenantId: "t1", outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "NOT_DISPATCHED", toStatus: "DISPATCH_PENDING" } });
  applyV2LifecycleTransition(db, { tenantId: "t1", outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "DISPATCH_PENDING", toStatus: "DISPATCHED_UNKNOWN" } });
  assert.throws(() => applyV2LifecycleTransition(db, { tenantId: "t1", outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "DISPATCHED_UNKNOWN", toStatus: "EXTERNAL_SUCCESS_CONFIRMED" }, authoritativeEvidence: { note: "timeout" } }), (e) => e.code === 'V2_EVIDENCE_UNVERIFIABLE');
  assert.throws(() => applyV2LifecycleTransition(db, { tenantId: "t1", outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "DISPATCHED_UNKNOWN", toStatus: "EXTERNAL_FAILURE_CONFIRMED" }, authoritativeEvidence: false }), (e) => e.code === 'V2_EVIDENCE_UNVERIFIABLE');
  assert.equal(db.getCgOutbox("t1", "obx1").status, "DISPATCHED_UNKNOWN");
  db.close();
});

test("recovery audit cannot manufacture success", () => {
  const db = openSqliteStorage(":memory:");
  seed(db);
  applyV2LifecycleTransition(db, { tenantId: "t1", outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "NOT_DISPATCHED", toStatus: "DISPATCH_PENDING" } });
  applyV2LifecycleTransition(db, { tenantId: "t1", outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "DISPATCH_PENDING", toStatus: "DISPATCHED_UNKNOWN" } });
  // even if caller writes a recovery audit row separately, transition helper still blocks promotion
  db.createCgRecoveryAudit({ tenantId: "t1", recoveryId: "rec1", opId: "op1", attemptId: "at1", outboxId: "obx1", idempotencyKey: "idem-1", previousState: "DISPATCHED_UNKNOWN", resultingState: "EXTERNAL_SUCCESS_CONFIRMED", recoveryDecision: "PROMOTE", reason: "wishful", actorType: "system", createdAt: "2026-01-01T00:00:00Z" });
  assert.throws(() => applyV2LifecycleTransition(db, { tenantId: "t1", outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "DISPATCHED_UNKNOWN", toStatus: "EXTERNAL_SUCCESS_CONFIRMED" }, authoritativeEvidence: { recoveryId: "rec1" } }), (e) => e.code === 'V2_EVIDENCE_UNVERIFIABLE');
  assert.equal(db.getCgOutbox("t1", "obx1").status, "DISPATCHED_UNKNOWN");
  db.close();
});

test("wrong tenant and stale expected status rejected", () => {
  const db = openSqliteStorage(":memory:");
  seed(db);
  assert.throws(() => applyV2LifecycleTransition(db, { tenantId: "t2", outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "NOT_DISPATCHED", toStatus: "DISPATCH_PENDING" } }), (e) => e.code === 'V2_NOT_FOUND');
  assert.throws(() => applyV2LifecycleTransition(db, { tenantId: "t1", outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "DISPATCH_PENDING", toStatus: "DISPATCHED_UNKNOWN" } }), (e) => e.code === 'V2_CONFLICT');
  assert.equal(db.getCgOutbox("t1", "obx1").status, "NOT_DISPATCHED");
  db.close();
});

test("multi-entity atomic commit and rollback on final update failure", () => {
  const db = openSqliteStorage(":memory:");
  seed(db);
  // atomic commit
  applyV2LifecycleTransition(db, {
    tenantId: "t1",
    outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "NOT_DISPATCHED", toStatus: "DISPATCH_PENDING" },
    attempt: { attemptId: "at1", opId: "op1", expectedStatus: "PENDING", toStatus: "ABORTED" },
    operation: { opId: "op1", expectedStatus: "PENDING", toStatus: "ABORTED_FINAL" },
  });
  assert.equal(db.getCgOutbox("t1", "obx1").status, "DISPATCH_PENDING");
  assert.equal(db.getCgOperationAttempt("t1", "at1").status, "ABORTED");
  assert.equal(db.getCgOperation("t1", "op1").status, "ABORTED_FINAL");

  // rollback: first two updates would be valid alone? make a case where op update fails due to invalid transition
  const db2 = openSqliteStorage(":memory:");
  seed(db2);
  assert.throws(() => applyV2LifecycleTransition(db2, {
    tenantId: "t1",
    outbox: { outboxId: "obx1", opId: "op1", attemptId: "at1", expectedStatus: "NOT_DISPATCHED", toStatus: "DISPATCH_PENDING" },
    operation: { opId: "op1", expectedStatus: "PENDING", toStatus: "COMMITTED" }, // blocked by evidence safety
  }), (e) => e.code === 'V2_EVIDENCE_UNVERIFIABLE');
  assert.equal(db2.getCgOutbox("t1", "obx1").status, "NOT_DISPATCHED");
  assert.equal(db2.getCgOperation("t1", "op1").status, "PENDING");
  db2.close();
  db.close();
});
