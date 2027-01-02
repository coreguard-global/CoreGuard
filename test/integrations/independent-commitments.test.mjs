import test from "node:test";
import assert from "node:assert/strict";
import { digestCanonicalValue, verifyArtifactCommitment, verifyActorIdentityBinding } from "../../packages/independent-commitments/index.js";

const artifact = { requestId: "REQ-100", revision: 2, amountMinor: 1500, currency: "USD", beneficiaryId: "B-1" };
const expectedDigest = digestCanonicalValue(artifact).digest;

function clone(x){ return JSON.parse(JSON.stringify(x)); }

test("artifact: valid matching commitment", () => {
  const input = { artifact: clone(artifact), declaredDigest: expectedDigest, expectedDigest };
  const r = verifyArtifactCommitment(input);
  assert.deepEqual(r, { ok: true, reason: "ARTIFACT_DIGEST_MATCH", computedDigest: expectedDigest });
  assert.deepEqual(input.artifact, artifact); // no mutation
});

test("artifact: missing receiver expectation fails closed", () => {
  for (const expectedDigest of [undefined, null, ""]) {
    const r = verifyArtifactCommitment({ artifact, declaredDigest: expectedDigest?.digest ?? "sha256:"+"0".repeat(64), expectedDigest });
    assert.equal(r.reason, "EXPECTED_ARTIFACT_DIGEST_MISSING");
  }
});

test("artifact: malformed expected digest fails closed", () => {
  const r = verifyArtifactCommitment({ artifact, declaredDigest: expectedDigest, expectedDigest: "sha256:nothex" });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "EXPECTED_ARTIFACT_DIGEST_INVALID");
});

test("artifact: missing declared digest fails closed", () => {
  const r = verifyArtifactCommitment({ artifact, declaredDigest: "", expectedDigest });
  assert.equal(r.reason, "DECLARED_ARTIFACT_DIGEST_MISSING");
});

test("artifact: invalid declared digest fails closed", () => {
  const r = verifyArtifactCommitment({ artifact, declaredDigest: "bad", expectedDigest });
  assert.equal(r.reason, "DECLARED_ARTIFACT_DIGEST_INVALID");
});

test("artifact: declared digest mismatch fails closed", () => {
  const r = verifyArtifactCommitment({ artifact, declaredDigest: "sha256:" + "0".repeat(64), expectedDigest });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "DECLARED_ARTIFACT_DIGEST_MISMATCH");
  assert.equal(r.computedDigest, expectedDigest);
});

test("artifact: receiver expectation mismatch fails closed", () => {
  const wrongExpected = "sha256:" + "f".repeat(64);
  const r = verifyArtifactCommitment({ artifact, declaredDigest: expectedDigest, expectedDigest: wrongExpected });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "EXPECTED_ARTIFACT_DIGEST_MISMATCH");
});

test("artifact: self-consistent substituted artifact fails closed", () => {
  const substituted = { ...artifact, amountMinor: 1 };
  const substitutedDigest = digestCanonicalValue(substituted).digest;
  const r = verifyArtifactCommitment({ artifact: substituted, declaredDigest: substitutedDigest, expectedDigest });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "EXPECTED_ARTIFACT_DIGEST_MISMATCH");
});

test("artifact: unsupported digest algorithm fails closed", () => {
  const r = verifyArtifactCommitment({ artifact, declaredDigest: expectedDigest, expectedDigest, digestAlgorithm: "MD5" });
  assert.equal(r.reason, "UNSUPPORTED_DIGEST_ALGORITHM");
});

test("artifact: canonicalization failure fails closed (unsupported value)", () => {
  const bad = { x: 1n };
  const r = verifyArtifactCommitment({ artifact: bad, declaredDigest: expectedDigest, expectedDigest });
  assert.equal(r.reason, "ARTIFACT_DIGEST_COMPUTATION_FAILED");
});

test("artifact: nested object/array and unicode are deterministic", () => {
  const a = { b: [1, "café", { z: true, a: null }], m: "mañana" };
  const d = digestCanonicalValue(a).digest;
  const r = verifyArtifactCommitment({ artifact: clone(a), declaredDigest: d, expectedDigest: d });
  assert.equal(r.ok, true);
});

test("artifact: input object is not mutated", () => {
  const a = { b: 1, a: 2 };
  const before = clone(a);
  verifyArtifactCommitment({ artifact: a, declaredDigest: "sha256:"+"0".repeat(64), expectedDigest: "sha256:"+"1".repeat(64) });
  assert.deepEqual(a, before);
});

test("artifact: invalid input shape fails closed", () => {
  assert.equal(verifyArtifactCommitment(null).reason, "INPUT_INVALID");
  assert.equal(verifyArtifactCommitment([]).reason, "INPUT_INVALID");
});

test("actor: valid three-way match", () => {
  const r = verifyActorIdentityBinding({ evidenceActorId: "actor-1", receiverExpectedActorId: "actor-1", authorityActorId: "actor-1" });
  assert.deepEqual(r, { ok: true, reason: "ACTOR_ID_MATCH" });
});

test("actor: missing evidence actor fails closed", () => {
  const r = verifyActorIdentityBinding({ evidenceActorId: "", receiverExpectedActorId: "actor-1", authorityActorId: "actor-1" });
  assert.equal(r.reason, "EVIDENCE_ACTOR_ID_MISSING");
});

test("actor: missing receiver expected actor fails closed", () => {
  const r = verifyActorIdentityBinding({ evidenceActorId: "actor-1", receiverExpectedActorId: "", authorityActorId: "actor-1" });
  assert.equal(r.reason, "EXPECTED_ACTOR_ID_MISSING");
});

test("actor: missing authority actor fails closed", () => {
  const r = verifyActorIdentityBinding({ evidenceActorId: "actor-1", receiverExpectedActorId: "actor-1", authorityActorId: "" });
  assert.equal(r.reason, "AUTHORITY_ACTOR_ID_MISSING");
});

test("actor: evidence mismatch fails closed", () => {
  const r = verifyActorIdentityBinding({ evidenceActorId: "actor-x", receiverExpectedActorId: "actor-1", authorityActorId: "actor-1" });
  assert.equal(r.reason, "ACTOR_ID_MISMATCH");
});

test("actor: authority mismatch fails closed", () => {
  const r = verifyActorIdentityBinding({ evidenceActorId: "actor-1", receiverExpectedActorId: "actor-1", authorityActorId: "actor-x" });
  assert.equal(r.reason, "ACTOR_ID_MISMATCH");
});

test("actor: invalid type fails closed (no coercion)", () => {
  assert.equal(verifyActorIdentityBinding({ evidenceActorId: 1, receiverExpectedActorId: "actor-1", authorityActorId: "actor-1" }).reason, "EVIDENCE_ACTOR_ID_INVALID");
  assert.equal(verifyActorIdentityBinding({ evidenceActorId: "actor-1", receiverExpectedActorId: {}, authorityActorId: "actor-1" }).reason, "EXPECTED_ACTOR_ID_INVALID");
});

test("actor: case sensitive exact match", () => {
  const r = verifyActorIdentityBinding({ evidenceActorId: "Actor-1", receiverExpectedActorId: "actor-1", authorityActorId: "actor-1" });
  assert.equal(r.reason, "ACTOR_ID_MISMATCH");
});

test("actor: invalid input shape fails closed", () => {
  assert.equal(verifyActorIdentityBinding(null).reason, "INPUT_INVALID");
});
