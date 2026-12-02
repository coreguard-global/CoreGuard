#!/usr/bin/env node
/**
 * zk-envelope-demo.mjs — CG-ZK/1 envelope + binding demo (offline, deterministic).
 *
 * Prints, for all three proof families and all three chain domains, what the
 * layer can and cannot do:
 *   - sealing an intact envelope and binding it to one receipt/policy/circuit;
 *   - refusing the same envelope on another chain domain, another policy, another
 *     circuit version, and after a single-byte edit;
 *   - stating, in every row, that no ZK backend exists and L4 stays unclaimable.
 *
 * Exit: 0 = every expectation held, 1 = an expectation was violated (fail-closed).
 * [C14] Uses process.exitCode, never process.exit(), so a piped report is never
 * truncated on Linux.
 */

import { createHash } from "node:crypto";
import {
  PROOF_FAMILIES,
  PRIVACY_MODES,
  sealEnvelope,
  verifyEnvelope,
  scanForWitnessLeak,
} from "../packages/zk-privacy/index.mjs";
import { PROOF_SYSTEM_IDS, proofSystemRegistry } from "../packages/zk-privacy/proof-systems.mjs";

// Deterministic 64-hex fixtures: a readable label hashed, never a random value.
const hash32 = (label) => `sha256:${createHash("sha256").update(label, "utf8").digest("hex")}`;

const DOMAINS = Object.freeze([
  { chainId: 1116, networkDomain: "core-dao:mainnet", protocolVersion: "CGEP/1", label: "Core DAO" },
  { chainId: 1, networkDomain: "evm:ethereum", protocolVersion: "CGEP/1", label: "Ethereum / EVM" },
  { chainId: "stellar:testnet", networkDomain: "stellar:soroban", protocolVersion: "CGEP/1", label: "Stellar / Soroban" },
]);

const RECEIPT = hash32("demo/receipt-commitment");
const POLICY = hash32("demo/policy-hash");
const CIRCUIT = "cgzk1/execution/0.0.0-unimplemented";
const SENTINELS = ["SENTINEL_SPEND_AMOUNT_918273", "SENTINEL_COUNTERPARTY_QA-7741"];

const rows = [];
const failures = [];
const expect = (label, actual, wanted) => {
  const ok = actual === wanted;
  rows.push({ check: label, expected: wanted, actual, ok });
  if (!ok) failures.push(`${label}: expected ${wanted}, got ${actual}`);
};

const baseFor = (familyId) => ({
  claim: PROOF_FAMILIES.find((f) => f.id === familyId).publicClaim,
  claimPredicate: PROOF_FAMILIES.find((f) => f.id === familyId).publicClaim,
  receiptCommitment: RECEIPT,
  policyHash: POLICY,
  circuitVersion: CIRCUIT,
});

const domainFor = (d, overrides = {}) => ({
  chainId: d.chainId,
  networkDomain: d.networkDomain,
  protocolVersion: d.protocolVersion,
  policyHash: POLICY,
  receiptCommitment: RECEIPT,
  circuitVersion: CIRCUIT,
  ...overrides,
});

const output = {
  protocol: "CG-ZK/1",
  status: "RESEARCH",
  zkClaim: "NONE",
  proofBackend: "NOT_BUILT",
  proofSystems: proofSystemRegistry(),
  families: PROOF_FAMILIES.map((f) => ({ id: f.id, question: f.question, proves: f.proves })),
  privacyModes: PRIVACY_MODES.map((m) => ({ id: m.id, promise: m.promise, cannot: m.cannot })),
  rows,
  failures,
};

/* 1 — every family binds, and never claims more than binding */
for (const family of PROOF_FAMILIES) {
  for (const d of DOMAINS) {
    const envelope = sealEnvelope({
      proofFamily: family.id,
      privacyMode: "SELECTIVE_PRIVACY",
      proofSystemId: PROOF_SYSTEM_IDS[0],
      domain: domainFor(d),
      publicInputs: baseFor(family.id),
    });
    const result = verifyEnvelope(envelope, {
      chainId: d.chainId,
      networkDomain: d.networkDomain,
      receiptCommitment: RECEIPT,
      policyHash: POLICY,
      circuitVersion: CIRCUIT,
      protocolVersion: "CGEP/1",
    });
    expect(`${family.id} @ ${d.label}: binding`, result.bindingVerdict, "VERIFIED");
    expect(`${family.id} @ ${d.label}: overall verdict stays`, result.verdict, "NOT_PROVEN");
    expect(`${family.id} @ ${d.label}: L4 stays`, result.l4Verdict, "INCONCLUSIVE");
    expect(`${family.id} @ ${d.label}: zkClaim`, result.zkClaim, "NONE");
    rows.push({ check: `${family.id} @ ${d.label}: publicInputsDigest`, expected: "sha256:…", actual: envelope.publicInputsDigest.slice(0, 20) + "…", ok: true });
  }
}

/* 2 — cross-chain replay is refused */
{
  const envelope = sealEnvelope({
    proofFamily: "PRIVATE_SPENDING_LIMITS",
    privacyMode: "SELECTIVE_PRIVACY",
    proofSystemId: PROOF_SYSTEM_IDS[2],
    domain: domainFor(DOMAINS[0]),
    publicInputs: baseFor("PRIVATE_SPENDING_LIMITS"),
  });
  const onEvm = verifyEnvelope(envelope, { chainId: 1, networkDomain: "evm:ethereum" });
  expect("Stellar/EVM/Core DAO replay: verdict", onEvm.verdict, "INVALID");
  expect("Stellar/EVM/Core DAO replay: code", onEvm.code, "DOMAIN_MISMATCH");
}

/* 3 — another receipt, another policy, another circuit version are all refused */
{
  const envelope = sealEnvelope({
    proofFamily: "PRIVATE_EXECUTION_VERIFICATION",
    privacyMode: "FULL_PRIVATE_EXECUTION",
    proofSystemId: PROOF_SYSTEM_IDS[1],
    domain: domainFor(DOMAINS[1]),
    publicInputs: baseFor("PRIVATE_EXECUTION_VERIFICATION"),
  });
  expect("other receipt: code", verifyEnvelope(envelope, { receiptCommitment: hash32("demo/other-receipt") }).code, "COMMITMENT_MISMATCH");
  expect("edited policy: code", verifyEnvelope(envelope, { policyHash: hash32("demo/other-policy") }).code, "POLICY_MISMATCH");
  expect("other circuit version: code", verifyEnvelope(envelope, { circuitVersion: "cgzk1/execution/0.0.1-other" }).code, "CIRCUIT_VERSION_MISMATCH");
}

/* 4 — a sealed envelope edited by one byte is refused before any binding */
{
  const envelope = sealEnvelope({
    proofFamily: "PRIVATE_AGENT_AUTHORIZATION",
    privacyMode: "ADAPTIVE_PRIVACY",
    proofSystemId: PROOF_SYSTEM_IDS[0],
    domain: domainFor(DOMAINS[2]),
    publicInputs: baseFor("PRIVATE_AGENT_AUTHORIZATION"),
    disclosures: [{ role: "AUDITOR", field: "claimPredicate", form: "PREDICATE", predicate: baseFor("PRIVATE_AGENT_AUTHORIZATION").claimPredicate }],
  });
  const tampered = JSON.parse(JSON.stringify(envelope));
  tampered.publicInputs.claim = "execution-matches-authorization";
  expect("tampered envelope: code", verifyEnvelope(tampered).code, "ENVELOPE_INVALID");
}

/* 5 — public inputs cannot carry witness-class fields */
{
  let refused = "no-throw";
  try {
    sealEnvelope({
      proofFamily: "PRIVATE_SPENDING_LIMITS",
      privacyMode: "SELECTIVE_PRIVACY",
      proofSystemId: PROOF_SYSTEM_IDS[0],
      domain: domainFor(DOMAINS[0]),
      publicInputs: { claim: "spend-within-policy-limit", spendAmount: 918273 },
    });
  } catch (error) {
    refused = error.code || "THREW";
  }
  expect("witness field in public inputs is refused", refused, "PUBLIC_INPUTS_LEAK");
}

/* 6 — a proof object alone never upgrades anything (unbound-but-valid class) */
{
  const envelope = sealEnvelope({
    proofFamily: "PRIVATE_EXECUTION_VERIFICATION",
    privacyMode: "SELECTIVE_PRIVACY",
    proofSystemId: PROOF_SYSTEM_IDS[0],
    domain: domainFor(DOMAINS[0]),
    publicInputs: baseFor("PRIVATE_EXECUTION_VERIFICATION"),
  });
  const withFakeProof = JSON.parse(JSON.stringify(envelope));
  withFakeProof.proof = { bytes: "0xdeadbeef", system: "GROTH16" };
  // The proof is not inside the digest, so the envelope still binds — and the
  // verdict must still be NOT_PROVEN because no conforming verifier exists.
  const result = verifyEnvelope(withFakeProof, { receiptCommitment: RECEIPT });
  expect("fake proof bytes: binding", result.bindingVerdict, "VERIFIED");
  expect("fake proof bytes: probe", result.checks.proofBackendPresent, false);
  expect("fake proof bytes: verdict", result.verdict, "NOT_PROVEN");
  expect("fake proof bytes: l4", result.l4Verdict, "INCONCLUSIVE");
}

/* 7 — no witness sentinel reaches the emitted surface */
{
  const leaks = scanForWitnessLeak(output, SENTINELS);
  expect("witness sentinels in emitted report", leaks.ok, true);
}

output.summary = {
  checks: rows.length,
  passed: rows.filter((r) => r.ok).length,
  failed: rows.filter((r) => !r.ok).length,
  note: "Binding is real. ZK is not implemented. L4 stays RESEARCH and NOT CLAIMABLE.",
};

process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
if (output.summary.failed > 0) {
  process.stderr.write(`ZK-ENVELOPE-DEMO: FAIL (${output.summary.failed} of ${output.summary.checks} checks)\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`ZK-ENVELOPE-DEMO: PASS (${output.summary.passed}/${output.summary.checks} checks; zkClaim NONE, proofBackend NOT_BUILT)\n`);
  process.exitCode = 0;
}
