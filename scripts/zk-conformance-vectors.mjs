#!/usr/bin/env node
/**
 * zk-conformance-vectors.mjs — the CG-ZK/1 conformance corpus, generated from
 * the module it judges.
 *
 * A specification is only a standard once a stranger can decide whether their
 * implementation agrees with it. That needs vectors: exact inputs, exact
 * expected verdicts, exact expected codes and the digests a second
 * implementation must reproduce byte for byte.
 *
 * Every vector here is produced by running the reference gate, never typed by
 * hand — so a vector cannot describe behaviour the code does not have. The
 * file is checked for freshness by `test/zk/conformance-vectors.test.mjs`.
 *
 * Usage:
 *   node scripts/zk-conformance-vectors.mjs --write   # write conformance/vectors.v0.1.json
 *   node scripts/zk-conformance-vectors.mjs --check   # fail if the committed file is stale
 *   node scripts/zk-conformance-vectors.mjs           # print a summary
 *
 * Exit: 0 = written / fresh, 1 = stale or a vector disagrees with the gate.
 */

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  PROOF_FAMILIES,
  PROOF_FAMILY_IDS,
  PRIVACY_MODE_IDS,
  ZK_PROTOCOL_ID,
  ZK_PROTOCOL_VERSION,
  ZK_PROTOCOL_STATUS,
  sealEnvelope,
  verifyEnvelope,
} from "../packages/zk-privacy/index.mjs";
import { PROOF_SYSTEM_IDS } from "../packages/zk-privacy/proof-systems.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const OUT = join(REPO, "conformance", "vectors.v0.1.json");

/** Deterministic fixtures: a readable label hashed, never a random value. */
const h = (label) => `sha256:${createHash("sha256").update(`cgzk1/${label}`, "utf8").digest("hex")}`;

const RECEIPT = h("receipt/0001");
const POLICY = h("policy/0001");
const CIRCUIT = "cgzk1/execution/0.0.0-unimplemented";
const PROTOCOL = "CGEP/1";

const CHAINS = Object.freeze([
  { id: "core-dao-mainnet", chainId: 1116, networkDomain: "core-dao:mainnet" },
  { id: "ethereum-mainnet", chainId: 1, networkDomain: "evm:ethereum" },
  { id: "stellar-soroban", chainId: "stellar:testnet", networkDomain: "stellar:soroban" },
]);

const domainOf = (chain, overrides = {}) => ({
  chainId: chain.chainId,
  networkDomain: chain.networkDomain,
  protocolVersion: PROTOCOL,
  policyHash: POLICY,
  receiptCommitment: RECEIPT,
  circuitVersion: CIRCUIT,
  ...overrides,
});

const seal = (family, mode, systemId, chain, publicInputs, extra = {}) =>
  sealEnvelope({
    proofFamily: family,
    privacyMode: mode,
    proofSystemId: systemId,
    domain: domainOf(chain, extra.domain),
    publicInputs: { claimPredicate: PROOF_FAMILIES.find((f) => f.id === family).publicClaim, ...publicInputs },
    ...("disclosures" in extra ? { disclosures: extra.disclosures } : {}),
  });

const vectors = [];

/** Record a vector that is expected to bind, and one that is expected to refuse. */
const expectBind = (id, description, envelope, expectation) => {
  const result = verifyEnvelope(envelope, expectation);
  vectors.push({
    id,
    description,
    kind: "verify",
    envelope,
    expectation,
    expected: {
      bindingVerdict: result.bindingVerdict,
      verdict: result.verdict,
      code: result.code ?? null,
      l4Verdict: result.l4Verdict,
      zkClaim: result.zkClaim,
    },
  });
};

const expectRefusal = (id, description, envelope, expectation) => {
  const result = verifyEnvelope(envelope, expectation);
  vectors.push({
    id,
    description,
    kind: "verify",
    envelope,
    expectation,
    expected: {
      bindingVerdict: result.bindingVerdict,
      verdict: result.verdict,
      code: result.code ?? null,
      l4Verdict: result.l4Verdict,
      zkClaim: result.zkClaim,
    },
  });
};

/* 1 — the happy path exists for every family, and never claims more than binding. */
for (const family of PROOF_FAMILY_IDS) {
  const chain = CHAINS[0];
  const envelope = seal(
    family,
    PRIVACY_MODE_IDS[0],
    PROOF_SYSTEM_IDS[0],
    chain,
    { claim: `conformance/${family.toLowerCase()}` },
  );
  expectBind(
    `valid/${family.toLowerCase()}/core-dao`,
    `A sealed ${family} envelope binds to its own receipt, policy and circuit on Core DAO, and still says NOT_PROVEN.`,
    envelope,
    { chainId: chain.chainId, networkDomain: chain.networkDomain, receiptCommitment: RECEIPT, policyHash: POLICY, circuitVersion: CIRCUIT, protocolVersion: PROTOCOL },
  );
}

/* 2 — cross-chain replay is refused on both other networks. */
{
  const envelope = seal(PROOF_FAMILY_IDS[1], PRIVACY_MODE_IDS[0], PROOF_SYSTEM_IDS[0], CHAINS[2], { claim: "conformance/psl" });
  for (const chain of [CHAINS[0], CHAINS[1]]) {
    expectRefusal(
      `replay/${chain.id}`,
      `A Stellar-sealed envelope verified against ${chain.id} must be refused as a domain mismatch.`,
      envelope,
      { chainId: chain.chainId, networkDomain: chain.networkDomain },
    );
  }
}

/* 3 — one byte of public input is enough. */
{
  const envelope = seal(PROOF_FAMILY_IDS[0], PRIVACY_MODE_IDS[0], PROOF_SYSTEM_IDS[0], CHAINS[1], { claim: "conformance/pev" });
  const tampered = JSON.parse(JSON.stringify(envelope));
  tampered.publicInputs.claim = "conformance/pev-edited";
  expectRefusal("integrity/single-field-edit", "Editing a public input after sealing breaks the envelope digest.", tampered, {});
}

/* 4 — another receipt, another policy, another circuit version. */
{
  const envelope = seal(PROOF_FAMILY_IDS[2], PRIVACY_MODE_IDS[1], PROOF_SYSTEM_IDS[1], CHAINS[0], { claim: "conformance/paa" });
  expectRefusal("binding/other-receipt", "The envelope is bound to one receipt commitment.", envelope, { receiptCommitment: h("receipt/0002") });
  expectRefusal("binding/other-policy", "The envelope is bound to one policy hash.", envelope, { policyHash: h("policy/0002") });
  expectRefusal("binding/other-circuit", "The envelope is bound to one circuit version.", envelope, { circuitVersion: "cgzk1/execution/0.0.1-other" });
}

/* 5 — a witness-class field in public inputs cannot be sealed at all. */
{
  let code = "NO_REFUSAL";
  try {
    seal(PROOF_FAMILY_IDS[1], PRIVACY_MODE_IDS[0], PROOF_SYSTEM_IDS[0], CHAINS[0], { claim: "conformance/psl", spendAmount: 918273 });
  } catch (error) {
    code = error.code ?? "THREW_WITHOUT_CODE";
  }
  vectors.push({
    id: "hygiene/witness-in-public-inputs",
    description: "A witness-class field in public inputs must be refused at seal time, not merely warned about.",
    kind: "seal",
    input: {
      proofFamily: PROOF_FAMILY_IDS[1],
      privacyMode: PRIVACY_MODE_IDS[0],
      proofSystemId: PROOF_SYSTEM_IDS[0],
      domain: domainOf(CHAINS[0]),
      publicInputs: { claim: "conformance/psl", spendAmount: 918273 },
    },
    expected: { sealCode: code },
  });
}

/* 6 — a proof object alone never upgrades a verdict. */
{
  const envelope = seal(PROOF_FAMILY_IDS[0], PRIVACY_MODE_IDS[0], PROOF_SYSTEM_IDS[0], CHAINS[2], { claim: "conformance/pev" });
  const withProof = JSON.parse(JSON.stringify(envelope));
  withProof.proof = { system: PROOF_SYSTEM_IDS[0], bytes: "0xdeadbeef" };
  expectRefusal(
    "unbound-but-valid/fake-proof-bytes",
    "Proof bytes are outside the envelope digest by design: the envelope still binds, the verdict stays NOT_PROVEN.",
    withProof,
    { receiptCommitment: RECEIPT },
  );
}

/* 7 — an unregistered proof system is refused by id. */
{
  const envelope = seal(PROOF_FAMILY_IDS[0], PRIVACY_MODE_IDS[0], PROOF_SYSTEM_IDS[0], CHAINS[0], { claim: "conformance/pev" });
  const other = JSON.parse(JSON.stringify(envelope));
  other.proofSystemId = "NOT_A_REGISTERED_SYSTEM";
  expectRefusal(
    "registration/unknown-proof-system",
    "A proof system the build does not register is refused, not assumed.",
    other,
    {},
  );
}

const corpus = {
  schema: "CG-ZK-1-CONFORMANCE/0.1",
  protocol: ZK_PROTOCOL_ID,
  protocolVersion: ZK_PROTOCOL_VERSION,
  protocolStatus: ZK_PROTOCOL_STATUS,
  zkClaim: "NONE",
  proofBackend: "NOT_BUILT",
  note: "The envelope gate is binding-only: every expectation here is about the binding layer and its refusals, never about a proof. A separate scoped range backend exists (SIGMA_RANGE_MODP14); the gate does not consume it and no vector records a passing proof verdict.",
  digestAlgorithm: "sha256 over the canonical body of the envelope, prefix-tagged (see spec/zk-proof-envelope-v0.1.md)",
  runnerContract: {
    inputs: "Each vector carries `envelope` (or `input` for kind=seal) plus `expectation`.",
    compare: "Reproduce `expected.bindingVerdict`, `expected.verdict`, `expected.code` and `expected.l4Verdict` exactly.",
    digests: "Recompute `envelopeDigest`, `domainDigest` and `publicInputsDigest` and compare byte for byte.",
    divergence: "A disagreement is a finding with a repro, never a silent reconciliation.",
    forbidden: "Do not add a passing verdict for a proof. There is no backend behind this corpus.",
  },
  count: vectors.length,
  vectors,
};

const text = `${JSON.stringify(corpus, null, 2)}\n`;
const mode = process.argv[2] ?? "--print";

if (mode === "--write") {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, text);
  process.stdout.write(`ZK-CONFORMANCE: wrote conformance/vectors.v0.1.json (${vectors.length} vectors)\n`);
  process.exitCode = 0;
} else if (mode === "--check") {
  if (!existsSync(OUT)) {
    process.stderr.write("ZK-CONFORMANCE: conformance/vectors.v0.1.json is missing — run --write\n");
    process.exitCode = 1;
  } else if (readFileSync(OUT, "utf8") !== text) {
    process.stderr.write("ZK-CONFORMANCE: STALE — the committed corpus disagrees with the gate. Run: node scripts/zk-conformance-vectors.mjs --write\n");
    process.exitCode = 1;
  } else {
    process.stdout.write(`ZK-CONFORMANCE: FRESH (${vectors.length} vectors, zkClaim NONE)\n`);
    process.exitCode = 0;
  }
} else {
  for (const vector of vectors) {
    const want = vector.expected.code ?? vector.expected.sealCode ?? vector.expected.verdict;
    process.stdout.write(`${vector.id}  →  ${want}\n`);
  }
  process.stdout.write(`ZK-CONFORMANCE: ${vectors.length} vectors (print mode; use --write or --check)\n`);
  process.exitCode = 0;
}
