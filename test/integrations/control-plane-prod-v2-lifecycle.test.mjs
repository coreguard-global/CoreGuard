import test from "node:test";
import assert from "node:assert/strict";
import { openSqliteStorage } from "../../packages/agent-commerce/prod/sqlite-storage.mjs";
import {
  canTransitionOperation, canTransitionAttempt, canTransitionOutbox,
  assertOperationTransition, assertAttemptTransition, assertOutboxTransition,
  assertOutboxMatchesAttempt, assertAttemptMatchesOperation,
  assertEvidenceMatchesOutbox, assertRecoveryMatchesOutbox,
  assertNoSuccessWithoutAuthoritativeEvidence, assertTimeoutDoesNotMeanFailure,
  OPERATION_TRANSITIONS, ATTEMPT_TRANSITIONS, OUTBOX_TRANSITIONS,
} from "../../packages/agent-commerce/prod/v2-lifecycle.mjs";

function seed(db) {
  db.ensureTenant({ id: "t1", name: "T1" });
  db.createCgOperation({ tenantId: "t1", opId: "op1", status: "PENDING", payloadDigest: "sha256:op1", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" });
  db.createCgOperationAttempt({ tenantId: "t1", opId: "op1", attemptId: "at1", status: "PENDING", payloadDigest: "sha256:op1", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" });
  db.createCgOutbox({ tenantId: "t1", opId: "op1", attemptId: "at1", outboxId: "obx1", idempotencyKey: "idem-1", status: "NOT_DISPATCHED", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" });
}

test("lifecycle tables: legal/terminal transitions are explicit", () => {
  assert.deepEqual(OPERATION_TRANSITIONS.PENDING, ["COMMITTED", "ABORTED_FINAL"]);
  assert.deepEqual(OPERATION_TRANSITIONS.COMMITTED, []);
  assert.deepEqual(OPERATION_TRANSITIONS.ABORTED_FINAL, []);
  assert.deepEqual(ATTEMPT_TRANSITIONS.PENDING, ["COMMITTED", "ABORTED", "REJECTED"]);
  assert.deepEqual(OUTBOX_TRANSITIONS.NOT_DISPATCHED, ["DISPATCH_PENDING"]);
  assert.deepEqual(OUTBOX_TRANSITIONS.DISPATCH_PENDING, ["DISPATCHED_UNKNOWN", "EXTERNAL_SUCCESS_CONFIRMED", "EXTERNAL_FAILURE_CONFIRMED"]);
  assert.deepEqual(OUTBOX_TRANSITIONS.DISPATCHED_UNKNOWN, ["EXTERNAL_SUCCESS_CONFIRMED", "EXTERNAL_FAILURE_CONFIRMED"]);
  assert.equal(canTransitionOutbox("DISPATCH_PENDING", "NOT_DISPATCHED"), false);
});

test("invalid transitions are rejected (operation/attempt/outbox)", () => {
  assert.throws(() => assertOperationTransition("COMMITTED", "PENDING"), /invalid operation transition/);
  assert.throws(() => assertAttemptTransition("COMMITTED", "PENDING"), /invalid attempt transition/);
  assert.throws(() => assertOutboxTransition("EXTERNAL_SUCCESS_CONFIRMED", "DISPATCH_PENDING"), /invalid outbox transition/);
  assert.throws(() => assertOutboxTransition("NOT_DISPATCHED", "EXTERNAL_SUCCESS_CONFIRMED"), /invalid outbox transition/);
});

test("terminal states cannot be reopened or redispatched", () => {
  for (const to of ["PENDING", "COMMITTED", "ABORTED_FINAL"]) {
    assert.equal(canTransitionOperation("COMMITTED", to), false);
    assert.equal(canTransitionOperation("ABORTED_FINAL", to), false);
  }
  for (const to of ["PENDING", "COMMITTED", "ABORTED", "REJECTED"]) {
    assert.equal(canTransitionAttempt("COMMITTED", to), false);
  }
  for (const to of ["NOT_DISPATCHED", "DISPATCH_PENDING", "DISPATCHED_UNKNOWN", "EXTERNAL_SUCCESS_CONFIRMED", "EXTERNAL_FAILURE_CONFIRMED"]) {
    assert.equal(canTransitionOutbox("EXTERNAL_SUCCESS_CONFIRMED", to), false);
    assert.equal(canTransitionOutbox("EXTERNAL_FAILURE_CONFIRMED", to), false);
  }
});

test("unknown/timeout is not success and cannot promote to success without evidence", () => {
  assert.deepEqual(assertTimeoutDoesNotMeanFailure({ providerTimedOut: true, observedFailureEvidence: false }), { classification: "UNKNOWN", safe: true });
  assert.throws(() => assertOutboxTransition("DISPATCH_PENDING", "EXTERNAL_SUCCESS_CONFIRMED", { authoritativeEvidence: false }), /requires authoritative evidence/);
  assert.throws(() => assertOperationTransition("PENDING", "COMMITTED", { authoritativeEvidence: false }), /requires authoritative evidence/);
  assert.throws(() => assertNoSuccessWithoutAuthoritativeEvidence({ opTargetStatus: "COMMITTED", authoritativeEvidence: false }), /without authoritative evidence/);
  // but unknown state is representable at outbox
  assert.deepEqual(assertOutboxTransition("DISPATCH_PENDING", "DISPATCHED_UNKNOWN", { authoritativeEvidence: false }), { ok: true, kind: "outbox", from: "DISPATCH_PENDING", to: "DISPATCHED_UNKNOWN" });
});

test("cross-entity identity guards reject mismatches", () => {
  const op = { tenantId: "t1", opId: "op1" };
  const attempt = { tenantId: "t1", opId: "op1", attemptId: "at1" };
  const outbox = { tenantId: "t1", opId: "op1", attemptId: "at1", outboxId: "obx1" };
  const evidence = { tenantId: "t1", opId: "op1", attemptId: "at1", outboxId: "obx1", evidenceId: "ev1" };
  const recovery = { tenantId: "t1", opId: "op1", attemptId: "at1", outboxId: "obx1", recoveryId: "rec1" };

  assert.equal(assertAttemptMatchesOperation(attempt, op), true);
  assert.equal(assertOutboxMatchesAttempt(outbox, attempt), true);
  assert.equal(assertEvidenceMatchesOutbox(evidence, outbox), true);
  assert.equal(assertRecoveryMatchesOutbox(recovery, outbox), true);

  assert.throws(() => assertAttemptMatchesOperation({ ...attempt, opId: "op2" }, op), /identity mismatch/);
  assert.throws(() => assertOutboxMatchesAttempt({ ...outbox, attemptId: "at2" }, attempt), /identity mismatch/);
  assert.throws(() => assertEvidenceMatchesOutbox({ ...evidence, outboxId: "obx2" }, outbox), /identity mismatch/);
  assert.throws(() => assertRecoveryMatchesOutbox({ ...recovery, opId: "op2" }, outbox), /identity mismatch/);
});

test("multi-entity transition rollback: invalid transition prevents partial DB update", () => {
  const db = openSqliteStorage(":memory:");
  seed(db);

  // valid transition + atomic DB writes
  db.tx(() => {
    assertOutboxTransition("NOT_DISPATCHED", "DISPATCH_PENDING", { authoritativeEvidence: false });
    db.updateCgOutbox("t1", "obx1", { status: "DISPATCH_PENDING", updatedAt: "2026-01-01T00:01:00Z" });
  });
  assert.equal(db.getCgOutbox("t1", "obx1").status, "DISPATCH_PENDING");

  // invalid transition causes rollback (no partial write)
  assert.throws(() => {
    db.tx(() => {
      db.updateCgOutbox("t1", "obx1", { status: "DISPATCHED_UNKNOWN", updatedAt: "2026-01-01T00:02:00Z" });
      // illegal: cannot go UNKNOWN -> NOT_DISPATCHED / redispatch
      assertOutboxTransition("DISPATCHED_UNKNOWN", "DISPATCH_PENDING", { authoritativeEvidence: false });
    });
  }, /invalid outbox transition/);
  assert.equal(db.getCgOutbox("t1", "obx1").status, "DISPATCH_PENDING");

  // cannot promote unknown to success without evidence
  db.tx(() => {
    assertOutboxTransition("DISPATCH_PENDING", "DISPATCHED_UNKNOWN", {});
    db.updateCgOutbox("t1", "obx1", { status: "DISPATCHED_UNKNOWN", updatedAt: "2026-01-01T00:03:00Z" });
  });
  assert.throws(() => {
    db.tx(() => {
      assertOutboxTransition("DISPATCHED_UNKNOWN", "EXTERNAL_SUCCESS_CONFIRMED", { authoritativeEvidence: false });
      db.updateCgOutbox("t1", "obx1", { status: "EXTERNAL_SUCCESS_CONFIRMED", updatedAt: "2026-01-01T00:04:00Z" });
    });
  }, /requires authoritative evidence/);
  assert.equal(db.getCgOutbox("t1", "obx1").status, "DISPATCHED_UNKNOWN");
  db.close();
});

test("retry/redispatch safety: terminal/unknown constraints prevent silent redispatch", () => {
  // DISPATCHED_UNKNOWN is not terminal but cannot go back to DISPATCH_PENDING/NOT_DISPATCHED
  assert.equal(canTransitionOutbox("DISPATCHED_UNKNOWN", "DISPATCH_PENDING"), false);
  assert.equal(canTransitionOutbox("DISPATCHED_UNKNOWN", "NOT_DISPATCHED"), false);
  // terminal cannot redispatch
  assert.equal(canTransitionOutbox("EXTERNAL_SUCCESS_CONFIRMED", "DISPATCH_PENDING"), false);
  assert.equal(canTransitionOutbox("EXTERNAL_FAILURE_CONFIRMED", "DISPATCH_PENDING"), false);
});
