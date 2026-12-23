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
 * Synthetic offline conformance fixture built from the VF-CG-01 values. No
 * data, code, endpoint or message is exchanged with Vaultfire. Not a live
 * integration, not a Vaultfire endorsement. No funds, wallets or broadcast.
 *
 * Deterministic by construction: all keys, blindings and proof nonces come
 * from fixed public test labels so the artifact reproduces byte for byte.
 * Those values are test vectors only and must never be used in production;
 * production requires a CSPRNG for blindings and proof nonces.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, createPublicKey, sign as edSign, verify as edVerify } from "node:crypto";

import { canonicalize } from "../../packages/canonical/index.js";
import { seededKey } from "../var1-pilot-kit/lib.mjs";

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

function scalar(label, seed) {
  return (BigInt("0x" + sha512Hex(label + ":" + seed)) % (Q - 1n)) + 1n;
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

const SEEDS = {
  root: "11".repeat(32),
  approver: "22".repeat(32),
  agent: "33".repeat(32),
  rogue: "44".repeat(32),
};

function keyFromSeed(seed) {
  const pair = seededKey(seed);
  const jwk = createPublicKey(pair.privateKeyPem).export({ format: "jwk" });
  const raw = Buffer.from(jwk.x, "base64url");
  if (raw.length !== 32) throw new Error("unexpected Ed25519 public key length");
  return {
    privateKeyPem: pair.privateKeyPem,
    publicKeyHex: raw.toString("hex"),
    keyId: "sha256:" + sha256Hex(raw),
  };
}

const KEYS = Object.fromEntries(Object.entries(SEEDS).map(([name, seed]) => [name, keyFromSeed(seed)]));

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

// The hidden invoice. These values exist only in this generator and are never
// written to artifacts.json.
const HIDDEN_INVOICE_BASE = Object.freeze({
  invoiceId: "VF-CG-01",
  revision: 2,
  treasury: "T-4",
  asset: "TEST",
  amount: "4200",
  operation: "mock-prepare-payment",
});

function hiddenInvoice(payee) {
  return { ...HIDDEN_INVOICE_BASE, payee };
}

function invoiceMessage(payee) {
  return BigInt("0x" + sha256Hex(canonicalBytes(hiddenInvoice(payee))));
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
  payeeApproved = "V-7",
  payeeExecuted = "V-7",
  approvalEpoch = APPROVAL_EPOCH,
  executionEpoch = EXECUTION_EPOCH,
  approvalSigner = KEYS.approver,
  executionSigner = KEYS.agent,
} = {}) {
  const g = grants();
  const mA = invoiceMessage(payeeApproved);
  const mE = invoiceMessage(payeeExecuted);

  const rA = scalar("VF-CG-02/blind/approved/v1", "synthetic-deterministic");
  const rE = scalar("VF-CG-02/blind/executed/v1", "synthetic-deterministic");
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
      operation: OPERATION,
      commitment: cAHex,
      approvedExecutorPublicKeyHex: KEYS.agent.publicKeyHex,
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
      operation: OPERATION,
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

  const kM = scalar("VF-CG-02/nonce/message/v1", "synthetic-deterministic");
  const kA = scalar("VF-CG-02/nonce/approved/v1", "synthetic-deterministic");
  const kE = scalar("VF-CG-02/nonce/executed/v1", "synthetic-deterministic");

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

  return { bundle, witness: { mA, mE, rA, rE, kM, kA, kE } };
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

  const mismatched = buildBundle({ payeeApproved: "V-7", payeeExecuted: "V-8" });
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
      note: "The withheld invoice values and digest appear only in the generator; they are not present in this file. The operation string is public because it is the authority scope.",
    },
    trust: {
      root: {
        role: "TREASURY_ROOT",
        publicKeyHex: KEYS.root.publicKeyHex,
        keyId: KEYS.root.keyId,
        pinnedIn: "examples/vaultfire-vf-cg-02-private-equality/verify_independent.py PINNED_ROOT_PUBLIC_KEY_HEX",
        note: "The root is a synthetic offline key. Pinning its public key out of band is what makes the grants meaningful; a real deployment distributes this pin through the organisation's trust channel.",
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
      deterministicSyntheticNonces: true,
      nonceWarning:
        "All blindings, proof nonces and Ed25519 keys are fixed public test vectors for reproducibility. Never reuse them in production; production requires fresh CSPRNG blindings and proof nonces.",
    },
    evaluationEpoch: EXECUTION_EPOCH,
    bundle: valid.bundle,
    negativeControls: controls,
    expected: {
      bundle: { outcome: "PRIVATE_EQUALITY_VERIFIED", codes: [] },
      controls: controls.map((c) => ({ name: c.name, ...c.expect })),
    },
    boundary:
      "Synthetic offline conformance fixture. No exchange with Vaultfire. The proof establishes equality of two commitments, key-bound authority from a pinned synthetic root, and timestamp ordering inside the grant window. It does not establish a real natural person's identity, real-world authority, invoice safety, delivery, settlement, global single use, or hidden-value policy limits. VERIFIED is not SAFE.",
  };

  // Leak check: strip long hex/base64 runs (group elements, signatures,
  // digests) and assert no withheld invoice value appears as readable text.
  const serialized = JSON.stringify(artifact);
  const readable = serialized.replace(/[0-9a-f]{32,}/g, "").replace(/[A-Za-z0-9+/]{32,}={0,2}/g, "");
  const forbidden = ["V-7", "V-8", "4200", "T-4", "VF-CG-01"];
  for (const token of forbidden) {
    if (readable.includes(token)) {
      throw new Error("artifact leaks hidden invoice value or token: " + token);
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
  const quiet = argv.includes("--quiet");

  const artifact = buildArtifact();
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
  fs.writeFileSync(outPath, text, "utf8");

  if (!quiet) {
    console.log("FIXTURE        VF-CG-02 - private equality of the hidden VF-CG-01 invoice without disclosure");
    console.log("GROUP          " + GROUP_ID + " - subgroup order " + Q.toString(2).length + " bits - g=" + hex(G) + " h=" + hex(H).slice(0, 16) + "...");
    console.log("COMMITMENTS    approved=" + artifact.bundle.approvalStatement.commitment.slice(0, 16) + "... executed=" + artifact.bundle.executionStatement.commitment.slice(0, 16) + "... (invoice not disclosed)");
    console.log("APPROVER       " + artifact.bundle.approvalStatement.signer.principal + " (" + artifact.bundle.approvalStatement.signer.role + ") keyId " + KEYS.approver.keyId);
    console.log("EXECUTOR       " + artifact.bundle.executionStatement.signer.principal + " (" + artifact.bundle.executionStatement.signer.role + ") keyId " + KEYS.agent.keyId);
    console.log("ROOT           " + KEYS.root.keyId + " (pinned in the independent verifier)");
    console.log("LEAK CHECK     passed: no withheld invoice value or witness scalar appears in artifacts.json");
    for (const c of artifact.negativeControls) {
      console.log("CONTROL        " + c.name + " -> expects " + c.expect.codes.join(","));
    }
    console.log("WROTE          " + path.relative(process.cwd(), outPath));
    console.log("VERIFY NEXT    python3 examples/vaultfire-vf-cg-02-private-equality/verify_independent.py");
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
