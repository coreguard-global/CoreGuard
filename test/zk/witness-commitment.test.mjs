import test from "node:test";
import assert from "node:assert/strict";

import {
  canonicalJson,
  commitWitness,
  publicWitnessCommitment,
  verifyWitnessCommitment,
  normalizeHash,
  taggedDigest,
  DIGEST_TAGS,
  sealEnvelope,
  verifyEnvelope,
  scanForWitnessLeak,
  ZkEnvelopeError,
} from "../../packages/zk-privacy/index.mjs";

const sha = (s) => `sha256:${Buffer.from(s).toString("hex").padEnd(64, "0").slice(0, 64)}`;
const RECEIPT = sha("receipt");
const POLICY = sha("policy");
const CIRCUIT = "cgzk1/execution/0.0.0-unimplemented";

const sealWith = (publicInputs) => sealEnvelope({
  proofFamily: "PRIVATE_SPENDING_LIMITS",
  privacyMode: "SELECTIVE_PRIVACY",
  proofSystemId: "GROTH16",
  domain: {
    chainId: 1116,
    networkDomain: "core-dao:mainnet",
    protocolVersion: "CGEP/1",
    policyHash: POLICY,
    receiptCommitment: RECEIPT,
    circuitVersion: CIRCUIT,
  },
  publicInputs: {
    claim: "spend-within-policy-limit",
    claimPredicate: "spend-within-policy-limit",
    receiptCommitment: RECEIPT,
    ...publicInputs,
  },
});

function collectDigests(value, out = new Set()) {
  if (typeof value === "string") {
    const hash = normalizeHash(value);
    if (hash) out.add(hash);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectDigests(item, out);
    return out;
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) collectDigests(item, out);
  }
  return out;
}

test("B1 — no digest in a sealed envelope reveals a six-digit witness", () => {
  const witness = 482913;
  const envelope = sealWith({ limitCommitment: publicWitnessCommitment(commitWitness(witness)) });
  const digests = collectDigests(envelope);
  assert.ok(digests.has(normalizeHash(envelope.publicInputs.limitCommitment.digest)));

  for (let candidate = 0; candidate <= 999999; candidate += 1) {
    const raw = String(candidate);
    const forms = [
      sha(raw),
      sha(canonicalJson(candidate)),
      taggedDigest(DIGEST_TAGS.witnessCommitment, raw),
      taggedDigest(DIGEST_TAGS.witnessCommitment, { value: canonicalJson(candidate) }),
    ];
    for (const digest of forms) {
      assert.equal(digests.has(digest), false, `envelope exposed witness candidate ${candidate}`);
    }
  }
});

test("B2 — blinding is fresh and at least 128 bits", () => {
  const witness = 482913;
  const a = commitWitness(witness, "ab".repeat(16));
  const b = commitWitness(witness, "cd".repeat(16));
  assert.equal(a.blindingBits, 128);
  assert.equal(b.blindingBits, 128);
  assert.notEqual(a.digest, b.digest);
  assert.equal(verifyWitnessCommitment(a, witness, "ab".repeat(16)), true);
  assert.equal(verifyWitnessCommitment(a, witness + 1, "ab".repeat(16)), false);
  assert.equal(verifyWitnessCommitment(a, witness, "cd".repeat(16)), false);

  const fresh = [commitWitness(witness), commitWitness(witness), commitWitness(witness)];
  assert.equal(new Set(fresh.map((c) => c.digest)).size, 3);
  for (const c of fresh) {
    assert.match(c.blinding, /^[0-9a-f]{32}$/);
  }
  assert.throws(() => commitWitness(witness, "ab".repeat(15)), (e) => e instanceof ZkEnvelopeError && e.code === "BLINDING_ENTROPY_TOO_LOW");
});

test("B3 — seal refuses an unblinded witness hash and never publishes blinding", () => {
  const witness = 482913;
  assert.throws(
    () => sealWith({ amountCommitment: sha(String(witness)) }),
    (e) => e instanceof ZkEnvelopeError && e.code === "PUBLIC_INPUTS_LEAK",
  );

  const commitment = commitWitness(witness, "ef".repeat(16));
  assert.throws(
    () => sealWith({ amountCommitment: commitment }),
    (e) => e instanceof ZkEnvelopeError && e.code === "PUBLIC_INPUTS_LEAK",
  );

  const envelope = sealWith({ amountCommitment: publicWitnessCommitment(commitment) });
  assert.equal("blinding" in envelope.publicInputs.amountCommitment, false);
  assert.equal(verifyEnvelope(envelope).verdict, "NOT_PROVEN");
  assert.equal(scanForWitnessLeak(envelope, [String(witness)]).ok, true);
});
