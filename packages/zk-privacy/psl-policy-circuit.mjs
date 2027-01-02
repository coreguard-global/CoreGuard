/**
 * CG-ZK/1 — SIGMA_PSL_MODP14: the PRIVATE_SPENDING_LIMITS (PSL) policy circuit.
 *
 * REPLACES the earlier context-only range proof (`SIGMA_RANGE_MODP14`). That
 * proof only showed that a caller-supplied pair of Pedersen commitments had a
 * small ratio, and it never tied those commitments to a policy or a receipt.
 * This circuit proves the full PSL claim instead:
 *
 *   "Under policy P (policyHash is a MODP-14 document commitment to P) and
 *    receipt R (receiptCommitment is a MODP-14 document commitment to R),
 *    the committed spend in R is <= the committed limit in P, and both amounts
 *    are 64-bit integers."
 *
 * PUBLIC STATEMENT (18 fields, hashed into `statementDigest`)
 *   protocol · proofFamily · claimPredicate · circuitVersion · system ·
 *   adapterVersion · group · rangeBits · policyHash · receiptCommitment ·
 *   periodId · chainId · networkDomain · protocolVersion · domainDigest ·
 *   publicInputsDigest · spendCommitment · limitCommitment
 *
 * WITNESS (never leaves the prover, never enters public inputs)
 *   spendAmount, limitValue, their Pedersen blindings, and the 192 range-proof
 *   bits/randomness.
 *
 * WHAT THE CIRCUIT ENFORCES
 *   1. COMMITTED LIMIT (in-circuit document commitment). `policyHash` is an
 *      algebraic commitment `policyHash = limitCommitment * g^policyMeta *
 *      h^rPolicy` in MODP-14. The proof carries a Schnorr proof of knowledge
 *      of `rPolicy` over the public target `policyHash / (limitCommitment *
 *      g^policyMeta)`. `policyMeta` is an injective length-prefixed encoding
 *      of the policy metadata fields. The statement and envelope domain carry
 *      `policyHash`; a proof for a different limit or policy metadata cannot
 *      verify.
 *   2. RECEIPT BINDING (in-circuit document commitment). `receiptCommitment`
 *      is `receiptCommitment = spendCommitment * policyHash * g^receiptMeta *
 *      h^rReceipt`; the proof carries a Schnorr proof of knowledge of
 *      `rReceipt`. The receipt is bound to the same `policyHash`, `periodId`,
 *      `chainId` and `networkDomain`; the envelope domain carries
 *      `receiptCommitment`. A proof is inert for any other receipt.
 *   3. RANGE + ORDER. Three 64-bit range proofs over MODP-14 Pedersen
 *      commitments:
 *        - spendAmount in [0, 2^64)     (product of bit commitments == spendCommitment)
 *        - limitValue in [0, 2^64)      (product of bit commitments == limitCommitment)
 *        - limit - spend in [0, 2^64)   (product of bit commitments == limitCommitment / spendCommitment)
 *      Because Pedersen commitments are binding, extracting the three
 *      openings gives d = limit - spend (mod q); all three values are below
 *      2^64 << q, so d = limit - spend as integers and spend <= limit holds.
 *      Falling below 2^64 on every value is what closes the modular-wrap
 *      forgery: a spend of q - k can no longer hide behind a small difference.
 *   4. DOMAIN INSIDE THE STATEMENT. The circuit recomputes `domainDigest` from
 *      the declared six-field envelope domain and includes it (with the
 *      declared chain/network/protocol) in the statement and Fiat-Shamir
 *      transcript. A proof made for another chain, policy version, receipt or
 *      circuit generation does not verify.
 *   5. EXACT PREDICATE. The statement is the literal `spend <= limit`
 *      predicate (`spend-within-policy-limit`); no other predicate is accepted.
 *
 * HOW
 *   Group: RFC 3526 2048-bit MODP group 14 (safe prime p, prime-order subgroup
 *   of order q = (p-1)/2). g = 4; h is derived by hash-to-group from a public
 *   seed (nobody knows log_g h). Every parsed group element is required to be
 *   in the prime-order subgroup: for prime p, the Jacobi symbol (x/p) equals
 *   x^q mod p, so checking (x/p) == 1 is equivalent to the Euler criterion
 *   x^q mod p == 1 without an extra exponentiation per element.
 *   TRANSPARENT SETUP: no ceremony, no trapdoor.
 *   Proof: Cramer-Damgård-Schoenmakers Fiat-Shamir OR proofs for every bit of
 *   each range, with one master challenge over the statement and all 192
 *   first-round messages, domain-separated per range and per bit.
 *
 * BOUNDARY (read before quoting this module)
 *   - Protocol status stays RESEARCH. This backend is self-reviewed only; no
 *     independent cryptographic review has happened, so no claim above RESEARCH
 *     is allowed (spec/zk-threat-model-v0.1.md).
 *   - It does NOT cover PRIVATE_EXECUTION_VERIFICATION or
 *     PRIVATE_AGENT_AUTHORIZATION; those families still have no circuit.
 *   - Document binding is an in-circuit algebraic commitment scheme, not a
 *     verifier-side tagged SHA-256 comparison: the verifier computes the
 *     public metadata scalars and checks the Schnorr document-opening proofs
 *     inside `verifyPolicyProof`. No SHA-256 hash of a policy or receipt
 *     document is computed. This is NOT a general SHA-in-circuit SNARK, and
 *     policy/receipt documents are public metadata, so hiding is not claimed;
 *     binding relies on the discrete-log assumption in MODP-14.
 *   - The verifier is linear in range width (3 × 64 bits × 4 fixed-base
 *     exponents), so it is not practical on-chain as-is and misses the
 *     pre-registered 4 KiB proof-size / 100 ms verifier thresholds. That is
 *     measured, not hidden: see research/zk/psl-policy-measurements.json.
 *   - A valid proof is not a legal, tax or safety opinion. VERIFIED != SAFE.
 */

import { createHash, randomBytes } from "node:crypto";

export const SIGMA_PSL_SYSTEM_ID = "SIGMA_PSL_MODP14";
export const SIGMA_PSL_ADAPTER_VERSION = "cgzk1-sigma-psl/0.2";
export const SIGMA_PSL_CIRCUIT_VERSION = "cgzk1/psl-policy/modp14/0.3.0";
export const SIGMA_PSL_GROUP_ID = "RFC3526-2048-MODP-14";
export const SIGMA_PSL_RANGE_BITS = 64;
export const SIGMA_PSL_CLAIM_PREDICATE = "spend-within-policy-limit";
export const SIGMA_PSL_PROOF_FAMILY = "PRIVATE_SPENDING_LIMITS";
export const PSL_POLICY_SCHEMA = "CG-ZK/1/psl-policy/0.1";
export const PSL_RECEIPT_SCHEMA = "CG-ZK/1/psl-receipt/0.1";
export const PSL_DOCUMENT_COMMITMENT_SCHEME = "CG-ZK/1/psl-document-commitment/modp14-pedersen/0.1";

const POLICY_META_TAG = "CG-ZK/1/psl-policy-commit";
const RECEIPT_META_TAG = "CG-ZK/1/psl-receipt-commit";
const DOMAIN_TAG = "CG-ZK/1/domain";
const PSL_COMMITMENT_RE = /^pslcommit:[0-9a-f]{512}$/;
const MAX_DOCUMENT_FIELD_BYTES = 40;
const DEFAULT_DOCUMENT_BLINDING = 1n;

/** Fixed order of the three range relations in the proof and transcript. */
export const PSL_RANGE_NAMES = Object.freeze(["spendAmount", "limitValue", "difference"]);

export const PSL_STATEMENT_FIELDS = Object.freeze([
  "protocol",
  "proofFamily",
  "claimPredicate",
  "circuitVersion",
  "system",
  "adapterVersion",
  "group",
  "rangeBits",
  "policyHash",
  "receiptCommitment",
  "periodId",
  "chainId",
  "networkDomain",
  "protocolVersion",
  "domainDigest",
  "publicInputsDigest",
  "spendCommitment",
  "limitCommitment",
]);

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
const H_SEED = "CoreGuard/CG-ZK-1/SIGMA-PSL/Pedersen/h/v1";

let activeVerifierProfile = null;

/** G_i = g^(2^i): the base that makes a bit commitment compose into g^value. */
const BIT_BASE = Array.from({ length: SIGMA_PSL_RANGE_BITS }, (_, i) => modPow(G, 1n << BigInt(i), P));
const BIT_BASE_INV = BIT_BASE.map((base) => modPow(base, P - 2n, P));

const HASH_RE = /^sha256:[0-9a-f]{64}$/;
const FIELD_HEX_RE = /^[0-9a-f]{512}$/;
const CHAIN_ID_RE = /^[a-z0-9][a-z0-9._:-]*$/i;
const RANGE_BOUND = 1n << BigInt(SIGMA_PSL_RANGE_BITS);

export class PslCircuitError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "PslCircuitError";
    this.code = code;
  }
}

function modPowRaw(base, exp, mod) {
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

function modPow(base, exp, mod) {
  if (activeVerifierProfile === null) return modPowRaw(base, exp, mod);
  const started = globalThis.performance.now();
  const result = modPowRaw(base, exp, mod);
  const ms = globalThis.performance.now() - started;
  const category = exp === P - 2n ? "modular_inverse" : base === G ? "fixed_base_g" : base === H ? "fixed_base_h" : "variable_base";
  activeVerifierProfile.push({ category, ms });
  return result;
}

const modQ = (x) => ((x % Q) + Q) % Q;
const sha256Hex = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const hex512 = (x) => {
  const s = x.toString(16);
  if (s.length > 512) throw new PslCircuitError("PROOF_MALFORMED", "field element exceeds group size");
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
    if (!Number.isFinite(value)) throw new PslCircuitError("PROOF_MALFORMED", "non-finite number in value");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  if (typeof value === "object") {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined && typeof value[k] !== "function").sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  throw new PslCircuitError("PROOF_MALFORMED", `unsupported type ${typeof value}`);
}

function taggedDigest(tag, payload) {
  return `sha256:${sha256Hex(`${tag}\u0000${canonicalJson(payload)}`)}`;
}

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export function normalizeHash(value) {
  if (typeof value !== "string") return null;
  const t = value.trim().toLowerCase();
  if (HASH_RE.test(t)) return t;
  if (/^[0-9a-f]{64}$/.test(t)) return `sha256:${t}`;
  return null;
}

/** Accept the PSL document commitment spelling; anything else is not one. */
export function normalizeCommitment(value) {
  if (typeof value !== "string") return null;
  const t = value.trim().toLowerCase();
  if (!PSL_COMMITMENT_RE.test(t)) return null;
  const x = BigInt("0x" + t.slice("pslcommit:".length));
  if (!isSubgroupElement(x)) return null;
  return t;
}

function parseCommitment(value, label, code = "COMMITMENT_MALFORMED") {
  const normalized = normalizeCommitment(value);
  if (!normalized) throw new PslCircuitError(code, `${label} must be a PSL document commitment (pslcommit:<512 lowercase hex>)`);
  return { normalized, value: BigInt("0x" + normalized.slice("pslcommit:".length)) };
}

function documentFieldLengthError(value, label) {
  if (Buffer.byteLength(value, "utf8") > MAX_DOCUMENT_FIELD_BYTES) {
    return `${label} exceeds ${MAX_DOCUMENT_FIELD_BYTES} UTF-8 bytes for the in-circuit encoding`;
  }
  return null;
}

/** Injective length-prefixed UTF-8 scalar; no hash is used for document binding. */
function encodeDocumentMetadata(tag, fields) {
  let n = 0n;
  for (const part of [tag, ...fields]) {
    const bytes = Buffer.from(part, "utf8");
    if (bytes.length > 255) throw new PslCircuitError("DOCUMENT_ENCODING_OVERFLOW", "metadata field exceeds 255 bytes");
    n = (n << 8n) + BigInt(bytes.length);
    for (const byte of bytes) n = (n << 8n) + BigInt(byte);
  }
  if (n >= Q) throw new PslCircuitError("DOCUMENT_ENCODING_OVERFLOW", "document metadata does not fit in the MODP-14 scalar field");
  return n;
}

function policyMetaScalar(policy) {
  return encodeDocumentMetadata(POLICY_META_TAG, [
    policy.schema,
    policy.policyVersion,
    policy.proofFamily,
    policy.claimPredicate,
    policy.circuitVersion,
    policy.periodId,
  ]);
}

function receiptMetaScalar(receipt) {
  const chainPart = typeof receipt.chainId === "number" ? `num:${receipt.chainId}` : `str:${receipt.chainId}`;
  return encodeDocumentMetadata(RECEIPT_META_TAG, [
    receipt.schema,
    receipt.receiptId,
    receipt.periodId,
    chainPart,
    receipt.networkDomain,
  ]);
}

function isFieldHex(value) {
  if (typeof value !== "string" || !FIELD_HEX_RE.test(value)) return false;
  return isSubgroupElement(BigInt("0x" + value));
}

function randomScalar() {
  for (;;) {
    const x = BigInt("0x" + randomBytes(32).toString("hex")) % Q;
    if (x > 0n) return x;
  }
}

/** Jacobi symbol (a/n) for odd positive n; agrees with a^((n-1)/2) mod n when n is prime. */
function jacobiSymbol(a, n) {
  let x = a % n;
  let y = n;
  let result = 1n;
  while (x !== 0n) {
    while ((x & 1n) === 0n) {
      x >>= 1n;
      const yMod8 = y & 7n;
      if (yMod8 === 3n || yMod8 === 5n) result = -result;
    }
    [x, y] = [y, x];
    if ((x & 3n) === 3n && (y & 3n) === 3n) result = -result;
    x %= y;
  }
  return y === 1n ? result : 0n;
}

/** Prime-order subgroup membership for MODP-14; equivalent to x^q mod p == 1. */
function isSubgroupElement(x) {
  return x > 0n && x < P && jacobiSymbol(x, P) === 1n;
}

function parseAmountInput(value, label) {
  let x;
  if (typeof value === "bigint") x = value;
  else if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new PslCircuitError("INPUT_INVALID", `${label} must be a safe integer`);
    x = BigInt(value);
  } else if (typeof value === "string") {
    if (/^\d+$/.test(value)) x = BigInt(value);
    else if (/^[0-9a-f]{1,512}$/i.test(value)) x = BigInt("0x" + value);
    else throw new PslCircuitError("INPUT_INVALID", `${label} must be a decimal or hex integer`);
  } else {
    throw new PslCircuitError("INPUT_INVALID", `${label} must be an integer`);
  }
  if (x < 0n || x >= Q) throw new PslCircuitError("INPUT_INVALID", `${label} is outside the group order`);
  return x;
}

function parseBlinding(value) {
  if (value === undefined || value === null) return randomScalar();
  let x;
  if (typeof value === "bigint") x = value;
  else if (typeof value === "string" && /^[0-9a-f]{1,512}$/i.test(value)) x = BigInt("0x" + value);
  else throw new PslCircuitError("INPUT_INVALID", "blinding must be a hex scalar");
  if (x <= 0n || x >= Q) throw new PslCircuitError("INPUT_INVALID", "blinding must be in [1, q-1]");
  return x;
}

function parseField(hex, label, code = "PROOF_MALFORMED") {
  if (typeof hex !== "string" || !FIELD_HEX_RE.test(hex)) {
    throw new PslCircuitError(code, `${label} must be 512 lowercase hex characters`);
  }
  const x = BigInt("0x" + hex);
  if (x <= 0n || x >= P) throw new PslCircuitError(code, `${label} is not a valid group element`);
  if (!isSubgroupElement(x)) throw new PslCircuitError(code, `${label} is not in the prime-order subgroup`);
  return x;
}

function parseScalarHex(hex, label) {
  if (typeof hex !== "string" || !FIELD_HEX_RE.test(hex)) {
    throw new PslCircuitError("PROOF_MALFORMED", `${label} must be 512 lowercase hex characters`);
  }
  const x = BigInt("0x" + hex);
  if (x < 0n || x >= Q) throw new PslCircuitError("PROOF_MALFORMED", `${label} is not a valid scalar mod q`);
  return x;
}

/* --------------------------------------------------------- PSL documents */

function policyDocumentError(policy) {
  if (!isPlainObject(policy)) return "policy must be an object";
  if (policy.schema !== PSL_POLICY_SCHEMA) return `policy.schema must be ${PSL_POLICY_SCHEMA}`;
  if (typeof policy.policyVersion !== "string" || policy.policyVersion.trim().length === 0) return "policy.policyVersion must be a non-empty string";
  const policyVersionLength = documentFieldLengthError(policy.policyVersion, "policy.policyVersion");
  if (policyVersionLength) return policyVersionLength;
  if (policy.proofFamily !== SIGMA_PSL_PROOF_FAMILY) return `policy.proofFamily must be ${SIGMA_PSL_PROOF_FAMILY}`;
  if (policy.claimPredicate !== SIGMA_PSL_CLAIM_PREDICATE) return `policy.claimPredicate must be ${SIGMA_PSL_CLAIM_PREDICATE}`;
  if (policy.circuitVersion !== SIGMA_PSL_CIRCUIT_VERSION) return `policy.circuitVersion must be ${SIGMA_PSL_CIRCUIT_VERSION}`;
  if (typeof policy.periodId !== "string" || policy.periodId.trim().length === 0) return "policy.periodId must be a non-empty string";
  const policyPeriodLength = documentFieldLengthError(policy.periodId, "policy.periodId");
  if (policyPeriodLength) return policyPeriodLength;
  if (!isFieldHex(policy.limitCommitment)) return "policy.limitCommitment must be a valid 512-hex group element";
  return null;
}

function receiptDocumentError(receipt) {
  if (!isPlainObject(receipt)) return "receipt must be an object";
  if (receipt.schema !== PSL_RECEIPT_SCHEMA) return `receipt.schema must be ${PSL_RECEIPT_SCHEMA}`;
  if (typeof receipt.receiptId !== "string" || receipt.receiptId.trim().length === 0) return "receipt.receiptId must be a non-empty string";
  const receiptIdLength = documentFieldLengthError(receipt.receiptId, "receipt.receiptId");
  if (receiptIdLength) return receiptIdLength;
  if (normalizeCommitment(receipt.policyHash) === null) return "receipt.policyHash must be a PSL document commitment";
  if (typeof receipt.periodId !== "string" || receipt.periodId.trim().length === 0) return "receipt.periodId must be a non-empty string";
  const receiptPeriodLength = documentFieldLengthError(receipt.periodId, "receipt.periodId");
  if (receiptPeriodLength) return receiptPeriodLength;
  if (!isFieldHex(receipt.spendCommitment)) return "receipt.spendCommitment must be a valid 512-hex group element";
  const chainOk = (typeof receipt.chainId === "number" && Number.isSafeInteger(receipt.chainId) && receipt.chainId >= 0)
    || (typeof receipt.chainId === "string" && CHAIN_ID_RE.test(receipt.chainId));
  if (!chainOk) return "receipt.chainId must be a safe integer or a named chain reference";
  if (typeof receipt.chainId === "string") {
    const chainLength = documentFieldLengthError(receipt.chainId, "receipt.chainId");
    if (chainLength) return chainLength;
  }
  if (typeof receipt.networkDomain !== "string" || receipt.networkDomain.trim().length === 0) return "receipt.networkDomain must be a non-empty string";
  const networkLength = documentFieldLengthError(receipt.networkDomain, "receipt.networkDomain");
  if (networkLength) return networkLength;
  return null;
}

/** Validate a PSL policy document. Never throws. */
export function validatePolicyDocument(policy) {
  const error = policyDocumentError(policy);
  return error ? { ok: false, errors: [error] } : { ok: true, errors: [] };
}

/** Validate a PSL receipt document. Never throws. */
export function validateReceiptDocument(receipt) {
  const error = receiptDocumentError(receipt);
  return error ? { ok: false, errors: [error] } : { ok: true, errors: [] };
}

/**
 * Algebraic PSL policy document commitment — the envelope's `policyHash`.
 *
 * policyHash = limitCommitment * g^policyMeta * h^rPolicy mod p.
 * The prover proves knowledge of rPolicy inside the proof; no SHA-256 hash of
 * the document is computed. Policy documents are public metadata, so hiding is
 * not claimed; binding follows from the discrete-log assumption in MODP-14.
 */
export function policyDigest(policy, options = {}) {
  const error = policyDocumentError(policy);
  if (error) throw new PslCircuitError("POLICY_DOCUMENT_INVALID", error);
  const r = options && options.blinding !== undefined ? parseBlinding(options.blinding) : DEFAULT_DOCUMENT_BLINDING;
  const limit = parseField(policy.limitCommitment, "policy.limitCommitment", "POLICY_DOCUMENT_INVALID");
  const meta = policyMetaScalar(policy);
  const commitment = (((limit * modPow(G, meta, P)) % P) * modPow(H, r, P)) % P;
  return `pslcommit:${hex512(commitment)}`;
}

/**
 * Algebraic PSL receipt document commitment — the envelope's
 * `receiptCommitment`.
 *
 * receiptCommitment = spendCommitment * policyHash * g^receiptMeta * h^rReceipt.
 * The prover proves knowledge of rReceipt inside the proof.
 */
export function receiptDigest(receipt, options = {}) {
  const error = receiptDocumentError(receipt);
  if (error) throw new PslCircuitError("RECEIPT_DOCUMENT_INVALID", error);
  const r = options && options.blinding !== undefined ? parseBlinding(options.blinding) : DEFAULT_DOCUMENT_BLINDING;
  const spend = parseField(receipt.spendCommitment, "receipt.spendCommitment", "RECEIPT_DOCUMENT_INVALID");
  const policyCommitment = parseCommitment(receipt.policyHash, "receipt.policyHash", "RECEIPT_DOCUMENT_INVALID").value;
  const meta = receiptMetaScalar(receipt);
  const commitment = ((((spend * policyCommitment) % P) * modPow(G, meta, P)) % P * modPow(H, r, P)) % P;
  return `pslcommit:${hex512(commitment)}`;
}

/** Build a canonical PSL policy document that commits to the limit. */
export function createPolicyDocument({ policyVersion, periodId, limitCommitment } = {}) {
  const policy = {
    schema: PSL_POLICY_SCHEMA,
    policyVersion,
    proofFamily: SIGMA_PSL_PROOF_FAMILY,
    claimPredicate: SIGMA_PSL_CLAIM_PREDICATE,
    circuitVersion: SIGMA_PSL_CIRCUIT_VERSION,
    periodId,
    limitCommitment,
  };
  const error = policyDocumentError(policy);
  if (error) throw new PslCircuitError("POLICY_DOCUMENT_INVALID", error);
  return Object.freeze(policy);
}

/** Build a canonical PSL receipt document bound to a policy and spend commitment. */
export function createReceiptDocument({ receiptId, policy, spendCommitment, chainId, networkDomain } = {}) {
  const policyHash = policyDigest(policy);
  const receipt = {
    schema: PSL_RECEIPT_SCHEMA,
    receiptId,
    policyHash,
    periodId: policy.periodId,
    spendCommitment,
    chainId,
    networkDomain,
  };
  const error = receiptDocumentError(receipt);
  if (error) throw new PslCircuitError("RECEIPT_DOCUMENT_INVALID", error);
  return Object.freeze(receipt);
}

/* ---------------------------------------------------------------- domain */

/**
 * Envelope-domain digest, identical to `domainDigestOf` in
 * `packages/zk-privacy/index.mjs`. Duplicated here to avoid an import cycle
 * (index -> proof-systems -> this module); a test pins the two together.
 */
export function pslDomainDigest(domain) {
  if (!isPlainObject(domain)) return { ok: false, digest: null, reason: "domain is missing; fail-closed" };
  const chainId = domain.chainId;
  const chainOk = (typeof chainId === "number" && Number.isSafeInteger(chainId) && chainId >= 0)
    || (typeof chainId === "string" && CHAIN_ID_RE.test(chainId));
  if (!chainOk) return { ok: false, digest: null, reason: "domain.chainId must be a safe integer or a named chain reference" };
  for (const field of ["networkDomain", "protocolVersion", "circuitVersion"]) {
    if (typeof domain[field] !== "string" || domain[field].trim().length === 0) {
      return { ok: false, digest: null, reason: `domain.${field} must be a non-empty string` };
    }
  }
  const policyHash = normalizeCommitment(domain.policyHash);
  const receiptCommitment = normalizeCommitment(domain.receiptCommitment);
  if (!policyHash) return { ok: false, digest: null, reason: "domain.policyHash is not a PSL document commitment" };
  if (!receiptCommitment) return { ok: false, digest: null, reason: "domain.receiptCommitment is not a PSL document commitment" };
  const canonical = {
    chainId,
    networkDomain: domain.networkDomain,
    protocolVersion: domain.protocolVersion,
    policyHash,
    receiptCommitment,
    circuitVersion: domain.circuitVersion,
  };
  return { ok: true, digest: taggedDigest(DOMAIN_TAG, canonical), canonical, reason: "domain fully specified" };
}

/* -------------------------------------------------------- verification key */

const VK = (() => {
  const body = Object.freeze({
    schema: "CG-ZK/1/psl-vk/0.1",
    system: SIGMA_PSL_SYSTEM_ID,
    adapterVersion: SIGMA_PSL_ADAPTER_VERSION,
    circuitVersion: SIGMA_PSL_CIRCUIT_VERSION,
    group: SIGMA_PSL_GROUP_ID,
    order: "RFC3526-2048-safe-prime subgroup q=(p-1)/2",
    g: hex512(G),
    h: hex512(H),
    hDerivation: `SHA-512("${H_SEED}:i") -> x; h = x^2 mod p; first h != 1`,
    rangeBits: SIGMA_PSL_RANGE_BITS,
    commitmentScheme: "Pedersen over MODP-14: C = g^value * h^blinding mod p",
    documentCommitmentScheme: PSL_DOCUMENT_COMMITMENT_SCHEME,
    documentCommitment: Object.freeze({
      policy: "policyHash = limitCommitment * g^policyMeta * h^rPolicy mod p",
      receipt: "receiptCommitment = spendCommitment * policyHash * g^receiptMeta * h^rReceipt mod p",
      openingProof: "Schnorr proof of knowledge of the document blinding over MODP-14; Fiat-Shamir challenge binds statementDigest",
      metadataEncoding: `injective length-prefixed UTF-8 fields, max ${MAX_DOCUMENT_FIELD_BYTES} bytes per variable field, big-endian integer < q`,
    }),
    setupModel: "TRANSPARENT_SETUP",
    circuit: Object.freeze({
      claimPredicate: SIGMA_PSL_CLAIM_PREDICATE,
      rangeRelations: Object.freeze([...PSL_RANGE_NAMES]),
      bitLength: SIGMA_PSL_RANGE_BITS,
      bitCommitments: PSL_RANGE_NAMES.length * SIGMA_PSL_RANGE_BITS,
      publicInputCount: PSL_STATEMENT_FIELDS.length,
      publicInputs: PSL_STATEMENT_FIELDS,
      constraints: Object.freeze([
        "spendCommitment = g^spendAmount * h^rSpend",
        "limitCommitment = g^limitValue * h^rLimit",
        "spendAmount in [0, 2^64)",
        "limitValue in [0, 2^64)",
        "limitValue - spendAmount in [0, 2^64)",
        "policyHash opens as limitCommitment * g^policyMeta * h^rPolicy (proved by document opening)",
        "receiptCommitment opens as spendCommitment * policyHash * g^receiptMeta * h^rReceipt (proved by document opening)",
      ]),
    }),
  });
  const id = "sha256:" + sha256Hex(canonicalJson(body));
  return Object.freeze({ ...body, id });
})();

/** The published verification key (transparent setup, no ceremony artifact). */
export function pslVerificationKey() {
  return VK;
}

/** Pedersen commitment. Returns the public hex commitment and the secret blinding. */
export function commitAmount(value, blinding) {
  const v = parseAmountInput(value, "value");
  const r = parseBlinding(blinding);
  const commitment = (modPow(G, v, P) * modPow(H, r, P)) % P;
  return Object.freeze({ commitment: hex512(commitment), blinding: r.toString(16).padStart(64, "0") });
}

/* --------------------------------------------------------------- statement */

function requireHash(value, label) {
  const normalized = normalizeHash(value);
  if (!normalized) throw new PslCircuitError("CONTEXT_INVALID", `${label} must be a sha256 hash`);
  return normalized;
}

function statementOf({
  canonicalDomain,
  policyHash,
  receiptCommitment,
  periodId,
  publicInputsDigest,
  spendCommitment,
  limitCommitment,
}) {
  return Object.freeze({
    protocol: "CG-ZK/1",
    proofFamily: SIGMA_PSL_PROOF_FAMILY,
    claimPredicate: SIGMA_PSL_CLAIM_PREDICATE,
    circuitVersion: SIGMA_PSL_CIRCUIT_VERSION,
    system: SIGMA_PSL_SYSTEM_ID,
    adapterVersion: SIGMA_PSL_ADAPTER_VERSION,
    group: SIGMA_PSL_GROUP_ID,
    rangeBits: SIGMA_PSL_RANGE_BITS,
    policyHash,
    receiptCommitment,
    periodId,
    chainId: canonicalDomain.chainId,
    networkDomain: canonicalDomain.networkDomain,
    protocolVersion: canonicalDomain.protocolVersion,
    domainDigest: taggedDigest(DOMAIN_TAG, canonicalDomain),
    publicInputsDigest,
    spendCommitment,
    limitCommitment,
  });
}

function statementDigestOf(statement) {
  return "sha256:" + sha256Hex(canonicalJson(statement));
}

/* ----------------------------------------------------------- transcript */

function challengeOf(statementDigest, rangeHex) {
  const parts = [
    "CoreGuard/CG-ZK-1/SIGMA-PSL/challenge/v1",
    SIGMA_PSL_GROUP_ID,
    hex512(G),
    hex512(H),
    SIGMA_PSL_ADAPTER_VERSION,
    SIGMA_PSL_CIRCUIT_VERSION,
    statementDigest,
  ];
  for (const name of PSL_RANGE_NAMES) {
    for (const bit of rangeHex[name]) parts.push(name, bit.c, bit.r0, bit.r1);
  }
  return BigInt("0x" + sha256Hex(parts.join("|")));
}

const rangeChallengeOf = (master, name) => BigInt("0x" + sha256Hex(`${hex512(master)}|range|${name}`)) % Q;
const bitChallengeOf = (eRange, index) => BigInt("0x" + sha256Hex(`${hex512(eRange)}|bit|${index}`)) % Q;
const documentChallengeOf = (statementDigest, label, targetHex, firstHex) => BigInt("0x" + sha256Hex(
  `CoreGuard/CG-ZK-1/SIGMA-PSL/doc-opening/v1|${SIGMA_PSL_GROUP_ID}|${hex512(G)}|${hex512(H)}|${statementDigest}|${label}|${targetHex}|${firstHex}`,
)) % Q;

/* ----------------------------------------------------------------- prover */

function prepareRange(value, blinding) {
  const bits = [];
  let rSum = 0n;
  for (let i = 0; i < SIGMA_PSL_RANGE_BITS; i += 1) {
    const b = (value >> BigInt(i)) & 1n;
    const rI = i === SIGMA_PSL_RANGE_BITS - 1 ? modQ(blinding - rSum) : randomScalar();
    rSum = modQ(rSum + rI);
    // C_i = g^(2^i * b_i) * h^(r_i); the product is g^value * h^blinding.
    const c = ((b === 1n ? BIT_BASE[i] : 1n) * modPow(H, rI, P)) % P;
    const k = randomScalar();
    const fake = 1n - b;
    const eFake = randomScalar();
    const zFake = randomScalar();
    const baseFake = fake === 1n ? (c * BIT_BASE_INV[i]) % P : c;
    const hReal = modPow(H, k, P);
    const hSim = (modPow(H, zFake, P) * modPow(baseFake, modQ(Q - eFake), P)) % P;
    bits.push({
      b,
      rI,
      c,
      k,
      eFake,
      zFake,
      r0: b === 0n ? hReal : hSim,
      r1: b === 1n ? hReal : hSim,
    });
  }
  return bits;
}

function finalizeRange(bits, master, name) {
  const eRange = rangeChallengeOf(master, name);
  return bits.map((bit, i) => {
    const e = bitChallengeOf(eRange, i);
    const eReal = modQ(e - bit.eFake);
    const zReal = modQ(bit.k + eReal * bit.rI);
    const e0 = bit.b === 0n ? eReal : bit.eFake;
    const z0 = bit.b === 0n ? zReal : bit.zFake;
    const z1 = bit.b === 1n ? zReal : bit.zFake;
    return { c: hex512(bit.c), r0: hex512(bit.r0), r1: hex512(bit.r1), e0: hex512(e0), z0: hex512(z0), z1: hex512(z1) };
  });
}

function preparedHex(prepared) {
  const out = {};
  for (const name of PSL_RANGE_NAMES) {
    out[name] = prepared[name].map((bit) => ({ c: hex512(bit.c), r0: hex512(bit.r0), r1: hex512(bit.r1) }));
  }
  return out;
}

/**
 * Prove the PSL claim: committed spend <= committed policy limit.
 *
 * @param {object} input.spend            witness spend (0 <= spend < 2^64)
 * @param {object} input.limit            witness limit (spend <= limit < 2^64)
 * @param {object} [input.spendBlinding]  opening of receipt.spendCommitment; must be a fresh 256-bit blinding per commitment in production (reuse links commitments and weakens privacy; deterministic values are test-only)
 * @param {object} [input.limitBlinding]  opening of policy.limitCommitment; must be a fresh 256-bit blinding per commitment in production (reuse links commitments and weakens privacy; deterministic values are test-only)
 * @param {object} [input.policyBlinding] opening of the policy document commitment (default 1 for deterministic documents)
 * @param {object} [input.receiptBlinding] opening of the receipt document commitment (default 1 for deterministic documents)
 * @param {object} input.policy           PSL policy document (commits limitCommitment)
 * @param {object} input.receipt          PSL receipt document (commits spendCommitment)
 * @param {object} input.domain           envelope domain (chainId, networkDomain,
 *                                        protocolVersion, policyHash, receiptCommitment, circuitVersion)
 * @param {string} input.publicInputsDigest  digest of the sealed envelope public inputs
 * @returns {{proof: object, publicInputs: object}}
 */
export function proveSpendingPolicy({
  spend,
  limit,
  spendBlinding,
  limitBlinding,
  policyBlinding,
  receiptBlinding,
  policy,
  receipt,
  domain,
  publicInputsDigest,
} = {}) {
  const domainCheck = pslDomainDigest(domain);
  if (!domainCheck.ok) throw new PslCircuitError("DOMAIN_INVALID", domainCheck.reason);
  if (domain.circuitVersion !== SIGMA_PSL_CIRCUIT_VERSION) {
    throw new PslCircuitError("CIRCUIT_VERSION_MISMATCH", `domain.circuitVersion must be ${SIGMA_PSL_CIRCUIT_VERSION}`);
  }
  if (!HASH_RE.test(String(publicInputsDigest))) {
    throw new PslCircuitError("CONTEXT_INVALID", "publicInputsDigest must be a sha256 hash");
  }

  const policyError = policyDocumentError(policy);
  if (policyError) throw new PslCircuitError("POLICY_DOCUMENT_INVALID", policyError);
  const receiptError = receiptDocumentError(receipt);
  if (receiptError) throw new PslCircuitError("RECEIPT_DOCUMENT_INVALID", receiptError);

  const rPolicy = policyBlinding === undefined || policyBlinding === null ? DEFAULT_DOCUMENT_BLINDING : parseBlinding(policyBlinding);
  const rReceipt = receiptBlinding === undefined || receiptBlinding === null ? DEFAULT_DOCUMENT_BLINDING : parseBlinding(receiptBlinding);
  const policyHash = policyDigest(policy, { blinding: rPolicy });
  const receiptCommitment = receiptDigest(receipt, { blinding: rReceipt });
  if (domainCheck.canonical.policyHash !== policyHash) {
    throw new PslCircuitError("POLICY_HASH_MISMATCH", "domain.policyHash is not the commitment of the supplied policy document and policyBlinding");
  }
  if (domainCheck.canonical.receiptCommitment !== receiptCommitment) {
    throw new PslCircuitError("RECEIPT_COMMITMENT_MISMATCH", "domain.receiptCommitment is not the commitment of the supplied receipt document and receiptBlinding");
  }
  if (normalizeCommitment(receipt.policyHash) !== policyHash) {
    throw new PslCircuitError("RECEIPT_NOT_BOUND", "receipt.policyHash is not the supplied policy commitment");
  }
  if (receipt.periodId !== policy.periodId) {
    throw new PslCircuitError("RECEIPT_NOT_BOUND", "receipt.periodId does not match policy.periodId");
  }
  if (receipt.chainId !== domain.chainId) {
    throw new PslCircuitError("RECEIPT_NOT_BOUND", "receipt.chainId does not match the envelope domain chainId");
  }
  if (receipt.networkDomain !== domain.networkDomain) {
    throw new PslCircuitError("RECEIPT_NOT_BOUND", "receipt.networkDomain does not match the envelope domain networkDomain");
  }

  const v = parseAmountInput(spend, "spend");
  const l = parseAmountInput(limit, "limit");
  if (v >= RANGE_BOUND || l >= RANGE_BOUND) {
    throw new PslCircuitError("RANGE_INPUT_UNSUPPORTED", `both amounts must be below 2^${SIGMA_PSL_RANGE_BITS}; the circuit proves a 64-bit relation`);
  }
  if (v > l) {
    throw new PslCircuitError("CLAIM_FALSE", "spend exceeds the committed limit; an honest prover has no proof for a false statement");
  }
  const rSpend = parseBlinding(spendBlinding);
  const rLimit = parseBlinding(limitBlinding);

  const spendCommit = (modPow(G, v, P) * modPow(H, rSpend, P)) % P;
  const limitCommit = (modPow(G, l, P) * modPow(H, rLimit, P)) % P;
  if (hex512(spendCommit) !== receipt.spendCommitment) {
    throw new PslCircuitError("SPEND_COMMITMENT_MISMATCH", "the witness spend/blinding does not open the receipt's spendCommitment");
  }
  if (hex512(limitCommit) !== policy.limitCommitment) {
    throw new PslCircuitError("LIMIT_COMMITMENT_MISMATCH", "the witness limit/blinding does not open the policy's limitCommitment");
  }
  const d = l - v; // >= 0 and < 2^64
  const rDifference = modQ(rLimit - rSpend);
  const difference = (limitCommit * modPow(spendCommit, P - 2n, P)) % P;

  const statement = statementOf({
    canonicalDomain: domainCheck.canonical,
    policyHash,
    receiptCommitment,
    periodId: policy.periodId,
    publicInputsDigest,
    spendCommitment: hex512(spendCommit),
    limitCommitment: hex512(limitCommit),
  });
  const statementDigest = statementDigestOf(statement);

  // In-circuit document commitments: prove knowledge of the policy/receipt
  // document blindings over the public targets derived from the documents.
  const policyCommitValue = parseCommitment(policyHash, "policyHash").value;
  const limitCommitValue = parseField(hex512(limitCommit), "limitCommitment");
  const policyMeta = policyMetaScalar(policy);
  const policyDenominator = (limitCommitValue * modPow(G, policyMeta, P)) % P;
  const policyTarget = (policyCommitValue * modPow(policyDenominator, P - 2n, P)) % P;
  if (policyTarget !== modPow(H, rPolicy, P)) {
    throw new PslCircuitError("POLICY_HASH_MISMATCH", "policy commitment opening is inconsistent");
  }
  const kPolicy = randomScalar();
  const policyFirst = modPow(H, kPolicy, P);
  const policyChallenge = documentChallengeOf(statementDigest, "policy", hex512(policyTarget), hex512(policyFirst));
  const policyResponse = modQ(kPolicy + policyChallenge * rPolicy);

  const receiptCommitValue = parseCommitment(receiptCommitment, "receiptCommitment").value;
  const spendCommitValue = parseField(hex512(spendCommit), "spendCommitment");
  const receiptMeta = receiptMetaScalar(receipt);
  const receiptDenominator = (((spendCommitValue * policyCommitValue) % P) * modPow(G, receiptMeta, P)) % P;
  const receiptTarget = (receiptCommitValue * modPow(receiptDenominator, P - 2n, P)) % P;
  if (receiptTarget !== modPow(H, rReceipt, P)) {
    throw new PslCircuitError("RECEIPT_COMMITMENT_MISMATCH", "receipt commitment opening is inconsistent");
  }
  const kReceipt = randomScalar();
  const receiptFirst = modPow(H, kReceipt, P);
  const receiptChallenge = documentChallengeOf(statementDigest, "receipt", hex512(receiptTarget), hex512(receiptFirst));
  const receiptResponse = modQ(kReceipt + receiptChallenge * rReceipt);

  const prepared = {
    spendAmount: prepareRange(v, rSpend),
    limitValue: prepareRange(l, rLimit),
    difference: prepareRange(d, rDifference),
  };
  const master = challengeOf(statementDigest, preparedHex(prepared));
  const ranges = {};
  for (const name of PSL_RANGE_NAMES) ranges[name] = { bits: finalizeRange(prepared[name], master, name) };

  const proof = {
    system: SIGMA_PSL_SYSTEM_ID,
    adapterVersion: SIGMA_PSL_ADAPTER_VERSION,
    circuitVersion: SIGMA_PSL_CIRCUIT_VERSION,
    group: SIGMA_PSL_GROUP_ID,
    rangeBits: SIGMA_PSL_RANGE_BITS,
    statementDigest,
    documentBinding: {
      scheme: PSL_DOCUMENT_COMMITMENT_SCHEME,
      policy: { first: hex512(policyFirst), response: hex512(policyResponse) },
      receipt: { first: hex512(receiptFirst), response: hex512(receiptResponse) },
    },
    challenge: hex512(master),
    commitmentDifference: hex512(difference),
    ranges,
  };
  const publicInputs = {
    proofFamily: SIGMA_PSL_PROOF_FAMILY,
    claimPredicate: SIGMA_PSL_CLAIM_PREDICATE,
    circuitVersion: SIGMA_PSL_CIRCUIT_VERSION,
    domain,
    domainDigest: domainCheck.digest,
    publicInputsDigest,
    policy,
    receipt,
    spendCommitment: hex512(spendCommit),
    limitCommitment: hex512(limitCommit),
  };
  return { proof, publicInputs };
}

/* --------------------------------------------------------------- verifier */

const PROOF_HEADER = Object.freeze({
  system: SIGMA_PSL_SYSTEM_ID,
  adapterVersion: SIGMA_PSL_ADAPTER_VERSION,
  circuitVersion: SIGMA_PSL_CIRCUIT_VERSION,
  group: SIGMA_PSL_GROUP_ID,
  rangeBits: SIGMA_PSL_RANGE_BITS,
});

const PROOF_TOP_LEVEL_FIELDS = new Set([
  ...Object.keys(PROOF_HEADER),
  "statementDigest",
  "documentBinding",
  "challenge",
  "commitmentDifference",
  "ranges",
]);

function parseDocumentOpening(value, label) {
  if (!isPlainObject(value)) throw new PslCircuitError("DOCUMENT_BINDING_MALFORMED", `${label} must be an object`);
  const keys = Object.keys(value).sort();
  if (keys.length !== 2 || keys[0] !== "first" || keys[1] !== "response") {
    throw new PslCircuitError("DOCUMENT_BINDING_MALFORMED", `${label} must carry exactly first and response`);
  }
  const first = parseField(value.first, `${label}.first`, "DOCUMENT_BINDING_MALFORMED");
  const response = parseScalarHex(value.response, `${label}.response`);
  return { first, firstHex: value.first, response };
}

function parseRangeBits(bits, name) {
  if (!Array.isArray(bits) || bits.length !== SIGMA_PSL_RANGE_BITS) {
    throw new PslCircuitError("PROOF_MALFORMED", `ranges.${name}.bits must carry exactly ${SIGMA_PSL_RANGE_BITS} bit proofs`);
  }
  const allowed = new Set(["c", "r0", "r1", "e0", "z0", "z1"]);
  return bits.map((bit, i) => {
    if (!isPlainObject(bit)) throw new PslCircuitError("PROOF_MALFORMED", `ranges.${name}.bits[${i}] must be an object`);
    for (const key of Object.keys(bit)) {
      if (!allowed.has(key)) throw new PslCircuitError("PROOF_MALFORMED", `ranges.${name}.bits[${i}] has unexpected field ${key}`);
    }
    return {
      c: parseField(bit.c, `ranges.${name}.bits[${i}].c`),
      cHex: bit.c,
      r0: parseField(bit.r0, `ranges.${name}.bits[${i}].r0`),
      r0Hex: bit.r0,
      r1: parseField(bit.r1, `ranges.${name}.bits[${i}].r1`),
      r1Hex: bit.r1,
      e0: parseScalarHex(bit.e0, `ranges.${name}.bits[${i}].e0`),
      z0: parseScalarHex(bit.z0, `ranges.${name}.bits[${i}].z0`),
      z1: parseScalarHex(bit.z1, `ranges.${name}.bits[${i}].z1`),
    };
  });
}

/**
 * Adapter-contract verify(proof, publicInputs, vk) -> { accepted, code }.
 * Never returns a bare boolean and never throws on hostile input.
 */
function verifyPolicyProofCore(proof, publicInputs, vk) {
  const checks = {
    vkPinned: false,
    familyPinned: false,
    predicatePinned: false,
    circuitPinned: false,
    domainPinned: false,
    policyDocumentValid: false,
    receiptDocumentValid: false,
    policyCommittedLimitBound: false,
    receiptBound: false,
    policyCommitmentOpened: false,
    receiptCommitmentOpened: false,
    statementDigestMatch: false,
    proofShapeValid: false,
    commitmentsConsistent: false,
    rangeProductsMatch: false,
    challengeMatch: false,
    bitProofsValid: false,
  };
  const fail = (code, reason) => ({ accepted: false, code, reason, system: SIGMA_PSL_SYSTEM_ID, checks });
  try {
    if (!vk || typeof vk !== "object" || vk.id !== VK.id) {
      return fail("VK_MISMATCH", "verification key is not the pinned SIGMA_PSL_MODP14 key");
    }
    checks.vkPinned = true;

    if (!isPlainObject(publicInputs)) return fail("PUBLIC_INPUTS_INVALID", "publicInputs must be an object");
    const { proofFamily, claimPredicate, circuitVersion, domain, domainDigest, publicInputsDigest, policy, receipt, spendCommitment, limitCommitment } = publicInputs;
    if (proofFamily !== SIGMA_PSL_PROOF_FAMILY) return fail("FAMILY_UNKNOWN", `this backend proves only ${SIGMA_PSL_PROOF_FAMILY}`);
    checks.familyPinned = true;
    if (claimPredicate !== SIGMA_PSL_CLAIM_PREDICATE) return fail("CLAIM_PREDICATE_UNSUPPORTED", `this backend proves only ${SIGMA_PSL_CLAIM_PREDICATE}`);
    checks.predicatePinned = true;
    if (circuitVersion !== SIGMA_PSL_CIRCUIT_VERSION) return fail("CIRCUIT_VERSION_MISMATCH", `circuitVersion must be ${SIGMA_PSL_CIRCUIT_VERSION}`);
    checks.circuitPinned = true;

    const domainCheck = pslDomainDigest(domain);
    if (!domainCheck.ok) return fail("DOMAIN_INVALID", domainCheck.reason);
    if (domain.circuitVersion !== SIGMA_PSL_CIRCUIT_VERSION) {
      return fail("CIRCUIT_VERSION_MISMATCH", `domain.circuitVersion must be ${SIGMA_PSL_CIRCUIT_VERSION}`);
    }
    if (requireHash(domainDigest, "domainDigest") !== domainCheck.digest) {
      return fail("DOMAIN_INVALID", "domainDigest does not recompute from the declared six-field envelope domain");
    }
    checks.domainPinned = true;
    const pinnedPublicInputsDigest = requireHash(publicInputsDigest, "publicInputsDigest");

    const policyError = policyDocumentError(policy);
    if (policyError) return fail("POLICY_DOCUMENT_INVALID", policyError);
    checks.policyDocumentValid = true;
    const receiptError = receiptDocumentError(receipt);
    if (receiptError) return fail("RECEIPT_DOCUMENT_INVALID", receiptError);
    checks.receiptDocumentValid = true;

    const policyHash = domainCheck.canonical.policyHash;
    const receiptCommitment = domainCheck.canonical.receiptCommitment;
    const parsedPolicyCommitment = parseCommitment(policyHash, "domain.policyHash", "POLICY_COMMITMENT_INVALID");
    const parsedReceiptCommitment = parseCommitment(receiptCommitment, "domain.receiptCommitment", "RECEIPT_COMMITMENT_INVALID");

    // Enforce the committed limit: the proof's limitCommitment must be the one
    // the policy document commits to; the spend must be the receipt's.
    if (limitCommitment !== policy.limitCommitment) {
      return fail("LIMIT_COMMITMENT_NOT_BOUND", "limitCommitment is not the commitment named in the policy document");
    }
    if (spendCommitment !== receipt.spendCommitment) {
      return fail("RECEIPT_NOT_BOUND", "spendCommitment is not the commitment named in the receipt document");
    }
    if (normalizeCommitment(receipt.policyHash) !== policyHash) {
      return fail("RECEIPT_NOT_BOUND", "receipt.policyHash is not the supplied policy commitment");
    }
    if (receipt.periodId !== policy.periodId) {
      return fail("RECEIPT_NOT_BOUND", "receipt.periodId does not match policy.periodId");
    }
    if (receipt.chainId !== domain.chainId) {
      return fail("RECEIPT_NOT_BOUND", "receipt.chainId does not match the envelope domain chainId");
    }
    if (receipt.networkDomain !== domain.networkDomain) {
      return fail("RECEIPT_NOT_BOUND", "receipt.networkDomain does not match the envelope domain networkDomain");
    }
    checks.policyCommittedLimitBound = true;
    checks.receiptBound = true;

    const spend = parseField(spendCommitment, "spendCommitment", "COMMITMENT_MALFORMED");
    const limit = parseField(limitCommitment, "limitCommitment", "COMMITMENT_MALFORMED");

    const statement = statementOf({
      canonicalDomain: domainCheck.canonical,
      policyHash,
      receiptCommitment,
      periodId: policy.periodId,
      publicInputsDigest: pinnedPublicInputsDigest,
      spendCommitment,
      limitCommitment,
    });
    const statementDigest = statementDigestOf(statement);

    if (!isPlainObject(proof)) return fail("PROOF_MALFORMED", "proof must be an object");
    for (const key of Object.keys(proof)) {
      if (!PROOF_TOP_LEVEL_FIELDS.has(key)) return fail("PROOF_MALFORMED", `proof has unexpected field ${key}`);
    }
    for (const [field, expected] of Object.entries(PROOF_HEADER)) {
      if (proof[field] !== expected) {
        return fail("PROOF_MALFORMED", `proof.${field} does not match the pinned ${expected}`);
      }
    }
    if (proof.statementDigest !== statementDigest) {
      return fail("CONTEXT_MISMATCH", "proof is bound to a different statement, policy, receipt or domain; replay refused");
    }
    checks.statementDigestMatch = true;

    // In-circuit document binding: verify the Schnorr openings of the policy
    // and receipt document commitments. No SHA-256 hash of either document is
    // computed verifier-side.
    if (!isPlainObject(proof.documentBinding)) {
      return fail("DOCUMENT_BINDING_MALFORMED", "proof.documentBinding must be an object");
    }
    const db = proof.documentBinding;
    if (db.scheme !== PSL_DOCUMENT_COMMITMENT_SCHEME) {
      return fail("DOCUMENT_BINDING_MALFORMED", `proof.documentBinding.scheme must be ${PSL_DOCUMENT_COMMITMENT_SCHEME}`);
    }
    const dbKeys = Object.keys(db).sort();
    if (dbKeys.length !== 3 || dbKeys[0] !== "policy" || dbKeys[1] !== "receipt" || dbKeys[2] !== "scheme") {
      return fail("DOCUMENT_BINDING_MALFORMED", "proof.documentBinding must carry exactly scheme, policy and receipt");
    }
    const policyOpening = parseDocumentOpening(db.policy, "documentBinding.policy");
    const receiptOpening = parseDocumentOpening(db.receipt, "documentBinding.receipt");

    const policyMeta = policyMetaScalar(policy);
    const policyDenominator = (limit * modPow(G, policyMeta, P)) % P;
    const policyTarget = (parsedPolicyCommitment.value * modPow(policyDenominator, P - 2n, P)) % P;
    const policyDocChallenge = documentChallengeOf(statementDigest, "policy", hex512(policyTarget), policyOpening.firstHex);
    const policyLhs = modPow(H, policyOpening.response, P);
    const policyRhs = (policyOpening.first * modPow(policyTarget, policyDocChallenge, P)) % P;
    if (policyLhs !== policyRhs) {
      return fail("POLICY_COMMITMENT_OPENING_INVALID", "policyHash does not open as limitCommitment * g^policyMeta * h^rPolicy");
    }
    checks.policyCommitmentOpened = true;

    const receiptMeta = receiptMetaScalar(receipt);
    const receiptDenominator = (((spend * parsedPolicyCommitment.value) % P) * modPow(G, receiptMeta, P)) % P;
    const receiptTarget = (parsedReceiptCommitment.value * modPow(receiptDenominator, P - 2n, P)) % P;
    const receiptDocChallenge = documentChallengeOf(statementDigest, "receipt", hex512(receiptTarget), receiptOpening.firstHex);
    const receiptLhs = modPow(H, receiptOpening.response, P);
    const receiptRhs = (receiptOpening.first * modPow(receiptTarget, receiptDocChallenge, P)) % P;
    if (receiptLhs !== receiptRhs) {
      return fail("RECEIPT_COMMITMENT_OPENING_INVALID", "receiptCommitment does not open as spendCommitment * policyHash * g^receiptMeta * h^rReceipt");
    }
    checks.receiptCommitmentOpened = true;

    const differenceHex = proof.commitmentDifference;
    const difference = parseField(differenceHex, "commitmentDifference");
    const expectedDifference = (limit * modPow(spend, P - 2n, P)) % P;
    if (difference !== expectedDifference) {
      return fail("PROOF_INVALID", "commitmentDifference is not limitCommitment / spendCommitment");
    }
    checks.commitmentsConsistent = true;

    if (!isPlainObject(proof.ranges)) return fail("PROOF_MALFORMED", "proof.ranges must be an object");
    const rangeKeys = Object.keys(proof.ranges).sort();
    const expectedKeys = [...PSL_RANGE_NAMES].sort();
    if (rangeKeys.length !== expectedKeys.length || rangeKeys.some((key, i) => key !== expectedKeys[i])) {
      return fail("PROOF_MALFORMED", `proof.ranges must carry exactly: ${PSL_RANGE_NAMES.join(", ")}`);
    }
    const parsed = {};
    for (const name of PSL_RANGE_NAMES) {
      const range = proof.ranges[name];
      if (!isPlainObject(range)) return fail("PROOF_MALFORMED", `ranges.${name} must be an object`);
      for (const key of Object.keys(range)) {
        if (key !== "bits") return fail("PROOF_MALFORMED", `ranges.${name} has unexpected field ${key}`);
      }
      parsed[name] = parseRangeBits(range.bits, name);
    }
    checks.proofShapeValid = true;

    // Each range's bit commitments must multiply to its target commitment.
    const targets = { spendAmount: spend, limitValue: limit, difference };
    for (const name of PSL_RANGE_NAMES) {
      let product = 1n;
      for (const bit of parsed[name]) product = (product * bit.c) % P;
      if (product !== targets[name]) {
        return fail("PROOF_INVALID", `${name}: bit commitments do not multiply to their target commitment`);
      }
    }
    checks.rangeProductsMatch = true;

    const rangeHex = {};
    for (const name of PSL_RANGE_NAMES) {
      rangeHex[name] = parsed[name].map((bit) => ({ c: bit.cHex, r0: bit.r0Hex, r1: bit.r1Hex }));
    }
    const master = challengeOf(statementDigest, rangeHex);
    if (proof.challenge !== hex512(master)) {
      return fail("PROOF_INVALID", "Fiat-Shamir challenge does not recompute");
    }
    checks.challengeMatch = true;

    for (const name of PSL_RANGE_NAMES) {
      const eRange = rangeChallengeOf(master, name);
      for (let i = 0; i < parsed[name].length; i += 1) {
        const bit = parsed[name][i];
        const e = bitChallengeOf(eRange, i);
        const e1 = modQ(e - bit.e0);
        const lhs0 = modPow(H, bit.z0, P);
        const rhs0 = (bit.r0 * modPow(bit.c, bit.e0, P)) % P;
        if (lhs0 !== rhs0) return fail("PROOF_INVALID", `${name}: bit ${i} branch 0 does not verify`);
        const cDivG = (bit.c * BIT_BASE_INV[i]) % P;
        const lhs1 = modPow(H, bit.z1, P);
        const rhs1 = (bit.r1 * modPow(cDivG, e1, P)) % P;
        if (lhs1 !== rhs1) return fail("PROOF_INVALID", `${name}: bit ${i} branch 1 does not verify`);
      }
    }
    checks.bitProofsValid = true;

    return Object.freeze({
      accepted: true,
      code: "PROOF_VALID",
      reason: `PSL policy proof verified: committed spend in the receipt is <= the committed policy limit, with every value below 2^${SIGMA_PSL_RANGE_BITS} and both document commitments opened inside the proof`,
      system: SIGMA_PSL_SYSTEM_ID,
      documentCommitmentScheme: PSL_DOCUMENT_COMMITMENT_SCHEME,
      circuitVersion: SIGMA_PSL_CIRCUIT_VERSION,
      checks,
      zkClaim: "NONE",
      protocolStatus: "RESEARCH",
      note: "self-reviewed backend; no independent cryptographic review; no claim above RESEARCH; VERIFIED != SAFE",
    });
  } catch (error) {
    if (error instanceof PslCircuitError) return fail(error.code, error.message);
    return fail("PROOF_MALFORMED", `malformed proof input: ${error.message}`);
  }
}

/**
 * Adapter-contract verify(proof, publicInputs, vk) -> { accepted, code }.
 * `options.profile` is an optional array used only by the measurement harness:
 * each modular exponentiation appends `{ category, ms }` while verifying.
 */
export function verifyPolicyProof(proof, publicInputs, vk = VK, options = {}) {
  const previous = activeVerifierProfile;
  if (options && Array.isArray(options.profile)) activeVerifierProfile = options.profile;
  try {
    return verifyPolicyProofCore(proof, publicInputs, vk);
  } finally {
    activeVerifierProfile = previous;
  }
}
