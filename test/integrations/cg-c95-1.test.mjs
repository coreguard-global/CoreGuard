import test from "node:test";
import assert from "node:assert/strict";
import {
  C95_SPEC,
  C95_BOUNDARY,
  createC95Gate,
  createMemoryC95Store,
  intentDigestOf,
  operationKeyOf,
} from "../../packages/cg-c95/index.mjs";

const digest = (s) => "sha256:" + Buffer.from(s).toString("hex").padEnd(64, "0").slice(0, 64);
const policyHash = digest("policy");
const receiptCommitment = digest("receipt");
const intent = {
  action: "pay", tool: "pay", target: "x", amount: 400000, recipient: "X", asset: "USDC",
  policyHash, receiptCommitment, chainId: 1, networkDomain: "eip155",
  protocolVersion: "CGEP/1", circuitVersion: "NOT_BUILT",
};
const intentDigest = intentDigestOf(intent);
const approval = {
  provenance: "PRINCIPAL", principal: "alice", principalRequestId: "req-1", approvalId: "a1",
  intentDigest, policyHash, receiptCommitment, expiresAt: 1100,
};
const key = {
  principalRequestId: "req-1", tool: "pay", target: "x", action: "pay", intentDigest,
  policyHash, receiptCommitment, chainId: 1, networkDomain: "eip155",
  protocolVersion: "CGEP/1", circuitVersion: "NOT_BUILT", asset: "USDC", amount: 400000,
  recipient: "X", scheme: "exact", requestProvenance: "NEW_PRINCIPAL_REQUEST", approval,
};
const ctx = { authenticated: { owner: "alice" } };
const opDigest = operationKeyOf({ ...key, principal: "alice" }).digest;

function authority(id) {
  return Object.freeze({
    id,
    authorize() { return { authorized: true, authorityId: id }; },
  });
}

const outcomeAuthority = authority("test-outcome-authority");
const reconciliationAuthority = authority("test-reconciliation-authority");
const denyAuthority = Object.freeze({
  id: "test-deny-authority",
  authorize() { return { authorized: false, authorityId: "test-deny-authority" }; },
});

function g(overrides = {}) {
  return createC95Gate({
    store: createMemoryC95Store(),
    clock: () => 1000,
    reservationTtlSeconds: 90,
    retentionSeconds: 150,
    outcomeAuthority,
    reconciliationAuthority,
    permissionScope: "TEST_ONLY",
    mode: "test",
    ...overrides,
  });
}

test("CG-C95/1 declares no PASS=SAFE/C9.5/CG-ZK/proofBackend", () => {
  assert.equal(C95_SPEC, "CG-C95/1");
  assert.match(C95_BOUNDARY, /VERIFIED != SAFE/);
  assert.match(C95_BOUNDARY, /PASS != SAFE/);
  assert.match(C95_BOUNDARY, /UNKNOWN != NOT_EXECUTED/);
  assert.match(C95_BOUNDARY, /proofBackend=NOT_BUILT/);
  assert.match(C95_BOUNDARY, /zkClaim=NONE/);
  assert.match(C95_BOUNDARY, /proofVerdict=NOT_PROVEN/);
  assert.match(C95_BOUNDARY, /L4=RESEARCH \/ NOT CLAIMABLE/);
  assert.match(C95_BOUNDARY, /TEST_ONLY/);
  assert.match(C95_BOUNDARY, /claimBindingId != identity\/authorization/);
});

test("request once reserves execution once; retry cannot create a second transition", () => {
  const gate = g();
  const first = gate.requestOnce({ ctx, key });
  assert.equal(first.code, "EXECUTION_RESERVED");
  assert.equal(first.state, "RESERVED");
  assert.equal(first.permissionScope, "TEST_ONLY");
  assert.equal("allowedToExecute" in first, false);
  assert.equal("dispatchAuthorized" in first, false);
  assert.equal("canExecute" in first, false);

  const retry = gate.requestOnce({ ctx, key: { ...key, requestProvenance: "RETRY", approval: { ...approval, approvalId: "fresh" } } });
  assert.equal(retry.code, "PENDING");
  assert.equal(retry.state, "RESERVED");
  assert.equal("allowedToExecute" in retry, false);

  const resub = gate.requestOnce({ ctx, key: { ...key, requestProvenance: "RESUBMISSION" } });
  assert.equal(resub.code, "PENDING");
  assert.equal(gate.store.size(), 1);
});

test("executed outcome requires authority; then replay has no second transition", () => {
  const denied = g({ outcomeAuthority: denyAuthority });
  denied.requestOnce({ ctx, key });
  const notAuth = denied.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" }, record: { receipt: "r" } });
  assert.equal(notAuth.code, "OUTCOME_UNAUTHORIZED");
  assert.equal(denied.store.get(opDigest).state, "RESERVED");

  const gate = g();
  gate.requestOnce({ ctx, key });
  const exec = gate.recordOutcome({ ctx, key, outcome: "executed", observedRefs: { txHash: "0x1" }, record: { receipt: "r" } });
  assert.equal(exec.code, "OUTCOME_RECORDED");
  assert.equal(exec.outcome, "executed");
  assert.equal(exec.claimState, "COMMITTED");

  const replay = gate.requestOnce({ ctx, key: { ...key, requestProvenance: "RETRY" } });
  assert.equal(replay.code, "REPLAY_EXECUTED");
  assert.equal(replay.replay, true);

  const conflict = gate.recordOutcome({ ctx, key, outcome: "not_executed", observedRefs: { checked: "x" } });
  assert.equal(conflict.code, "RECORD_CONFLICT");
  assert.equal(gate.store.get(opDigest).state, "EXECUTED");
});

test("unknown is not not_executed; unknown reconciliation cannot silently become no-effect", () => {
  const store = createMemoryC95Store();
  const gate = g({ store });
  gate.requestOnce({ ctx, key });
  const unk = gate.recordOutcome({ ctx, key, outcome: "unknown", observedRefs: { error: "timeout" } });
  assert.equal(unk.code, "UNKNOWN_RECORDED");
  assert.equal(unk.outcome, "unknown");
  assert.equal(unk.reconcileRequired, true);
  assert.equal(store.evidenceSize(), 0);

  const retry = gate.requestOnce({ ctx, key: { ...key, requestProvenance: "RETRY" } });
  assert.equal(retry.code, "UNKNOWN_RECONCILE_REQUIRED");
  assert.equal(retry.replay, true);

  const denied = g({ store, outcomeAuthority: denyAuthority });
  const notExec = denied.recordOutcome({ ctx, key, outcome: "not_executed", observedRefs: { checked: "x" } });
  assert.equal(notExec.code, "OUTCOME_UNAUTHORIZED");
  assert.equal(store.get(opDigest).state, "UNKNOWN");
});

test("not_executed requires authority; no automatic retry", () => {
  const gate = g();
  gate.requestOnce({ ctx, key });
  const ne = gate.recordOutcome({ ctx, key, outcome: "not_executed", observedRefs: { checked: "authoritative source" } });
  assert.equal(ne.code, "OUTCOME_RECORDED");
  assert.equal(ne.outcome, "not_executed");
  assert.equal(ne.reconcileRequired, true);

  const retry = gate.requestOnce({ ctx, key: { ...key, requestProvenance: "RETRY" } });
  assert.equal(retry.code, "REPLAY_NOT_EXECUTED");
  assert.equal(retry.replay, true);
  assert.equal(gate.store.size(), 1);
});

test("new request semantics not inferred from agent; authenticated principal required; approval required", () => {
  const gate = g();
  assert.equal(gate.requestOnce({ ctx: { authenticated: { owner: "mallory" } }, key }).code, "APPROVAL_INVALID");
  assert.equal(gate.requestOnce({ ctx: {}, key }).code, "UNAUTHENTICATED");

  const agentInferred = gate.requestOnce({ ctx, key: { ...key, requestProvenance: "AGENT_INFERRED", principalRequestId: "req-2" } });
  assert.equal(agentInferred.code, "APPROVAL_INVALID");
  assert.equal("allowedToExecute" in agentInferred, false);

  const noExpiry = gate.requestOnce({ ctx, key: { ...key, approval: { ...approval, expiresAt: undefined } } });
  assert.equal(noExpiry.code, "APPROVAL_INVALID");

  const expired = gate.requestOnce({ ctx, key: { ...key, approval: { ...approval, expiresAt: 1000 } } });
  assert.equal(expired.code, "APPROVAL_INVALID");
});
