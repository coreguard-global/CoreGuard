import test from "node:test";
import assert from "node:assert/strict";

import {
  PROOF_FAMILIES,
  sealEnvelope,
  verifyEnvelope,
  publicInputsDigestOf,
  envelopeDigestOf,
  ZkEnvelopeError,
} from "../../packages/zk-privacy/index.mjs";

const sha = (s) => `sha256:${Buffer.from(s).toString("hex").padEnd(64, "0").slice(0, 64)}`;
const RECEIPT = sha("receipt");
const POLICY = sha("policy");
const CIRCUIT = "cgzk1/execution/0.0.0-unimplemented";
const PSL = "PRIVATE_SPENDING_LIMITS";

const domain = () => ({
  chainId: 1116,
  networkDomain: "core-dao:mainnet",
  protocolVersion: "CGEP/1",
  policyHash: POLICY,
  receiptCommitment: RECEIPT,
  circuitVersion: CIRCUIT,
});

const inputs = (over = {}) => ({
  claim: "spend-within-policy-limit",
  claimPredicate: "spend-within-policy-limit",
  receiptCommitment: RECEIPT,
  policyHash: POLICY,
  circuitVersion: CIRCUIT,
  ...over,
});

const sealWith = (over = {}, disclosures = []) => sealEnvelope({
  proofFamily: PSL,
  privacyMode: "SELECTIVE_PRIVACY",
  proofSystemId: "GROTH16",
  domain: domain(),
  publicInputs: inputs(over),
  disclosures,
});

test("C1 — claimPredicate is exact; ≤ and < are different claims", () => {
  const expected = PROOF_FAMILIES.find((f) => f.id === PSL).publicClaim;
  assert.equal(expected, "spend-within-policy-limit");
  assert.notEqual(
    publicInputsDigestOf(inputs({ claimPredicate: "spend <= limit" })),
    publicInputsDigestOf(inputs({ claimPredicate: "spend < limit" })),
  );
  for (const predicate of ["spend <= limit", "spend < limit", "spend-within-policy-limi", undefined]) {
    assert.throws(
      () => sealWith({ claimPredicate: predicate }),
      (e) => e instanceof ZkEnvelopeError && e.code === "GRANULARITY_INVALID",
      `${predicate} must be refused as a substituted predicate`,
    );
  }
  assert.equal(verifyEnvelope(sealWith()).bindingVerdict, "VERIFIED");
});

test("C2 — full private hides fields the selective ladder may commit or predicate", () => {
  const blind = { scheme: "CG-ZK/1/BLIND-128", blindingBits: 128, digest: sha("blinded-limit") };
  assert.equal(verifyEnvelope(sealWith({ limitCommitment: blind })).bindingVerdict, "VERIFIED");
  for (const [field, value] of [
    ["limitCommitment", blind],
    ["spendAmount", 918273],
    ["counterparty", "QA-7741"],
    ["identity", "principal-1"],
    ["evidenceRoot", sha("root")],
    ["delegationDepth", 2],
  ]) {
    assert.throws(
      () => sealEnvelope({
        proofFamily: PSL,
        privacyMode: "FULL_PRIVATE_EXECUTION",
        proofSystemId: "GROTH16",
        domain: domain(),
        publicInputs: inputs({ [field]: value }),
      }),
      (e) => e instanceof ZkEnvelopeError && ["GRANULARITY_INVALID", "PUBLIC_INPUTS_LEAK"].includes(e.code),
      `${field} must be HIDE in full private`,
    );
  }
  const clean = sealEnvelope({
    proofFamily: PSL,
    privacyMode: "FULL_PRIVATE_EXECUTION",
    proofSystemId: "GROTH16",
    domain: domain(),
    publicInputs: inputs(),
  });
  assert.equal(verifyEnvelope(clean).bindingVerdict, "VERIFIED");
});

test("C3 — adaptive is default-deny and its resolved set cannot be widened after seal", () => {
  const adaptive = (disclosures) => sealEnvelope({
    proofFamily: PSL,
    privacyMode: "ADAPTIVE_PRIVACY",
    proofSystemId: "GROTH16",
    domain: domain(),
    publicInputs: inputs(),
    disclosures,
  });
  assert.throws(() => adaptive([]), (e) => e instanceof ZkEnvelopeError && e.code === "GRANULARITY_INVALID");
  assert.throws(
    () => adaptive([{ role: "AUDITOR", field: "claimPredicate", form: "PREDICATE" }]),
    (e) => e instanceof ZkEnvelopeError && e.code === "GRANULARITY_INVALID",
  );

  const envelope = adaptive([{ role: "AUDITOR", field: "claimPredicate", form: "PREDICATE", predicate: "spend-within-policy-limit" }]);
  assert.equal(verifyEnvelope(envelope).bindingVerdict, "VERIFIED");

  const widened = JSON.parse(JSON.stringify(envelope));
  widened.disclosures.push({ role: "REGULATOR", field: "spendAmount", form: "RAW" });
  assert.equal(verifyEnvelope(widened).code, "ENVELOPE_INVALID");

  const forgedDigest = JSON.parse(JSON.stringify(envelope));
  forgedDigest.disclosuresDigest = sha("forged-disclosures");
  assert.equal(verifyEnvelope(forgedDigest).code, "ENVELOPE_INVALID");
  forgedDigest.envelopeDigest = envelopeDigestOf(forgedDigest);
  assert.equal(verifyEnvelope(forgedDigest).code, "DISCLOSURE_DIGEST_MISMATCH");
});
