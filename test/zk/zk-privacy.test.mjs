/**
 * CG-ZK/1 envelope conformance — the ten negative controls that make the
 * binding layer meaningful, plus the positive controls that show what it does
 * (and does not) establish.
 *
 * The rule under test: a correct envelope yields `bindingVerdict: VERIFIED` and
 * still `verdict: NOT_PROVEN` / `l4Verdict: INCONCLUSIVE`. There is no path
 * from this file to an L4 claim.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  PROOF_FAMILIES,
  PROOF_FAMILY_IDS,
  PRIVACY_MODES,
  PRIVACY_MODE_IDS,
  DOMAIN_FIELDS,
  ZK_PROTOCOL_ID,
  canonicalJson,
  domainDigestOf,
  envelopeDigestOf,
  normalizeHash,
  publicInputsHygiene,
  sealEnvelope,
  verifyEnvelope,
  scanForWitnessLeak,
  commitWitness,
  publicWitnessCommitment,
  ZkEnvelopeError,
  VERIFICATION_CODES,
} from "../../packages/zk-privacy/index.mjs";
import {
  PROOF_SYSTEM_IDS,
  PROOF_SYSTEMS,
  getProofSystem,
  proofSystemConformance,
  proofSystemRegistry,
} from "../../packages/zk-privacy/proof-systems.mjs";

const sha = (s) => `sha256:${Buffer.from(s).toString("hex").padEnd(64, "0").slice(0, 64)}`;
const RECEIPT = sha("receipt");
const POLICY = sha("policy");
const CIRCUIT = "cgzk1/execution/0.0.0-unimplemented";

const domain = (over = {}) => ({
  chainId: 1116,
  networkDomain: "core-dao:mainnet",
  protocolVersion: "CGEP/1",
  policyHash: POLICY,
  receiptCommitment: RECEIPT,
  circuitVersion: CIRCUIT,
  ...over,
});

const publicInputs = (family = "PRIVATE_EXECUTION_VERIFICATION") => ({
  claim: PROOF_FAMILIES.find((f) => f.id === family).publicClaim,
  claimPredicate: PROOF_FAMILIES.find((f) => f.id === family).publicClaim,
  receiptCommitment: RECEIPT,
  policyHash: POLICY,
  circuitVersion: CIRCUIT,
});

const seal = (over = {}) => sealEnvelope({
  proofFamily: "PRIVATE_EXECUTION_VERIFICATION",
  privacyMode: "SELECTIVE_PRIVACY",
  proofSystemId: "GROTH16",
  domain: domain(),
  publicInputs: publicInputs(),
  ...over,
});

const clone = (v) => JSON.parse(JSON.stringify(v));

/* --------------------------------------------------------------- protocol */

test("protocol: three proof families and three privacy modes are first-class", () => {
  assert.deepEqual(PROOF_FAMILY_IDS, [
    "PRIVATE_EXECUTION_VERIFICATION",
    "PRIVATE_SPENDING_LIMITS",
    "PRIVATE_AGENT_AUTHORIZATION",
  ]);
  assert.deepEqual(PRIVACY_MODE_IDS, [
    "SELECTIVE_PRIVACY",
    "FULL_PRIVATE_EXECUTION",
    "ADAPTIVE_PRIVACY",
  ]);
  for (const f of PROOF_FAMILIES) {
    assert.ok(f.question && f.proves && f.witnessClass, `${f.id} must declare its question, claim and witness class`);
    assert.ok(f.mustNotReveal.length > 0, `${f.id} must name what it must not reveal`);
  }
  for (const m of PRIVACY_MODES) {
    assert.ok(m.cannot, `${m.id} must state what it cannot hide — a mode with no limit is marketing`);
  }
});

test("protocol: proof systems are adapters; the three research systems are NOT_BUILT, one scoped backend is BUILT", () => {
  assert.deepEqual(PROOF_SYSTEM_IDS, ["GROTH16", "PLONK_HALO2", "STARK", "SIGMA_RANGE_MODP14"]);
  for (const id of ["GROTH16", "PLONK_HALO2", "STARK"]) {
    const s = getProofSystem(id);
    assert.equal(s.status, "NOT_BUILT", `${id} must not claim to exist`);
    assert.equal(s.measurements, null, `${id} must not carry an unmeasured benchmark`);
    const c = proofSystemConformance(id);
    assert.equal(c.conforms, false, `${id} cannot conform without an implemented verify()`);
    assert.ok(c.missing.includes("verify"));
  }
  // The scoped range backend: BUILT, self-reviewed only, one statement only.
  const range = getProofSystem("SIGMA_RANGE_MODP14");
  assert.equal(range.status, "BUILT");
  assert.equal(range.setupModel, "TRANSPARENT_SETUP");
  assert.equal(proofSystemConformance("SIGMA_RANGE_MODP14").conforms, true);
  assert.equal(typeof range.verify, "function");
  // Protocol-level claim discipline is unchanged: RESEARCH, L4 not claimable.
  assert.equal(ZK_PROTOCOL_ID, "CG-ZK/1");
  assert.equal(proofSystemConformance("NOT_A_SYSTEM").registered, false);
  assert.equal(proofSystemRegistry().length, 4);
});

/* ---------------------------------------------------------- positive path */

test("positive: a sealed envelope binds, and still proves nothing about ZK", () => {
  const envelope = seal();
  const r = verifyEnvelope(envelope, {
    chainId: 1116,
    networkDomain: "core-dao:mainnet",
    receiptCommitment: RECEIPT,
    policyHash: POLICY,
    circuitVersion: CIRCUIT,
    protocolVersion: "CGEP/1",
  });
  assert.equal(r.bindingVerdict, "VERIFIED");
  assert.equal(r.verdict, "NOT_PROVEN");
  assert.equal(r.proofVerdict, "NOT_PROVEN");
  assert.equal(r.l4Verdict, "INCONCLUSIVE");
  assert.equal(r.l4Code, "LEVEL_UNAVAILABLE");
  assert.equal(r.zkClaim, "NONE");
  assert.equal(r.proofBackend, "NOT_BUILT");
  assert.equal(r.protocol, ZK_PROTOCOL_ID);
  // There is no proof-validity field anywhere: nothing here can evaluate a proof.
  assert.equal("proofValid" in r, false);
  assert.equal("zkProofVerified" in r, false);
});

test("positive: all three families bind under all three privacy modes", () => {
  for (const family of PROOF_FAMILY_IDS) {
    for (const mode of PRIVACY_MODE_IDS) {
      const predicate = PROOF_FAMILIES.find((f) => f.id === family).publicClaim;
      const disclosures = mode === "ADAPTIVE_PRIVACY"
        ? [{ role: "AUDITOR", field: "claimPredicate", form: "PREDICATE", predicate }]
        : [];
      const envelope = seal({ proofFamily: family, privacyMode: mode, publicInputs: publicInputs(family), disclosures });
      const r = verifyEnvelope(envelope, { receiptCommitment: RECEIPT });
      assert.equal(r.bindingVerdict, "VERIFIED", `${family}/${mode} must bind`);
      assert.equal(r.verdict, "NOT_PROVEN", `${family}/${mode} must never claim proof`);
    }
  }
});

/* ---------------------------------------------------- ten negative controls */

test("negative 1: a single-field edit breaks the envelope digest", () => {
  const tampered = clone(seal());
  tampered.publicInputs.claim = "spend-within-policy-limit";
  const r = verifyEnvelope(tampered);
  assert.equal(r.verdict, "INVALID");
  assert.equal(r.code, "ENVELOPE_INVALID");
  assert.equal(r.checks.envelopeIntegrity, false);
});

test("negative 2: another receipt commitment is refused", () => {
  const r = verifyEnvelope(seal(), { receiptCommitment: sha("other-receipt") });
  assert.equal(r.verdict, "INVALID");
  assert.equal(r.code, "COMMITMENT_MISMATCH");
});

test("negative 3: another policy hash is refused", () => {
  const r = verifyEnvelope(seal(), { policyHash: sha("other-policy") });
  assert.equal(r.verdict, "INVALID");
  assert.equal(r.code, "POLICY_MISMATCH");
});

test("negative 4: the same proof on another chain domain is refused (replay)", () => {
  const envelope = seal();
  const evm = verifyEnvelope(envelope, { chainId: 1, networkDomain: "evm:ethereum" });
  assert.equal(evm.code, "DOMAIN_MISMATCH");
  assert.equal(evm.verdict, "INVALID");
  const stellar = verifyEnvelope(envelope, { chainId: "stellar:testnet", networkDomain: "stellar:soroban" });
  assert.equal(stellar.code, "DOMAIN_MISMATCH");
});

test("negative 5: a drifted circuit version or adapter version is refused", () => {
  const v = verifyEnvelope(seal(), { circuitVersion: "cgzk1/execution/9.9.9" });
  assert.equal(v.code, "CIRCUIT_VERSION_MISMATCH");
  const tampered = clone(seal());
  tampered.proofSystem.adapterVersion = "cgzk1-adapter-contract/9.9";
  assert.equal(verifyEnvelope(tampered).code, "ENVELOPE_INVALID");
});

test("negative 6: an unknown or missing proof family is refused, never defaulted", () => {
  const tampered = clone(seal());
  tampered.proofFamily = "PRIVATE_WHATEVER";
  tampered.envelopeDigest = envelopeDigestOf(tampered);
  assert.equal(verifyEnvelope(tampered).code, "FAMILY_UNKNOWN");
  assert.throws(() => seal({ proofFamily: "PRIVATE_WHATEVER" }), (e) => e instanceof ZkEnvelopeError && e.code === "FAMILY_UNKNOWN");
  assert.throws(() => seal({ proofFamily: undefined }), /proofFamily/);
});

test("negative 7: an unregistered proof system is INVALID; a registered-but-unbuilt one is NOT_PROVEN", () => {
  const tampered = clone(seal());
  tampered.proofSystem = { id: "SUPER_SNARK_9000", adapterVersion: null };
  tampered.envelopeDigest = envelopeDigestOf(tampered);
  assert.equal(verifyEnvelope(tampered).code, "PROOF_SYSTEM_UNKNOWN");
  // Registered → recognised, still not proven.
  const r = verifyEnvelope(seal({ proofSystemId: "STARK" }));
  assert.equal(r.verdict, "NOT_PROVEN");
});

test("negative 8: a missing or malformed digest is NOT_PROVEN-class refusal, never acceptance", () => {
  const noDigest = clone(seal());
  delete noDigest.envelopeDigest;
  assert.equal(verifyEnvelope(noDigest).code, "ENVELOPE_INVALID");
  const editedDomain = clone(seal());
  editedDomain.domainDigest = "sha256:" + "0".repeat(64);
  assert.equal(verifyEnvelope(editedDomain).code, "ENVELOPE_INVALID", "an edited envelope must die on integrity before binding");
  // A hand-built envelope that keeps its own digest self-consistent but lies
  // about the domain must die on the domain recomputation itself.
  const mismatchedDomain = clone(seal());
  mismatchedDomain.domain = { ...mismatchedDomain.domain, chainId: 999 };
  mismatchedDomain.envelopeDigest = envelopeDigestOf(mismatchedDomain);
  assert.equal(verifyEnvelope(mismatchedDomain).code, "DOMAIN_INVALID");
  const underSpecified = domainDigestOf({ chainId: 1116, networkDomain: "core-dao:mainnet" });
  assert.equal(underSpecified.ok, false);
  assert.ok(underSpecified.missing.length >= 4, "an under-specified domain must name every missing binding field");
});

test("negative 9: an L4 claim without a backend stays INCONCLUSIVE/LEVEL_UNAVAILABLE", () => {
  const envelope = seal();
  const r = verifyEnvelope(envelope, { receiptCommitment: RECEIPT });
  assert.equal(r.l4Verdict, "INCONCLUSIVE");
  assert.equal(r.l4Code, "LEVEL_UNAVAILABLE");
  assert.notEqual(r.verdict, "VERIFIED");
  // A proof object does not change that: no conforming verifier exists.
  const withProof = clone(envelope);
  withProof.proof = { bytes: "0x00", system: "GROTH16" };
  assert.equal(verifyEnvelope(withProof).verdict, "NOT_PROVEN");
});

test("negative 10: witness-class fields in public inputs are refused at seal time", () => {
  for (const key of ["amount", "recipient", "counterparty", "balance", "witnessSalt", "memo"]) {
    assert.throws(
      () => seal({ publicInputs: { claim: "spend-within-policy-limit", claimPredicate: "spend-within-policy-limit", [key]: "918273" } }),
      (e) => e instanceof ZkEnvelopeError && e.code === "PUBLIC_INPUTS_LEAK",
      `${key} must be refused as a public input`,
    );
  }
  // Blinded commitment forms are the only legal witness-class shape.
  const blinded = publicWitnessCommitment(commitWitness(918273));
  const ok = publicInputsHygiene({ amountCommitment: blinded, counterpartyHash: blinded });
  assert.equal(ok.ok, true);
  assert.equal(publicInputsHygiene({ amountCommitment: sha(String(918273)) }).ok, false, "an unblinded hash of a six-digit witness must be refused");
  // A hand-built envelope that bypasses seal() is still caught by the gate.
  const handMade = clone(seal());
  handMade.publicInputs = { claim: "x", spendAmount: 918273 };
  handMade.publicInputsDigest = envelopeDigestOf({ ...handMade, publicInputsDigest: "" }) && handMade.publicInputsDigest;
  handMade.envelopeDigest = envelopeDigestOf(handMade);
  assert.equal(verifyEnvelope(handMade).code, "PUBLIC_INPUTS_LEAK");
});

/* ------------------------------------------------------------- primitives */

test("canonical form: key order cannot change a digest, and hashes normalize", () => {
  assert.equal(canonicalJson({ b: 1, a: 2 }), canonicalJson({ a: 2, b: 1 }));
  assert.notEqual(canonicalJson({ a: 1 }), canonicalJson({ a: 2 }));
  assert.equal(normalizeHash("AB".repeat(32)), `sha256:${"ab".repeat(32)}`);
  assert.equal(normalizeHash(`sha256:${"cd".repeat(32)}`), `sha256:${"cd".repeat(32)}`);
  assert.equal(normalizeHash("not-a-hash"), null);
  assert.deepEqual([...DOMAIN_FIELDS], ["chainId", "networkDomain", "protocolVersion", "policyHash", "receiptCommitment", "circuitVersion"]);
});

test("leak probe finds sentinels on any surface it is handed", () => {
  const sentinels = ["SENTINEL_SPEND_AMOUNT_918273", "SENTINEL_COUNTERPARTY_QA-7741"];
  const clean = verifyEnvelope(seal(), { receiptCommitment: RECEIPT });
  assert.equal(scanForWitnessLeak(clean, sentinels).ok, true);
  const leaky = { ...clean, reason: `refused: ${sentinels[0]}` };
  const found = scanForWitnessLeak(leaky, sentinels);
  assert.equal(found.ok, false);
  assert.equal(found.hits.length, 1);
});
