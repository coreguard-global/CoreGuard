/**
 * SIGMA_PSL_MODP14 — the PSL policy circuit for CG-ZK/1.
 *
 * These tests hold the circuit to `spec/zk-circuit-requirements-v0.1.md` for
 * the ONE statement it covers: under a committed policy limit and a bound
 * receipt, `spend <= limit`, without revealing either value.
 *
 *   - completeness: an honest proof verifies, including boundary values;
 *   - committed limit: the proof cannot move to a policy with another limit;
 *   - receipt binding: the proof cannot move to another receipt or context;
 *   - soundness: false statements are refused, tampered proofs fail with the
 *     failing range/bit named, replay and malformed proofs are refused;
 *   - zero-knowledge hygiene: the proof and public inputs carry no witness
 *     value or blinding;
 *   - adapter contract: the registry entry conforms and verify() returns codes.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  SIGMA_PSL_SYSTEM_ID,
  SIGMA_PSL_CIRCUIT_VERSION,
  SIGMA_PSL_RANGE_BITS,
  SIGMA_PSL_CLAIM_PREDICATE,
  PSL_RANGE_NAMES,
  PSL_STATEMENT_FIELDS,
  PslCircuitError,
  pslVerificationKey,
  pslDomainDigest,
  commitAmount,
  createPolicyDocument,
  createReceiptDocument,
  policyDigest,
  receiptDigest,
  validatePolicyDocument,
  validateReceiptDocument,
  proveSpendingPolicy,
  verifyPolicyProof,
} from "../../packages/zk-privacy/psl-policy-circuit.mjs";
import { PROOF_SYSTEM_IDS, getProofSystem, proofSystemConformance, proofSystemRegistry } from "../../packages/zk-privacy/proof-systems.mjs";
import { scanForWitnessLeak, domainDigestOf, sealEnvelope } from "../../packages/zk-privacy/index.mjs";

// RFC 3526 MODP-14 prime, duplicated here only to derive a non-subgroup element.
const MODP14_P_HEX =
  "FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B139B22514A08798E3404DD" +
  "EF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED" +
  "EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF0598DA48361C55D39A69163FA8FD24CF5F" +
  "83655D23DCA3AD961C62F356208552BB9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B" +
  "E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF6955817183995497CEA956AE515D2261898FA0510" +
  "15728E5A8AACAA68FFFFFFFFFFFFFFFF";
const MODP14_P = BigInt("0x" + MODP14_P_HEX);
const nonSubgroupHex = (hex) => {
  const x = BigInt("0x" + hex);
  return (MODP14_P - x).toString(16).padStart(512, "0");
};

const SPEND = 918273555;
const LIMIT = 1876543213;
const SPEND_BLINDING = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809";
const LIMIT_BLINDING = "9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a39281706f5e4d3c2b1a0";

const spendCommitment = commitAmount(SPEND, SPEND_BLINDING).commitment;
const limitCommitment = commitAmount(LIMIT, LIMIT_BLINDING).commitment;
const policy = createPolicyDocument({ policyVersion: "v1", periodId: "2026-12", limitCommitment });
const receipt = createReceiptDocument({
  receiptId: "receipt-1",
  policy,
  spendCommitment,
  chainId: 1116,
  networkDomain: "core-dao:mainnet",
});
const domain = Object.freeze({
  chainId: 1116,
  networkDomain: "core-dao:mainnet",
  protocolVersion: "CGEP/1",
  policyHash: policyDigest(policy),
  receiptCommitment: receiptDigest(receipt),
  circuitVersion: SIGMA_PSL_CIRCUIT_VERSION,
});
const envelope = sealEnvelope({
  proofFamily: "PRIVATE_SPENDING_LIMITS",
  privacyMode: "SELECTIVE_PRIVACY",
  proofSystemId: SIGMA_PSL_SYSTEM_ID,
  domain,
  publicInputs: {
    claim: SIGMA_PSL_CLAIM_PREDICATE,
    claimPredicate: SIGMA_PSL_CLAIM_PREDICATE,
    policyHash: domain.policyHash,
    receiptCommitment: domain.receiptCommitment,
    circuitVersion: SIGMA_PSL_CIRCUIT_VERSION,
  },
});
const PUBLIC_INPUTS_DIGEST = envelope.publicInputsDigest;

const witness = Object.freeze({
  spend: SPEND,
  limit: LIMIT,
  spendBlinding: SPEND_BLINDING,
  limitBlinding: LIMIT_BLINDING,
  policy,
  receipt,
  domain,
  publicInputsDigest: PUBLIC_INPUTS_DIGEST,
});

const clone = (v) => JSON.parse(JSON.stringify(v));
const flipLastHex = (hex) => hex.slice(0, -1) + (hex.endsWith("0") ? "1" : "0");
const blindedDomain = (over = {}) => {
  const next = { ...domain, ...over };
  return { domain: next, domainDigest: pslDomainDigest(next).digest };
};

// One honest proof is produced once and reused by the read-only checks.
const proven = proveSpendingPolicy(witness);
const inputs = proven.publicInputs;

test("registry: SIGMA_PSL_MODP14 is registered, conforms, and keeps the three research systems NOT_BUILT", () => {
  assert.deepEqual(PROOF_SYSTEM_IDS, ["GROTH16", "PLONK_HALO2", "STARK", SIGMA_PSL_SYSTEM_ID]);
  for (const id of ["GROTH16", "PLONK_HALO2", "STARK"]) {
    const s = getProofSystem(id);
    assert.equal(s.status, "NOT_BUILT");
    assert.equal(s.measurements, null);
    assert.equal(proofSystemConformance(id).conforms, false);
  }
  const psl = getProofSystem(SIGMA_PSL_SYSTEM_ID);
  assert.equal(psl.setupModel, "TRANSPARENT_SETUP");
  assert.equal(typeof psl.verify, "function");
  assert.ok(psl.covers.some((c) => c.includes("committed limit")));
  assert.ok(psl.doesNotCover.some((c) => c.includes("algebraic in-circuit document commitments")));
  const conformance = proofSystemConformance(SIGMA_PSL_SYSTEM_ID);
  assert.equal(conformance.registered, true);
  assert.equal(conformance.conforms, true, JSON.stringify(conformance));
  assert.deepEqual(conformance.missing, []);
  assert.equal(proofSystemRegistry().length, 4);
});

test("verification key: transparent setup, pinned by id, nothing secret", () => {
  const vk = pslVerificationKey();
  assert.match(vk.id, /^sha256:[0-9a-f]{64}$/);
  assert.equal(vk.setupModel, "TRANSPARENT_SETUP");
  assert.equal(vk.rangeBits, 64);
  assert.ok(vk.g && vk.h && vk.g !== vk.h);
  assert.equal("trapdoor" in vk, false);
  assert.equal("secret" in vk, false);
  assert.equal(vk, pslVerificationKey(), "the verification key is a frozen singleton");
  assert.deepEqual([...vk.circuit.publicInputs], [...PSL_STATEMENT_FIELDS]);
  assert.equal(vk.circuit.publicInputCount, 18);
  assert.equal(vk.circuit.bitCommitments, 3 * SIGMA_PSL_RANGE_BITS);
});

test("documents: policy and receipt validation, algebraic commitments and metadata binding", () => {
  assert.equal(validatePolicyDocument(policy).ok, true);
  assert.equal(validateReceiptDocument(receipt).ok, true);
  const badPolicy = validatePolicyDocument({ ...policy, claimPredicate: "spend-below-policy-limit" });
  assert.equal(badPolicy.ok, false);
  assert.match(badPolicy.errors[0], /claimPredicate/);
  const badReceipt = validateReceiptDocument({ ...receipt, chainId: -1 });
  assert.equal(badReceipt.ok, false);
  assert.match(badReceipt.errors[0], /chainId/);
  assert.throws(() => policyDigest({ ...policy, limitCommitment: "not-hex" }), (e) => e instanceof PslCircuitError && e.code === "POLICY_DOCUMENT_INVALID");
  assert.throws(() => receiptDigest({ ...receipt, spendCommitment: "not-hex" }), (e) => e instanceof PslCircuitError && e.code === "RECEIPT_DOCUMENT_INVALID");
  // Deterministic algebraic commitments: key order cannot change them, and
  // distinct document types/metadata produce distinct commitments.
  const reordered = { limitCommitment: policy.limitCommitment, periodId: policy.periodId, circuitVersion: policy.circuitVersion, claimPredicate: policy.claimPredicate, proofFamily: policy.proofFamily, policyVersion: policy.policyVersion, schema: policy.schema };
  assert.match(policyDigest(policy), /^pslcommit:[0-9a-f]{512}$/);
  assert.match(receiptDigest(receipt), /^pslcommit:[0-9a-f]{512}$/);
  assert.equal(policyDigest(reordered), policyDigest(policy));
  assert.notEqual(policyDigest(policy), receiptDigest(receipt));
  assert.notEqual(policyDigest(policy, { blinding: "55".repeat(32) }), policyDigest(policy));
  // Receipt binds the policy commitment and period; a receipt for another policy differs.
  const otherPolicy = createPolicyDocument({ policyVersion: "v2", periodId: "2026-12", limitCommitment });
  assert.notEqual(policyDigest(otherPolicy), policyDigest(policy));
  const otherReceipt = createReceiptDocument({ receiptId: "receipt-1", policy: otherPolicy, spendCommitment, chainId: 1116, networkDomain: "core-dao:mainnet" });
  assert.notEqual(receiptDigest(otherReceipt), receiptDigest(receipt));
});

test("domain: pslDomainDigest matches domainDigestOf and the sealed envelope digest", () => {
  const parsed = pslDomainDigest(domain);
  const reference = domainDigestOf(domain);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.digest, reference.digest);
  assert.deepEqual(parsed.canonical, reference.canonical);
  assert.equal(envelope.domainDigest, parsed.digest);
  assert.equal(envelope.publicInputsDigest, PUBLIC_INPUTS_DIGEST);
  const missing = pslDomainDigest({ chainId: 1116, networkDomain: "core-dao:mainnet" });
  assert.equal(missing.ok, false);
  assert.equal(missing.digest, null);
  const underSpecified = domainDigestOf({ chainId: 1116, networkDomain: "core-dao:mainnet" });
  assert.equal(underSpecified.ok, false);
});

test("completeness: an honest PSL policy proof verifies and names every check", () => {
  const result = verifyPolicyProof(proven.proof, inputs);
  assert.equal(result.accepted, true, result.reason);
  assert.equal(result.code, "PROOF_VALID");
  for (const check of ["vkPinned", "familyPinned", "predicatePinned", "circuitPinned", "domainPinned", "policyDocumentValid", "receiptDocumentValid", "policyCommittedLimitBound", "receiptBound", "policyCommitmentOpened", "receiptCommitmentOpened", "statementDigestMatch", "proofShapeValid", "commitmentsConsistent", "rangeProductsMatch", "challengeMatch", "bitProofsValid"]) {
    assert.equal(result.checks[check], true, `checks.${check} must be true`);
  }
  assert.equal(result.zkClaim, "NONE", "a PSL proof does not raise the protocol claim level by itself");
  assert.equal(result.protocolStatus, "RESEARCH");
  assert.deepEqual(Object.keys(proven.proof.ranges).sort(), [...PSL_RANGE_NAMES].sort());
  for (const name of PSL_RANGE_NAMES) {
    assert.equal(proven.proof.ranges[name].bits.length, SIGMA_PSL_RANGE_BITS);
  }
});

test("completeness: boundary values 0 <= spend <= limit prove (0, 0 and limit == spend)", () => {
  const zeroLimitCommit = commitAmount(0, LIMIT_BLINDING).commitment;
  const zeroSpend = commitAmount(0, SPEND_BLINDING).commitment;
  const zeroPolicy = createPolicyDocument({ policyVersion: "zero-v1", periodId: "2026-12", limitCommitment: zeroLimitCommit });
  const zeroReceipt = createReceiptDocument({ receiptId: "zero-receipt", policy: zeroPolicy, spendCommitment: zeroSpend, chainId: 1116, networkDomain: "core-dao:mainnet" });
  const zeroDomain = { ...domain, policyHash: policyDigest(zeroPolicy), receiptCommitment: receiptDigest(zeroReceipt) };
  const zero = proveSpendingPolicy({ spend: 0, limit: 0, spendBlinding: SPEND_BLINDING, limitBlinding: LIMIT_BLINDING, policy: zeroPolicy, receipt: zeroReceipt, domain: zeroDomain, publicInputsDigest: PUBLIC_INPUTS_DIGEST });
  const zeroResult = verifyPolicyProof(zero.proof, zero.publicInputs);
  assert.equal(zeroResult.accepted, true, zeroResult.reason);
  assert.equal(zeroResult.code, "PROOF_VALID");

  // spend == limit: the difference range proves the exact value 0.
  const equalSpendCommit = commitAmount(123456789, SPEND_BLINDING).commitment;
  const equalLimitCommit = commitAmount(123456789, LIMIT_BLINDING).commitment;
  const equalPolicy = createPolicyDocument({ policyVersion: "equal-v1", periodId: "2026-12", limitCommitment: equalLimitCommit });
  const equalReceipt = createReceiptDocument({ receiptId: "equal-receipt", policy: equalPolicy, spendCommitment: equalSpendCommit, chainId: 1116, networkDomain: "core-dao:mainnet" });
  const equalDomain = { ...domain, policyHash: policyDigest(equalPolicy), receiptCommitment: receiptDigest(equalReceipt) };
  const equal = proveSpendingPolicy({ spend: 123456789, limit: 123456789, spendBlinding: SPEND_BLINDING, limitBlinding: LIMIT_BLINDING, policy: equalPolicy, receipt: equalReceipt, domain: equalDomain, publicInputsDigest: PUBLIC_INPUTS_DIGEST });
  const equalResult = verifyPolicyProof(equal.proof, equal.publicInputs);
  assert.equal(equalResult.accepted, true, equalResult.reason);
  assert.equal(equalResult.code, "PROOF_VALID");
});

test("committed limit: a proof cannot move to a policy with another limit", () => {
  // The proof's limitCommitment must be the exact commitment named in the policy.
  const wrongLimit = { ...inputs, limitCommitment: spendCommitment };
  const bound = verifyPolicyProof(proven.proof, wrongLimit);
  assert.equal(bound.accepted, false);
  assert.equal(bound.code, "LIMIT_COMMITMENT_NOT_BOUND");
  assert.match(bound.reason, /limitCommitment/);

  // A policy with a smaller committed limit: even when every document binding
  // is consistent, the old proof is inert (different statement digest).
  const smallerCommit = commitAmount(SPEND - 1, "c1".repeat(32)).commitment;
  const smallerPolicy = createPolicyDocument({ policyVersion: "smaller-v1", periodId: "2026-12", limitCommitment: smallerCommit });
  const smallerReceipt = createReceiptDocument({ receiptId: "receipt-1", policy: smallerPolicy, spendCommitment, chainId: 1116, networkDomain: "core-dao:mainnet" });
  const smallerDomain = { ...domain, policyHash: policyDigest(smallerPolicy), receiptCommitment: receiptDigest(smallerReceipt) };
  const smallerInputs = {
    ...inputs,
    policy: smallerPolicy,
    receipt: smallerReceipt,
    domain: smallerDomain,
    domainDigest: pslDomainDigest(smallerDomain).digest,
    limitCommitment: smallerCommit,
  };
  const replay = verifyPolicyProof(proven.proof, smallerInputs);
  assert.equal(replay.accepted, false);
  assert.equal(replay.code, "CONTEXT_MISMATCH");
  assert.match(replay.reason, /different statement, policy, receipt or domain/);

  // Editing the policy document under the same domain breaks the in-circuit
  // document opening proof.
  const editedPolicy = verifyPolicyProof(proven.proof, { ...inputs, policy: { ...policy, policyVersion: "v2" } });
  assert.equal(editedPolicy.code, "POLICY_COMMITMENT_OPENING_INVALID");

  // Editing the limit commitment inside the policy without opening the new
  // commitment is refused before the document proof.
  const editedCommit = verifyPolicyProof(proven.proof, { ...inputs, policy: { ...policy, limitCommitment: smallerCommit } });
  assert.equal(editedCommit.code, "LIMIT_COMMITMENT_NOT_BOUND");

  // Forged proof-level limit commitment: difference check still enforces ratio.
  const badDifference = clone(proven.proof);
  badDifference.commitmentDifference = spendCommitment;
  assert.equal(verifyPolicyProof(badDifference, inputs).code, "PROOF_INVALID");
});

test("receipt binding: the proof is inert for another receipt, spend or context", () => {
  // Another receipt document under its own matching domain digest.
  const otherReceipt = { ...receipt, receiptId: "receipt-other" };
  const otherDomain = { ...domain, receiptCommitment: receiptDigest(otherReceipt) };
  const otherInputs = { ...inputs, receipt: otherReceipt, domain: otherDomain, domainDigest: pslDomainDigest(otherDomain).digest };
  assert.equal(verifyPolicyProof(proven.proof, otherInputs).code, "CONTEXT_MISMATCH");

  // Receipt naming a different spend commitment (with matching domain digest).
  const spentElsewhere = { ...receipt, spendCommitment: limitCommitment };
  const spentElsewhereDomain = { ...domain, receiptCommitment: receiptDigest(spentElsewhere) };
  const spentElsewhereInputs = { ...inputs, receipt: spentElsewhere, domain: spentElsewhereDomain, domainDigest: pslDomainDigest(spentElsewhereDomain).digest };
  const notBound = verifyPolicyProof(proven.proof, spentElsewhereInputs);
  assert.equal(notBound.accepted, false);
  assert.equal(notBound.code, "RECEIPT_NOT_BOUND");
  assert.match(notBound.reason, /spendCommitment/);

  // Receipt bound to another policy document.
  const otherPolicy = createPolicyDocument({ policyVersion: "v2", periodId: "2026-12", limitCommitment });
  const wrongPolicyReceipt = { ...receipt, policyHash: policyDigest(otherPolicy) };
  const wrongPolicyDomain = { ...domain, receiptCommitment: receiptDigest(wrongPolicyReceipt) };
  const wrongPolicyInputs = { ...inputs, receipt: wrongPolicyReceipt, domain: wrongPolicyDomain, domainDigest: pslDomainDigest(wrongPolicyDomain).digest };
  const policyBound = verifyPolicyProof(proven.proof, wrongPolicyInputs);
  assert.equal(policyBound.code, "RECEIPT_NOT_BOUND");
  assert.match(policyBound.reason, /policyHash/);

  // Receipt period, chain and network domain must match the policy and domain.
  const wrongPeriod = { ...receipt, periodId: "2026-11" };
  const wrongPeriodDomain = { ...domain, receiptCommitment: receiptDigest(wrongPeriod) };
  assert.equal(verifyPolicyProof(proven.proof, { ...inputs, receipt: wrongPeriod, domain: wrongPeriodDomain, domainDigest: pslDomainDigest(wrongPeriodDomain).digest }).code, "RECEIPT_NOT_BOUND");

  const wrongChain = { ...receipt, chainId: 1 };
  const wrongChainDomain = { ...domain, receiptCommitment: receiptDigest(wrongChain) };
  assert.equal(verifyPolicyProof(proven.proof, { ...inputs, receipt: wrongChain, domain: wrongChainDomain, domainDigest: pslDomainDigest(wrongChainDomain).digest }).code, "RECEIPT_NOT_BOUND");

  const wrongNetwork = { ...receipt, networkDomain: "evm:ethereum" };
  const wrongNetworkDomain = { ...domain, receiptCommitment: receiptDigest(wrongNetwork) };
  assert.equal(verifyPolicyProof(proven.proof, { ...inputs, receipt: wrongNetwork, domain: wrongNetworkDomain, domainDigest: pslDomainDigest(wrongNetworkDomain).digest }).code, "RECEIPT_NOT_BOUND");

  // Editing the receipt under the same domain breaks the in-circuit receipt
  // document opening proof.
  assert.equal(verifyPolicyProof(proven.proof, { ...inputs, receipt: { ...receipt, receiptId: "receipt-other" } }).code, "RECEIPT_COMMITMENT_OPENING_INVALID");

  // Swapping spend and limit commitments is refused: the limit is no longer
  // the commitment named in the policy (and the spend no longer matches the receipt).
  const swapped = { ...inputs, spendCommitment: limitCommitment, limitCommitment: spendCommitment };
  assert.equal(verifyPolicyProof(proven.proof, swapped).code, "LIMIT_COMMITMENT_NOT_BOUND");
});

test("document commitments: custom blindings prove, and tampered opening proofs are refused", () => {
  const policyBlinding = "55".repeat(32);
  const receiptBlinding = "66".repeat(32);
  const policyHash = policyDigest(policy, { blinding: policyBlinding });
  const customReceipt = { ...receipt, policyHash };
  const receiptCommitment = receiptDigest(customReceipt, { blinding: receiptBlinding });
  const customDomain = { ...domain, policyHash, receiptCommitment };
  const custom = proveSpendingPolicy({
    ...witness,
    policyBlinding,
    receiptBlinding,
    receipt: customReceipt,
    domain: customDomain,
  });
  const customResult = verifyPolicyProof(custom.proof, custom.publicInputs);
  assert.equal(customResult.accepted, true, customResult.reason);
  assert.equal(customResult.checks.policyCommitmentOpened, true);
  assert.equal(customResult.checks.receiptCommitmentOpened, true);

  // The same domain with the wrong document blinding cannot be proven.
  assert.throws(
    () => proveSpendingPolicy({ ...witness, receipt: customReceipt, domain: customDomain, policyBlinding: "77".repeat(32), receiptBlinding }),
    (e) => e instanceof PslCircuitError && e.code === "POLICY_HASH_MISMATCH",
  );

  const tamperedPolicyOpening = clone(custom.proof);
  tamperedPolicyOpening.documentBinding.policy.response = flipLastHex(tamperedPolicyOpening.documentBinding.policy.response);
  assert.equal(verifyPolicyProof(tamperedPolicyOpening, custom.publicInputs).code, "POLICY_COMMITMENT_OPENING_INVALID");
  const tamperedReceiptOpening = clone(custom.proof);
  tamperedReceiptOpening.documentBinding.receipt.first = pslVerificationKey().h;
  assert.equal(verifyPolicyProof(tamperedReceiptOpening, custom.publicInputs).code, "RECEIPT_COMMITMENT_OPENING_INVALID");
  const missingBinding = clone(custom.proof);
  delete missingBinding.documentBinding;
  assert.equal(verifyPolicyProof(missingBinding, custom.publicInputs).code, "DOCUMENT_BINDING_MALFORMED");
});

test("replay: another chain/network/protocol domain, version or predicate is refused", () => {
  // Protocol version is inside the statement but not bound to the receipt, so
  // this is a pure statement mismatch (replay across a protocol generation).
  const otherProtocol = blindedDomain({ protocolVersion: "CGEP/2" });
  assert.equal(verifyPolicyProof(proven.proof, { ...inputs, ...otherProtocol }).code, "CONTEXT_MISMATCH");

  // Another public-inputs digest (envelope replay).
  assert.equal(verifyPolicyProof(proven.proof, { ...inputs, publicInputsDigest: "sha256:" + "d".repeat(64) }).code, "CONTEXT_MISMATCH");

  // Tampered domain digest is refused before binding.
  assert.equal(verifyPolicyProof(proven.proof, { ...inputs, domainDigest: "sha256:" + "c".repeat(64) }).code, "DOMAIN_INVALID");

  // Domain circuit version drift, top-level circuit version drift.
  const driftedDomain = blindedDomain({ circuitVersion: "cgzk1/psl-policy/modp14/9.9.9" });
  assert.equal(verifyPolicyProof(proven.proof, { ...inputs, ...driftedDomain }).code, "CIRCUIT_VERSION_MISMATCH");
  assert.equal(verifyPolicyProof(proven.proof, { ...inputs, circuitVersion: "cgzk1/psl-policy/modp14/9.9.9" }).code, "CIRCUIT_VERSION_MISMATCH");

  // Exactly the declared predicate and family only.
  assert.equal(verifyPolicyProof(proven.proof, { ...inputs, claimPredicate: "spend-below-policy-limit" }).code, "CLAIM_PREDICATE_UNSUPPORTED");
  assert.equal(verifyPolicyProof(proven.proof, { ...inputs, proofFamily: "PRIVATE_EXECUTION_VERIFICATION" }).code, "FAMILY_UNKNOWN");

  // Proof header fields are pinned.
  const otherSystem = clone(proven.proof);
  otherSystem.system = "SIGMA_RANGE_MODP14";
  assert.equal(verifyPolicyProof(otherSystem, inputs).code, "PROOF_MALFORMED");
  const otherVersion = clone(proven.proof);
  otherVersion.circuitVersion = "cgzk1/psl-policy/modp14/9.9.9";
  assert.equal(verifyPolicyProof(otherVersion, inputs).code, "PROOF_MALFORMED");
  const movedStatement = clone(proven.proof);
  movedStatement.statementDigest = "sha256:" + "e".repeat(64);
  assert.equal(verifyPolicyProof(movedStatement, inputs).code, "CONTEXT_MISMATCH");
  const badScheme = clone(proven.proof);
  badScheme.documentBinding.scheme = "not-the-scheme";
  assert.equal(verifyPolicyProof(badScheme, inputs).code, "DOCUMENT_BINDING_MALFORMED");
});

test("soundness: a tampered bit response is rejected with the range and bit named", () => {
  const tampered = clone(proven.proof);
  const z = tampered.ranges.spendAmount.bits[7].z0;
  tampered.ranges.spendAmount.bits[7].z0 = (z[0] === "0" ? "1" : "0") + z.slice(1);
  const result = verifyPolicyProof(tampered, inputs);
  assert.equal(result.accepted, false);
  assert.equal(result.code, "PROOF_INVALID");
  assert.match(result.reason, /spendAmount: bit 7 branch 0 does not verify/);
});

test("soundness: malformed proofs, wrong key and tampered challenge are refused", () => {
  assert.equal(verifyPolicyProof(proven.proof, inputs, { ...pslVerificationKey(), id: "sha256:" + "0".repeat(64) }).code, "VK_MISMATCH");
  assert.equal(verifyPolicyProof(null, inputs).code, "PROOF_MALFORMED");
  assert.equal(verifyPolicyProof({}, inputs).code, "PROOF_MALFORMED");
  assert.equal(verifyPolicyProof(proven.proof, null).code, "PUBLIC_INPUTS_INVALID");

  const shortBits = clone(proven.proof);
  shortBits.ranges.spendAmount.bits = shortBits.ranges.spendAmount.bits.slice(0, 63);
  assert.equal(verifyPolicyProof(shortBits, inputs).code, "PROOF_MALFORMED");

  const badHex = clone(proven.proof);
  badHex.ranges.limitValue.bits[0].c = "not-hex";
  assert.equal(verifyPolicyProof(badHex, inputs).code, "PROOF_MALFORMED");

  const extraField = clone(proven.proof);
  extraField.ranges.difference.bits[0].witness = "leak";
  assert.equal(verifyPolicyProof(extraField, inputs).code, "PROOF_MALFORMED");

  const extraRange = clone(proven.proof);
  extraRange.ranges.extra = { bits: [] };
  assert.equal(verifyPolicyProof(extraRange, inputs).code, "PROOF_MALFORMED");

  const extraTopLevel = clone(proven.proof);
  extraTopLevel.witness = "leak";
  const extraTopLevelResult = verifyPolicyProof(extraTopLevel, inputs);
  assert.equal(extraTopLevelResult.code, "PROOF_MALFORMED");
  assert.match(extraTopLevelResult.reason, /unexpected field witness/);

  const badChallenge = clone(proven.proof);
  badChallenge.challenge = "0".repeat(512);
  assert.equal(verifyPolicyProof(badChallenge, inputs).code, "PROOF_INVALID");

  // Tampered bit commitment: the product no longer matches the target.
  const badCommit = clone(proven.proof);
  const c = badCommit.ranges.limitValue.bits[3].c;
  badCommit.ranges.limitValue.bits[3].c = (c[0] === "0" ? "1" : "0") + c.slice(1);
  const badCommitResult = verifyPolicyProof(badCommit, inputs);
  assert.equal(badCommitResult.code, "PROOF_INVALID");
  // Either the product check or the challenge check names the range first.
  assert.match(badCommitResult.reason, /limitValue|challenge/);
});

test("prover refusals: false statements, wrap attempts and unbound inputs", () => {
  const attempt = (over = {}) => proveSpendingPolicy({ ...witness, ...over });

  assert.throws(() => attempt({ spend: LIMIT + 1 }), (e) => e instanceof PslCircuitError && e.code === "CLAIM_FALSE");
  // Modular wrap attack: old range proofs could hide q - k behind a small
  // difference; here the difference value is range-checked as an integer.
  assert.throws(() => attempt({ spend: 2n ** 64n - 5n, limit: 0n }), (e) => e instanceof PslCircuitError && e.code === "CLAIM_FALSE");
  assert.throws(() => attempt({ spend: 2n ** 64n, limit: 2n ** 64n }), (e) => e instanceof PslCircuitError && e.code === "RANGE_INPUT_UNSUPPORTED");
  assert.throws(() => attempt({ spend: -1 }), (e) => e instanceof PslCircuitError && e.code === "INPUT_INVALID");
  assert.throws(() => attempt({ spend: 1n << 255n, limit: 1n << 255n }), (e) => e instanceof PslCircuitError && e.code === "RANGE_INPUT_UNSUPPORTED");

  // Witness must open the receipt's spend commitment and the policy's limit commitment.
  assert.throws(() => attempt({ spendBlinding: "33".repeat(32) }), (e) => e instanceof PslCircuitError && e.code === "SPEND_COMMITMENT_MISMATCH");
  assert.throws(() => attempt({ limitBlinding: "33".repeat(32) }), (e) => e instanceof PslCircuitError && e.code === "LIMIT_COMMITMENT_MISMATCH");

  // Domain must bind the supplied policy and receipt documents. A legacy
  // sha256 field is no longer a PSL document commitment.
  assert.throws(() => attempt({ domain: { ...domain, policyHash: "sha256:" + "e".repeat(64) } }), (e) => e instanceof PslCircuitError && e.code === "DOMAIN_INVALID");
  const otherPolicy = createPolicyDocument({ policyVersion: "other-v1", periodId: "2026-12", limitCommitment });
  const otherReceipt = createReceiptDocument({ receiptId: "receipt-other", policy: otherPolicy, spendCommitment, chainId: 1116, networkDomain: "core-dao:mainnet" });
  assert.throws(() => attempt({ domain: { ...domain, policyHash: policyDigest(otherPolicy) } }), (e) => e instanceof PslCircuitError && e.code === "POLICY_HASH_MISMATCH");
  assert.throws(() => attempt({ domain: { ...domain, receiptCommitment: receiptDigest(otherReceipt) } }), (e) => e instanceof PslCircuitError && e.code === "RECEIPT_COMMITMENT_MISMATCH");
  assert.throws(() => attempt({ domain: { ...domain, networkDomain: "evm:ethereum" } }), (e) => e instanceof PslCircuitError && e.code === "RECEIPT_NOT_BOUND");
  assert.throws(() => attempt({ domain: { ...domain, circuitVersion: "other" } }), (e) => e instanceof PslCircuitError && e.code === "CIRCUIT_VERSION_MISMATCH");
  assert.throws(() => attempt({ domain: { ...domain, networkDomain: "" } }), (e) => e instanceof PslCircuitError && e.code === "DOMAIN_INVALID");

  // Receipt period does not match the policy period.
  const wrongPeriod = { ...receipt, periodId: "2026-11" };
  const wrongPeriodDomain = { ...domain, receiptCommitment: receiptDigest(wrongPeriod) };
  assert.throws(() => attempt({ receipt: wrongPeriod, domain: wrongPeriodDomain }), (e) => e instanceof PslCircuitError && e.code === "RECEIPT_NOT_BOUND");

  // Invalid documents and public inputs digest.
  assert.throws(() => attempt({ policy: { ...policy, claimPredicate: "spend-below-policy-limit" } }), (e) => e instanceof PslCircuitError && e.code === "POLICY_DOCUMENT_INVALID");
  assert.throws(() => attempt({ receipt: { ...receipt, chainId: -1 } }), (e) => e instanceof PslCircuitError && e.code === "RECEIPT_DOCUMENT_INVALID");
  assert.throws(() => attempt({ publicInputsDigest: "not-a-hash" }), (e) => e instanceof PslCircuitError && e.code === "CONTEXT_INVALID");

  // Commitment helper refuses bad inputs and hides equal values under fresh blindings.
  const a = commitAmount(42, "33".repeat(32));
  const b = commitAmount(42, "44".repeat(32));
  assert.notEqual(a.commitment, b.commitment);
  assert.throws(() => commitAmount(-1, "33".repeat(32)), (e) => e instanceof PslCircuitError && e.code === "INPUT_INVALID");
  assert.throws(() => commitAmount(1, "00".repeat(32)), (e) => e instanceof PslCircuitError && e.code === "INPUT_INVALID");
});

test("subgroup membership: non-subgroup field elements are refused", () => {
  const badBit = clone(proven.proof);
  badBit.ranges.spendAmount.bits[0].c = nonSubgroupHex(badBit.ranges.spendAmount.bits[0].c);
  const result = verifyPolicyProof(badBit, inputs);
  assert.equal(result.accepted, false);
  assert.equal(result.code, "PROOF_MALFORMED");
  assert.match(result.reason, /prime-order subgroup/);

  // Non-subgroup commitments are refused when building a policy document too.
  assert.throws(
    () => createPolicyDocument({ policyVersion: "v1", periodId: "2026-12", limitCommitment: nonSubgroupHex(limitCommitment) }),
    (e) => e instanceof PslCircuitError && e.code === "POLICY_DOCUMENT_INVALID",
  );
});

test("blinding handling: zero/out-of-range rejected, omitted blindings are fresh, reuse links commitments", () => {
  assert.throws(() => commitAmount(7, "00".repeat(32)), (e) => e instanceof PslCircuitError && e.code === "INPUT_INVALID");
  assert.throws(() => commitAmount(7, "f".repeat(512)), (e) => e instanceof PslCircuitError && e.code === "INPUT_INVALID");
  assert.throws(() => proveSpendingPolicy({ ...witness, spendBlinding: "00".repeat(32) }), (e) => e instanceof PslCircuitError && e.code === "INPUT_INVALID");
  assert.throws(() => proveSpendingPolicy({ ...witness, limitBlinding: "f".repeat(512) }), (e) => e instanceof PslCircuitError && e.code === "INPUT_INVALID");

  const freshA = commitAmount(7);
  const freshB = commitAmount(7);
  assert.notEqual(freshA.blinding, freshB.blinding);
  assert.notEqual(freshA.commitment, freshB.commitment);

  // Caller-supplied deterministic blindings are supported for test vectors;
  // reusing one produces the same commitment (linkability, not a privacy claim).
  const reusedA = commitAmount(7, "11".repeat(32));
  const reusedB = commitAmount(7, "11".repeat(32));
  assert.equal(reusedA.commitment, reusedB.commitment);
});

test("zero-knowledge hygiene: the proof and public inputs carry no witness value or blinding", () => {
  const sentinels = [String(SPEND), String(LIMIT), SPEND_BLINDING, LIMIT_BLINDING];
  const surface = { proof: proven.proof, publicInputs: proven.publicInputs };
  const leak = scanForWitnessLeak(surface, sentinels);
  assert.equal(leak.ok, true, JSON.stringify(leak.hits));
  const blast = JSON.stringify(surface);
  assert.equal(blast.includes(String(SPEND)), false);
  assert.equal(blast.includes(String(LIMIT)), false);
  assert.equal(blast.includes(SPEND_BLINDING), false);
  assert.equal(blast.includes(LIMIT_BLINDING), false);

  // Refusal metadata stays witness-free too.
  const refusal = verifyPolicyProof(proven.proof, inputs, { ...pslVerificationKey(), id: "sha256:" + "0".repeat(64) });
  assert.equal(scanForWitnessLeak(refusal, sentinels).ok, true, JSON.stringify(scanForWitnessLeak(refusal, sentinels).hits));

  // Public inputs are commitment/document-only; no raw amount or blinding keys.
  const keys = [];
  const walk = (value, path) => {
    if (value === null || typeof value !== "object") return;
    for (const [key, val] of Object.entries(value)) {
      keys.push(`${path}.${key}`);
      walk(val, `${path}.${key}`);
    }
  };
  walk(proven.publicInputs, "publicInputs");
  for (const key of keys) {
    assert.doesNotMatch(key, /\.(spend|limit|spendAmount|limitValue|blinding|value|amount)$/i, `public input key ${key} must not carry a raw witness`);
  }
  // Proof shape: bit proofs carry only the six allowed fields.
  for (const name of PSL_RANGE_NAMES) {
    for (const bit of proven.proof.ranges[name].bits) {
      assert.deepEqual(Object.keys(bit).sort(), ["c", "e0", "r0", "r1", "z0", "z1"]);
    }
  }
  assert.equal(proven.proof.rangeBits, SIGMA_PSL_RANGE_BITS);
});
