/**
 * SIGMA_RANGE_MODP14 — the first real CG-ZK/1 proof backend.
 *
 * These tests hold the backend to the circuit requirements document
 * (spec/zk-circuit-requirements-v0.1.md) for the ONE statement it covers:
 * `spend <= limit` over Pedersen commitments, without revealing either value.
 *
 *   - completeness: an honest proof verifies;
 *   - soundness controls: a false statement cannot be proven, a tampered proof
 *     is rejected, commitments cannot be swapped, a proof from another
 *     domain/receipt is refused (replay), a wrong verification key is refused;
 *   - zero-knowledge hygiene: the proof carries no witness value or blinding;
 *   - adapter contract: the registry entry conforms and verify() returns codes.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  SIGMA_RANGE_SYSTEM_ID,
  SIGMA_RANGE_CIRCUIT_VERSION,
  SIGMA_RANGE_RANGE_BITS,
  SigmaRangeError,
  rangeVerificationKey,
  commitAmount,
  proveSpendingLimit,
  verifyRangeProof,
} from "../../packages/zk-privacy/sigma-range.mjs";
import { PROOF_SYSTEM_IDS, getProofSystem, proofSystemConformance, proofSystemRegistry } from "../../packages/zk-privacy/proof-systems.mjs";
import { scanForWitnessLeak } from "../../packages/zk-privacy/index.mjs";

const DOMAIN_DIGEST = "sha256:" + "a".repeat(64);
const PUBLIC_INPUTS_DIGEST = "sha256:" + "b".repeat(64);
const VALUE = 918273555;
const LIMIT = 1876543213;
const context = (over = {}) => ({
  proofFamily: "PRIVATE_SPENDING_LIMITS",
  claimPredicate: "spend-within-policy-limit",
  circuitVersion: SIGMA_RANGE_CIRCUIT_VERSION,
  domainDigest: DOMAIN_DIGEST,
  publicInputsDigest: PUBLIC_INPUTS_DIGEST,
  ...over,
});

// One honest proof is produced once and reused by the read-only checks.
const spendBlinding = "11".repeat(32);
const limitBlinding = "22".repeat(32);
const proven = proveSpendingLimit({ value: VALUE, limit: LIMIT, spendBlinding, limitBlinding, context: context() });
const publicInputsOf = (statement) => ({
  proofFamily: statement.proofFamily,
  claimPredicate: statement.claimPredicate,
  circuitVersion: statement.circuitVersion,
  domainDigest: statement.domainDigest,
  publicInputsDigest: statement.publicInputsDigest,
  spendCommitment: statement.spendCommitment,
  limitCommitment: statement.limitCommitment,
});

test("registry: SIGMA_RANGE_MODP14 is registered, conforms, and keeps the three research systems NOT_BUILT", () => {
  assert.deepEqual(PROOF_SYSTEM_IDS, ["GROTH16", "PLONK_HALO2", "STARK", SIGMA_RANGE_SYSTEM_ID]);
  for (const id of ["GROTH16", "PLONK_HALO2", "STARK"]) {
    const s = getProofSystem(id);
    assert.equal(s.status, "NOT_BUILT");
    assert.equal(s.measurements, null);
    assert.equal(proofSystemConformance(id).conforms, false);
  }
  const range = getProofSystem(SIGMA_RANGE_SYSTEM_ID);
  assert.equal(range.setupModel, "TRANSPARENT_SETUP");
  assert.equal(typeof range.verify, "function");
  const conformance = proofSystemConformance(SIGMA_RANGE_SYSTEM_ID);
  assert.equal(conformance.registered, true);
  assert.equal(conformance.conforms, true, JSON.stringify(conformance));
  assert.deepEqual(conformance.missing, []);
  assert.equal(proofSystemRegistry().length, 4);
});

test("verification key: transparent setup, pinned by id, nothing secret", () => {
  const vk = rangeVerificationKey();
  assert.match(vk.id, /^sha256:[0-9a-f]{64}$/);
  assert.equal(vk.setupModel, "TRANSPARENT_SETUP");
  assert.equal(vk.rangeBits, 64);
  assert.ok(vk.g && vk.h && vk.g !== vk.h);
  assert.equal("trapdoor" in vk, false);
  assert.equal("secret" in vk, false);
  assert.equal(vk, rangeVerificationKey(), "the verification key is a frozen singleton");
});

test("completeness: an honest `spend <= limit` proof verifies", () => {
  const result = verifyRangeProof(proven.proof, publicInputsOf(proven.statement));
  assert.equal(result.accepted, true, result.reason);
  assert.equal(result.code, "PROOF_VALID");
  assert.equal(result.checks.vkPinned, true);
  assert.equal(result.checks.contextBound, true);
  assert.equal(result.checks.statementDigestMatch, true);
  assert.equal(result.checks.commitmentsConsistent, true);
  assert.equal(result.checks.challengeMatch, true);
  assert.equal(result.checks.bitProofsValid, true);
  assert.equal(result.zkClaim, "NONE", "a range proof does not raise the protocol claim level by itself");
  assert.equal(result.protocolStatus, "RESEARCH");
});

test("completeness: boundary values 0 <= spend <= limit prove (0, 0 and limit == spend)", () => {
  const zero = proveSpendingLimit({ value: 0, limit: 0, context: context() });
  assert.equal(verifyRangeProof(zero.proof, publicInputsOf(zero.statement)).code, "PROOF_VALID");
  const equal = proveSpendingLimit({ value: 123456789, limit: 123456789, context: context() });
  assert.equal(verifyRangeProof(equal.proof, publicInputsOf(equal.statement)).code, "PROOF_VALID");
});

test("soundness: a false statement cannot be proven; the prover refuses with CLAIM_FALSE", () => {
  assert.throws(
    () => proveSpendingLimit({ value: LIMIT + 1, limit: LIMIT, context: context() }),
    (e) => e instanceof SigmaRangeError && e.code === "CLAIM_FALSE",
  );
  assert.throws(
    () => proveSpendingLimit({ value: VALUE, limit: LIMIT, context: context({ claimPredicate: "agent-authority-chain-valid" }) }),
    (e) => e instanceof SigmaRangeError && e.code === "CLAIM_PREDICATE_UNSUPPORTED",
  );
  assert.throws(
    () => proveSpendingLimit({ value: 2n ** 64n - 1n, limit: 1, context: context() }),
    (e) => e instanceof SigmaRangeError && e.code === "CLAIM_FALSE",
  );
  assert.throws(
    () => proveSpendingLimit({ value: 2n ** 64n, limit: 2n ** 64n, context: context() }),
    (e) => e instanceof SigmaRangeError && e.code === "RANGE_INPUT_UNSUPPORTED",
  );
});

test("soundness: a tampered bit response is rejected with a named bit", () => {
  const tampered = JSON.parse(JSON.stringify(proven.proof));
  const z = tampered.bits[7].z0;
  tampered.bits[7].z0 = (z[0] === "0" ? "1" : "0") + z.slice(1);
  const result = verifyRangeProof(tampered, publicInputsOf(proven.statement));
  assert.equal(result.accepted, false);
  assert.equal(result.code, "PROOF_INVALID");
  assert.match(result.reason, /bit 7|does not recompute/);
});

test("soundness: swapping commitments or the statement context is refused (replay)", () => {
  const inputs = publicInputsOf(proven.statement);
  const swapped = { ...inputs, spendCommitment: inputs.limitCommitment, limitCommitment: inputs.spendCommitment };
  const replay = verifyRangeProof(proven.proof, swapped);
  assert.equal(replay.accepted, false);
  assert.equal(replay.code, "CONTEXT_MISMATCH");

  const otherDomain = { ...inputs, domainDigest: "sha256:" + "c".repeat(64) };
  assert.equal(verifyRangeProof(proven.proof, otherDomain).code, "CONTEXT_MISMATCH");

  const otherReceipt = { ...inputs, publicInputsDigest: "sha256:" + "d".repeat(64) };
  assert.equal(verifyRangeProof(proven.proof, otherReceipt).code, "CONTEXT_MISMATCH");

  const otherCircuit = { ...inputs, circuitVersion: "cgzk1/range64/modp14/9.9.9" };
  assert.equal(verifyRangeProof(proven.proof, otherCircuit).code, "CIRCUIT_VERSION_MISMATCH");

  const otherPredicate = { ...inputs, claimPredicate: "execution-matches-authorization" };
  assert.equal(verifyRangeProof(proven.proof, otherPredicate).code, "CLAIM_PREDICATE_UNSUPPORTED");

  const otherFamily = { ...inputs, proofFamily: "PRIVATE_EXECUTION_VERIFICATION" };
  assert.equal(verifyRangeProof(proven.proof, otherFamily).code, "FAMILY_UNKNOWN");
});

test("soundness: wrong key, malformed proof and tampered commitment difference are refused", () => {
  const inputs = publicInputsOf(proven.statement);
  assert.equal(verifyRangeProof(proven.proof, inputs, { ...rangeVerificationKey(), id: "sha256:" + "0".repeat(64) }).code, "VK_MISMATCH");
  assert.equal(verifyRangeProof(null, inputs).code, "PROOF_MALFORMED");
  assert.equal(verifyRangeProof({}, inputs).code, "PROOF_MALFORMED");

  const shortBits = JSON.parse(JSON.stringify(proven.proof));
  shortBits.bits = shortBits.bits.slice(0, 63);
  assert.equal(verifyRangeProof(shortBits, inputs).code, "PROOF_MALFORMED");

  const badHex = JSON.parse(JSON.stringify(proven.proof));
  badHex.bits[0].c = "not-hex";
  assert.equal(verifyRangeProof(badHex, inputs).code, "PROOF_MALFORMED");

  const badDifference = JSON.parse(JSON.stringify(proven.proof));
  badDifference.commitmentDifference = proven.statement.spendCommitment;
  assert.equal(verifyRangeProof(badDifference, inputs).code, "PROOF_INVALID");

  const badChallenge = JSON.parse(JSON.stringify(proven.proof));
  badChallenge.challenge = "0".repeat(512);
  assert.equal(verifyRangeProof(badChallenge, inputs).code, "PROOF_INVALID");

  const extraField = JSON.parse(JSON.stringify(proven.proof));
  extraField.bits[0].witness = "leak";
  assert.equal(verifyRangeProof(extraField, inputs).code, "PROOF_MALFORMED");
});

test("zero-knowledge hygiene: the proof and statement carry no witness value or blinding", () => {
  const blast = JSON.stringify({ proof: proven.proof, statement: proven.statement });
  const leak = scanForWitnessLeak({ proof: proven.proof, statement: proven.statement }, [String(VALUE), String(LIMIT), spendBlinding, limitBlinding]);
  assert.equal(leak.ok, true, JSON.stringify(leak.hits));
  assert.equal(blast.includes(String(VALUE)), false);
  assert.equal(blast.includes(String(LIMIT)), false);
  assert.equal(blast.includes(spendBlinding), false);
  assert.equal(blast.includes(limitBlinding), false);
  // The statement exposes commitments only — never amount fields.
  for (const key of Object.keys(proven.statement)) {
    assert.doesNotMatch(key, /^(value|amount|limit|spend|blinding)$/i);
  }
  // Proof size is measured, not claimed here (see the benchmark artifact).
  assert.equal(proven.proof.rangeBits, SIGMA_RANGE_RANGE_BITS);
});

test("commitments are hiding and binding: different blindings give different commitments for the same value", () => {
  const a = commitAmount(42, "33".repeat(32));
  const b = commitAmount(42, "44".repeat(32));
  assert.notEqual(a.commitment, b.commitment);
  assert.throws(() => commitAmount(-1, "33".repeat(32)), (e) => e instanceof SigmaRangeError && e.code === "INPUT_INVALID");
  assert.throws(() => commitAmount(1, "00".repeat(32)), (e) => e instanceof SigmaRangeError && e.code === "INPUT_INVALID");
});
