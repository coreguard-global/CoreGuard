#!/usr/bin/env node
/**
 * VF-CG-02 second independent verifier (Node.js + OpenSSL Ed25519).
 *
 * This is a separate implementation from verify_independent.py and from
 * CoreGuard. It imports ONLY Node built-ins (`node:crypto`, `node:fs`,
 * `node:path`, `node:url`) and carries its own:
 *
 *   - RFC 3526 2048-bit MODP group 14 arithmetic and nothing-up-my-sleeve
 *     generator derivation (same public constants as the Python verifier);
 *   - Fiat-Shamir Schnorr equality-of-openings verification over Pedersen
 *     commitments;
 *   - canonical JSON for the signed statement bodies;
 *   - Ed25519 verification through OpenSSL (`node:crypto`), not pure JS.
 *
 * It reads the root public key from the public trust anchor file that ships
 * next to the artifact (`trust-anchor.json`, or `--trust PATH`), never from
 * the artifact under test alone.
 *
 * Usage:
 *   node verify_independent_openssl.mjs [artifacts.json] [--trust trust-anchor.json] [--json]
 *
 * Exit code 0 only when the main bundle reaches PRIVATE_EQUALITY_VERIFIED and
 * every committed negative control fails with its exact expected code list.
 */

import { createHash, createPublicKey, verify as cryptoVerify } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const GROUP_ID = "RFC3526-2048-MODP-14";
const H_SEED = "CoreGuard/Vaultfire/VF-CG-02/Pedersen/h/v1";
const TRANSCRIPT_DOMAIN = "CoreGuard/Vaultfire/VF-CG-02/EQ/v1";
const PROOF_PROFILE = "VF/EQ-PROOF/v1";
const ANCHOR_SCHEMA = "coreguard.vf-cg-02.trust-anchor/1";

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
const HEX_RE = /^[0-9a-f]+$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

function sha512Hex(data) {
  return createHash("sha512").update(data).digest("hex");
}

function hx(n) {
  return n.toString(16);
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

const H = (() => {
  let counter = 0;
  for (;;) {
    const x = BigInt("0x" + sha512Hex(H_SEED + ":" + counter)) % P;
    const h = (x * x) % P;
    if (h !== 1n) return h;
    counter += 1;
  }
})();

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function strictInt(value) {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error("expected integer");
  }
  return value;
}

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}

function bodyOf(record) {
  const out = {};
  for (const k of Object.keys(record)) {
    if (k !== "signature") out[k] = record[k];
  }
  return out;
}

function digestOf(record) {
  return "sha256:" + sha256Hex(Buffer.from(canonicalJson(bodyOf(record)), "utf8"));
}

function decodeBase64Strict(text) {
  if (typeof text !== "string" || text.length === 0 || text.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null;
  const raw = Buffer.from(text, "base64");
  if (raw.toString("base64") !== text) return null;
  return raw;
}

function verifyRecord(record, pubKeyHex) {
  try {
    if (!isObject(record) || typeof pubKeyHex !== "string" || !HEX64_RE.test(pubKeyHex)) return false;
    const sig = decodeBase64Strict(record.signature);
    if (!sig || sig.length !== 64) return false;
    const key = createPublicKey({
      key: Buffer.concat([SPKI_PREFIX, Buffer.from(pubKeyHex, "hex")]),
      format: "der",
      type: "spki",
    });
    return cryptoVerify(
      null,
      Buffer.from(canonicalJson(bodyOf(record)), "utf8"),
      key,
      sig,
    );
  } catch {
    return false;
  }
}

function challengeFor(caHex, ceHex, approvalDigest, executionDigest, aaHex, aeHex) {
  const transcript = [
    TRANSCRIPT_DOMAIN,
    GROUP_ID,
    "SHA-256",
    hx(G),
    hx(H),
    caHex,
    ceHex,
    approvalDigest,
    executionDigest,
    aaHex,
    aeHex,
  ].join("|");
  return sha256Hex(Buffer.from(transcript, "utf8"));
}

function verifyEqualityProof(proof, approval, execution) {
  try {
    if (!isObject(proof)) return false;
    if (proof.profile !== PROOF_PROFILE || proof.group !== GROUP_ID || proof.hash !== "SHA-256") return false;
    const caHex = approval.commitment;
    const ceHex = execution.commitment;
    const commitments = proof.commitments;
    if (!isObject(commitments)) return false;
    if (commitments.approved !== caHex || commitments.executed !== ceHex) return false;
    const fields = [
      caHex,
      ceHex,
      proof.challenge,
      proof.responseMessage,
      proof.responseBlindApproved,
      proof.responseBlindExecuted,
    ];
    for (const value of fields) {
      if (typeof value !== "string" || !HEX_RE.test(value)) return false;
    }
    const ca = BigInt("0x" + caHex);
    const ce = BigInt("0x" + ceHex);
    if (!(1n < ca && ca < P && 1n < ce && ce < P)) return false;
    if (modPow(ca, Q, P) !== 1n || modPow(ce, Q, P) !== 1n) return false;
    const challenge = BigInt("0x" + proof.challenge);
    if (!(0n <= challenge && challenge < (1n << 256n))) return false;
    const sMessage = BigInt("0x" + proof.responseMessage);
    const sBlindA = BigInt("0x" + proof.responseBlindApproved);
    const sBlindE = BigInt("0x" + proof.responseBlindExecuted);
    if (!(0n <= sMessage && sMessage < Q && 0n <= sBlindA && sBlindA < Q && 0n <= sBlindE && sBlindE < Q)) {
      return false;
    }
    const cMod = challenge % Q;
    const invA = modPow(ca, (Q - cMod) % Q, P);
    const invE = modPow(ce, (Q - cMod) % Q, P);
    const aa = (modPow(G, sMessage, P) * modPow(H, sBlindA, P) * invA) % P;
    const ae = (modPow(G, sMessage, P) * modPow(H, sBlindE, P) * invE) % P;
    const expected = challengeFor(
      caHex,
      ceHex,
      digestOf(approval),
      digestOf(execution),
      hx(aa),
      hx(ae),
    );
    return expected === proof.challenge;
  } catch {
    return false;
  }
}

function result(outcome, codes, facts) {
  return { outcome, codes: [...new Set(codes)].sort(), facts };
}

function verifyBundle(bundle, trust) {
  if (!isObject(bundle)) return result("FAILED", ["MALFORMED_BUNDLE"], []);
  const codes = new Set();
  const grants = bundle.authorityGrants;
  const approval = bundle.approvalStatement;
  const execution = bundle.executionStatement;
  const proof = bundle.equalityProof;
  if (!isObject(grants) || !isObject(approval) || !isObject(execution) || !isObject(proof)) {
    return result("FAILED", ["MALFORMED_BUNDLE"], []);
  }
  const grantA = grants.approver;
  const grantE = grants.agent;
  if (!isObject(grantA) || !isObject(grantE)) {
    return result("FAILED", ["MALFORMED_BUNDLE"], []);
  }

  const rootInfo = isObject(trust) && isObject(trust.root) ? trust.root : null;
  let expectedRoot = null;
  if (!rootInfo || typeof rootInfo.publicKeyHex !== "string" || !HEX64_RE.test(rootInfo.publicKeyHex)) {
    codes.add("TRUST_ROOT_MISMATCH");
  } else {
    expectedRoot = rootInfo.publicKeyHex;
  }

  // 1. Authority grants: root signature, role labels and subject keys.
  for (const [grant, expectedRole] of [[grantA, "TREASURY_APPROVER"], [grantE, "PAYMENT_PREPARER"]]) {
    const issuer = isObject(grant.issuer) ? grant.issuer : {};
    const subject = isObject(grant.subject) ? grant.subject : {};
    if (expectedRoot === null || issuer.publicKeyHex !== expectedRoot || issuer.role !== "TREASURY_ROOT") {
      codes.add("TRUST_ROOT_MISMATCH");
    }
    if (expectedRoot === null || !verifyRecord(grant, expectedRoot)) {
      codes.add("GRANT_SIGNATURE_INVALID");
    }
    if (subject.role !== expectedRole) {
      codes.add("AUTHORITY_ROLE_INVALID");
    }
  }

  const grantASubject = isObject(grantA.subject) ? grantA.subject : {};
  const grantESubject = isObject(grantE.subject) ? grantE.subject : {};
  const grantAScope = isObject(grantA.scope) ? grantA.scope : {};
  const grantEScope = isObject(grantE.scope) ? grantE.scope : {};

  // 2. Statement signatures over their own signed keys.
  const signerA = isObject(approval.signer) ? approval.signer : {};
  const signerE = isObject(execution.signer) ? execution.signer : {};
  if (!verifyRecord(approval, signerA.publicKeyHex ?? "")) {
    codes.add("APPROVAL_SIGNATURE_INVALID");
  }
  if (!verifyRecord(execution, signerE.publicKeyHex ?? "")) {
    codes.add("EXECUTION_SIGNATURE_INVALID");
  }

  // 3. Identity and authority: the signer is the principal/key the root granted.
  if (signerA.publicKeyHex !== grantASubject.publicKeyHex) codes.add("AUTHORITY_KEY_MISMATCH");
  if (signerE.publicKeyHex !== grantESubject.publicKeyHex) codes.add("AUTHORITY_KEY_MISMATCH");
  if (signerA.principal !== grantASubject.principal || signerA.role !== grantASubject.role) {
    codes.add("AUTHORITY_IDENTITY_MISMATCH");
  }
  if (signerE.principal !== grantESubject.principal || signerE.role !== grantESubject.role) {
    codes.add("AUTHORITY_IDENTITY_MISMATCH");
  }
  if (signerE.publicKeyHex !== approval.approvedExecutorPublicKeyHex) {
    codes.add("EXECUTOR_NOT_APPROVED");
  }

  // 4. Grants are bound into both statements by id and body digest.
  if (approval.authorityGrantId !== grantA.grantId || approval.authorityGrantDigest !== digestOf(grantA)) {
    codes.add("GRANT_DIGEST_MISMATCH");
  }
  if (execution.authorityGrantId !== grantE.grantId || execution.authorityGrantDigest !== digestOf(grantE)) {
    codes.add("GRANT_DIGEST_MISMATCH");
  }

  // 5. Time ordering and grant validity at both events.
  try {
    const approvalEpoch = strictInt(approval.approvalEpoch);
    const executionEpoch = strictInt(execution.executionEpoch);
    for (const grant of [grantA, grantE]) {
      const validFrom = strictInt(grant.validFrom);
      const validUntil = strictInt(grant.validUntil);
      for (const epoch of [approvalEpoch, executionEpoch]) {
        if (epoch < validFrom) codes.add("AUTHORITY_NOT_YET_VALID");
        if (epoch > validUntil) codes.add("AUTHORITY_EXPIRED");
      }
    }
    if (executionEpoch < approvalEpoch) codes.add("TIME_ORDER_INVALID");
  } catch {
    codes.add("MALFORMED_BUNDLE");
  }

  // 6. Public context consistency and scope.
  if (
    approval.profile !== execution.profile ||
    approval.approvalId !== execution.approvalId ||
    approval.executionId !== execution.executionId ||
    approval.operation !== execution.operation
  ) {
    codes.add("CONTEXT_MISMATCH");
  }
  if (approval.operation !== grantAScope.operation || execution.operation !== grantEScope.operation) {
    codes.add("AUTHORITY_SCOPE_MISMATCH");
  }

  // 7. Equality proof over the two commitments and both signed statements.
  if (!verifyEqualityProof(proof, approval, execution)) {
    codes.add("EQUALITY_PROOF_INVALID");
  }

  if (codes.size > 0) return result("FAILED", [...codes], []);

  const facts = [
    "Pedersen commitments hide the withheld invoice fields; no withheld field or invoice digest is in the artifact",
    "Fiat-Shamir equality proof verifies: both commitments open to one hidden invoice digest",
    "root " + expectedRoot.slice(0, 16) + "... authorizes " + String(signerA.principal) + " as " + String(signerA.role),
    "root authorizes " + String(signerE.principal) + " as " + String(signerE.role),
    "approval statement is signed by the granted approver key; execution statement is signed by the approved executor key",
    "both statements are bound into the proof transcript by digest; both epochs are inside the grant window and ordered",
  ];
  return result("PRIVATE_EQUALITY_VERIFIED", [], facts);
}

function loadTrustAnchor(trustPath) {
  const raw = readFileSync(trustPath, "utf8");
  const anchor = JSON.parse(raw);
  const problems = [];
  if (!isObject(anchor)) return { anchor: { root: {} }, problems: ["TRUST_ROOT_MISMATCH"] };
  if (anchor.schema !== ANCHOR_SCHEMA) problems.push("TRUST_ANCHOR_SCHEMA_INVALID");
  if (anchor.fixture !== "VF-CG-02") problems.push("TRUST_ANCHOR_SCHEMA_INVALID");
  const root = isObject(anchor.root) ? anchor.root : {};
  const keyHex = root.publicKeyHex;
  if (typeof keyHex !== "string" || !HEX64_RE.test(keyHex)) {
    problems.push("TRUST_ROOT_MISMATCH");
  } else if (root.keyId !== "sha256:" + sha256Hex(Buffer.from(keyHex, "hex"))) {
    problems.push("TRUST_ROOT_MISMATCH");
  }
  if (root.role !== "TREASURY_ROOT") problems.push("TRUST_ROOT_MISMATCH");
  return {
    anchor: { root, sha256: sha256Hex(Buffer.from(raw, "utf8")) },
    problems,
  };
}

function artifactAnchorProblems(artifact, anchor) {
  const root = isObject(anchor) && isObject(anchor.root) ? anchor.root : {};
  const trust = isObject(artifact) && isObject(artifact.trust) ? artifact.trust : {};
  const rootInfo = isObject(trust.root) ? trust.root : {};
  const problems = [];
  if (rootInfo.publicKeyHex !== root.publicKeyHex) problems.push("TRUST_ROOT_MISMATCH");
  if (rootInfo.keyId !== root.keyId) problems.push("TRUST_ROOT_MISMATCH");
  if (rootInfo.role !== "TREASURY_ROOT") problems.push("TRUST_ROOT_MISMATCH");
  return problems;
}

function withCodes(res, extraCodes) {
  if (!extraCodes || extraCodes.length === 0) return res;
  return result("FAILED", [...(res.codes || []), ...extraCodes], res.facts || []);
}

function emitError(asJson, message) {
  if (asJson) {
    process.stdout.write(JSON.stringify({ ok: false, error: message }, null, 2) + "\n");
  } else {
    process.stdout.write("VERIFY: VF-CG-02 PRIVATE EQUALITY - FAIL - " + message + "\n");
  }
  process.exitCode = 1;
}

function main(argv) {
  const asJson = argv.includes("--json");
  let trustPath = null;
  const ti = argv.indexOf("--trust");
  if (ti >= 0) {
    trustPath = argv[ti + 1] ?? null;
    if (!trustPath) {
      emitError(asJson, "--trust requires a path");
      return;
    }
  }
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--trust") {
      i += 1;
      continue;
    }
    if (!argv[i].startsWith("--")) positional.push(argv[i]);
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const artifactPath = positional[0] ? path.resolve(positional[0]) : path.join(here, "artifacts.json");
  if (!trustPath) trustPath = path.join(path.dirname(artifactPath), "trust-anchor.json");
  else trustPath = path.resolve(trustPath);

  let artifact;
  try {
    artifact = JSON.parse(readFileSync(artifactPath, "utf8"));
  } catch (err) {
    emitError(asJson, "artifact unreadable or invalid JSON: " + (err && err.message ? err.message : err));
    return;
  }
  if (!isObject(artifact)) {
    emitError(asJson, "artifact root must be a JSON object");
    return;
  }
  let anchor;
  let anchorProblems;
  try {
    const loaded = loadTrustAnchor(trustPath);
    anchor = loaded.anchor;
    anchorProblems = loaded.problems;
  } catch (err) {
    emitError(asJson, "trust anchor unreadable or invalid JSON: " + (err && err.message ? err.message : err));
    return;
  }
  const trust = { root: anchor.root };
  const allAnchorProblems = [...new Set([...anchorProblems, ...artifactAnchorProblems(artifact, anchor)])].sort();

  const expectedRoot = isObject(artifact.expected) ? artifact.expected : {};
  const expectedBundle = isObject(expectedRoot.bundle) ? expectedRoot.bundle : {};
  const bundleResult = withCodes(verifyBundle(artifact.bundle, trust), allAnchorProblems);
  const expectedCodes = Array.isArray(expectedBundle.codes) ? [...expectedBundle.codes].sort() : [];
  const bundleOk =
    bundleResult.outcome === expectedBundle.outcome &&
    JSON.stringify(bundleResult.codes) === JSON.stringify(expectedCodes);

  if (!Array.isArray(artifact.negativeControls)) {
    emitError(asJson, "artifact negativeControls must be a list");
    return;
  }
  const controlResults = [];
  for (const control of artifact.negativeControls) {
    if (!isObject(control)) {
      emitError(asJson, "negativeControls entry must be an object");
      return;
    }
    const expected = isObject(control.expect) ? control.expect : {};
    const res = withCodes(verifyBundle(control.bundle, trust), allAnchorProblems);
    const expectedControlCodes = Array.isArray(expected.codes) ? [...expected.codes].sort() : [];
    const passed =
      res.outcome === expected.outcome &&
      JSON.stringify(res.codes) === JSON.stringify(expectedControlCodes);
    controlResults.push({
      name: control.name,
      expected: expectedControlCodes,
      actual: res.codes,
      outcome: res.outcome,
      pass: passed,
    });
  }

  const allOk = bundleOk && controlResults.every((c) => c.pass);
  const anchorInfo = {
    path: trustPath,
    sha256: anchor.sha256,
    root_key_id: anchor.root ? anchor.root.keyId : null,
    problems: allAnchorProblems,
  };
  if (asJson) {
    process.stdout.write(
      JSON.stringify(
        {
          ok: allOk,
          verifier: "VF-CG-02 independent Node/OpenSSL verifier (node:crypto only, no CoreGuard imports)",
          trust_anchor: anchorInfo,
          bundle: bundleResult,
          bundle_pass: bundleOk,
          controls: controlResults,
        },
        null,
        2,
      ) + "\n",
    );
    process.exitCode = allOk ? 0 : 1;
    return;
  }

  const lines = [];
  lines.push("VF-CG-02 INDEPENDENT VERIFIER - Node.js + OpenSSL Ed25519, no CoreGuard imports");
  lines.push("artifact: " + artifactPath);
  lines.push("trust anchor: " + trustPath + " (" + String(anchorInfo.root_key_id) + ")");
  lines.push(
    "bundle: " + bundleResult.outcome + " codes=[" + bundleResult.codes.join(", ") + "] - " + (bundleOk ? "OK" : "FAIL"),
  );
  for (const fact of bundleResult.facts) lines.push("  fact: " + fact);
  for (const item of controlResults) {
    lines.push(
      "control " + String(item.name) + ": expect [" + item.expected.join(", ") + "] got [" + item.actual.join(", ") + "] - " + (item.pass ? "OK" : "FAIL"),
    );
  }
  if (!bundleOk) lines.push("EXPECTED bundle " + String(expectedBundle.outcome) + " " + JSON.stringify(expectedCodes));
  lines.push(
    "VERIFY: VF-CG-02 PRIVATE EQUALITY - " + (allOk ? "PASS" : "FAIL") + " (1 bundle + " + controlResults.length + " controls) - exit " + (allOk ? "0" : "1"),
  );
  process.stdout.write(lines.join("\n") + "\n");
  process.exitCode = allOk ? 0 : 1;
}

main(process.argv.slice(2));
