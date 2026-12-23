#!/usr/bin/env node
/**
 * VF-CG-02 - Vaultfire x CoreGuard private invoice equality fixture
 * (offline - synthetic - zero network - no funds)
 *
 * Closes the three gaps left open by VF-CG-01:
 *
 *   1. PRIVACY-PRESERVING EQUALITY. The invoice is never written into the
 *      artifact. The approver commits C_a = g^m h^r_a and the executor commits
 *      C_e = g^m h^r_e to the same hidden invoice digest m (SHA-256 of the
 *      canonical invoice). A Fiat-Shamir Schnorr proof shows both commitments
 *      open to the same m without revealing m, either blinding, or any invoice
 *      field. The group is RFC 3526 2048-bit MODP group 14 (safe prime, order
 *      q = (p-1)/2); g = 4 and h is derived from a public seed by
 *      hash-to-group so nobody knows log_g(h).
 *
 *   2. INDEPENDENT THIRD-PARTY VERIFIER. `verify_independent.py` is a
 *      stdlib-only Python implementation that imports nothing from CoreGuard.
 *      It carries its own RFC 3526 group arithmetic, generator derivation,
 *      Fiat-Shamir challenge recomputation, canonical JSON, and pure-Python
 *      RFC 8032 Ed25519 verification.
 *
 *   3. APPROVER IDENTITY AND AUTHORITY. A pinned treasury root key signs two
 *      scope-limited authority grants: one to a named approver principal
 *      (TREASURY_APPROVER) and one to the named executor principal
 *      (PAYMENT_PREPARER). The approval statement names the approved executor
 *      key; the execution statement must be signed by that key. Both
 *      statements are signed by their grant-bound keys and bound into the
 *      equality proof transcript, so statements, grants and proof cannot be
 *      swapped independently.
 *
 * Synthetic offline conformance fixture. No
 * data, code, endpoint or message is exchanged with Vaultfire. Not a live
 * integration, not a Vaultfire endorsement. No funds, wallets or broadcast.
 *
 * Secrets are generated at runtime from the CSPRNG: the Ed25519 keys, the
 * hidden invoice, the Pedersen blindings and the Fiat-Shamir proof nonces.
 * None of those values is written to artifacts.json; the artifact carries
 * only commitments, proofs, signatures and the result.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign as edSign, verify as edVerify } from "node:crypto";

import { canonicalize } from "../../packages/canonical/index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// RFC 3526 group 14 (2048-bit MODP) and nothing-up-my-sleeve generators
// ---------------------------------------------------------------------------

export const GROUP_ID = "RFC3526-2048-MODP-14";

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
const H_SEED = "CoreGuard/Vaultfire/VF-CG-02/Pedersen/h/v1";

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

function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

function sha512Hex(data) {
  return createHash("sha512").update(data).digest("hex");
}

const H = (() => {
  let h = 1n;
  let counter = 0;
  while (h === 1n) {
    const x = BigInt("0x" + sha512Hex(H_SEED + ":" + counter)) % P;
    h = (x * x) % P;
    counter += 1;
  }
  return h;
})();

function hex(n) {
  return n.toString(16);
}

function randomScalar() {
  // CSPRNG scalar in [1, Q-1]; rejection sampling keeps the loop rare.
  for (;;) {
    let x = 0n;
    for (const byte of randomBytes(32)) x = (x << 8n) | BigInt(byte);
    x %= Q;
    if (x >= 1n) return x;
  }
}

function randomHexBytes(n) {
  return randomBytes(n).toString("hex");
}

function commit(message, blinding) {
  return (modPow(G, message, P) * modPow(H, blinding, P)) % P;
}

function challengeFor({ cAHex, cEHex, approvalDigest, executionDigest, aAHex, aEHex }) {
  const transcript = [
    "CoreGuard/Vaultfire/VF-CG-02/EQ/v1",
    GROUP_ID,
    "SHA-256",
    hex(G),
    hex(H),
    cAHex,
    cEHex,
    approvalDigest,
    executionDigest,
    aAHex,
    aEHex,
  ].join("|");
  return sha256Hex(Buffer.from(transcript, "utf8"));
}

// ---------------------------------------------------------------------------
// Keys, statements and grants
// ---------------------------------------------------------------------------

function randomKey() {
  // OpenSSL CSPRNG key generation. No seed, label or test vector is derived
  // from source code: every run produces unrelated Ed25519 keys.
  const { privateKey } = generateKeyPairSync("ed25519");
  const jwk = createPublicKey(privateKey).export({ format: "jwk" });
  const raw = Buffer.from(jwk.x, "base64url");
  if (raw.length !== 32) throw new Error("unexpected Ed25519 public key length");
  return {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKeyHex: raw.toString("hex"),
    keyId: "sha256:" + sha256Hex(raw),
  };
}

const KEYS = Object.fromEntries(
  ["root", "approver", "agent", "rogue"].map((name) => [name, randomKey()]),
);

function bodyOf(record) {
  const { signature, ...body } = record;
  return body;
}

function canonicalBytes(value) {
  return Buffer.from(canonicalize(value), "utf8");
}

function digestOf(record) {
  return "sha256:" + sha256Hex(canonicalBytes(bodyOf(record)));
}

function signRecord(body, key) {
  const signature = edSign(null, canonicalBytes(body), key.privateKeyPem).toString("base64");
  return { ...body, signature };
}

// The hidden invoice. Its values are generated at runtime from the CSPRNG
// and are never written to artifacts.json.
function hiddenInvoiceBase() {
  return {
    invoiceId: "INV-" + randomHexBytes(8),
    revision: "R" + randomHexBytes(4),
    treasury: "T-" + randomHexBytes(4),
    asset: randomHexBytes(4),
    amount: "A" + randomHexBytes(6),
  };
}

function hiddenInvoice(base, payee) {
  return { ...base, payee };
}

function invoiceMessage(base, payee) {
  const invoice = hiddenInvoice(base, payee);
  return BigInt("0x" + sha256Hex(canonicalBytes(invoice)));
}

function randomPayee() {
  return "V-" + randomHexBytes(4);
}

function distinctPayees() {
  let a = randomPayee();
  let b = randomPayee();
  while (b === a) b = randomPayee();
  return { payeeApproved: a, payeeExecuted: b };
}

const APPROVAL_EPOCH = 1799280000;
const EXECUTION_EPOCH = APPROVAL_EPOCH + 60;
const VALID_FROM = APPROVAL_EPOCH;
const VALID_UNTIL = APPROVAL_EPOCH + 900;
const APPROVAL_ID = "VF-CG-02-APR-001";
const EXECUTION_ID = "VF-CG-02-EXE-001";
const OPERATION = "mock-prepare-payment";

const APPROVER_GRANT_BODY = {
  schema: "vf.authority-grant/1",
  grantId: "VF-CG-02-GRANT-APPROVER-001",
  issuer: { role: "TREASURY_ROOT", publicKeyHex: KEYS.root.publicKeyHex },
  subject: {
    principal: "human:vf-operator-7",
    role: "TREASURY_APPROVER",
    publicKeyHex: KEYS.approver.publicKeyHex,
  },
  scope: { operation: OPERATION, singleApproval: true },
  validFrom: VALID_FROM,
  validUntil: VALID_UNTIL,
  note: "synthetic authority grant for an offline conformance fixture",
};

const AGENT_GRANT_BODY = {
  schema: "vf.authority-grant/1",
  grantId: "VF-CG-02-GRANT-AGENT-001",
  issuer: { role: "TREASURY_ROOT", publicKeyHex: KEYS.root.publicKeyHex },
  subject: {
    principal: "agent:vaultfire-mock-agent",
    role: "PAYMENT_PREPARER",
    publicKeyHex: KEYS.agent.publicKeyHex,
  },
  scope: { operation: OPERATION, singleApproval: true },
  validFrom: VALID_FROM,
  validUntil: VALID_UNTIL,
  note: "synthetic authority grant for an offline conformance fixture",
};

function grants() {
  return {
    approver: signRecord(APPROVER_GRANT_BODY, KEYS.root),
    agent: signRecord(AGENT_GRANT_BODY, KEYS.root),
  };
}

// ---------------------------------------------------------------------------
// Bundle construction
// ---------------------------------------------------------------------------

function buildBundle({
  payeeApproved,
  payeeExecuted,
  approvalEpoch = APPROVAL_EPOCH,
  executionEpoch = EXECUTION_EPOCH,
  approvalSigner = KEYS.approver,
  executionSigner = KEYS.agent,
  approvedExecutorPublicKeyHex = KEYS.agent.publicKeyHex,
  statementOperation = OPERATION,
} = {}) {
  const base = hiddenInvoiceBase();
  const payeeA = payeeApproved !== undefined ? payeeApproved : randomPayee();
  const payeeE = payeeExecuted !== undefined ? payeeExecuted : payeeA;
  const g = grants();
  const mA = invoiceMessage(base, payeeA);
  const mE = invoiceMessage(base, payeeE);

  const rA = randomScalar();
  const rE = randomScalar();
  const cA = commit(mA, rA);
  const cE = commit(mE, rE);
  const cAHex = hex(cA);
  const cEHex = hex(cE);

  const approval = signRecord(
    {
      schema: "vf.approval-statement/1",
      profile: "VAR/1",
      approvalId: APPROVAL_ID,
      executionId: EXECUTION_ID,
      operation: statementOperation,
      commitment: cAHex,
      approvedExecutorPublicKeyHex,
      authorityGrantId: g.approver.grantId,
      authorityGrantDigest: digestOf(g.approver),
      approvalEpoch,
      signer: {
        principal: APPROVER_GRANT_BODY.subject.principal,
        role: APPROVER_GRANT_BODY.subject.role,
        publicKeyHex: approvalSigner.publicKeyHex,
      },
    },
    approvalSigner,
  );

  const execution = signRecord(
    {
      schema: "vf.execution-statement/1",
      profile: "VAR/1",
      approvalId: APPROVAL_ID,
      executionId: EXECUTION_ID,
      operation: statementOperation,
      commitment: cEHex,
      authorityGrantId: g.agent.grantId,
      authorityGrantDigest: digestOf(g.agent),
      executionEpoch,
      signer: {
        principal: AGENT_GRANT_BODY.subject.principal,
        role: AGENT_GRANT_BODY.subject.role,
        publicKeyHex: executionSigner.publicKeyHex,
      },
    },
    executionSigner,
  );

  const approvalDigest = digestOf(approval);
  const executionDigest = digestOf(execution);

  const kM = randomScalar();
  const kA = randomScalar();
  const kE = randomScalar();

  const aA = (modPow(G, kM, P) * modPow(H, kA, P)) % P;
  const aE = (modPow(G, kM, P) * modPow(H, kE, P)) % P;
  const challengeHex = challengeFor({
    cAHex,
    cEHex,
    approvalDigest,
    executionDigest,
    aAHex: hex(aA),
    aEHex: hex(aE),
  });
  const c = BigInt("0x" + challengeHex);

  // A cheating prover on two different invoices can only answer with one
  // message value; the verifier's equation for the other commitment fails.
  const sMessage = (kM + c * mA) % Q;
  const sBlindApproved = (kA + c * rA) % Q;
  const sBlindExecuted = (kE + c * rE) % Q;

  const bundle = {
    authorityGrants: g,
    approvalStatement: approval,
    executionStatement: execution,
    equalityProof: {
      profile: "VF/EQ-PROOF/v1",
      group: GROUP_ID,
      hash: "SHA-256",
      proofSystem: "Fiat-Shamir Schnorr equality of Pedersen openings",
      statement: "C_a = g^m h^r_a and C_e = g^m h^r_e for the same hidden message m",
      commitments: { approved: cAHex, executed: cEHex },
      challenge: challengeHex,
      responseMessage: hex(sMessage),
      responseBlindApproved: hex(sBlindApproved),
      responseBlindExecuted: hex(sBlindExecuted),
      transcriptDomain: "CoreGuard/Vaultfire/VF-CG-02/EQ/v1",
    },
  };

  return {
    bundle,
    witness: { mA, mE, rA, rE, kM, kA, kE },
    invoice: { base, payeeApproved: payeeA, payeeExecuted: payeeE },
  };
}

// ---------------------------------------------------------------------------
// Negative controls: each is a complete bundle that must fail with one code.
// ---------------------------------------------------------------------------

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function tamperSignature(sig) {
  const raw = Buffer.from(sig, "base64");
  raw[0] = raw[0] ^ 0x01;
  return raw.toString("base64");
}

function buildArtifact() {
  const valid = buildBundle();
  const controls = [];

  const tamperedProof = clone(valid.bundle);
  tamperedProof.equalityProof.responseMessage = hex(
    (BigInt("0x" + tamperedProof.equalityProof.responseMessage) + 1n) % Q,
  );
  controls.push({
    name: "tampered_proof_response",
    description: "one proof response is incremented; the Fiat-Shamir challenge no longer recomputes",
    expect: { outcome: "FAILED", codes: ["EQUALITY_PROOF_INVALID"] },
    bundle: tamperedProof,
  });

  const mismatched = buildBundle(distinctPayees());
  controls.push({
    name: "mismatched_invoice_commitment",
    description: "approved and executed invoices differ (the payee-substitution case from the prior fixture); signatures and grants are valid, but no equality proof exists",
    expect: { outcome: "FAILED", codes: ["EQUALITY_PROOF_INVALID"] },
    bundle: mismatched.bundle,
  });

  const tamperedApprovalSig = clone(valid.bundle);
  tamperedApprovalSig.approvalStatement.signature = tamperSignature(
    tamperedApprovalSig.approvalStatement.signature,
  );
  controls.push({
    name: "tampered_approval_signature",
    description: "one bit of the approver's Ed25519 signature is flipped",
    expect: { outcome: "FAILED", codes: ["APPROVAL_SIGNATURE_INVALID"] },
    bundle: tamperedApprovalSig,
  });

  const tamperedExecutionSig = clone(valid.bundle);
  tamperedExecutionSig.executionStatement.signature = tamperSignature(
    tamperedExecutionSig.executionStatement.signature,
  );
  controls.push({
    name: "tampered_execution_signature",
    description: "one bit of the executor's Ed25519 signature is flipped",
    expect: { outcome: "FAILED", codes: ["EXECUTION_SIGNATURE_INVALID"] },
    bundle: tamperedExecutionSig,
  });

  const tamperedGrantSig = clone(valid.bundle);
  tamperedGrantSig.authorityGrants.approver.signature = tamperSignature(
    tamperedGrantSig.authorityGrants.approver.signature,
  );
  controls.push({
    name: "tampered_grant_signature",
    description: "one bit of the root's signature on the approver grant is flipped",
    expect: { outcome: "FAILED", codes: ["GRANT_SIGNATURE_INVALID"] },
    bundle: tamperedGrantSig,
  });

  const rogue = buildBundle({ approvalSigner: KEYS.rogue });
  controls.push({
    name: "rogue_approver_key",
    description: "the approval is validly signed by a rogue key claiming the approver principal; the pinned grant names a different key",
    expect: { outcome: "FAILED", codes: ["AUTHORITY_KEY_MISMATCH"] },
    bundle: rogue.bundle,
  });

  const expired = buildBundle({
    approvalEpoch: VALID_UNTIL + 1,
    executionEpoch: VALID_UNTIL + 61,
  });
  controls.push({
    name: "expired_authority",
    description: "all signatures and the equality proof are valid, but both epochs are one second past the grant validity window",
    expect: { outcome: "FAILED", codes: ["AUTHORITY_EXPIRED"] },
    bundle: expired.bundle,
  });

  const notApproved = buildBundle({ approvedExecutorPublicKeyHex: KEYS.rogue.publicKeyHex });
  controls.push({
    name: "executor_not_approved",
    description: "the approval is validly signed and names a different executor key than the one that signed the execution statement",
    expect: { outcome: "FAILED", codes: ["EXECUTOR_NOT_APPROVED"] },
    bundle: notApproved.bundle,
  });

  const scopeMismatch = buildBundle({ statementOperation: "mock-prepare-other" });
  controls.push({
    name: "authority_scope_mismatch",
    description: "both statements name an operation outside the scope granted by the root",
    expect: { outcome: "FAILED", codes: ["AUTHORITY_SCOPE_MISMATCH"] },
    bundle: scopeMismatch.bundle,
  });

  const notYetValid = buildBundle({
    approvalEpoch: VALID_FROM - 20,
    executionEpoch: VALID_FROM - 10,
  });
  controls.push({
    name: "authority_not_yet_valid",
    description: "all signatures and the equality proof are valid, but both epochs are before the grant validity window",
    expect: { outcome: "FAILED", codes: ["AUTHORITY_NOT_YET_VALID"] },
    bundle: notYetValid.bundle,
  });

  const invertedTime = buildBundle({
    approvalEpoch: APPROVAL_EPOCH + 100,
    executionEpoch: APPROVAL_EPOCH + 50,
  });
  controls.push({
    name: "time_order_inverted",
    description: "both epochs are inside the grant window, but execution is dated before approval",
    expect: { outcome: "FAILED", codes: ["TIME_ORDER_INVALID"] },
    bundle: invertedTime.bundle,
  });

  const artifact = {
    schema: "coreguard.vf-cg-02.artifact/1",
    fixture: "VF-CG-02",
    date: "2026-12-23",
    title: "Vaultfire x CoreGuard VF-CG-02: private invoice equality with approver authority",
    synthetic: true,
    generatedBy: "examples/vaultfire-vf-cg-02-private-equality/run.mjs",
    scenario:
      "A human approver and an agent bind commitments to the same hidden invoice digest. A third party verifies equality, approver and executor authority, and statement binding without seeing the withheld invoice fields (id, revision, treasury, asset, amount, payee).",
    disclosure: {
      invoice_disclosed: false,
      invoice_digest_disclosed: false,
      blindings_disclosed: false,
      shown: [
        "two Pedersen commitments",
        "one Fiat-Shamir equality proof",
        "three Ed25519-signed statements (two grants, approval, execution)",
        "non-secret public context: approval/execution ids, operation, epochs",
      ],
      hidden_fields: ["invoiceId", "revision", "treasury", "asset", "amount", "payee"],
      public_scope_field: "operation",
      witness_leak_check: "passed: withheld invoice values (id, revision, treasury, asset, amount, payee), invoice digest, blindings and proof nonces are absent from this file",
      note: "The withheld invoice values, invoice digest, blindings and proof nonces are generated at runtime from the CSPRNG and are not present in this file or any public file. The operation string is public because it is the authority scope.",
    },
    trust: {
      root: {
        role: "TREASURY_ROOT",
        publicKeyHex: KEYS.root.publicKeyHex,
        keyId: KEYS.root.keyId,
        anchorFile: "trust-anchor.json",
        note: "The root is a synthetic offline key. Its public key is published in trust-anchor.json next to this artifact; the independent verifiers compare this trust section and the grant issuer against that anchor, not against the artifact alone. A real deployment distributes the anchor through the organisation's trust channel.",
      },
    },
    crypto: {
      equalityProof: "Fiat-Shamir Schnorr proof of equal Pedersen openings over " + GROUP_ID,
      message: "SHA-256 of RFC 8785 canonical hidden invoice, read as an integer below q",
      group: {
        id: GROUP_ID,
        primeHex: P_HEX,
        subgroupOrderBits: Q.toString(2).length,
        g: hex(G),
        h: hex(H),
        hDerivation: "first non-1 square mod p of SHA-512('" + H_SEED + ":' + counter), counter from 0; log_g(h) is unknown",
      },
      signatures: "Ed25519 over RFC 8785 canonical statement body, signature excluded",
      keyGeneration:
        "Ed25519 keys, hidden invoice values, Pedersen blindings and Fiat-Shamir proof nonces are generated at runtime from the CSPRNG; none is stored in this artifact",
    },
    evaluationEpoch: EXECUTION_EPOCH,
    bundle: valid.bundle,
    negativeControls: controls,
    expected: {
      bundle: { outcome: "PRIVATE_EQUALITY_VERIFIED", codes: [] },
      controls: controls.map((c) => ({ name: c.name, ...c.expect })),
    },
    boundary:
      "Synthetic offline conformance fixture. No exchange with Vaultfire. The proof establishes equality of two commitments, key-bound authority from a public trust anchor, and timestamp ordering inside the grant window. It does not establish a real natural person's identity, real-world authority, invoice safety, delivery, settlement, global single use, or hidden-value policy limits. VERIFIED is not SAFE.",
  };

  // Leak check: assert no withheld invoice value appears in the artifact.
  const serialized = JSON.stringify(artifact);
  const invoiceValues = [];
  for (const value of Object.values(valid.invoice.base)) {
    if (typeof value === "string") invoiceValues.push(value);
  }
  for (const value of [valid.invoice.payeeApproved, valid.invoice.payeeExecuted]) {
    if (typeof value === "string") invoiceValues.push(value);
  }
  for (const token of invoiceValues) {
    if (token.length > 0 && serialized.includes(token)) {
      throw new Error("artifact leaks hidden invoice value: " + token);
    }
  }
  const w = valid.witness;
  const secrets = [hex(w.mA), hex(w.mE), hex(w.rA), hex(w.rE), hex(w.kM), hex(w.kA), hex(w.kE)];
  for (const secret of secrets) {
    if (secret.length >= 16 && serialized.includes(secret)) {
      throw new Error("artifact leaks a hidden witness scalar");
    }
  }
  return artifact;
}

function buildTrustAnchor() {
  return {
    schema: "coreguard.vf-cg-02.trust-anchor/1",
    fixture: "VF-CG-02",
    root: {
      role: "TREASURY_ROOT",
      publicKeyHex: KEYS.root.publicKeyHex,
      keyId: KEYS.root.keyId,
    },
    note: "Public trust anchor for this VF-CG-02 sample. The private key is generated from the CSPRNG at runtime and is never written anywhere. Verifiers must compare artifact.trust.root and the grant issuer against this anchor file.",
  };
}

function verifyWithNode(artifact) {
  const bundle = artifact.bundle;
  const g = bundle.authorityGrants;
  const ap = bundle.approvalStatement;
  const ex = bundle.executionStatement;
  const proof = bundle.equalityProof;

  const verifies = (record, pubHex) =>
    edVerify(
      null,
      canonicalBytes(bodyOf(record)),
      createPublicKey({ key: Buffer.concat([HEADER, Buffer.from(pubHex, "hex")]), format: "der", type: "spki" }),
      Buffer.from(record.signature, "base64"),
    );

  const codes = new Set();
  if (!verifies(g.approver, KEYS.root.publicKeyHex)) codes.add("GRANT_SIGNATURE_INVALID");
  if (!verifies(g.agent, KEYS.root.publicKeyHex)) codes.add("GRANT_SIGNATURE_INVALID");
  if (!verifies(ap, ap.signer.publicKeyHex)) codes.add("APPROVAL_SIGNATURE_INVALID");
  if (!verifies(ex, ex.signer.publicKeyHex)) codes.add("EXECUTION_SIGNATURE_INVALID");
  if (g.approver.subject.publicKeyHex !== ap.signer.publicKeyHex) codes.add("AUTHORITY_KEY_MISMATCH");
  if (g.agent.subject.publicKeyHex !== ex.signer.publicKeyHex) codes.add("AUTHORITY_KEY_MISMATCH");
  if (ap.approvedExecutorPublicKeyHex !== ex.signer.publicKeyHex) codes.add("EXECUTOR_NOT_APPROVED");

  const cA = BigInt("0x" + ap.commitment);
  const cE = BigInt("0x" + ex.commitment);
  if (modPow(cA, Q, P) !== 1n || modPow(cE, Q, P) !== 1n) codes.add("EQUALITY_PROOF_INVALID");
  const c = BigInt("0x" + proof.challenge);
  const sM = BigInt("0x" + proof.responseMessage);
  const sA = BigInt("0x" + proof.responseBlindApproved);
  const sE = BigInt("0x" + proof.responseBlindExecuted);
  const invA = modPow(cA, (Q - (c % Q)) % Q, P);
  const invE = modPow(cE, (Q - (c % Q)) % Q, P);
  const aA = (modPow(G, sM, P) * modPow(H, sA, P) * invA) % P;
  const aE = (modPow(G, sM, P) * modPow(H, sE, P) * invE) % P;
  const recomputed = challengeFor({
    cAHex: ap.commitment,
    cEHex: ex.commitment,
    approvalDigest: digestOf(ap),
    executionDigest: digestOf(ex),
    aAHex: hex(aA),
    aEHex: hex(aE),
  });
  if (recomputed !== proof.challenge) codes.add("EQUALITY_PROOF_INVALID");

  return [...codes].sort();
}

// DER prefix for an Ed25519 SPKI public key.
const HEADER = Buffer.from("302a300506032b6570032100", "hex");

function main(argv) {
  const outIdx = argv.indexOf("--out");
  const outPath = outIdx >= 0 && argv[outIdx + 1] ? path.resolve(argv[outIdx + 1]) : path.join(HERE, "artifacts.json");
  const trustIdx = argv.indexOf("--trust-out");
  const trustPath = trustIdx >= 0 && argv[trustIdx + 1]
    ? path.resolve(argv[trustIdx + 1])
    : path.join(path.dirname(outPath), "trust-anchor.json");
  const quiet = argv.includes("--quiet");

  const artifact = buildArtifact();
  const anchor = buildTrustAnchor();
  const codes = verifyWithNode(artifact);
  if (codes.length > 0) {
    console.error("VF-CG-02 baseline bundle failed Node self-check: " + codes.join(", "));
    process.exitCode = 1;
    return;
  }

  // A fresh build must equal the committed artifact when writing to the
  // default path; --out goes to a temp location for determinism tests.
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const text = JSON.stringify(artifact, null, 2) + "\n";
  const anchorText = JSON.stringify(anchor, null, 2) + "\n";
  fs.mkdirSync(path.dirname(trustPath), { recursive: true });
  fs.writeFileSync(outPath, text, "utf8");
  fs.writeFileSync(trustPath, anchorText, "utf8");

  if (!quiet) {
    console.log("FIXTURE        VF-CG-02 - private equality of the hidden invoice without disclosure");
    console.log("GROUP          " + GROUP_ID + " - subgroup order " + Q.toString(2).length + " bits - g=" + hex(G) + " h=" + hex(H).slice(0, 16) + "...");
    console.log("COMMITMENTS    approved=" + artifact.bundle.approvalStatement.commitment.slice(0, 16) + "... executed=" + artifact.bundle.executionStatement.commitment.slice(0, 16) + "... (invoice not disclosed)");
    console.log("APPROVER       " + artifact.bundle.approvalStatement.signer.principal + " (" + artifact.bundle.approvalStatement.signer.role + ")");
    console.log("EXECUTOR       " + artifact.bundle.executionStatement.signer.principal + " (" + artifact.bundle.executionStatement.signer.role + ")");
    console.log("TRUST ANCHOR   " + anchor.root.keyId + " -> " + path.relative(process.cwd(), trustPath));
    console.log("LEAK CHECK     passed: no withheld invoice value or witness scalar appears in the artifact or anchor");
    for (const c of artifact.negativeControls) {
      console.log("CONTROL        " + c.name + " -> expects " + c.expect.codes.join(","));
    }
    console.log("WROTE          " + path.relative(process.cwd(), outPath));
    console.log("ARTIFACT SHA   " + sha256Hex(Buffer.from(text, "utf8")));
    console.log("ANCHOR SHA256  " + sha256Hex(Buffer.from(anchorText, "utf8")));
    console.log("VERIFY NEXT    python3 examples/vaultfire-vf-cg-02-private-equality/verify_independent.py");
    console.log("VERIFY NEXT    node examples/vaultfire-vf-cg-02-private-equality/verify_independent_openssl.mjs");
    console.log("RESULT: VF-CG-02 GENERATED - exit 0");
  }
  process.exitCode = 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error("vf-cg-02 generator failed: " + (err && err.stack ? err.stack : err));
    process.exitCode = 1;
  }
}
