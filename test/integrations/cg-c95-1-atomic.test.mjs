import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  C95_CODES,
  C95_EVIDENCE_FIELDS,
  claimBindingIdOf,
  claimIdOf,
  createC95Gate,
  createMemoryC95Store,
  intentDigestOf,
  operationKeyOf,
} from "../../packages/cg-c95/index.mjs";
import { canonicalize } from "../../packages/canonical/index.js";

const digest = (s) => "sha256:" + Buffer.from(s).toString("hex").padEnd(64, "0").slice(0, 64);
const sha = (s) => "sha256:" + createHash("sha256").update(s, "utf8").digest("hex");
const policyHash = digest("policy");
const receiptCommitment = digest("receipt");
const intent = {
  action: "pay", tool: "pay", target: "x", amount: 400000, recipient: "X", asset: "USDC",
  policyHash, receiptCommitment, chainId: 1, networkDomain: "eip155",
  protocolVersion: "CGEP/1", circuitVersion: "NOT_BUILT",
};
const intentDigest = intentDigestOf(intent);

const baseApproval = {
  provenance: "PRINCIPAL", principal: "alice", principalRequestId: "req-1", approvalId: "a1",
  intentDigest, policyHash, receiptCommitment, expiresAt: 1100,
};
const baseKey = {
  principalRequestId: "req-1", tool: "pay", target: "x", action: "pay", intentDigest,
  policyHash, receiptCommitment, chainId: 1, networkDomain: "eip155",
  protocolVersion: "CGEP/1", circuitVersion: "NOT_BUILT", asset: "USDC", amount: 400000,
  recipient: "X", scheme: "exact", requestProvenance: "NEW_PRINCIPAL_REQUEST",
};

function fixture({ principal = "alice", principalRequestId = "req-1", approvalId = "a1", expiresAt = 1100 } = {}) {
  const approval = { ...baseApproval, principal, principalRequestId, approvalId, expiresAt };
  const key = { ...baseKey, principalRequestId, approval };
  const ctx = { authenticated: { owner: principal } };
  return {
    key,
    ctx,
    approval,
    opDigest: operationKeyOf({ ...key, principal }).digest,
  };
}

function authority(id, allowed = true) {
  return Object.freeze({
    id,
    authorize() { return { authorized: allowed, authorityId: id }; },
  });
}

const outcomeAuthority = authority("test-outcome-authority");
const reconciliationAuthority = authority("test-reconciliation-authority");
const denyAuthority = authority("test-deny-authority", false);

function makeGate({
  store = createMemoryC95Store(),
  clock = () => 1000,
  reservationTtlSeconds = 90,
  retentionSeconds = 150,
  outcomeAuth = outcomeAuthority,
  reconciliationAuth = reconciliationAuthority,
  permissionScope = "TEST_ONLY",
} = {}) {
  return createC95Gate({
    store,
    clock,
    reservationTtlSeconds,
    retentionSeconds,
    outcomeAuthority: outcomeAuth,
    reconciliationAuthority: reconciliationAuth,
    permissionScope,
    mode: "test",
  });
}

function mutableClock(start = 1000) {
  let now = start;
  return {
    clock: () => now,
    set: (value) => { now = value; },
    get: () => now,
  };
}

function wrapStore(inner, overrides = {}) {
  return Object.freeze({ ...inner, ...overrides });
}

function evidenceDigestOf({ operationDigest, outcome, observedRefs, record = null }) {
  return sha(canonicalize({ operationDigest, outcome, observedRefs, record }));
}

test("no authorization-shaped output and no dispatch surface", () => {
  const gate = makeGate();
  const { key, ctx } = fixture();
  const reserved = gate.requestOnce({ ctx, key });
  for (const forbidden of ["allowedToExecute", "dispatchAuthorized", "canExecute", "noSecondEffect"]) {
    assert.equal(forbidden in reserved, false, forbidden);
  }
  assert.equal(typeof gate.dispatch, "undefined");
  assert.equal(typeof gate.execute, "undefined");
  assert.equal(gate.mode, "test");
  assert.equal(gate.permissionScope, "TEST_ONLY");
  assert.ok(C95_CODES.includes("CLAIM_BINDING_CONFLICT"));
  assert.ok(C95_CODES.includes("RECORD_AMBIGUOUS"));
});

test("source has no network execution, dispatch or wall-clock dependency", () => {
  for (const rel of ["../../packages/cg-c95/index.mjs", "../../packages/cg-c95/store.mjs"]) {
    const src = readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.doesNotMatch(src, /\bnode:(http|https|net|tls|child_process|dgram|dns)\b/);
    assert.doesNotMatch(src, /\bfetch\s*\(/);
    assert.doesNotMatch(src, /\bDate\.now\s*\(/);
    assert.doesNotMatch(src, /\ballowedToExecute\b/);
    assert.doesNotMatch(src, /\bdispatchAuthorized\b/);
    assert.doesNotMatch(src, /\bcanExecute\b/);
  }
});

test("caller-supplied authority booleans are not trusted", () => {
  const gate = makeGate({ outcomeAuth: denyAuthority });
  const { key, ctx, opDigest } = fixture();
  gate.requestOnce({ ctx, key });
  const res = gate.recordOutcome({ ctx, key, outcome: "executed", authoritativeExecuted: true, observedRefs: { txHash: "0x1" } });
  assert.equal(res.code, "OUTCOME_UNAUTHORIZED");
  assert.equal(gate.store.get(opDigest).state, "RESERVED");
});

test("unsupported store capability declarations are rejected", () => {
  const base = createMemoryC95Store();
  const bad = [
    { durable: true }, { multiProcess: true }, { global: true }, { effectMode: true },
    { kind: "redis" }, { singleProcess: false }, { synchronous: false },
  ];
  for (const override of bad) {
    const store = Object.freeze({ ...base, ...override });
    assert.throws(() => makeGate({ store }), /STORE_CAPABILITY_UNSUPPORTED/);
  }
  const missing = Object.freeze({ ...base, compareAndSwap: undefined });
  assert.throws(() => makeGate({ store: missing }), /STORE_CAPABILITY_UNSUPPORTED/);
});

test("thenable store methods are rejected without writes", () => {
  const base = createMemoryC95Store();
  const store = wrapStore(base, { get: () => Promise.resolve(null) });
  const gate = makeGate({ store });
  const { key, ctx } = fixture();
  const res = gate.requestOnce({ ctx, key });
  assert.equal(res.code, "STORE_ASYNC_FORBIDDEN");
  assert.equal(base.size(), 0);
});

test("store rejects callback insertion and never invokes it", () => {
  const store = createMemoryC95Store();
  let called = false;
  const res = store.insertIfAbsent("sha256:" + "a".repeat(64), () => { called = true; return {}; });
  assert.equal(res.inserted, false);
  assert.equal(res.code, "STORE_CALLBACK_FORBIDDEN");
  assert.equal(called, false);
  assert.equal(store.size(), 0);
});

test("required dependencies have no implicit defaults", () => {
  assert.throws(() => createC95Gate({}), /CONFIG_REQUIRED: store/);
  const store = createMemoryC95Store();
  assert.throws(() => createC95Gate({ store }), /CONFIG_REQUIRED: clock/);
  assert.throws(() => createC95Gate({ store, clock: () => 1 }), /CONFIG_REQUIRED: reservationTtlSeconds/);
  assert.throws(() => createC95Gate({ store, clock: () => 1, reservationTtlSeconds: 1 }), /CONFIG_REQUIRED: retentionSeconds/);
  assert.throws(
    () => createC95Gate({ store, clock: () => 1, reservationTtlSeconds: 1, retentionSeconds: 2 }),
    /CONFIG_REQUIRED: outcomeAuthority/,
  );
  assert.throws(
    () => createC95Gate({ store, clock: () => 1, reservationTtlSeconds: 1, retentionSeconds: 2, outcomeAuthority, reconciliationAuthority }),
    /CONFIG_REQUIRED: permissionScope/,
  );
  assert.throws(
    () => createC95Gate({ store, clock: () => 1, reservationTtlSeconds: 1, retentionSeconds: 2, outcomeAuthority, reconciliationAuthority, permissionScope: "TEST_ONLY" }),
    /CONFIG_REQUIRED: mode/,
  );
});

test("permissionScope NONE forbids writes but allows existing reads", () => {
  const store = createMemoryC95Store();
  const gate = makeGate({ store });
  const { key, ctx, opDigest } = fixture();
  assert.equal(gate.requestOnce({ ctx, key }).code, "EXECUTION_RESERVED");
  const none = makeGate({ store, permissionScope: "NONE" });
  const read = none.requestOnce({ ctx, key });
  assert.equal(read.code, "PENDING");
  assert.equal(read.permissionScope, "NONE");
  const write = none.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  assert.equal(write.code, "PERMISSION_NONE");
  assert.equal(store.get(opDigest).state, "RESERVED");
});

test("same-operation duplicate claim is idempotent", () => {
  const gate = makeGate();
  const { key, ctx, opDigest } = fixture();
  gate.requestOnce({ ctx, key });
  const first = gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  assert.equal(first.code, "OUTCOME_RECORDED");
  const claimId = claimIdOf({ operationDigest: opDigest, outcome: "executed" });
  const claim1 = gate.store.getClaim(claimId);
  assert.equal(claim1.state, "COMMITTED");
  const second = gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  assert.equal(second.code, "REPLAY_EXECUTED");
  assert.equal(gate.store.getClaim(claimId).version, claim1.version);
  assert.equal(gate.store.evidenceSize(), 1);
});

test("full eight-field claim binding is enforced by the store", () => {
  const gate = makeGate();
  const { key, ctx, opDigest } = fixture();
  gate.requestOnce({ ctx, key });
  gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  const claimId = claimIdOf({ operationDigest: opDigest, outcome: "executed" });
  const claim = gate.store.getClaim(claimId);
  assert.equal(claim.binding.claimId, claimId);
  assert.equal(claim.claimBindingId, claimBindingIdOf(claim.binding));

  for (const field of C95_EVIDENCE_FIELDS) {
    const tampered = {
      ...claim.binding,
      [field]: field === "outcome" ? "not_executed" : "sha256:" + "b".repeat(64),
    };
    const res = gate.store.markEvidenceCommitted({ claimId, expectedClaimVersion: claim.version, binding: tampered });
    assert.equal(res.ok, false, field);
    assert.ok(res.code === "CLAIM_BINDING_CONFLICT" || res.code === "BINDING_MISMATCH", `${field}: ${res.code}`);
  }
});

test("conflicting claim binding is rejected without mutation", () => {
  const gate = makeGate();
  const { key, ctx, opDigest } = fixture();
  gate.requestOnce({ ctx, key });
  gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  const claimId = claimIdOf({ operationDigest: opDigest, outcome: "executed" });
  const claim = gate.store.getClaim(claimId);
  const res = gate.store.markEvidenceCommitted({
    claimId,
    expectedClaimVersion: claim.version,
    binding: { ...claim.binding, principal: "mallory" },
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, "CLAIM_BINDING_CONFLICT");
  assert.equal(gate.store.getClaim(claimId).version, claim.version);
});

test("terminal state is immutable and conflicts are appended, not overwritten", () => {
  const gate = makeGate();
  const { key, ctx, opDigest } = fixture();
  gate.requestOnce({ ctx, key });
  gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  const before = gate.store.get(opDigest);
  const res = gate.recordOutcome({ ctx, key, outcome: "not_executed", observedRefs: { checked: "x" } });
  assert.equal(res.code, "RECORD_CONFLICT");
  assert.equal(res.conflictRecorded, true);
  const after = gate.store.get(opDigest);
  assert.equal(after.state, "EXECUTED");
  assert.equal(after.version, before.version);
  assert.equal(gate.store.conflictCount(), 1);
});

test("UNKNOWN creates no claim or evidence-index entry", () => {
  const gate = makeGate();
  const { key, ctx, opDigest } = fixture();
  gate.requestOnce({ ctx, key });
  const res = gate.recordOutcome({ ctx, key, outcome: "unknown", observedRefs: { error: "timeout" } });
  assert.equal(res.code, "UNKNOWN_RECORDED");
  assert.equal(gate.store.evidenceSize(), 0);
  assert.equal(gate.store.get(opDigest).claimId, null);
  assert.equal(gate.store.get(opDigest).state, "UNKNOWN");
});

test("UNKNOWN-to-UNKNOWN is idempotent for the same observation and divergent otherwise", () => {
  const gate = makeGate();
  const { key, ctx, opDigest } = fixture();
  gate.requestOnce({ ctx, key });
  gate.recordOutcome({ ctx, key, outcome: "unknown", observedRefs: { error: "timeout" } });
  const version = gate.store.get(opDigest).version;
  const same = gate.recordOutcome({ ctx, key, outcome: "unknown", observedRefs: { error: "timeout" } });
  assert.equal(same.code, "UNKNOWN_RECORDED");
  assert.equal(same.replay, true);
  assert.equal(gate.store.get(opDigest).version, version);
  const diff = gate.recordOutcome({ ctx, key, outcome: "unknown", observedRefs: { error: "different" } });
  assert.equal(diff.code, "UNKNOWN_OBSERVATION_DIVERGENT");
  assert.equal(gate.store.get(opDigest).version, version);
  assert.equal(gate.store.conflictCount(), 1);
});

test("UNKNOWN to terminal requires outcome authority and full binding", () => {
  const store = createMemoryC95Store();
  const gate = makeGate({ store });
  const { key, ctx, opDigest } = fixture();
  gate.requestOnce({ ctx, key });
  gate.recordOutcome({ ctx, key, outcome: "unknown", observedRefs: { error: "timeout" } });

  const denied = makeGate({ store, outcomeAuth: denyAuthority });
  const no = denied.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  assert.equal(no.code, "OUTCOME_UNAUTHORIZED");
  assert.equal(store.get(opDigest).state, "UNKNOWN");

  const yes = gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  assert.equal(yes.code, "OUTCOME_RECORDED");
  assert.equal(yes.state, "EXECUTED");
  assert.equal(store.get(opDigest).claimState, "COMMITTED");
});

test("expiration is inclusive at retainedUntil and never implies NOT_EXECUTED", () => {
  const clock = mutableClock(1000);
  const gate = makeGate({ clock: clock.clock, retentionSeconds: 10, reservationTtlSeconds: 5 });
  const { key, ctx, opDigest } = fixture();
  gate.requestOnce({ ctx, key });
  clock.set(1010);
  const res = gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  assert.equal(res.code, "EXPIRED");
  assert.equal(res.retentionExpired, true);
  assert.equal(gate.store.get(opDigest).state, "RESERVED");
  assert.equal(gate.store.evidenceSize(), 0);
});

test("expiration boundary: retainedUntil-1 allowed, retainedUntil+1 blocked", () => {
  const clock = mutableClock(1000);
  const gate = makeGate({ clock: clock.clock, retentionSeconds: 10, reservationTtlSeconds: 5 });
  const a = fixture({ principalRequestId: "req-before" });
  gate.requestOnce({ ctx: a.ctx, key: a.key });
  clock.set(1009);
  const before = gate.recordOutcome({ ctx: a.ctx, key: a.key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  assert.equal(before.code, "OUTCOME_RECORDED");

  const clock2 = mutableClock(1000);
  const gate2 = makeGate({ clock: clock2.clock, retentionSeconds: 10, reservationTtlSeconds: 5 });
  const b = fixture({ principalRequestId: "req-after" });
  gate2.requestOnce({ ctx: b.ctx, key: b.key });
  clock2.set(1011);
  const after = gate2.recordOutcome({ ctx: b.ctx, key: b.key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  assert.equal(after.code, "EXPIRED");
  assert.equal(after.state, "RESERVED");
});

test("claims and evidence-index entries explicitly inherit the operation anchor", () => {
  const gate = makeGate({ retentionSeconds: 10, reservationTtlSeconds: 5 });
  const { key, ctx, opDigest } = fixture();
  gate.requestOnce({ ctx, key });
  gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  const claimId = claimIdOf({ operationDigest: opDigest, outcome: "executed" });
  const claim = gate.store.getClaim(claimId);
  const evidence = gate.store.getEvidence(claimId);
  const op = gate.store.get(opDigest);
  assert.equal(claim.retentionAnchor, op.reservedAt);
  assert.equal(claim.retainedUntil, op.retainedUntil);
  assert.equal(evidence.retentionAnchor, op.reservedAt);
  assert.equal(evidence.retainedUntil, op.retainedUntil);
});

test("reads and retries never extend retention", () => {
  const clock = mutableClock(1000);
  const gate = makeGate({ clock: clock.clock, retentionSeconds: 10, reservationTtlSeconds: 5 });
  const { key, ctx, opDigest } = fixture();
  gate.requestOnce({ ctx, key });
  const retained = gate.store.get(opDigest).retainedUntil;
  clock.set(1005);
  gate.requestOnce({ ctx, key: { ...key, requestProvenance: "RETRY" } });
  clock.set(1006);
  gate.requestOnce({ ctx, key: { ...key, requestProvenance: "RESUBMISSION" } });
  assert.equal(gate.store.get(opDigest).retainedUntil, retained);
  clock.set(1010);
  assert.equal(gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } }).code, "EXPIRED");
});

test("a CLAIMED claim cannot commit after the operation retention horizon", () => {
  const clock = mutableClock(1000);
  const gate = makeGate({ clock: clock.clock, retentionSeconds: 10, reservationTtlSeconds: 5 });
  const { key, ctx, opDigest } = fixture();
  gate.requestOnce({ ctx, key });
  const observedRefs = { txHash: "0x1" };
  const evidenceDigest = evidenceDigestOf({ operationDigest: opDigest, outcome: "executed", observedRefs });
  const claimId = claimIdOf({ operationDigest: opDigest, outcome: "executed" });
  const binding = {
    operationDigest: opDigest,
    evidenceDigest,
    principal: "alice",
    principalRequestId: "req-1",
    intentDigest,
    outcome: "executed",
    authorityId: outcomeAuthority.id,
    claimId,
  };
  const claimRow = {
    spec: "CG-C95/1",
    claimId,
    operationDigest: opDigest,
    state: "CLAIMED",
    binding,
    claimBindingId: claimBindingIdOf(binding),
    retentionAnchor: 1000,
    retainedUntil: 1010,
    createdAt: 1000,
    version: 1,
  };
  const inserted = gate.store.insertEvidenceIfAbsent(claimId, claimRow);
  assert.equal(inserted.inserted, true);
  clock.set(1010);
  const res = gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs });
  assert.equal(res.code, "EXPIRED");
  assert.equal(gate.store.getClaim(claimId).state, "CLAIMED");
  assert.equal(gate.store.get(opDigest).state, "RESERVED");
});

test("a COMMITTED claim remains readable and immutable after expiration", () => {
  const clock = mutableClock(1000);
  const gate = makeGate({ clock: clock.clock, retentionSeconds: 10, reservationTtlSeconds: 5 });
  const { key, ctx, opDigest } = fixture();
  gate.requestOnce({ ctx, key });
  gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  const claimId = claimIdOf({ operationDigest: opDigest, outcome: "executed" });
  const before = gate.store.getClaim(claimId);
  clock.set(1010);
  const replay = gate.requestOnce({ ctx, key: { ...key, requestProvenance: "RETRY" } });
  assert.equal(replay.code, "REPLAY_EXECUTED");
  assert.equal(replay.retentionExpired, true);
  const same = gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  assert.equal(same.code, "REPLAY_EXECUTED");
  assert.equal(same.retentionExpired, true);
  const diff = gate.recordOutcome({ ctx, key, outcome: "not_executed", observedRefs: { checked: "x" } });
  assert.equal(diff.code, "RECORD_CONFLICT");
  assert.equal(diff.conflictRecorded, true);
  assert.equal(gate.store.getClaim(claimId).version, before.version);
  assert.equal(gate.store.get(opDigest).state, "EXECUTED");
});

test("invalid clocks reject without state assumptions", () => {
  for (const bad of [() => NaN, () => -1, () => 1.5, () => "nope", () => Promise.resolve(1)]) {
    const gate = makeGate({ clock: bad });
    const { key, ctx } = fixture();
    const res = gate.requestOnce({ ctx, key });
    assert.equal(res.code, "CLOCK_INVALID");
    assert.equal(gate.store.size(), 0);
  }
});

test("clock regression permanently freezes writes for the gate instance", () => {
  const clock = mutableClock(1000);
  const gate = makeGate({ clock: clock.clock, retentionSeconds: 150, reservationTtlSeconds: 90 });
  const { key, ctx, opDigest } = fixture();
  gate.requestOnce({ ctx, key });
  clock.set(1005);
  const read = gate.requestOnce({ ctx, key: { ...key, requestProvenance: "RETRY" } });
  assert.equal(read.code, "PENDING");
  clock.set(1000);
  const frozenRead = gate.requestOnce({ ctx, key: { ...key, requestProvenance: "RETRY" } });
  assert.equal(frozenRead.code, "PENDING");
  assert.equal(frozenRead.clockStatus, "FROZEN");
  const write = gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  assert.equal(write.code, "CLOCK_REGRESSION");
  clock.set(1006);
  const still = gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  assert.equal(still.code, "CLOCK_REGRESSION");
  assert.equal(gate.store.get(opDigest).state, "RESERVED");
});

test("forward clock jump applies expiration immediately without moving the anchor", () => {
  const clock = mutableClock(1000);
  const gate = makeGate({ clock: clock.clock, retentionSeconds: 10, reservationTtlSeconds: 5 });
  const { key, ctx, opDigest } = fixture();
  gate.requestOnce({ ctx, key });
  const retained = gate.store.get(opDigest).retainedUntil;
  clock.set(5000);
  const res = gate.requestOnce({ ctx, key: { ...key, requestProvenance: "RETRY" } });
  assert.equal(res.code, "EXPIRED");
  assert.equal(res.retentionExpired, true);
  assert.equal(gate.store.get(opDigest).retainedUntil, retained);
});

test("missing or corrupt retention anchors are RECORD_CORRUPT, never NOT_EXECUTED", () => {
  for (const corruption of [{ retainedUntil: undefined }, { reservedAt: undefined }, { retainedUntil: 999 }, { version: 0 }]) {
    const base = createMemoryC95Store();
    const gate = makeGate({ store: base });
    const { key, ctx, opDigest } = fixture();
    gate.requestOnce({ ctx, key });
    const real = base.get(opDigest);
    const store = wrapStore(base, {
      get: (k) => (k === opDigest ? { ...real, ...corruption } : base.get(k)),
    });
    const corruptGate = makeGate({ store });
    const res = corruptGate.requestOnce({ ctx, key });
    assert.equal(res.code, "RECORD_CORRUPT");
    assert.notEqual(res.state, "NOT_EXECUTED");
  }
});

test("conflict records have their own anchor and survive after expiration", () => {
  const clock = mutableClock(1000);
  const gate = makeGate({ clock: clock.clock, retentionSeconds: 10, reservationTtlSeconds: 5 });
  const { key, ctx } = fixture();
  gate.requestOnce({ ctx, key });
  gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  clock.set(1010);
  const res = gate.recordOutcome({ ctx, key, outcome: "not_executed", observedRefs: { checked: "x" } });
  assert.equal(res.code, "RECORD_CONFLICT");
  assert.equal(res.conflictRecorded, true);
  const conflicts = gate.store.listConflicts();
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].recordedAt, 1010);
  assert.equal(conflicts[0].retainedUntil, null);
  assert.equal(conflicts[0].authoritative, false);
});

test("ambiguous claim insertion is fail-closed and not retried", () => {
  const base = createMemoryC95Store();
  let failOnce = true;
  const store = wrapStore(base, {
    insertEvidenceIfAbsent: (claimId, row) => {
      if (failOnce) { failOnce = false; return { inserted: false, row: null }; }
      return base.insertEvidenceIfAbsent(claimId, row);
    },
  });
  const gate = makeGate({ store });
  const { key, ctx, opDigest } = fixture();
  gate.requestOnce({ ctx, key });
  const first = gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  assert.equal(first.code, "CLAIM_INSERT_UNCONFIRMED");
  assert.equal(first.ambiguous, true);
  assert.equal(base.get(opDigest).state, "RESERVED");
  const second = gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  assert.equal(second.code, "CLAIM_INSERT_UNCONFIRMED");
  assert.equal(second.retryBlocked, true);
  assert.equal(base.get(opDigest).state, "RESERVED");
});

test("ambiguous claim commit is fail-closed and not retried", () => {
  const base = createMemoryC95Store();
  let failOnce = true;
  const store = wrapStore(base, {
    markEvidenceCommitted: (args) => {
      if (failOnce) { failOnce = false; return { ok: false, code: "EVIDENCE_COMMIT_UNCONFIRMED" }; }
      return base.markEvidenceCommitted(args);
    },
  });
  const gate = makeGate({ store });
  const { key, ctx, opDigest } = fixture();
  gate.requestOnce({ ctx, key });
  const first = gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  assert.equal(first.code, "EVIDENCE_COMMIT_UNCONFIRMED");
  assert.equal(first.ambiguous, true);
  assert.equal(base.get(opDigest).state, "RESERVED");
  const second = gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  assert.equal(second.code, "EVIDENCE_COMMIT_UNCONFIRMED");
  assert.equal(second.retryBlocked, true);
  assert.equal(base.get(opDigest).state, "RESERVED");
});

test("ambiguous operation transition is fail-closed and never retried", () => {
  const base = createMemoryC95Store();
  let failOnce = true;
  const store = wrapStore(base, {
    compareAndSwap: (key, expectedVersion, nextRow) => {
      if (failOnce) { failOnce = false; return { ok: false, code: "RECORD_AMBIGUOUS" }; }
      return base.compareAndSwap(key, expectedVersion, nextRow);
    },
  });
  const gate = makeGate({ store });
  const { key, ctx, opDigest } = fixture();
  gate.requestOnce({ ctx, key });
  const first = gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  assert.equal(first.code, "RECORD_AMBIGUOUS");
  assert.equal(first.ambiguous, true);
  assert.equal(base.get(opDigest).state, "RESERVED");
  const second = gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  assert.equal(second.code, "RECORD_AMBIGUOUS");
  assert.equal(second.retryBlocked, true);
  assert.equal(base.get(opDigest).state, "RESERVED");
});

test("approval requires a finite future expiresAt", () => {
  const gate = makeGate();
  const { key, ctx } = fixture();
  assert.equal(gate.requestOnce({ ctx, key: { ...key, approval: { ...baseApproval, expiresAt: undefined } } }).code, "APPROVAL_INVALID");
  assert.equal(gate.requestOnce({ ctx, key: { ...key, approval: { ...baseApproval, expiresAt: 1000 } } }).code, "APPROVAL_INVALID");
  assert.equal(gate.requestOnce({ ctx, key: { ...key, approval: { ...baseApproval, expiresAt: "soon" } } }).code, "APPROVAL_INVALID");
  assert.equal(gate.store.size(), 0);
});

test("UNKNOWN after expiration is readable but never writable into a terminal state", () => {
  const clock = mutableClock(1000);
  const gate = makeGate({ clock: clock.clock, retentionSeconds: 10, reservationTtlSeconds: 5 });
  const { key, ctx, opDigest } = fixture();
  gate.requestOnce({ ctx, key });
  gate.recordOutcome({ ctx, key, outcome: "unknown", observedRefs: { error: "timeout" } });
  clock.set(1010);
  const read = gate.requestOnce({ ctx, key: { ...key, requestProvenance: "RETRY" } });
  assert.equal(read.code, "UNKNOWN_RECONCILE_REQUIRED");
  assert.equal(read.retentionExpired, true);
  const write = gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" } });
  assert.equal(write.code, "EXPIRED");
  assert.equal(gate.store.get(opDigest).state, "UNKNOWN");
  assert.equal(gate.store.evidenceSize(), 0);
});

test("UNKNOWN observation cannot create a claim even when reconciliation is authorized", () => {
  const gate = makeGate();
  const { key, ctx } = fixture();
  gate.requestOnce({ ctx, key });
  const res = gate.recordOutcome({ ctx, key, outcome: "unknown", observedRefs: { error: "timeout" } });
  assert.equal(res.code, "UNKNOWN_RECORDED");
  assert.equal(res.claimId, null);
  assert.equal(gate.store.evidenceSize(), 0);
});

test("store rejects a claim whose retention anchor does not inherit the operation", () => {
  const gate = makeGate();
  const { key, ctx, opDigest } = fixture();
  gate.requestOnce({ ctx, key });
  const observedRefs = { txHash: "0x1" };
  const evidenceDigest = evidenceDigestOf({ operationDigest: opDigest, outcome: "executed", observedRefs });
  const claimId = claimIdOf({ operationDigest: opDigest, outcome: "executed" });
  const binding = {
    operationDigest: opDigest,
    evidenceDigest,
    principal: "alice",
    principalRequestId: "req-1",
    intentDigest,
    outcome: "executed",
    authorityId: outcomeAuthority.id,
    claimId,
  };
  const claimRow = {
    spec: "CG-C95/1",
    claimId,
    operationDigest: opDigest,
    state: "CLAIMED",
    binding,
    claimBindingId: claimBindingIdOf(binding),
    retentionAnchor: 999,
    retainedUntil: 9999,
    createdAt: 999,
    version: 1,
  };
  gate.store.insertEvidenceIfAbsent(claimId, claimRow);
  const res = gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs });
  assert.equal(res.code, "RECORD_CORRUPT");
  assert.equal(gate.store.get(opDigest).state, "RESERVED");
});
