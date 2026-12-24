#!/usr/bin/env node
/**
 * Offline verifier for the captured Metrecept public clock exhibit
 * (slot 20261222T23Z, external leaf index 0).
 *
 * This is a capture, not a live client. The verifier:
 *   1. recomputes SHA-256 of the exact EdDSA receipt JWS carried in the capture;
 *   2. verifies the EdDSA signature against the active key in the captured JWKS
 *      (kid M-PUkB...VrM), with the key value pinned in code;
 *   3. recomputes the external leaf with Metrecept's published leaf algorithm
 *      and checks the RFC 6962 inclusion proof to the single-leaf root;
 *   4. checks every OTS attestation header carries that root, and that the
 *      captured Bitcoin explorer status reports both calendar transactions
 *      confirmed in block 981250 under one block hash.
 *
 * It does not contact the network, read a wall clock or verify a Bitcoin block
 * header itself. The capture file names the source URLs; re-fetching them is a
 * separate live check.
 *
 * Usage:
 *   node examples/var1-offline-assurance/metrecept-exhibit.mjs
 *   node examples/var1-offline-assurance/metrecept-exhibit.mjs --verify-exhibit [file]
 *
 * Exit: 0 verified, 1 invalid, 2 usage/read error.
 */
import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { leafHash, verifyInclusionProof } from "../../ops/production/integrations/witness.mjs";
import { METRECEPT_EXTERNAL_LEAF_ALGO, providerExternalLeaf } from "./clock-anchor.mjs";

export const METRECEPT_EXHIBIT_SPEC = "CG-VAR1-METRECEPT-CLOCK-EXHIBIT/1";
export const METRECEPT_EXHIBIT_DIGEST = "a23783e0c7f8ff3cd1ccc85e33d69c212152f9c0ea6c816a72e48e46f35ff152";
export const METRECEPT_EXHIBIT_LEAF = "f09d99166d5a931315c314046064cecf47763ed3fd64f7448fb0c912b6489d26";
export const METRECEPT_EXHIBIT_ROOT = "78a57f4916b35e8dafaf02537e1db94a9fe8a63a8d3bcc15647a6ca2f62d975f";
export const METRECEPT_ACTIVE_KID = "M-PUkBdcJrORH_GeytXb4Tr-4dt9Ic1W-rmIPgDBVrM";
export const METRECEPT_ACTIVE_X = "W6EjwpbxNWAEaF46G2ov9EAF35vhgyKWdyTfkfhlO04";
export const METRECEPT_ACTIVE_SPKI_SHA256 = "ffcb07e1f4975a465b740ac549d1a573fcb03a2fe5663721652ebe562dcc87a6";
export const METRECEPT_BLOCK_HEIGHT = 981250;
export const METRECEPT_EXHIBIT_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "metrecept-clock-exhibit.json");

const OTS_MAGIC_HEX = "004f70656e54696d657374616d7073000050726f6f6600bf89e2e884e89294";
const OTHER_GAPS = [
  "ACCOUNTABLE_OWNER_NOT_ESTABLISHED",
  "KEY_STATUS_FRESHNESS_NOT_ESTABLISHED",
  "POLICY_EFFECTIVENESS_NOT_ESTABLISHED",
  "GLOBAL_SINGLE_USE_NOT_ESTABLISHED",
  "DELIVERY_AND_RAIL_SETTLEMENT_NOT_ESTABLISHED",
];

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const isHex64 = (value) => typeof value === "string" && /^[0-9a-f]{64}$/i.test(value);

function decodeOts(b64) {
  if (typeof b64 !== "string") return { error: "OTS_MISSING" };
  const bytes = Buffer.from(b64, "base64");
  if (bytes.length < 65) return { error: "OTS_TOO_SHORT" };
  if (bytes.subarray(0, 31).toString("hex") !== OTS_MAGIC_HEX) return { error: "OTS_MAGIC_INVALID" };
  if (bytes[31] !== 1 || bytes[32] !== 8) return { error: "OTS_VERSION_OR_HASH_OP_UNSUPPORTED" };
  return { bytes, digestHex: bytes.subarray(33, 65).toString("hex") };
}

/**
 * Verify a captured exhibit offline. `options` can pin expected values, but
 * defaults are the constants above; a capture with different values fails.
 */
export function computeMetreceptExhibitVerdict(exhibit, options = {}) {
  const issues = [];
  if (!exhibit || typeof exhibit !== "object") {
    return { ok: false, issues: ["EXHIBIT_NOT_OBJECT"], closes_clock_anchor_missing: false };
  }
  const expectedDigest = options.expectedDigest ?? METRECEPT_EXHIBIT_DIGEST;
  const expectedLeaf = options.expectedLeaf ?? METRECEPT_EXHIBIT_LEAF;
  const expectedRoot = options.expectedRoot ?? METRECEPT_EXHIBIT_ROOT;
  const expectedKid = options.expectedKid ?? METRECEPT_ACTIVE_KID;
  const expectedX = options.expectedKeyX ?? METRECEPT_ACTIVE_X;
  const expectedHeight = options.expectedBlockHeight ?? METRECEPT_BLOCK_HEIGHT;

  if (exhibit.spec !== METRECEPT_EXHIBIT_SPEC) issues.push("EXHIBIT_SPEC");
  if (exhibit.provider !== "Metrecept") issues.push("PROVIDER_MISMATCH");

  const receipt = exhibit.receipt ?? {};
  const inclusion = exhibit.inclusion ?? {};
  const proof = exhibit.proof ?? {};
  const jwks = exhibit.jwks ?? {};
  const bitcoin = exhibit.bitcoin ?? {};

  // 1. Exact receipt bytes and digest.
  let digest = null;
  let payload = null;
  let header = null;
  let signatureVerified = false;
  const jws = typeof receipt.jws_base64 === "string"
    ? Buffer.from(receipt.jws_base64, "base64").toString("ascii")
    : null;
  if (typeof jws !== "string" || jws.length === 0) {
    issues.push("RECEIPT_JWS_MISSING");
  } else {
    digest = sha256(Buffer.from(jws, "ascii"));
    if (digest !== expectedDigest) issues.push("RECEIPT_DIGEST_NOT_PINNED");
    if (receipt.sha256 !== digest) issues.push("RECEIPT_SHA256_FIELD_MISMATCH");
    if (inclusion.digest_sha256 !== digest) issues.push("INCLUSION_DIGEST_MISMATCH");
    const parts = jws.split(".");
    if (parts.length !== 3) {
      issues.push("RECEIPT_JWS_MALFORMED");
    } else {
      try {
        header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
        payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
      } catch {
        issues.push("RECEIPT_JWS_NOT_JSON");
      }
      if (header) {
        if (header.alg !== "EdDSA" || header.typ !== "metrecept-receipt+jws") issues.push("RECEIPT_HEADER_UNEXPECTED");
        if (header.kid !== expectedKid) issues.push("RECEIPT_KID_NOT_PINNED");
        if (receipt.parsed_header && JSON.stringify(receipt.parsed_header) !== JSON.stringify(header)) {
          issues.push("RECEIPT_PARSED_HEADER_MISMATCH");
        }
        if (receipt.payload && JSON.stringify(receipt.payload) !== JSON.stringify(payload)) {
          issues.push("RECEIPT_PAYLOAD_MISMATCH");
        }
        const keys = Array.isArray(jwks.keys) ? jwks.keys : [];
        const jwk = keys.find((k) => k.kid === header.kid);
        if (!jwk) {
          issues.push("JWKS_KEY_NOT_FOUND");
        } else {
          if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || jwk.alg !== "EdDSA") issues.push("JWKS_KEY_TYPE_UNEXPECTED");
          if (jwk.x !== expectedX) issues.push("JWKS_KEY_VALUE_NOT_PINNED");
          if (jwk.status === "retired") issues.push("JWKS_KEY_RETIRED");
          try {
            const publicKey = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: jwk.x }, format: "jwk" });
            const spkiSha = sha256(publicKey.export({ type: "spki", format: "der" }));
            if (spkiSha !== METRECEPT_ACTIVE_SPKI_SHA256) issues.push("JWKS_SPKI_NOT_PINNED");
            signatureVerified = verifySignature(null, Buffer.from(parts[0] + "." + parts[1], "ascii"), publicKey, Buffer.from(parts[2], "base64url"));
            if (!signatureVerified) issues.push("RECEIPT_SIGNATURE_INVALID");
          } catch {
            issues.push("JWKS_KEY_INVALID");
          }
        }
      }
    }
  }

  // 2. Leaf algorithm, inclusion proof and root.
  let leaf = null;
  let rootHash = inclusion.root_sha256 ?? null;
  let proofResult = null;
  if (digest) {
    leaf = providerExternalLeaf(digest);
    if (leaf !== expectedLeaf) issues.push("EXTERNAL_LEAF_NOT_PINNED");
    if (inclusion.leaf_sha256 !== leaf) issues.push("INCLUSION_LEAF_MISMATCH");
    if (inclusion.leaf_algo !== METRECEPT_EXTERNAL_LEAF_ALGO) issues.push("LEAF_ALGO_UNEXPECTED");
  }
  if (inclusion.leaf_type !== "external") issues.push("LEAF_TYPE_UNEXPECTED");
  if (inclusion.tree_algo !== "rfc6962-sha256") issues.push("INCLUSION_TREE_ALGO_UNEXPECTED");
  if (inclusion.included !== true) issues.push("INCLUSION_NOT_INCLUDED");
  if (inclusion.verified !== true) issues.push("INCLUSION_PROVIDER_NOT_VERIFIED");
  if (inclusion.status !== "committed") issues.push("INCLUSION_STATUS_NOT_COMMITTED");
  if (exhibit.slot_reference !== inclusion.slot) issues.push("SLOT_REFERENCE_MISMATCH");
  if (!Number.isInteger(inclusion.index) || inclusion.index < 0) issues.push("INCLUSION_INDEX_INVALID");
  if (!Number.isInteger(inclusion.leaf_count) || inclusion.leaf_count <= 0) issues.push("INCLUSION_LEAF_COUNT_INVALID");
  if (!Array.isArray(inclusion.proof)) issues.push("INCLUSION_PROOF_INVALID");
  if (!isHex64(rootHash)) issues.push("ROOT_HASH_INVALID");
  if (rootHash && rootHash !== expectedRoot) issues.push("ROOT_HASH_NOT_PINNED");

  if (proof.slot_id !== inclusion.slot) issues.push("PROOF_SLOT_MISMATCH");
  if (proof.leaf !== inclusion.leaf_sha256) issues.push("PROOF_LEAF_MISMATCH");
  if (proof.root !== inclusion.root_sha256) issues.push("PROOF_ROOT_MISMATCH");
  if (proof.tree_algo !== "rfc6962-sha256") issues.push("PROOF_TREE_ALGO_UNEXPECTED");
  if (proof.status !== "anchored") issues.push("PROOF_STATUS_NOT_ANCHORED");
  if (JSON.stringify(proof.path) !== JSON.stringify(inclusion.proof)) issues.push("PROOF_PATH_MISMATCH");

  if (leaf && rootHash && !issues.some((i) => /INCLUSION_(INDEX|LEAF_COUNT|PROOF)_/.test(i))) {
    proofResult = verifyInclusionProof({
      leaf,
      leafIndex: inclusion.index,
      treeSize: inclusion.leaf_count,
      rootHash,
      proof: inclusion.proof,
    });
    if (!proofResult.ok) issues.push(...proofResult.issues);
  }

  // 3. OpenTimestamps proofs commit to the same root.
  const attestations = inclusion.commitment?.attestations;
  const otsSummary = [];
  let allOtsMatch = Array.isArray(attestations) && attestations.length > 0;
  if (inclusion.commitment?.method !== "opentimestamps") issues.push("COMMITMENT_METHOD_UNEXPECTED");
  if (inclusion.commitment?.digest_sha256 !== rootHash) issues.push("COMMITMENT_DIGEST_MISMATCH");
  if (inclusion.commitment?.status !== "bitcoin") issues.push("COMMITMENT_STATUS_NOT_BITCOIN");
  if (!Array.isArray(attestations) || attestations.length === 0) {
    issues.push("OTS_ATTESTATIONS_MISSING");
  } else {
    for (const [index, attestation] of attestations.entries()) {
      const decoded = decodeOts(attestation.ots_b64);
      let digestMatches = false;
      if (decoded.error) {
        issues.push(decoded.error);
      } else {
        digestMatches = decoded.digestHex === rootHash;
        if (!digestMatches) issues.push("OTS_DIGEST_NOT_ROOT");
        if (attestation.bytes !== decoded.bytes.length) issues.push("OTS_BYTES_LENGTH_MISMATCH");
        allOtsMatch &&= digestMatches;
      }
      otsSummary.push({
        calendar: attestation.calendar ?? null,
        bytes: decoded.bytes?.length ?? null,
        digest_matches_root: digestMatches,
        bitcoin_heights: Array.isArray(attestation.bitcoin_heights) ? attestation.bitcoin_heights : [],
      });
    }
  }
  if (typeof proof.ots !== "string" || !attestations?.some((a) => a.ots_b64 === proof.ots)) {
    issues.push("PROOF_OTS_NOT_IN_ATTESTATIONS");
  }

  // 4. Captured Bitcoin explorer status and calendar transaction links.
  if (bitcoin.block_height !== expectedHeight) issues.push("BITCOIN_BLOCK_HEIGHT_MISMATCH");
  if (!isHex64(bitcoin.block_hash)) issues.push("BITCOIN_BLOCK_HASH_INVALID");
  const transactions = Array.isArray(bitcoin.transactions) ? bitcoin.transactions : [];
  if (transactions.length < 2) issues.push("BITCOIN_TRANSACTIONS_MISSING");
  const txSummary = [];
  for (const tx of transactions) {
    if (!isHex64(tx.txid)) issues.push("BITCOIN_TXID_INVALID");
    if (tx.status?.confirmed !== true) issues.push("BITCOIN_TX_NOT_CONFIRMED");
    if (tx.status?.block_height !== bitcoin.block_height) issues.push("BITCOIN_TX_HEIGHT_MISMATCH");
    if (tx.status?.block_hash !== bitcoin.block_hash) issues.push("BITCOIN_TX_BLOCK_HASH_MISMATCH");
    const att = attestations?.find((a) => a.calendar === tx.calendar);
    if (!att) issues.push("BITCOIN_CALENDAR_ATTESTATION_MISSING");
    else {
      if (!Array.isArray(att.bitcoin_heights) || !att.bitcoin_heights.includes(bitcoin.block_height)) {
        issues.push("OTS_ATTESTATION_HEIGHT_MISMATCH");
      }
      if (typeof att.calendar_reason !== "string" || !att.calendar_reason.includes(tx.txid)) {
        issues.push("OTS_CALENDAR_TX_MISMATCH");
      }
    }
    txSummary.push({
      txid: tx.txid,
      calendar: tx.calendar,
      confirmed: tx.status?.confirmed === true,
      block_height: tx.status?.block_height ?? null,
    });
  }

  const ok = issues.length === 0;
  return {
    ok,
    issues,
    spec: METRECEPT_EXHIBIT_SPEC,
    subject_digest_sha256: digest,
    leaf_encoding: METRECEPT_EXTERNAL_LEAF_ALGO,
    leaf_sha256: leaf,
    rfc6962_leaf_hash: leaf ? leafHash(leaf) : null,
    root_sha256: rootHash,
    eddsa_signature_verified: signatureVerified,
    receipt_kid: header?.kid ?? null,
    receipt_kind: payload?.kind ?? null,
    receipt_admit: payload?.admit ?? null,
    receipt_synthetic: payload?.synthetic === true,
    synthetic_reason: payload?.synthetic_reason ?? null,
    slot_reference: inclusion.slot ?? null,
    leaf_index: inclusion.index ?? null,
    tree_size: inclusion.leaf_count ?? null,
    inclusion_proof_verified: proofResult?.ok === true,
    ots_digest_matches_root: allOtsMatch,
    ots_attestations: otsSummary,
    bitcoin: {
      block_height: bitcoin.block_height ?? null,
      block_hash: bitcoin.block_hash ?? null,
      block_time: bitcoin.block_time ?? null,
      transactions: txSummary,
    },
    closes_clock_anchor_missing: ok,
    clock_anchor_status: ok ? "EXTERNALLY_ANCHORED_OTS_AND_BITCOIN_EXHIBIT" : "NOT_ANCHORED",
    remaining_gaps: ok ? OTHER_GAPS : ["CLOCK_ANCHOR_MISSING", ...OTHER_GAPS],
    boundary:
      "This closes CLOCK_ANCHOR_MISSING for provider-owned synthetic demo receipt a23783e0... only. Offline checks cover the captured bytes, signature, leaf, inclusion proof, OTS root commitment and captured explorer status. Bitcoin block-header verification and live re-fetch are separate; authority, policy, delivery and settlement remain unproven, and the exhibit is not a CoreGuard or production-payment record.",
  };
}

export function loadMetreceptExhibit(file = METRECEPT_EXHIBIT_PATH) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function main(argv) {
  const usage = (msg) => {
    process.stderr.write("usage: metrecept-exhibit.mjs [--verify-exhibit [file]]\n" + msg + "\n");
    return 2;
  };
  let file = METRECEPT_EXHIBIT_PATH;
  if (argv.length > 0) {
    if (argv[0] !== "--verify-exhibit" || argv.length > 2) return usage("unknown arguments");
    if (argv[1]) file = path.resolve(argv[1]);
  }
  let exhibit;
  try {
    exhibit = loadMetreceptExhibit(file);
  } catch (error) {
    return usage("cannot read exhibit: " + error.message);
  }
  const result = computeMetreceptExhibitVerdict(exhibit);
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  return result.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
