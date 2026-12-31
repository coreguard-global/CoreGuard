/**
 * CG-ZK/1 — SIGMA_RANGE_MODP14: a real, transparent-setup zero-knowledge range
 * proof backend for the `PRIVATE_SPENDING_LIMITS` claim
 * (`spend-within-policy-limit`).
 *
 * WHAT THIS IS
 *   A circuit (64-bit composition range relation), a prover and a verifier for
 *   ONE statement:
 *
 *     "the Pedersen commitment difference  D = limitCommitment / spendCommitment
 *      opens to an integer d in [0, 2^64)"
 *
 *   with D = g^(limit - spend) * h^(rLimit - rSpend). When both amounts are
 *   below 2^64, d = limit - spend and d >= 0 is exactly `spend <= limit`.
 *   Neither amount, nor either blinding, nor any bit of d leaves the prover.
 *
 * HOW (and why it is honest to call it zero-knowledge)
 *   - Group: RFC 3526 2048-bit MODP group 14 (safe prime p, prime-order
 *     subgroup of order q = (p-1)/2). g = 4. h is derived by hash-to-group from
 *     a public seed, so nobody knows log_g(h). TRANSPARENT SETUP: there is no
 *     ceremony and no secret to leak.
 *   - Proof: Pedersen bit commitments C_i = g^(b_i) h^(r_i), product == D, and
 *     for each bit a Fiat-Shamir OR proof (Cramer-Damgård-Schoenmakers) that
 *     C_i opens to 0 or 1. Soundness rests on discrete log in the subgroup;
 *     zero-knowledge rests on the standard simulator (fake branches are
 *     simulated and the real branch is masked by a random nonce).
 *   - Domain binding: the Fiat-Shamir transcript includes a context digest over
 *     (protocol, proofFamily, claimPredicate, circuitVersion, domainDigest,
 *     publicInputsDigest, spendCommitment, limitCommitment). A proof made for
 *     one receipt/policy/chain/circuit is inert anywhere else.
 *
 * BOUNDARY (read before quoting this module)
 *   - Protocol status stays RESEARCH. This backend is self-reviewed only; no
 *     independent cryptographic review has happened, so no claim above RESEARCH
 *     is allowed (spec/zk-threat-model-v0.1.md).
 *   - It does NOT cover PRIVATE_EXECUTION_VERIFICATION or
 *     PRIVATE_AGENT_AUTHORIZATION; those families still have no circuit.
 *   - Values must be below 2^64 (the range width). A prover cannot honestly
 *     prove an unequal relation and refuses with CLAIM_FALSE instead.
 *   - Verification is linear in the range width (64 bits × 4 fixed-base
 *     exponents), so it is not practical on-chain as-is and misses the
 *     pre-registered 4 KiB proof-size threshold. That is measured, not hidden:
 *     see research/zk/sigma-range-measurements.json.
 *   - A valid proof is not a legal, tax or safety opinion. VERIFIED != SAFE.
 */

import { createHash, randomBytes } from "node:crypto";

export const SIGMA_RANGE_SYSTEM_ID = "SIGMA_RANGE_MODP14";
export const SIGMA_RANGE_ADAPTER_VERSION = "cgzk1-sigma-range/0.1";
export const SIGMA_RANGE_CIRCUIT_VERSION = "cgzk1/range64/modp14/0.1.0";
export const SIGMA_RANGE_GROUP_ID = "RFC3526-2048-MODP-14";
export const SIGMA_RANGE_RANGE_BITS = 64;
export const SIGMA_RANGE_CLAIM_PREDICATE = "spend-within-policy-limit";
export const SIGMA_RANGE_PROOF_FAMILY = "PRIVATE_SPENDING_LIMITS";

const P_HEX =
  "FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B139B22514A08798E3404DD" +
  "EF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED" +
  "EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF0598DA48361C55D39A69163FA8FD24CF5F" +
  "83655D23DCA3AD961C62F356208552BB9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B" +
  "E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF6955817183995497CEA956AE515D2261898FA0510" +
  "15728E5A8AACAA68FFFFFFFFFFFFFFFF";

const P = BigInt("0x" + P_HEX);
const Q = (P - 1n) / 2n;
const G = 4n;
const H_SEED = "CoreGuard/CG-ZK-1/SIGMA-RANGE/Pedersen/h/v1";

/** G_i = g^(2^i): the base that makes a bit commitment compose into g^d. */
const BIT_BASE = Array.from({ length: SIGMA_RANGE_RANGE_BITS }, (_, i) => modPow(G, 1n << BigInt(i), P));
const BIT_BASE_INV = BIT_BASE.map((base) => modPow(base, P - 2n, P));

const HASH_RE = /^sha256:[0-9a-f]{64}$/;
const FIELD_HEX_RE = /^[0-9a-f]{512}$/;

export class SigmaRangeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "SigmaRangeError";
    this.code = code;
  }
}

function modPow(base, exp, mod) {
  let result = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}

const modQ = (x) => ((x % Q) + Q) % Q;
const sha256Hex = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const hex512 = (x) => {
  const s = x.toString(16);
  if (s.length > 512) throw new SigmaRangeError("PROOF_MALFORMED", "field element exceeds group size");
  return s.padStart(512, "0");
};

/** Nothing-up-my-sleeve second generator: square of SHA-512 output, never 1. */
const H = (() => {
  let h = 1n;
  let counter = 0;
  while (h === 1n) {
    const x = BigInt("0x" + createHash("sha512").update(`${H_SEED}:${counter}`).digest("hex")) % P;
    h = (x * x) % P;
    counter += 1;
  }
  return h;
})();

function canonicalJson(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new SigmaRangeError("PROOF_MALFORMED", "non-finite number in statement");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  if (typeof value === "object") {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined && typeof value[k] !== "function").sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  throw new SigmaRangeError("PROOF_MALFORMED", `unsupported type ${typeof value}`);
}

function randomScalar() {
  for (;;) {
    const x = BigInt("0x" + randomBytes(32).toString("hex")) % Q;
    if (x > 0n) return x;
  }
}

function parseScalarInput(value, label) {
  let x;
  if (typeof value === "bigint") x = value;
  else if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new SigmaRangeError("INPUT_INVALID", `${label} must be a safe integer`);
    x = BigInt(value);
  } else if (typeof value === "string") {
    if (/^\d+$/.test(value)) x = BigInt(value);
    else if (/^[0-9a-f]{1,512}$/i.test(value)) x = BigInt("0x" + value);
    else throw new SigmaRangeError("INPUT_INVALID", `${label} must be a decimal or hex integer`);
  } else {
    throw new SigmaRangeError("INPUT_INVALID", `${label} must be an integer`);
  }
  if (x < 0n || x >= Q) throw new SigmaRangeError("INPUT_INVALID", `${label} is outside the group order`);
  return x;
}

function parseBlinding(value) {
  if (value === undefined || value === null) return randomScalar();
  let x;
  if (typeof value === "bigint") x = value;
  else if (typeof value === "string" && /^[0-9a-f]{1,512}$/i.test(value)) x = BigInt("0x" + value);
  else throw new SigmaRangeError("INPUT_INVALID", "blinding must be a hex scalar");
  if (x <= 0n || x >= Q) throw new SigmaRangeError("INPUT_INVALID", "blinding must be in [1, q-1]");
  return x;
}

function parseField(hex, label) {
  if (typeof hex !== "string" || !FIELD_HEX_RE.test(hex)) {
    throw new SigmaRangeError("PROOF_MALFORMED", `${label} must be 512 lowercase hex characters`);
  }
  const x = BigInt("0x" + hex);
  if (x <= 0n || x >= P) throw new SigmaRangeError("PROOF_MALFORMED", `${label} is not a valid group element`);
  return x;
}

function parseScalarHex(hex, label) {
  if (typeof hex !== "string" || !FIELD_HEX_RE.test(hex)) {
    throw new SigmaRangeError("PROOF_MALFORMED", `${label} must be 512 lowercase hex characters`);
  }
  const x = BigInt("0x" + hex);
  if (x < 0n || x >= Q) throw new SigmaRangeError("PROOF_MALFORMED", `${label} is not a valid scalar mod q`);
  return x;
}

/* -------------------------------------------------------- verification key */

const VK = (() => {
  const body = Object.freeze({
    schema: "CG-ZK/1/vk/0.1",
    system: SIGMA_RANGE_SYSTEM_ID,
    adapterVersion: SIGMA_RANGE_ADAPTER_VERSION,
    circuitVersion: SIGMA_RANGE_CIRCUIT_VERSION,
    group: SIGMA_RANGE_GROUP_ID,
    order: "RFC3526-2048-safe-prime subgroup q=(p-1)/2",
    g: hex512(G),
    h: hex512(H),
    hDerivation: `SHA-512("${H_SEED}:i") -> x; h = x^2 mod p; first h != 1`,
    rangeBits: SIGMA_RANGE_RANGE_BITS,
    commitmentScheme: "Pedersen over MODP-14: C = g^value * h^blinding mod p",
    setupModel: "TRANSPARENT_SETUP",
  });
  const id = "sha256:" + sha256Hex(canonicalJson(body));
  return Object.freeze({ ...body, id });
})();

/** The published verification key (transparent setup, no ceremony artifact). */
export function rangeVerificationKey() {
  return VK;
}

/** Pedersen commitment. Returns the public hex commitment and the secret blinding. */
export function commitAmount(value, blinding) {
  const v = parseScalarInput(value, "value");
  const r = parseBlinding(blinding);
  const commitment = (modPow(G, v, P) * modPow(H, r, P)) % P;
  return Object.freeze({ commitment: hex512(commitment), blinding: r.toString(16).padStart(64, "0") });
}

/* --------------------------------------------------------------- statement */

function requireContext(context) {
  if (!context || typeof context !== "object" || Array.isArray(context)) {
    throw new SigmaRangeError("CONTEXT_INVALID", "context is required: a proof must be bound to its envelope");
  }
  const { proofFamily, claimPredicate, circuitVersion, domainDigest, publicInputsDigest } = context;
  if (proofFamily !== SIGMA_RANGE_PROOF_FAMILY) {
    throw new SigmaRangeError("FAMILY_UNKNOWN", `this backend proves only ${SIGMA_RANGE_PROOF_FAMILY}`);
  }
  if (claimPredicate !== SIGMA_RANGE_CLAIM_PREDICATE) {
    throw new SigmaRangeError("CLAIM_PREDICATE_UNSUPPORTED", `this backend proves only ${SIGMA_RANGE_CLAIM_PREDICATE}`);
  }
  if (circuitVersion !== SIGMA_RANGE_CIRCUIT_VERSION) {
    throw new SigmaRangeError("CIRCUIT_VERSION_MISMATCH", `circuitVersion must be ${SIGMA_RANGE_CIRCUIT_VERSION}`);
  }
  if (!HASH_RE.test(String(domainDigest))) throw new SigmaRangeError("CONTEXT_INVALID", "domainDigest must be a sha256 hash");
  if (!HASH_RE.test(String(publicInputsDigest))) throw new SigmaRangeError("CONTEXT_INVALID", "publicInputsDigest must be a sha256 hash");
  return {
    protocol: "CG-ZK/1",
    proofFamily,
    claimPredicate,
    circuitVersion,
    domainDigest,
    publicInputsDigest,
  };
}

function statementOf(context, spendCommitment, limitCommitment) {
  return Object.freeze({
    system: SIGMA_RANGE_SYSTEM_ID,
    adapterVersion: SIGMA_RANGE_ADAPTER_VERSION,
    circuitVersion: SIGMA_RANGE_CIRCUIT_VERSION,
    group: SIGMA_RANGE_GROUP_ID,
    ...requireContext(context),
    spendCommitment,
    limitCommitment,
  });
}

function statementDigestOf(statementLike) {
  const { spendCommitment, limitCommitment, ...rest } = statementLike;
  return "sha256:" + sha256Hex(canonicalJson({ ...rest, spendCommitment, limitCommitment }));
}

/* ----------------------------------------------------------- transcript */

function challengeOf({ statementDigest, differenceHex, bits }) {
  const parts = [
    "CoreGuard/CG-ZK-1/SIGMA-RANGE/challenge/v1",
    SIGMA_RANGE_GROUP_ID,
    hex512(G),
    hex512(H),
    SIGMA_RANGE_ADAPTER_VERSION,
    statementDigest,
    differenceHex,
  ];
  for (const bit of bits) parts.push(bit.c, bit.r0, bit.r1);
  return BigInt("0x" + sha256Hex(parts.join("|")));
}

const bitChallengeOf = (challenge, index) => BigInt("0x" + sha256Hex(`${hex512(challenge)}|bit|${index}`)) % Q;

/* ----------------------------------------------------------------- prover */

/**
 * Prove `spend <= limit` without revealing either value.
 *
 * @param {object} input.value          0 <= value < 2^64 (number/bigint/decimal string)
 * @param {object} input.limit          0 <= limit < 2^64
 * @param {object} [input.spendBlinding] hex scalar in [1, q-1] (random if absent)
 * @param {object} [input.limitBlinding]
 * @param {object} input.context        { proofFamily, claimPredicate, circuitVersion,
 *                                        domainDigest, publicInputsDigest }
 * @returns {{proof: object, statement: object}}
 */
export function proveSpendingLimit({ value, limit, spendBlinding, limitBlinding, context } = {}) {
  const ctx = requireContext(context);
  const v = parseScalarInput(value, "value");
  const l = parseScalarInput(limit, "limit");
  const bound = 1n << BigInt(SIGMA_RANGE_RANGE_BITS);
  if (v >= bound || l >= bound) {
    throw new SigmaRangeError("RANGE_INPUT_UNSUPPORTED", `both amounts must be below 2^${SIGMA_RANGE_RANGE_BITS}; widen the circuit instead of proving a wrapped value`);
  }
  if (v > l) {
    throw new SigmaRangeError("CLAIM_FALSE", "spend exceeds limit; an honest prover has no proof for a false statement");
  }
  const rSpend = parseBlinding(spendBlinding);
  const rLimit = parseBlinding(limitBlinding);

  const spendCommit = (modPow(G, v, P) * modPow(H, rSpend, P)) % P;
  const limitCommit = (modPow(G, l, P) * modPow(H, rLimit, P)) % P;
  const difference = (limitCommit * modPow(spendCommit, P - 2n, P)) % P;
  const differenceHex = hex512(difference);

  const d = l - v; // >= 0
  const r = modQ(rLimit - rSpend);

  // Bit commitments whose product is D = g^d h^r.
  const bits = [];
  let rSum = 0n;
  for (let i = 0; i < SIGMA_RANGE_RANGE_BITS; i += 1) {
    const b = (d >> BigInt(i)) & 1n;
    const rI = i === SIGMA_RANGE_RANGE_BITS - 1 ? modQ(r - rSum) : randomScalar();
    rSum = modQ(rSum + rI);
    // C_i = g^(2^i * b_i) * h^(r_i); the product is g^d * h^r.
    const c = ((b === 1n ? BIT_BASE[i] : 1n) * modPow(H, rI, P)) % P;
    bits.push({ b, rI, c });
  }

  // First round: real-branch nonce and simulated branch for every bit.
  const firstRound = bits.map(({ b, c }, i) => {
    const k = randomScalar();
    const fake = 1n - b;
    const eFake = randomScalar();
    const zFake = randomScalar();
    const baseFake = fake === 1n ? ((c * BIT_BASE_INV[i]) % P) : c;
    const hReal = modPow(H, k, P);
    const hSim = (modPow(H, zFake, P) * modPow(baseFake, modQ(Q - eFake), P)) % P;
    return {
      k,
      eFake,
      zFake,
      r0: b === 0n ? hReal : hSim,
      r1: b === 1n ? hReal : hSim,
    };
  });

  // Fiat-Shamir challenge over the statement and every first-round message.
  const challenge = challengeOf({
    statementDigest: `sha256:${sha256Hex(canonicalJson(statementOf(ctx, hex512(spendCommit), hex512(limitCommit))))}`,
    differenceHex,
    bits: bits.map((bit, i) => ({ c: hex512(bit.c), r0: hex512(firstRound[i].r0), r1: hex512(firstRound[i].r1) })),
  });

  const proofBits = bits.map(({ b, rI, c }, i) => {
    const e = bitChallengeOf(challenge, i);
    const { k, eFake, zFake, r0, r1 } = firstRound[i];
    const eReal = modQ(e - eFake);
    const zReal = modQ(k + eReal * rI);
    const e0 = b === 0n ? eReal : eFake;
    const z0 = b === 0n ? zReal : zFake;
    const z1 = b === 1n ? zReal : zFake;
    return { c: hex512(c), r0: hex512(r0), r1: hex512(r1), e0: hex512(e0), z0: hex512(z0), z1: hex512(z1) };
  });

  const statement = statementOf(ctx, hex512(spendCommit), hex512(limitCommit));
  const proof = {
    system: SIGMA_RANGE_SYSTEM_ID,
    adapterVersion: SIGMA_RANGE_ADAPTER_VERSION,
    circuitVersion: SIGMA_RANGE_CIRCUIT_VERSION,
    group: SIGMA_RANGE_GROUP_ID,
    rangeBits: SIGMA_RANGE_RANGE_BITS,
    statementDigest: statementDigestOf(statement),
    commitmentDifference: differenceHex,
    challenge: hex512(challenge),
    bits: proofBits,
  };
  return { proof, statement };
}

/* --------------------------------------------------------------- verifier */

/**
 * Adapter-contract verify(proof, publicInputs, vk) -> { accepted, code }.
 * It never returns a bare boolean and never throws on hostile input.
 */
export function verifyRangeProof(proof, publicInputs, vk = VK) {
  const checks = {
    vkPinned: false,
    contextBound: false,
    statementDigestMatch: false,
    proofShapeValid: false,
    commitmentsConsistent: false,
    challengeMatch: false,
    bitProofsValid: false,
  };
  const fail = (code, reason) => ({ accepted: false, code, reason, system: SIGMA_RANGE_SYSTEM_ID, checks });
  try {
    if (!vk || typeof vk !== "object" || vk.id !== VK.id) {
      return fail("VK_MISMATCH", "verification key is not the pinned SIGMA_RANGE_MODP14 key");
    }
    checks.vkPinned = true;

    if (!publicInputs || typeof publicInputs !== "object" || Array.isArray(publicInputs)) {
      return fail("CONTEXT_INVALID", "publicInputs must be an object carrying the statement and context");
    }
    const { proofFamily, claimPredicate, circuitVersion, domainDigest, publicInputsDigest, spendCommitment, limitCommitment } = publicInputs;
    if (proofFamily !== SIGMA_RANGE_PROOF_FAMILY) {
      return fail("FAMILY_UNKNOWN", `this backend proves only ${SIGMA_RANGE_PROOF_FAMILY}`);
    }
    if (claimPredicate !== SIGMA_RANGE_CLAIM_PREDICATE) {
      return fail("CLAIM_PREDICATE_UNSUPPORTED", `this backend proves only ${SIGMA_RANGE_CLAIM_PREDICATE}`);
    }
    if (circuitVersion !== SIGMA_RANGE_CIRCUIT_VERSION) {
      return fail("CIRCUIT_VERSION_MISMATCH", `circuitVersion must be ${SIGMA_RANGE_CIRCUIT_VERSION}`);
    }
    if (!HASH_RE.test(String(domainDigest)) || !HASH_RE.test(String(publicInputsDigest))) {
      return fail("CONTEXT_INVALID", "domainDigest and publicInputsDigest must be sha256 hashes");
    }
    checks.contextBound = true;

    const spend = parseField(spendCommitment, "spendCommitment");
    const limit = parseField(limitCommitment, "limitCommitment");
    const statement = statementOf(
      { proofFamily, claimPredicate, circuitVersion, domainDigest, publicInputsDigest },
      spendCommitment,
      limitCommitment,
    );
    const statementDigest = statementDigestOf(statement);

    if (!proof || typeof proof !== "object" || Array.isArray(proof)) {
      return fail("PROOF_MALFORMED", "proof must be an object");
    }
    if (proof.system !== SIGMA_RANGE_SYSTEM_ID || proof.adapterVersion !== SIGMA_RANGE_ADAPTER_VERSION
      || proof.circuitVersion !== SIGMA_RANGE_CIRCUIT_VERSION || proof.group !== SIGMA_RANGE_GROUP_ID
      || proof.rangeBits !== SIGMA_RANGE_RANGE_BITS) {
      return fail("PROOF_MALFORMED", "proof header does not match the pinned system, adapter, circuit, group and range width");
    }
    if (proof.statementDigest !== statementDigest) {
      return fail("CONTEXT_MISMATCH", "proof is bound to a different statement or context; replay refused");
    }
    checks.statementDigestMatch = true;

    const differenceHex = proof.commitmentDifference;
    const difference = parseField(differenceHex, "commitmentDifference");
    const expectedDifference = (limit * modPow(spend, P - 2n, P)) % P;
    if (difference !== expectedDifference) {
      return fail("PROOF_INVALID", "commitmentDifference is not limitCommitment / spendCommitment");
    }
    checks.commitmentsConsistent = true;

    if (!Array.isArray(proof.bits) || proof.bits.length !== SIGMA_RANGE_RANGE_BITS) {
      return fail("PROOF_MALFORMED", `proof must carry exactly ${SIGMA_RANGE_RANGE_BITS} bit proofs`);
    }
    const parsed = proof.bits.map((bit, i) => {
      if (!bit || typeof bit !== "object" || Array.isArray(bit)) throw new SigmaRangeError("PROOF_MALFORMED", `bit ${i} must be an object`);
      const allowed = new Set(["c", "r0", "r1", "e0", "z0", "z1"]);
      for (const key of Object.keys(bit)) {
        if (!allowed.has(key)) throw new SigmaRangeError("PROOF_MALFORMED", `bit ${i} has unexpected field ${key}`);
      }
      return {
        c: parseField(bit.c, `bits[${i}].c`),
        cHex: bit.c,
        r0: parseField(bit.r0, `bits[${i}].r0`),
        r0Hex: bit.r0,
        r1: parseField(bit.r1, `bits[${i}].r1`),
        r1Hex: bit.r1,
        e0: parseScalarHex(bit.e0, `bits[${i}].e0`),
        z0: parseScalarHex(bit.z0, `bits[${i}].z0`),
        z1: parseScalarHex(bit.z1, `bits[${i}].z1`),
      };
    });
    checks.proofShapeValid = true;

    // Product of the bit commitments must be the public difference D.
    let product = 1n;
    for (const bit of parsed) product = (product * bit.c) % P;
    if (product !== difference) {
      return fail("PROOF_INVALID", "the bit commitments do not multiply to commitmentDifference");
    }

    const challenge = challengeOf({
      statementDigest,
      differenceHex,
      bits: parsed.map((bit) => ({ c: bit.cHex, r0: bit.r0Hex, r1: bit.r1Hex })),
    });
    if (proof.challenge !== hex512(challenge)) {
      return fail("PROOF_INVALID", "Fiat-Shamir challenge does not recompute");
    }
    checks.challengeMatch = true;

    for (let i = 0; i < parsed.length; i += 1) {
      const bit = parsed[i];
      const e = bitChallengeOf(challenge, i);
      const e1 = modQ(e - bit.e0);
      const lhs0 = modPow(H, bit.z0, P);
      const rhs0 = (bit.r0 * modPow(bit.c, bit.e0, P)) % P;
      if (lhs0 !== rhs0) return fail("PROOF_INVALID", `bit ${i} branch 0 does not verify`);
      const cDivG = (bit.c * BIT_BASE_INV[i]) % P;
      const lhs1 = modPow(H, bit.z1, P);
      const rhs1 = (bit.r1 * modPow(cDivG, e1, P)) % P;
      if (lhs1 !== rhs1) return fail("PROOF_INVALID", `bit ${i} branch 1 does not verify`);
    }
    checks.bitProofsValid = true;

    return Object.freeze({
      accepted: true,
      code: "PROOF_VALID",
      reason: `range proof verified: the commitment difference opens to a value in [0, 2^${SIGMA_RANGE_RANGE_BITS})`,
      system: SIGMA_RANGE_SYSTEM_ID,
      circuitVersion: SIGMA_RANGE_CIRCUIT_VERSION,
      checks,
      zkClaim: "NONE",
      protocolStatus: "RESEARCH",
      note: "self-reviewed backend; no independent cryptographic review; no claim above RESEARCH",
    });
  } catch (error) {
    if (error instanceof SigmaRangeError) return fail(error.code, error.message);
    return fail("PROOF_MALFORMED", `malformed proof input: ${error.message}`);
  }
}
