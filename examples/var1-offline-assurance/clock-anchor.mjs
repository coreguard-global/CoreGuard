#!/usr/bin/env node
/**
 * Offline clock-anchor request and inclusion-proof verifier for the VAR/1
 * synthetic fixture.
 *
 * The baseline names CLOCK_ANCHOR_MISSING because offline verification has no
 * independent now. An external append-only Merkle clock can close that gap for
 * one record by committing its body digest as a leaf and returning the slot
 * reference plus an inclusion proof. This module:
 *
 *   1. builds the exact leaf request (raw 32-byte body digest, RFC 6962 leaf
 *      hash) without calling any endpoint or holding any credential;
 *   2. verifies an RFC 6962 inclusion proof returned by a provider against an
 *      expected body digest, receipt id and (optionally) a pinned root hash;
 *   3. reports whether CLOCK_ANCHOR_MISSING closes for this record ONLY, and
 *      leaves every other named gap open.
 *
 * It does not verify a provider's signed tree head or root trust. Without a
 * pinned root hash the proof is proof-consistent only; root trust is the
 * external provider's layer, not an offline property of these bytes.
 *
 * Usage:
 *   node examples/var1-offline-assurance/clock-anchor.mjs --request --write  # write committed request JSON
 *   node examples/var1-offline-assurance/clock-anchor.mjs --request          # print request
 *   node examples/var1-offline-assurance/clock-anchor.mjs --verify-evidence <file> [--root <hex>]
 *
 * Exit: 0 verified, 1 invalid, 2 usage/read error.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { leafHash, verifyInclusionProof } from "../../ops/production/integrations/witness.mjs";
import { VAR1_RECEIPT_ID } from "./assurance.mjs";

export const CLOCK_ANCHOR_REQUEST_SPEC = "CG-VAR1-CLOCK-ANCHOR-REQUEST/1";
export const METRECEPT_EXTERNAL_LEAF_PREFIX = "metrecept-clock-external-leaf/v1";
export const METRECEPT_EXTERNAL_LEAF_ALGO = "sha256('metrecept-clock-external-leaf/v1' || digest32)";
export const CLOCK_ANCHOR_EVIDENCE_SPEC = "CG-VAR1-CLOCK-ANCHOR-EVIDENCE/1";
export const ANCHORED_BODY_DIGEST =
  "sha256:ac271dbc5681d2a719f22fc248efe0df89fe8cfb86df526e35291b21ad4cef90";
export const ANCHORED_LEAF_BYTES_HEX =
  "ac271dbc5681d2a719f22fc248efe0df89fe8cfb86df526e35291b21ad4cef90";
export const ANCHORED_PROVIDER_LEAF_HEX = providerExternalLeaf(ANCHORED_LEAF_BYTES_HEX);

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const CLOCK_ANCHOR_REQUEST_PATH = path.join(HERE, "clock-anchor-request.json");
export const FIXTURE_ANCHOR_CAPTURE_SPEC = "CG-VAR1-METRECEPT-FIXTURE-ANCHOR/1";
export const FIXTURE_ANCHOR_CAPTURE_PATH = path.join(HERE, "clock-anchor-evidence-20261224T02Z.json");
export const FIXTURE_ANCHOR_SLOT = "20261224T02Z";
export const FIXTURE_ANCHOR_ROOT = "efca21082edbe4474732dbfcfda595f75a3387253525cad80632e8e241513674";
export const FIXTURE_ANCHOR_BLOCK_HEIGHT = 981385;
const FIXTURE_ANCHOR_OTS_MAGIC = "004f70656e54696d657374616d7073000050726f6f6600bf89e2e884e89294";

/** Strip `sha256:` or return a 32-byte lowercase hex digest; throw on bad shape. */
export function digestBytesHex(value) {
  if (typeof value !== "string") throw new TypeError("digest must be a string");
  const raw = value.startsWith("sha256:") ? value.slice("sha256:".length) : value;
  if (!/^[0-9a-f]{64}$/i.test(raw)) throw new TypeError("digest must be 64 hex characters");
  return raw.toLowerCase();
}

/** Metrecept external leaf value: SHA-256("metrecept-clock-external-leaf/v1" || digest32). */
export function providerExternalLeaf(digestHex) {
  const raw = digestBytesHex(digestHex);
  return createHash("sha256")
    .update(Buffer.concat([Buffer.from(METRECEPT_EXTERNAL_LEAF_PREFIX, "ascii"), Buffer.from(raw, "hex")]))
    .digest("hex");
}

export function buildClockAnchorRequest() {
  return {
    spec: CLOCK_ANCHOR_REQUEST_SPEC,
    provider_example: "Metrecept public Merkle clock (authenticated leaf endpoint)",
    record: {
      profile: "VAR/1",
      receipt_id: VAR1_RECEIPT_ID,
      body_digest: ANCHORED_BODY_DIGEST,
    },
    leaf: {
      description:
        "Metrecept external leaf: SHA-256('metrecept-clock-external-leaf/v1' || raw 32-byte digest), then RFC 6962 tree leaf hash SHA-256(0x00 || leaf). Confirmed against the live 20261222T23Z exhibit.",
      subject_digest_hex: ANCHORED_LEAF_BYTES_HEX,
      leaf_encoding: METRECEPT_EXTERNAL_LEAF_ALGO,
      leaf_bytes_hex: ANCHORED_PROVIDER_LEAF_HEX,
      rfc6962_leaf_hash: leafHash(ANCHORED_PROVIDER_LEAF_HEX),
    },
    expected_response_fields: {
      evidence_spec: CLOCK_ANCHOR_EVIDENCE_SPEC,
      required: [
        "slot_reference",
        "subject_body_digest",
        "leaf_bytes_hex",
        "tree.tree_size",
        "tree.root_hash",
        "leaf_index",
        "inclusion_proof",
        "anchored_at",
      ],
      signed_tree_head: "Supply the provider's signed tree head or pinned root hash separately; this verifier does not invent a signature format.",
    },
    closes_for_this_record_only: [
      "CLOCK_ANCHOR_MISSING",
    ],
    remains_open: [
      "ACCOUNTABLE_OWNER_NOT_ESTABLISHED",
      "KEY_STATUS_FRESHNESS_NOT_ESTABLISHED",
      "POLICY_EFFECTIVENESS_NOT_ESTABLISHED",
      "GLOBAL_SINGLE_USE_NOT_ESTABLISHED",
      "DELIVERY_AND_RAIL_SETTLEMENT_NOT_ESTABLISHED",
    ],
    constraints: [
      "No credential is stored in this repository or request.",
      "The real leaf endpoint is authenticated; sealing is pending a scoped key or provider-run pilot.",
      "The leaf value uses Metrecept's published domain prefix; tree inclusion uses RFC 6962 SHA-256(0x00 || leaf).",
      "Inclusion proves the leaf was in a tree with that root; it does not prove delivery, authority or policy.",
    ],
  };
}

/**
 * Verify an inclusion proof returned for the fixture body digest.
 * `options.pinnedRootHash` is the provider root the verifier already trusts
 * (obtained out-of-band from a signed tree head or provider agreement).
 */
export function verifyClockAnchorEvidence(evidence, options = {}) {
  const issues = [];
  const expectedBodyDigest = options.bodyDigest ?? ANCHORED_BODY_DIGEST;
  const expectedReceiptId = options.receiptId ?? VAR1_RECEIPT_ID;
  if (!evidence || typeof evidence !== "object") {
    return { ok: false, issues: ["EVIDENCE_NOT_OBJECT"], closes_clock_anchor_missing: false };
  }
  if (evidence.spec !== CLOCK_ANCHOR_EVIDENCE_SPEC) issues.push("EVIDENCE_SPEC");
  if (evidence.subject_body_digest !== expectedBodyDigest) issues.push("SUBJECT_BODY_DIGEST_MISMATCH");
  if (evidence.receipt_id !== undefined && evidence.receipt_id !== expectedReceiptId) issues.push("RECEIPT_ID_MISMATCH");
  if (typeof evidence.slot_reference !== "string" || evidence.slot_reference.length === 0) {
    issues.push("SLOT_REFERENCE_MISSING");
  }
  if (typeof evidence.anchored_at !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(evidence.anchored_at)) {
    issues.push("ANCHORED_AT_MISSING_OR_INVALID");
  }
  let leafBytesHex = null;
  try {
    leafBytesHex = providerExternalLeaf(expectedBodyDigest);
  } catch {
    issues.push("EXPECTED_BODY_DIGEST_INVALID");
  }
  if (leafBytesHex && digestBytesHex(evidence.leaf_bytes_hex ?? "") !== leafBytesHex) {
    issues.push("LEAF_BYTES_DO_NOT_MATCH_BODY_DIGEST");
  }

  const treeSize = evidence.tree?.tree_size;
  const rootHash = evidence.tree?.root_hash;
  const leafIndex = evidence.leaf_index;
  const proof = evidence.inclusion_proof;
  let proofResult = null;
  if (!Number.isInteger(treeSize) || treeSize <= 0) issues.push("TREE_SIZE_INVALID");
  if (typeof rootHash !== "string" || !/^[0-9a-f]{64}$/i.test(rootHash)) issues.push("ROOT_HASH_INVALID");
  if (!Number.isInteger(leafIndex) || leafIndex < 0) issues.push("LEAF_INDEX_INVALID");
  if (!Array.isArray(proof)) issues.push("INCLUSION_PROOF_INVALID");
  if (issues.length === 0) {
    proofResult = verifyInclusionProof({
      leaf: leafBytesHex,
      leafIndex,
      treeSize,
      rootHash,
      proof,
    });
    if (!proofResult.ok) issues.push(...proofResult.issues);
  }

  const normalizedRoot = typeof rootHash === "string" ? rootHash.toLowerCase() : null;
  let pinnedRootMatches = null;
  if (options.pinnedRootHash !== undefined && options.pinnedRootHash !== null) {
    const pinned = String(options.pinnedRootHash).toLowerCase();
    pinnedRootMatches = normalizedRoot === pinned;
    if (!pinnedRootMatches) issues.push("ROOT_HASH_NOT_PINNED");
  }
  const ok = issues.length === 0;
  const anchoredUnderPinnedRoot = ok && pinnedRootMatches === true;
  return {
    ok,
    issues,
    spec: CLOCK_ANCHOR_EVIDENCE_SPEC,
    subject_body_digest: expectedBodyDigest,
    leaf_bytes_hex: leafBytesHex,
    computed_leaf_hash: leafBytesHex ? leafHash(leafBytesHex) : null,
    slot_reference: evidence.slot_reference ?? null,
    anchored_at: evidence.anchored_at ?? null,
    tree_size: treeSize ?? null,
    root_hash: normalizedRoot,
    pinned_root_matches: pinnedRootMatches,
    inclusion_proof_verified: ok,
    closes_clock_anchor_missing: anchoredUnderPinnedRoot,
    clock_anchor_status: anchoredUnderPinnedRoot
      ? "EXTERNALLY_ANCHORED_UNDER_PINNED_PROVIDER_ROOT"
      : ok
        ? "INCLUSION_PROOF_CONSISTENT_ROOT_NOT_PINNED"
        : "NOT_ANCHORED",
    remaining_gaps: anchoredUnderPinnedRoot
      ? [
          "ACCOUNTABLE_OWNER_NOT_ESTABLISHED",
          "KEY_STATUS_FRESHNESS_NOT_ESTABLISHED",
          "POLICY_EFFECTIVENESS_NOT_ESTABLISHED",
          "GLOBAL_SINGLE_USE_NOT_ESTABLISHED",
          "DELIVERY_AND_RAIL_SETTLEMENT_NOT_ESTABLISHED",
        ]
      : [
          "CLOCK_ANCHOR_MISSING",
          "ACCOUNTABLE_OWNER_NOT_ESTABLISHED",
          "KEY_STATUS_FRESHNESS_NOT_ESTABLISHED",
          "POLICY_EFFECTIVENESS_NOT_ESTABLISHED",
          "GLOBAL_SINGLE_USE_NOT_ESTABLISHED",
          "DELIVERY_AND_RAIL_SETTLEMENT_NOT_ESTABLISHED",
        ],
    boundary:
      "Inclusion in an external tree proves the leaf was committed under that root. The leaf value is SHA-256('metrecept-clock-external-leaf/v1' || raw digest32) and the tree is RFC 6962. Root trust, the provider's accountable signature and the clock value come from the external provider; delivery, authority and policy remain unproven.",
  };
}

export const JWKS_SNAPSHOT_SPEC = "CG-VAR1-JWKS-SNAPSHOT-ANCHOR/1";

/** Stable JSON: sorted keys, so the same JWKS bytes always digest the same way. */
export function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + stableStringify(value[key])).join(",") + "}";
}

/** SHA-256 over the canonical form of a JWKS response (returns `sha256:<hex>`). */
export function canonicalJwksDigest(jwks) {
  if (!jwks || typeof jwks !== "object") throw new TypeError("jwks must be an object");
  if (!Array.isArray(jwks.keys)) throw new TypeError("jwks.keys must be an array");
  return "sha256:" + createHash("sha256").update(stableStringify(jwks), "utf8").digest("hex");
}

/**
 * Verify that a pinned JWKS snapshot digest was sealed in an external clock
 * slot, so key status can be bounded by a time the issuer does not control.
 *
 * `input` may carry `jwks` (the response), `jwks_digest` (its pinned digest),
 * `clock_anchor_evidence` (a clock-anchor evidence object for that digest) and
 * `active_kid`. `options` pins the expected digest, root, slot, kid and key
 * value. Returns a verdict; it never contacts the network or reads a clock.
 */
export function verifyJwksSnapshotAnchor(input = {}, options = {}) {
  const issues = [];
  const jwks = input?.jwks ?? input?.jwks_snapshot ?? input?.snapshot ?? input?.keyring_snapshot ?? null;
  let jwksDigest =
    input?.jwks_digest ??
    input?.snapshot_digest ??
    input?.subject_jwks_digest ??
    options.jwksDigest ??
    options.expectedDigest ??
    null;
  if (jwksDigest !== null && typeof jwksDigest === "string" && !jwksDigest.startsWith("sha256:")) {
    jwksDigest = "sha256:" + jwksDigest;
  }
  if (jwksDigest === null && jwks) {
    try {
      jwksDigest = canonicalJwksDigest(jwks);
    } catch {
      issues.push("JWKS_SNAPSHOT_INVALID");
    }
  }

  let jwksDigestHex = null;
  if (jwksDigest !== null) {
    try {
      jwksDigestHex = digestBytesHex(jwksDigest);
    } catch {
      issues.push("JWKS_DIGEST_INVALID");
    }
  } else {
    issues.push("JWKS_DIGEST_MISSING");
  }

  const pinnedDigest = options.pinnedDigest ?? options.pinnedJwksDigest ?? null;
  let pinnedDigestMatches = null;
  if (pinnedDigest !== null) {
    try {
      pinnedDigestMatches = digestBytesHex(pinnedDigest) === jwksDigestHex;
      if (!pinnedDigestMatches) issues.push("JWKS_DIGEST_NOT_PINNED");
    } catch {
      issues.push("PINNED_DIGEST_INVALID");
    }
  }

  const keys = Array.isArray(jwks?.keys) ? jwks.keys : [];
  const activeKid = input?.active_kid ?? input?.kid ?? options.activeKid ?? null;
  const resolvedKid =
    activeKid ??
    (keys.length ? keys.find((key) => key?.status !== "retired")?.kid ?? keys[0]?.kid : null);
  const pinnedKid = options.pinnedKid ?? null;
  let keyPinned = pinnedKid === null;
  if (pinnedKid !== null) {
    if (resolvedKid !== pinnedKid) {
      issues.push("JWKS_ACTIVE_KID_NOT_PINNED");
      keyPinned = false;
    } else {
      const jwk = keys.find((key) => key?.kid === resolvedKid);
      if (!jwk) {
        issues.push("JWKS_KEY_NOT_FOUND");
        keyPinned = false;
      } else {
        if (options.pinnedKeyX !== undefined && jwk.x !== options.pinnedKeyX) {
          issues.push("JWKS_KEY_VALUE_NOT_PINNED");
          keyPinned = false;
        } else {
          keyPinned = true;
        }
      }
    }
  }

  const evidence =
    input?.clock_anchor_evidence ??
    input?.evidence ??
    (input && typeof input.spec === "string" && input.subject_body_digest !== undefined ? input : null);
  const sameSlotAs = options.sameSlotAs ?? options.bodySlot ?? null;
  const expectedSlot = options.expectedSlot ?? null;
  let evidenceResult = null;
  if (!evidence) {
    issues.push("CLOCK_ANCHOR_EVIDENCE_MISSING");
  } else {
    evidenceResult = verifyClockAnchorEvidence(evidence, {
      bodyDigest: jwksDigest ?? undefined,
      receiptId: options.receiptId,
      pinnedRootHash: options.pinnedRootHash,
    });
    if (!evidenceResult.ok) issues.push(...evidenceResult.issues.map((issue) => "CLOCK_" + issue));
    if (sameSlotAs !== null && evidence.slot_reference !== sameSlotAs) issues.push("SLOT_NOT_SAME_AS_BODY");
    if (expectedSlot !== null && evidence.slot_reference !== expectedSlot) issues.push("SLOT_REFERENCE_MISMATCH");
  }

  const anchored = evidenceResult?.closes_clock_anchor_missing === true;
  const closes =
    issues.length === 0 &&
    anchored &&
    (pinnedDigest === null || pinnedDigestMatches === true) &&
    (pinnedKid === null || keyPinned);

  const remainingGaps = closes
    ? [
        "ACCOUNTABLE_OWNER_NOT_ESTABLISHED",
        "CLOCK_ANCHOR_MISSING",
        "POLICY_EFFECTIVENESS_NOT_ESTABLISHED",
        "GLOBAL_SINGLE_USE_NOT_ESTABLISHED",
        "DELIVERY_AND_RAIL_SETTLEMENT_NOT_ESTABLISHED",
      ]
    : [
        "ACCOUNTABLE_OWNER_NOT_ESTABLISHED",
        "CLOCK_ANCHOR_MISSING",
        "KEY_STATUS_FRESHNESS_NOT_ESTABLISHED",
        "POLICY_EFFECTIVENESS_NOT_ESTABLISHED",
        "GLOBAL_SINGLE_USE_NOT_ESTABLISHED",
        "DELIVERY_AND_RAIL_SETTLEMENT_NOT_ESTABLISHED",
      ];

  return {
    ok: issues.length === 0 && anchored,
    issues,
    spec: JWKS_SNAPSHOT_SPEC,
    jwks_digest: jwksDigest,
    jwks_digest_hex: jwksDigestHex,
    active_kid: resolvedKid,
    pinned_digest_matches: pinnedDigestMatches,
    key_pinned: keyPinned,
    slot_reference: evidence?.slot_reference ?? null,
    clock_anchor_status: evidenceResult?.clock_anchor_status ?? "NOT_CHECKED",
    closes_key_status_freshness: closes,
    key_status_freshness_status: closes
      ? "KEY_STATUS_ANCHORED_UNDER_PINNED_SNAPSHOT"
      : anchored
        ? "KEY_NOT_PINNED_OR_DIGEST_MISMATCH"
        : "NOT_ANCHORED",
    remaining_gaps: remainingGaps,
    boundary:
      "A pinned JWKS snapshot sealed under an external clock bounds key status for that snapshot only. Revocation or key changes after the snapshot remain unknown, and the digest proves the snapshot bytes, not the identity or authority behind the key.",
  };
}

export const verifyKeyStatusFreshness = verifyJwksSnapshotAnchor;
export const computeJwksSnapshotVerdict = verifyJwksSnapshotAnchor;
export const checkJwksSnapshotAnchor = verifyJwksSnapshotAnchor;

function decodeFixtureOts(b64) {
  if (typeof b64 !== "string") return { error: "OTS_MISSING" };
  const bytes = Buffer.from(b64, "base64");
  if (bytes.length < 65) return { error: "OTS_TOO_SHORT" };
  if (bytes.subarray(0, 31).toString("hex") !== FIXTURE_ANCHOR_OTS_MAGIC) return { error: "OTS_MAGIC_INVALID" };
  if (bytes[31] !== 1 || bytes[32] !== 8) return { error: "OTS_VERSION_OR_HASH_OP_UNSUPPORTED" };
  return { bytes, digestHex: bytes.subarray(33, 65).toString("hex") };
}

/**
 * Verify a captured Metrecept inclusion/proof response for the synthetic VAR/1
 * fixture (slot 20261224T02Z, leaf index 0). Offline: no network or wall clock.
 */
export function computeFixtureAnchorVerdict(capture, options = {}) {
  const issues = [];
  if (!capture || typeof capture !== "object") {
    return { ok: false, issues: ["CAPTURE_NOT_OBJECT"], closes_clock_anchor_missing: false };
  }
  const expectedSlot = options.expectedSlot ?? FIXTURE_ANCHOR_SLOT;
  const expectedHeight = options.expectedBlockHeight ?? FIXTURE_ANCHOR_BLOCK_HEIGHT;
  const expectedRoot = options.expectedRoot ?? FIXTURE_ANCHOR_ROOT;
  const expectedBodyDigest = ANCHORED_BODY_DIGEST;
  const expectedLeaf = ANCHORED_PROVIDER_LEAF_HEX;
  const inclusion = capture.inclusion ?? {};
  const proof = capture.proof ?? {};
  const bitcoin = capture.bitcoin ?? {};

  if (capture.spec !== FIXTURE_ANCHOR_CAPTURE_SPEC) issues.push("CAPTURE_SPEC");
  if (capture.provider !== "Metrecept") issues.push("PROVIDER_MISMATCH");
  if (capture.subject?.body_digest !== expectedBodyDigest) issues.push("SUBJECT_BODY_DIGEST_MISMATCH");
  if (capture.subject?.receipt_id !== VAR1_RECEIPT_ID) issues.push("RECEIPT_ID_MISMATCH");
  if (inclusion.digest_sha256 !== digestBytesHex(expectedBodyDigest)) issues.push("INCLUSION_DIGEST_MISMATCH");
  if (inclusion.leaf_type !== "external") issues.push("LEAF_TYPE_UNEXPECTED");
  if (inclusion.leaf_algo !== METRECEPT_EXTERNAL_LEAF_ALGO) issues.push("LEAF_ALGO_UNEXPECTED");
  if (inclusion.tree_algo !== "rfc6962-sha256") issues.push("INCLUSION_TREE_ALGO_UNEXPECTED");
  if (inclusion.included !== true) issues.push("INCLUSION_NOT_INCLUDED");
  if (inclusion.status !== "committed") issues.push("INCLUSION_STATUS_NOT_COMMITTED");
  if (inclusion.leaf_sha256 !== expectedLeaf) issues.push("INCLUSION_LEAF_MISMATCH");
  if (inclusion.root_sha256 !== expectedRoot) issues.push("ROOT_HASH_NOT_PINNED");
  if (capture.slot_reference !== expectedSlot) issues.push("SLOT_REFERENCE_MISMATCH");
  if (inclusion.slot !== expectedSlot) issues.push("INCLUSION_SLOT_MISMATCH");
  if (proof.slot_id !== expectedSlot) issues.push("PROOF_SLOT_MISMATCH");
  if (proof.leaf !== inclusion.leaf_sha256) issues.push("PROOF_LEAF_MISMATCH");
  if (proof.root !== inclusion.root_sha256) issues.push("PROOF_ROOT_MISMATCH");
  if (proof.tree_algo !== "rfc6962-sha256") issues.push("PROOF_TREE_ALGO_UNEXPECTED");
  if (proof.status !== "anchored") issues.push("PROOF_STATUS_NOT_ANCHORED");
  if (JSON.stringify(proof.path) !== JSON.stringify(inclusion.proof)) issues.push("PROOF_PATH_MISMATCH");
  if (!Number.isInteger(inclusion.index) || inclusion.index < 0) issues.push("INCLUSION_INDEX_INVALID");
  if (!Number.isInteger(inclusion.leaf_count) || inclusion.leaf_count <= 0) issues.push("INCLUSION_LEAF_COUNT_INVALID");
  if (!Array.isArray(inclusion.proof)) issues.push("INCLUSION_PROOF_INVALID");

  const computedRoot = leafHash(expectedLeaf);
  if (computedRoot !== expectedRoot) issues.push("EXPECTED_ROOT_NOT_LEAF_HASH");
  let proofResult = null;
  if (!issues.some((i) => /INCLUSION_(INDEX|LEAF_COUNT|PROOF)_/.test(i))) {
    proofResult = verifyInclusionProof({
      leaf: expectedLeaf,
      leafIndex: inclusion.index,
      treeSize: inclusion.leaf_count,
      rootHash: expectedRoot,
      proof: inclusion.proof,
    });
    if (!proofResult.ok) issues.push(...proofResult.issues);
  }

  if (inclusion.commitment?.method !== "opentimestamps") issues.push("COMMITMENT_METHOD_UNEXPECTED");
  if (inclusion.commitment?.digest_sha256 !== expectedRoot) issues.push("COMMITMENT_DIGEST_MISMATCH");
  if (inclusion.commitment?.status !== "bitcoin") issues.push("COMMITMENT_STATUS_NOT_BITCOIN");
  const attestations = inclusion.commitment?.attestations;
  const otsSummary = [];
  let allOtsMatch = Array.isArray(attestations) && attestations.length > 0;
  if (!Array.isArray(attestations) || attestations.length === 0) {
    issues.push("OTS_ATTESTATIONS_MISSING");
  } else {
    for (const att of attestations) {
      const decoded = decodeFixtureOts(att.ots_b64);
      let digestMatches = false;
      if (decoded.error) issues.push(decoded.error);
      else {
        digestMatches = decoded.digestHex === expectedRoot;
        if (!digestMatches) issues.push("OTS_DIGEST_NOT_ROOT");
        if (att.bytes !== decoded.bytes.length) issues.push("OTS_BYTES_LENGTH_MISMATCH");
        allOtsMatch &&= digestMatches;
      }
      otsSummary.push({
        calendar: att.calendar ?? null,
        bytes: decoded.bytes?.length ?? null,
        digest_matches_root: digestMatches,
        bitcoin_heights: Array.isArray(att.bitcoin_heights) ? att.bitcoin_heights : [],
      });
    }
  }
  if (typeof proof.ots !== "string" || !attestations?.some((a) => a.ots_b64 === proof.ots)) {
    issues.push("PROOF_OTS_NOT_IN_ATTESTATIONS");
  }

  if (bitcoin.block_height !== expectedHeight) issues.push("BITCOIN_BLOCK_HEIGHT_MISMATCH");
  if (typeof bitcoin.block_hash !== "string" || !/^[0-9a-f]{64}$/i.test(bitcoin.block_hash)) issues.push("BITCOIN_BLOCK_HASH_INVALID");
  const transactions = Array.isArray(bitcoin.transactions) ? bitcoin.transactions : [];
  if (transactions.length < 2) issues.push("BITCOIN_TRANSACTIONS_MISSING");
  const txSummary = [];
  for (const tx of transactions) {
    if (typeof tx.txid !== "string" || !/^[0-9a-f]{64}$/i.test(tx.txid)) issues.push("BITCOIN_TXID_INVALID");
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
    spec: FIXTURE_ANCHOR_CAPTURE_SPEC,
    subject_body_digest: expectedBodyDigest,
    subject_digest_sha256: digestBytesHex(expectedBodyDigest),
    leaf_encoding: METRECEPT_EXTERNAL_LEAF_ALGO,
    leaf_sha256: expectedLeaf,
    rfc6962_leaf_hash: computedRoot,
    root_sha256: expectedRoot,
    slot_reference: expectedSlot,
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
    clock_anchor_status: ok ? "EXTERNALLY_ANCHORED_OTS_AND_BITCOIN_FIXTURE" : "NOT_ANCHORED",
    remaining_gaps: ok
      ? [
          "ACCOUNTABLE_OWNER_NOT_ESTABLISHED",
          "KEY_STATUS_FRESHNESS_NOT_ESTABLISHED",
          "POLICY_EFFECTIVENESS_NOT_ESTABLISHED",
          "GLOBAL_SINGLE_USE_NOT_ESTABLISHED",
          "DELIVERY_AND_RAIL_SETTLEMENT_NOT_ESTABLISHED",
        ]
      : [
          "CLOCK_ANCHOR_MISSING",
          "ACCOUNTABLE_OWNER_NOT_ESTABLISHED",
          "KEY_STATUS_FRESHNESS_NOT_ESTABLISHED",
          "POLICY_EFFECTIVENESS_NOT_ESTABLISHED",
          "GLOBAL_SINGLE_USE_NOT_ESTABLISHED",
          "DELIVERY_AND_RAIL_SETTLEMENT_NOT_ESTABLISHED",
        ],
    boundary:
      "Closes CLOCK_ANCHOR_MISSING for the synthetic VAR/1 fixture body digest only. The leaf, proof, OTS root commitment and captured explorer confirmations are checked offline; Bitcoin block-header validation and live re-fetch are separate, and authority, policy, delivery and settlement remain unproven.",
  };
}

export function loadFixtureAnchorCapture(file = FIXTURE_ANCHOR_CAPTURE_PATH) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function main(argv) {
  const usageError = (message) => {
    process.stderr.write(
      "usage: clock-anchor.mjs --request [--write] | --verify-evidence <file> [--root <hex>] | --verify-fixture-anchor [file] | --verify-jwks-snapshot [file]\n" +
        message +
        "\n",
    );
    return 2;
  };
  if (argv[0] === "--verify-jwks-snapshot") {
    if (argv.length > 2 && !argv.includes("--root") && !argv.includes("--digest") && !argv.includes("--slot") && !argv.includes("--same-slot") && !argv.includes("--kid") && !argv.includes("--key-x")) {
      return usageError("--verify-jwks-snapshot accepts optional file plus options");
    }
    const fileToken = argv[1] && !argv[1].startsWith("--") ? argv[1] : null;
    const file = fileToken ? path.resolve(fileToken) : null;
    let input;
    if (file) {
      try {
        input = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch (error) {
        return usageError("cannot read snapshot: " + error.message);
      }
    } else {
      input = {};
    }
    const getOption = (name) => {
      const idx = argv.indexOf(name);
      return idx >= 0 ? argv[idx + 1] : null;
    };
    const options = {};
    const root = getOption("--root");
    if (root) options.pinnedRootHash = root;
    const digest = getOption("--digest");
    if (digest) options.pinnedDigest = digest;
    const slot = getOption("--slot");
    if (slot) options.expectedSlot = slot;
    const sameSlot = getOption("--same-slot");
    if (sameSlot) options.sameSlotAs = sameSlot;
    const kid = getOption("--kid");
    if (kid) options.pinnedKid = kid;
    const keyX = getOption("--key-x");
    if (keyX) options.pinnedKeyX = keyX;
    const result = verifyJwksSnapshotAnchor(input, options);
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    return result.ok && result.closes_key_status_freshness ? 0 : 1;
  }
  if (argv[0] === "--verify-fixture-anchor") {
    if (argv.length > 2) return usageError("--verify-fixture-anchor accepts optional file");
    const file = argv[1] ? path.resolve(argv[1]) : FIXTURE_ANCHOR_CAPTURE_PATH;
    let capture;
    try {
      capture = loadFixtureAnchorCapture(file);
    } catch (error) {
      return usageError("cannot read capture: " + error.message);
    }
    const result = computeFixtureAnchorVerdict(capture);
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    return result.ok ? 0 : 1;
  }
  if (argv.includes("--request")) {
    if (argv.length === 1 || (argv.length === 2 && argv.includes("--write"))) {
      const request = buildClockAnchorRequest();
      const text = JSON.stringify(request, null, 2) + "\n";
      if (argv.includes("--write")) {
        fs.writeFileSync(CLOCK_ANCHOR_REQUEST_PATH, text);
        process.stdout.write("wrote " + path.relative(process.cwd(), CLOCK_ANCHOR_REQUEST_PATH) + "\n");
      } else {
        process.stdout.write(text);
      }
      return 0;
    }
    return usageError("--request accepts only optional --write");
  }
  const verifyIdx = argv.indexOf("--verify-evidence");
  if (verifyIdx >= 0) {
    const evidencePath = argv[verifyIdx + 1];
    if (!evidencePath) return usageError("--verify-evidence needs a path");
    const rootIdx = argv.indexOf("--root");
    let pinnedRoot = null;
    if (rootIdx >= 0) {
      pinnedRoot = argv[rootIdx + 1];
      if (!pinnedRoot) return usageError("--root needs a 64-hex root hash");
    }
    let evidence;
    try {
      evidence = JSON.parse(fs.readFileSync(path.resolve(evidencePath), "utf8"));
    } catch (error) {
      return usageError("cannot read evidence: " + error.message);
    }
    const result = verifyClockAnchorEvidence(evidence, { pinnedRootHash: pinnedRoot });
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    return result.ok ? 0 : 1;
  }
  return usageError("no action selected");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
