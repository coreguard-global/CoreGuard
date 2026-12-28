import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openSqliteStorage } from "../../packages/agent-commerce/prod/sqlite-storage.mjs";
import { SCHEMA_VERSION_V1, SQLITE_DDL } from "../../packages/agent-commerce/prod/schema.mjs";

function tmpDb(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg063-"));
  return { dir, dbPath: path.join(dir, name) };
}

function makeV1Db(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys=ON;");
  db.exec("BEGIN IMMEDIATE");
  for (const ddl of SQLITE_DDL) db.exec(ddl);
  db.prepare("INSERT INTO meta(key,value) VALUES(?,?)").run("schema_version", SCHEMA_VERSION_V1);
  db.prepare("INSERT INTO tenants(id,name,status,created_at,updated_at,metadata) VALUES(?,?,?,?,?,?)")
    .run("t1", "Tenant 1", "active", "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z", "{}" );
  db.exec("COMMIT");
  db.close();
}

function seedTenants(db) {
  db.ensureTenant({ id: "t1", name: "T1" });
  db.ensureTenant({ id: "t2", name: "T2" });
}

function baseOp(overrides = {}) {
  return {
    tenantId: "t1", opId: "op1", status: "PENDING", payloadDigest: "sha256:op1",
    currentAttemptId: null, authorizationRef: "auth1", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}
function baseAttempt(overrides = {}) {
  return {
    tenantId: "t1", attemptId: "at1", opId: "op1", status: "PENDING", payloadDigest: "sha256:op1",
    createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", ...overrides,
  };
}
function baseOutbox(overrides = {}) {
  return {
    tenantId: "t1", outboxId: "obx1", opId: "op1", attemptId: "at1", idempotencyKey: "idem-1",
    status: "NOT_DISPATCHED", executorRef: null, lastError: null, providerProfile: "A",
    createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", ...overrides,
  };
}
function baseEvidence(overrides = {}) {
  return {
    tenantId: "t1", evidenceId: "ev1", opId: "op1", outboxId: "obx1", attemptId: "at1", idempotencyKey: "idem-1",
    source: "provider-lookup", providerProfile: "A", lookupResultJson: { ok: true }, observedStatus: "SUCCESS", confidence: "HIGH",
    createdAt: "2026-01-01T00:00:00Z", ...overrides,
  };
}
function baseRecovery(overrides = {}) {
  return {
    tenantId: "t1", recoveryId: "rec1", opId: "op1", attemptId: "at1", outboxId: "obx1", idempotencyKey: "idem-1",
    previousState: "DISPATCHED_UNKNOWN", lookupResultJson: '{"ok":true}', receiverMode: "A", resultingState: "EXTERNAL_SUCCESS_CONFIRMED",
    recoveryDecision: "CONFIRM_SUCCESS", reason: "provider confirmed", actorType: "system", actorId: "worker-1",
    createdAt: "2026-01-01T00:00:00Z", ...overrides,
  };
}

function seedOpGraph(db, tenantId = "t1", opId = "op1", attemptId = "at1", outboxId = "obx1") {
  db.createCgOperation(baseOp({ tenantId, opId, payloadDigest: `sha256:${opId}` }));
  db.createCgOperationAttempt(baseAttempt({ tenantId, opId, attemptId, payloadDigest: `sha256:${opId}` }));
  db.createCgOutbox(baseOutbox({ tenantId, opId, attemptId, outboxId, idempotencyKey: `idem-${outboxId}` }));
}

test("v2 adapter: create/get/list operation with tenant isolation", () => {
  const db = openSqliteStorage(":memory:");
  seedTenants(db);
  db.createCgOperation(baseOp({ tenantId: "t1", opId: "op1" }));
  db.createCgOperation(baseOp({ tenantId: "t2", opId: "op1", payloadDigest: "sha256:other" }));
  assert.equal(db.getCgOperation("t1", "op1").tenantId, "t1");
  assert.equal(db.getCgOperation("t2", "op1").payloadDigest, "sha256:other");
  assert.equal(db.getCgOperation("t1", "missing"), null);
  assert.equal(db.listCgOperations("t1").length, 1);
  assert.equal(db.listCgOperations("t2").length, 1);
  assert.equal(db.listCgOperations("t1", { status: "PENDING" })[0].opId, "op1");
  db.close();
});

test("v2 adapter: no silent overwrite on duplicate operation/attempt", () => {
  const db = openSqliteStorage(":memory:");
  seedTenants(db);
  db.createCgOperation(baseOp());
  assert.throws(() => db.createCgOperation(baseOp({ payloadDigest: "sha256:changed" })));
  assert.equal(db.getCgOperation("t1", "op1").payloadDigest, "sha256:op1");
  db.createCgOperationAttempt(baseAttempt());
  assert.throws(() => db.createCgOperationAttempt(baseAttempt({ payloadDigest: "sha256:changed" })));
  assert.equal(db.getCgOperationAttempt("t1", "at1").payloadDigest, "sha256:op1");
  db.close();
});

test("v2 adapter: attempt must bind to existing operation (FK) and tenant isolation", () => {
  const db = openSqliteStorage(":memory:");
  seedTenants(db);
  db.createCgOperation(baseOp({ tenantId: "t1", opId: "op1" }));
  assert.throws(() => db.createCgOperationAttempt(baseAttempt({ tenantId: "t1", opId: "missing" })));
  // cross-tenant: op exists in t1 but attempt inserted for t2 with op1 not present in t2
  assert.throws(() => db.createCgOperationAttempt(baseAttempt({ tenantId: "t2", opId: "op1", attemptId: "at-x" })));
  assert.equal(db.listCgOperationAttempts("t1").length, 0);
  db.close();
});

test("v2 adapter: outbox enforces composite identity (cross-op/cross-tenant rejected) and uniqueness", () => {
  const db = openSqliteStorage(":memory:");
  seedTenants(db);
  db.createCgOperation(baseOp({ tenantId: "t1", opId: "op1" }));
  db.createCgOperation(baseOp({ tenantId: "t1", opId: "op2", payloadDigest: "sha256:op2" }));
  db.createCgOperationAttempt(baseAttempt({ tenantId: "t1", attemptId: "at1", opId: "op1" }));
  db.createCgOperationAttempt(baseAttempt({ tenantId: "t1", attemptId: "at2", opId: "op2", payloadDigest: "sha256:op2" }));
  db.createCgOutbox(baseOutbox());
  // duplicate outbox id (pk)
  assert.throws(() => db.createCgOutbox(baseOutbox({ idempotencyKey: "idem-other" })));
  // duplicate op (unique tenant_id,op_id)
  assert.throws(() => db.createCgOutbox(baseOutbox({ outboxId: "obx2", idempotencyKey: "idem-2" })));
  // cross-op attempt rejected (F1 composite FK)
  assert.throws(() => db.createCgOutbox(baseOutbox({ outboxId: "obx-bad", opId: "op1", attemptId: "at2", idempotencyKey: "idem-bad" })));
  // cross-tenant rejected
  db.createCgOperation(baseOp({ tenantId: "t2", opId: "op1", payloadDigest: "sha256:t2" }));
  db.createCgOperationAttempt(baseAttempt({ tenantId: "t2", opId: "op1", attemptId: "at-t2", payloadDigest: "sha256:t2" }));
  assert.throws(() => db.createCgOutbox(baseOutbox({ tenantId: "t1", outboxId: "obx-x", opId: "op1", attemptId: "at-t2", idempotencyKey: "idem-x" })));
  assert.equal(db.listCgOutbox("t1").length, 1);
  assert.equal(db.listCgOutbox("t2").length, 0);
  db.close();
});

test("v2 adapter: evidence/recovery reject foreign/mismatched identity and keep tenant isolation", () => {
  const db = openSqliteStorage(":memory:");
  seedTenants(db);
  seedOpGraph(db, "t1", "op1", "at1", "obx1");
  seedOpGraph(db, "t1", "op2", "at2", "obx2");

  db.createCgOutcomeEvidence(baseEvidence());
  // mismatched op/outbox/attempt composite (obx1 belongs to op1/at1)
  assert.throws(() => db.createCgOutcomeEvidence(baseEvidence({ evidenceId: "ev-bad", opId: "op2", outboxId: "obx1", attemptId: "at1" })));
  // foreign outbox
  assert.throws(() => db.createCgOutcomeEvidence(baseEvidence({ evidenceId: "ev-bad2", outboxId: "missing" })));
  // tenant isolation: cannot read t1 evidence as t2
  assert.equal(db.getCgOutcomeEvidence("t2", "ev1"), null);
  assert.equal(db.listCgOutcomeEvidence("t2").length, 0);

  db.createCgRecoveryAudit(baseRecovery());
  assert.throws(() => db.createCgRecoveryAudit(baseRecovery({ recoveryId: "rec-bad", opId: "op2", outboxId: "obx1", attemptId: "at1" })));
  assert.equal(db.getCgRecoveryAudit("t2", "rec1"), null);
  assert.equal(db.listCgRecoveryAudit("t1", { opId: "op1" }).length, 1);
  assert.equal(db.listCgRecoveryAudit("t1", { opId: "op2" }).length, 0);
  db.close();
});

test("v2 adapter: atomic related writes commit together and rollback leaves no partial rows", () => {
  const db = openSqliteStorage(":memory:");
  seedTenants(db);

  // commit together
  db.tx(() => {
    db.createCgOperation(baseOp({ opId: "op-atomic" }));
    db.createCgOperationAttempt(baseAttempt({ opId: "op-atomic", attemptId: "at-atomic" }));
    db.createCgOutbox(baseOutbox({ opId: "op-atomic", attemptId: "at-atomic", outboxId: "obx-atomic", idempotencyKey: "idem-atomic" }));
  });
  assert.equal(db.getCgOperation("t1", "op-atomic").opId, "op-atomic");
  assert.equal(db.getCgOutbox("t1", "obx-atomic").status, "NOT_DISPATCHED");

  // rollback on intermediate failure
  assert.throws(() => {
    db.tx(() => {
      db.createCgOperation(baseOp({ opId: "op-rb" }));
      db.createCgOperationAttempt(baseAttempt({ opId: "op-rb", attemptId: "at-rb" }));
      // invalid status triggers CHECK failure
      db.createCgOutbox(baseOutbox({ opId: "op-rb", attemptId: "at-rb", outboxId: "obx-rb", idempotencyKey: "idem-rb", status: "NOT_A_STATUS" }));
    });
  });
  assert.equal(db.getCgOperation("t1", "op-rb"), null);
  assert.equal(db.getCgOperationAttempt("t1", "at-rb"), null);
  assert.equal(db.getCgOutbox("t1", "obx-rb"), null);
  // previously committed state preserved
  assert.equal(db.getCgOperation("t1", "op-atomic").opId, "op-atomic");
  db.close();
});

test("v2 adapter: tenant-scoped updates do not affect other tenants", () => {
  const db = openSqliteStorage(":memory:");
  seedTenants(db);
  seedOpGraph(db, "t1", "op1", "at1", "obx1");
  seedOpGraph(db, "t2", "op1", "at1", "obx1");

  const updated = db.updateCgOutbox("t1", "obx1", { status: "DISPATCH_PENDING", executorRef: "exec1" });
  assert.equal(updated.status, "DISPATCH_PENDING");
  assert.equal(db.getCgOutbox("t2", "obx1").status, "NOT_DISPATCHED");

  const none = db.updateCgOutbox("t2", "missing", { status: "DISPATCH_PENDING" });
  assert.equal(none, null);
  db.close();
});

test("v2 adapter: v1->v2 migrated DB supports v2 adapter methods and preserves v1 data", () => {
  const { dbPath } = tmpDb("migrated.sqlite");
  makeV1Db(dbPath);
  const db = openSqliteStorage(dbPath);
  assert.equal(db.getTenant("t1").id, "t1");
  db.createCgOperation(baseOp({ tenantId: "t1", opId: "op-mig" }));
  db.createCgOperationAttempt(baseAttempt({ tenantId: "t1", opId: "op-mig", attemptId: "at-mig" }));
  db.createCgOutbox(baseOutbox({ tenantId: "t1", opId: "op-mig", attemptId: "at-mig", outboxId: "obx-mig", idempotencyKey: "idem-mig" }));
  db.close();

  const reopened = openSqliteStorage(dbPath);
  assert.equal(reopened.getTenant("t1").name, "Tenant 1");
  assert.equal(reopened.getCgOperation("t1", "op-mig").status, "PENDING");
  assert.equal(reopened.getCgOutbox("t1", "obx-mig").attemptId, "at-mig");
  reopened.close();
});

test("v2 adapter: provider capability is tenant-scoped and upsert is explicit", () => {
  const db = openSqliteStorage(":memory:");
  seedTenants(db);
  const a = db.upsertCgProviderCapability({ tenantId: "t1", providerId: "p1", declaredMode: "A", supportsIdempotencyDeclared: true, supportsLookupDeclared: false, verificationStatus: "DECLARED" });
  assert.equal(a.declaredMode, "A");
  assert.equal(a.supportsIdempotencyDeclared, true);
  const b = db.upsertCgProviderCapability({ tenantId: "t1", providerId: "p1", declaredMode: "B", supportsLookupDeclared: true });
  assert.equal(b.declaredMode, "B");
  assert.equal(b.supportsIdempotencyDeclared, true); // preserved
  assert.equal(b.supportsLookupDeclared, true);
  assert.equal(db.getCgProviderCapability("t2", "p1"), null);
  assert.equal(db.listCgProviderCapabilities("t1").length, 1);
  // invalid mode fails by CHECK
  assert.throws(() => db.upsertCgProviderCapability({ tenantId: "t1", providerId: "p2", declaredMode: "Z" }));
  db.close();
});
