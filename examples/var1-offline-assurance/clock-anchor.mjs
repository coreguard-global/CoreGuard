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
import {
  canonicalizeJcs,
  canonicalizeJcsText,
  parseJsonStrict,
  rawJwksDigest,
  jcsJwksDigest,
  sha256Hex,
  JWKS_RAW_DOMAIN_PREFIX,
  JWKS_JCS_DOMAIN_PREFIX,
} from "./rfc8785-jcs.mjs";
import { verifyBitcoinBlockHeader, verifyOtsAttestationChain } from "./ots-proof.mjs";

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
export const FIXTURE_ANCHOR_BLOCK_HEADER_SPEC = "CG-VAR1-BITCOIN-BLOCK-HEADER/1";
export const FIXTURE_ANCHOR_BLOCK_HEADER_PATH = path.join(HERE, "bitcoin-block-header-981385.json");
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

/**
 * Legacy helper retained for old callers. It only sorts keys and is NOT a
 * conformant RFC 8785 JCS implementation. Use `canonicalizeJcs` instead.
 */
export function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + stableStringify(value[key])).join(",") + "}";
}

/** SHA-256 over the RFC 8785 JCS canonical form of a JWKS value (`sha256:<hex>`). */
export function canonicalJwksDigest(jwks) {
  if (!jwks || typeof jwks !== "object") throw new TypeError("jwks must be an object");
  if (!Array.isArray(jwks.keys)) throw new TypeError("jwks.keys must be an array");
  return "sha256:" + sha256Hex(Buffer.from(canonicalizeJcs(jwks), "utf8"));
}

export const JWKS_SNAPSHOT_MANIFEST_SPEC = "CG-VAR1-JWKS-SNAPSHOT-ANCHOR/2";
export const JWKS_SNAPSHOT_RFC = "RFC 8785 (JCS)";
export const JWKS_RAW_DOMAIN = JWKS_RAW_DOMAIN_PREFIX;
export const JWKS_JCS_DOMAIN = JWKS_JCS_DOMAIN_PREFIX;

export {
  canonicalizeJcs,
  canonicalizeJcsText,
  parseJsonStrict,
  rawJwksDigest,
  jcsJwksDigest,
};

export function decodeBase64StrictBytes(value, label = "base64") {
  if (typeof value !== "string" || value.length === 0 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new TypeError(label + " is not valid base64");
  }
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) throw new TypeError(label + " is not canonical base64");
  return bytes;
}

function decodeUtf8Strict(bytes) {
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) throw new TypeError("bytes are not valid UTF-8");
  return text;
}

function resolveActiveKid(jwks, activeKid) {
  const keys = Array.isArray(jwks?.keys) ? jwks.keys : [];
  return (
    activeKid ??
    (keys.length ? keys.find((key) => key?.status !== "retired")?.kid ?? keys[0]?.kid : null)
  );
}

/**
 * Build the dual-digest JWKS snapshot manifest from the exact raw HTTP body.
 * The raw bytes and the RFC 8785 JCS UTF-8 bytes are both domain-separated, so
 * neither digest can be substituted for the other.
 */
export function buildJwksSnapshotManifest(rawBody, options = {}) {
  const rawBytes = Buffer.isBuffer(rawBody) || rawBody instanceof Uint8Array
    ? Buffer.from(rawBody)
    : Buffer.from(String(rawBody), "utf8");
  const rawText = decodeUtf8Strict(rawBytes);
  const jwks = parseJsonStrict(rawText);
  if (!jwks || typeof jwks !== "object" || Array.isArray(jwks) || !Array.isArray(jwks.keys)) {
    throw new TypeError("JWKS body must be a JSON object with a keys array");
  }
  const canonical = canonicalizeJcs(jwks);
  return {
    spec: JWKS_SNAPSHOT_MANIFEST_SPEC,
    rfc: JWKS_SNAPSHOT_RFC,
    domain_prefixes: { raw: JWKS_RAW_DOMAIN, jcs: JWKS_JCS_DOMAIN },
    raw_http_body_b64: rawBytes.toString("base64"),
    raw_http_body_bytes: rawBytes.length,
    raw_http_body_sha256: "sha256:" + sha256Hex(rawBytes),
    jcs_canonical_utf8_b64: Buffer.from(canonical, "utf8").toString("base64"),
    jcs_canonical_bytes: Buffer.byteLength(canonical, "utf8"),
    raw_digest: rawJwksDigest(rawBytes),
    jcs_digest: jcsJwksDigest(rawText),
    active_kid: options.activeKid ?? resolveActiveKid(jwks, null),
  };
}

/**
 * Verify a dual-digest JWKS manifest and, when evidence is supplied, both
 * same-slot clock anchors. The raw and JCS commitments must share one slot,
 * one pinned root and two different leaves. Key freshness closes only when
 * both digests are pinned and both anchors close under the pinned root.
 */
export function verifyJwksSnapshotManifest(manifest, options = {}) {
  const issues = [];
  if (!manifest || typeof manifest !== "object") {
    return { ok: false, issues: ["JWKS_MANIFEST_NOT_OBJECT"], closes_key_status_freshness: false };
  }
  if (manifest.spec !== JWKS_SNAPSHOT_MANIFEST_SPEC) issues.push("JWKS_MANIFEST_SPEC");
  if (manifest.rfc !== JWKS_SNAPSHOT_RFC) issues.push("JWKS_MANIFEST_RFC");
  if (manifest.domain_prefixes?.raw !== JWKS_RAW_DOMAIN) issues.push("JWKS_RAW_DOMAIN_PREFIX_MISMATCH");
  if (manifest.domain_prefixes?.jcs !== JWKS_JCS_DOMAIN) issues.push("JWKS_JCS_DOMAIN_PREFIX_MISMATCH");

  let rawBytes = null;
  let rawText = null;
  let jwks = null;
  let canonical = null;
  let rawBodyHash = null;
  let canonicalHash = null;
  let computedRawDigest = null;
  let computedJcsDigest = null;
  try {
    rawBytes = decodeBase64StrictBytes(manifest.raw_http_body_b64, "raw_http_body_b64");
    rawText = decodeUtf8Strict(rawBytes);
    rawBodyHash = "sha256:" + sha256Hex(rawBytes);
    jwks = parseJsonStrict(rawText);
    if (!jwks || typeof jwks !== "object" || Array.isArray(jwks) || !Array.isArray(jwks.keys)) {
      issues.push("JWKS_KEYS_ARRAY_MISSING");
    }
    canonical = canonicalizeJcs(jwks);
    canonicalHash = "sha256:" + sha256Hex(Buffer.from(canonical, "utf8"));
    computedRawDigest = rawJwksDigest(rawBytes);
    computedJcsDigest = jcsJwksDigest(rawText);
  } catch (error) {
    if (error?.code) issues.push(error.code);
    else issues.push("JWKS_RAW_BODY_INVALID");
  }

  if (computedRawDigest !== null) {
    if (manifest.raw_http_body_sha256 !== undefined && manifest.raw_http_body_sha256 !== rawBodyHash) {
      issues.push("JWKS_RAW_BODY_SHA256_MISMATCH");
    }
    if (manifest.raw_http_body_bytes !== undefined && manifest.raw_http_body_bytes !== rawBytes.length) {
      issues.push("JWKS_RAW_BODY_LENGTH_MISMATCH");
    }
    if (manifest.raw_digest !== computedRawDigest) issues.push("JWKS_RAW_DIGEST_MISMATCH");
    if (manifest.jcs_digest !== computedJcsDigest) issues.push("JWKS_JCS_DIGEST_MISMATCH");
    if (manifest.jcs_canonical_utf8_b64 !== undefined) {
      let claimedCanonical = null;
      try {
        claimedCanonical = decodeBase64StrictBytes(manifest.jcs_canonical_utf8_b64, "jcs_canonical_utf8_b64").toString("utf8");
      } catch {
        issues.push("JWKS_JCS_CANONICAL_B64_INVALID");
      }
      if (claimedCanonical !== null && claimedCanonical !== canonical) issues.push("JWKS_JCS_CANONICAL_MISMATCH");
    }
    if (manifest.jcs_canonical_bytes !== undefined && manifest.jcs_canonical_bytes !== Buffer.byteLength(canonical, "utf8")) {
      issues.push("JWKS_JCS_CANONICAL_LENGTH_MISMATCH");
    }
  } else {
    issues.push("JWKS_DIGEST_MISSING");
  }
  if (computedRawDigest !== null && computedRawDigest === computedJcsDigest) {
    issues.push("JWKS_DIGESTS_NOT_DOMAIN_SEPARATED");
  }

  const pinnedRawDigest = options.pinnedRawDigest ?? null;
  const pinnedJcsDigest = options.pinnedJcsDigest ?? null;
  let pinnedRawMatches = null;
  let pinnedJcsMatches = null;
  try {
    if (pinnedRawDigest !== null) {
      pinnedRawMatches = digestBytesHex(pinnedRawDigest) === digestBytesHex(computedRawDigest);
      if (!pinnedRawMatches) issues.push("JWKS_RAW_DIGEST_NOT_PINNED");
    }
  } catch {
    issues.push("PINNED_RAW_DIGEST_INVALID");
  }
  try {
    if (pinnedJcsDigest !== null) {
      pinnedJcsMatches = digestBytesHex(pinnedJcsDigest) === digestBytesHex(computedJcsDigest);
      if (!pinnedJcsMatches) issues.push("JWKS_JCS_DIGEST_NOT_PINNED");
    }
  } catch {
    issues.push("PINNED_JCS_DIGEST_INVALID");
  }

  const activeKid = manifest.active_kid ?? resolveActiveKid(jwks, null);
  const resolvedKid = resolveActiveKid(jwks, activeKid);
  const pinnedKid = options.pinnedKid ?? null;
  let keyPinned = pinnedKid === null;
  if (pinnedKid !== null) {
    if (resolvedKid !== pinnedKid) {
      issues.push("JWKS_ACTIVE_KID_NOT_PINNED");
      keyPinned = false;
    } else {
      const jwk = Array.isArray(jwks?.keys) ? jwks.keys.find((key) => key?.kid === resolvedKid) : null;
      if (!jwk) {
        issues.push("JWKS_KEY_NOT_FOUND");
        keyPinned = false;
      } else if (options.pinnedKeyX !== undefined && jwk.x !== options.pinnedKeyX) {
        issues.push("JWKS_KEY_VALUE_NOT_PINNED");
        keyPinned = false;
      } else {
        keyPinned = true;
      }
    }
  }

  const evidenceBundle = options.clockAnchorEvidence ?? manifest.clock_anchor_evidence ?? null;
  const pinnedRootHash = options.pinnedRootHash;
  let rawEvidenceResult = null;
  let jcsEvidenceResult = null;
  let rawAnchored = false;
  let jcsAnchored = false;
  let sameSlot = null;
  if (!evidenceBundle || typeof evidenceBundle !== "object") {
    issues.push("CLOCK_ANCHOR_EVIDENCE_MISSING");
  } else {
    const rawEvidence = evidenceBundle.raw ?? null;
    const jcsEvidence = evidenceBundle.jcs ?? null;
    if (!rawEvidence) issues.push("CLOCK_RAW_EVIDENCE_MISSING");
    if (!jcsEvidence) issues.push("CLOCK_JCS_EVIDENCE_MISSING");
    if (rawEvidence && computedRawDigest !== null) {
      rawEvidenceResult = verifyClockAnchorEvidence(rawEvidence, { bodyDigest: computedRawDigest, pinnedRootHash });
      if (!rawEvidenceResult.ok) issues.push(...rawEvidenceResult.issues.map((issue) => "CLOCK_RAW_" + issue));
      rawAnchored = rawEvidenceResult.closes_clock_anchor_missing === true;
    }
    if (jcsEvidence && computedJcsDigest !== null) {
      jcsEvidenceResult = verifyClockAnchorEvidence(jcsEvidence, { bodyDigest: computedJcsDigest, pinnedRootHash });
      if (!jcsEvidenceResult.ok) issues.push(...jcsEvidenceResult.issues.map((issue) => "CLOCK_JCS_" + issue));
      jcsAnchored = jcsEvidenceResult.closes_clock_anchor_missing === true;
    }
    if (rawEvidence && jcsEvidence) {
      const rawSlot = rawEvidence.slot_reference;
      const jcsSlot = jcsEvidence.slot_reference;
      sameSlot = rawSlot === jcsSlot;
      if (!sameSlot) issues.push("JWKS_RAW_JCS_SLOT_MISMATCH");
      if (evidenceBundle.same_slot !== undefined && evidenceBundle.same_slot !== rawSlot) {
        issues.push("JWKS_EVIDENCE_SAME_SLOT_MISMATCH");
      }
      if (options.sameSlotAs !== undefined && (rawSlot !== options.sameSlotAs || jcsSlot !== options.sameSlotAs)) {
        issues.push("SLOT_NOT_SAME_AS_BODY");
      }
      if (options.expectedSlot !== undefined && (rawSlot !== options.expectedSlot || jcsSlot !== options.expectedSlot)) {
        issues.push("SLOT_REFERENCE_MISMATCH");
      }
      if (String(rawEvidence.leaf_bytes_hex).toLowerCase() === String(jcsEvidence.leaf_bytes_hex).toLowerCase()) {
        issues.push("JWKS_RAW_JCS_LEAF_COLLISION");
      }
      if (String(rawEvidence.tree?.root_hash).toLowerCase() !== String(jcsEvidence.tree?.root_hash).toLowerCase()) {
        issues.push("JWKS_RAW_JCS_ROOT_MISMATCH");
      }
      if (rawEvidence.leaf_index === jcsEvidence.leaf_index) issues.push("JWKS_RAW_JCS_INDEX_COLLISION");
    }
  }

  const anchored = rawAnchored && jcsAnchored;
  const ok = issues.length === 0 && anchored;
  const closes =
    ok &&
    pinnedRootHash !== undefined &&
    pinnedRawDigest !== null &&
    pinnedJcsDigest !== null &&
    pinnedRawMatches === true &&
    pinnedJcsMatches === true &&
    pinnedKid !== null &&
    keyPinned === true &&
    sameSlot === true;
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
    ok,
    issues,
    spec: JWKS_SNAPSHOT_MANIFEST_SPEC,
    rfc: JWKS_SNAPSHOT_RFC,
    raw_http_body_sha256: rawBodyHash,
    raw_digest: computedRawDigest,
    jcs_canonical_sha256: canonicalHash,
    jcs_canonical_bytes: canonical === null ? null : Buffer.byteLength(canonical, "utf8"),
    jcs_digest: computedJcsDigest,
    active_kid: resolvedKid,
    pinned_raw_digest_matches: pinnedRawMatches,
    pinned_jcs_digest_matches: pinnedJcsMatches,
    key_pinned: keyPinned,
    same_slot: sameSlot,
    slot_reference: rawEvidenceResult?.slot_reference ?? null,
    raw_clock_anchor_status: rawEvidenceResult?.clock_anchor_status ?? "NOT_CHECKED",
    jcs_clock_anchor_status: jcsEvidenceResult?.clock_anchor_status ?? "NOT_CHECKED",
    raw_clock_anchor_closes: rawAnchored,
    jcs_clock_anchor_closes: jcsAnchored,
    closes_key_status_freshness: closes,
    key_status_freshness_status: closes
      ? "KEY_STATUS_ANCHORED_UNDER_PINNED_RAW_AND_JCS_SNAPSHOT"
      : anchored
        ? "KEY_NOT_PINNED_OR_DIGEST_MISMATCH"
        : "NOT_ANCHORED",
    remaining_gaps: remainingGaps,
    boundary:
      "The pinned raw and RFC 8785 JCS digests are both anchored under one pinned root in the same clock slot for this snapshot only. This proves which published JWKS bytes existed no later than slot T. It does not prove absence of silent compromise before revocation is published, identity or authority behind a key, later key rotation, or detect split-view equivocation without an independent party holding the root.",
  };
}

/**
 * Verify that a pinned JWKS snapshot digest was sealed in an external clock
 * slot, so key status can be bounded by a time the issuer does not control.
 *
 * Canonical input: `jwks`, `jwks_digest`, `clock_anchor_evidence`, `active_kid`.
 * Options: `pinnedDigest`, `pinnedRootHash`, `sameSlotAs`, `expectedSlot`,
 * `pinnedKid`, `pinnedKeyX`. Returns one verdict object.
 */
export function verifyJwksSnapshotAnchor(input = {}, options = {}) {
  const issues = [];
  const jwks = input?.jwks ?? null;
  let jwksDigest = input?.jwks_digest ?? null;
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

  if (jwksDigest !== null) {
    try {
      digestBytesHex(jwksDigest);
    } catch {
      issues.push("JWKS_DIGEST_INVALID");
    }
  } else {
    issues.push("JWKS_DIGEST_MISSING");
  }

  const pinnedDigest = options.pinnedDigest ?? null;
  let pinnedDigestMatches = null;
  if (pinnedDigest !== null) {
    try {
      pinnedDigestMatches = digestBytesHex(pinnedDigest) === digestBytesHex(jwksDigest);
      if (!pinnedDigestMatches) issues.push("JWKS_DIGEST_NOT_PINNED");
    } catch {
      issues.push("PINNED_DIGEST_INVALID");
    }
  }

  const keys = Array.isArray(jwks?.keys) ? jwks.keys : [];
  const activeKid = input?.active_kid ?? null;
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

  const evidence = input?.clock_anchor_evidence ?? null;
  const sameSlotAs = options.sameSlotAs ?? null;
  const expectedSlot = options.expectedSlot ?? null;
  let evidenceResult = null;
  if (!evidence) {
    issues.push("CLOCK_ANCHOR_EVIDENCE_MISSING");
  } else {
    evidenceResult = verifyClockAnchorEvidence(evidence, {
      bodyDigest: jwksDigest ?? undefined,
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
    pinnedDigest !== null &&
    pinnedDigestMatches === true &&
    pinnedKid !== null &&
    keyPinned === true;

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
 *
 * In addition to the RFC 6962 inclusion proof, it now parses every detached
 * OpenTimestamps proof, resolves the pending calendar commitment, walks the
 * calendar's upgrade proof to a Bitcoin block-header attestation, and checks
 * the attestation digest against the merkle root of the raw 80-byte Bitcoin
 * block header. No API flag is trusted as proof.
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
  let allChainsVerified = Array.isArray(attestations) && attestations.length > 0;
  let confirmedBitcoinChains = 0;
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
      const chain = verifyOtsAttestationChain({
        ots_b64: att.ots_b64,
        upgrade_b64: att.upgrade_b64,
        root_hex: expectedRoot,
        calendar: att.calendar,
      });
      if (!chain.ok) {
        allChainsVerified = false;
        issues.push(...chain.issues.map((issue) => "OTS_CHAIN_" + issue));
      }
      const declaredHeights = Array.isArray(att.bitcoin_heights) ? att.bitcoin_heights : [];
      if (chain.ok) {
        const backedHeight = chain.bitcoin_attestations.some((entry) => declaredHeights.includes(entry.height));
        if (!backedHeight) {
          issues.push("OTS_CHAIN_HEIGHT_NOT_IN_CAPTURE");
          allChainsVerified = false;
        }
        if (att.calendar && chain.calendar !== att.calendar) {
          issues.push("OTS_CHAIN_CALENDAR_MISMATCH");
          allChainsVerified = false;
        }
      }
      otsSummary.push({
        calendar: att.calendar ?? null,
        bytes: decoded.bytes?.length ?? null,
        digest_matches_root: digestMatches,
        chain_ok: chain.ok,
        pending_digest_hex: chain.pending_digest_hex,
        bitcoin_attestations: chain.bitcoin_attestations,
        bitcoin_heights: declaredHeights,
      });
    }
  }
  if (typeof proof.ots !== "string" || !attestations?.some((a) => a.ots_b64 === proof.ots)) {
    issues.push("PROOF_OTS_NOT_IN_ATTESTATIONS");
  }

  if (bitcoin.block_height !== expectedHeight) issues.push("BITCOIN_BLOCK_HEIGHT_MISMATCH");
  if (typeof bitcoin.block_hash !== "string" || !/^[0-9a-f]{64}$/i.test(bitcoin.block_hash)) issues.push("BITCOIN_BLOCK_HASH_INVALID");

  let blockHeader = options.blockHeader;
  if (blockHeader === undefined) {
    try {
      blockHeader = loadFixtureBlockHeader();
    } catch {
      blockHeader = null;
    }
  }
  let headerResult = null;
  if (!blockHeader || typeof blockHeader !== "object") {
    issues.push("BITCOIN_BLOCK_HEADER_MISSING");
  } else {
    if (blockHeader.spec !== FIXTURE_ANCHOR_BLOCK_HEADER_SPEC) issues.push("BITCOIN_BLOCK_HEADER_SPEC");
    if (blockHeader.height !== bitcoin.block_height) issues.push("BITCOIN_BLOCK_HEADER_HEIGHT_MISMATCH");
    if (blockHeader.block_hash !== bitcoin.block_hash) issues.push("BITCOIN_BLOCK_HEADER_HASH_MISMATCH");
    headerResult = verifyBitcoinBlockHeader({
      header_hex: blockHeader.header_hex,
      expected_hash: bitcoin.block_hash,
      expected_merkle_root_display_hex: blockHeader.merkle_root_display_hex,
      expected_time: bitcoin.block_time,
    });
    if (!headerResult.ok) issues.push(...headerResult.issues);
  }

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
      const chainSummary = otsSummary.find((summary) => summary.calendar === tx.calendar);
      if (chainSummary?.chain_ok) {
        const matching = chainSummary.bitcoin_attestations.filter(
          (entry) =>
            entry.height === bitcoin.block_height &&
            headerResult?.ok === true &&
            entry.digest_hex === headerResult.merkle_root_internal_hex,
        );
        if (matching.length === 0) issues.push("OTS_BITCOIN_CHAIN_NOT_IN_EXPECTED_BLOCK");
        else confirmedBitcoinChains += 1;
      }
    }
    txSummary.push({
      txid: tx.txid,
      calendar: tx.calendar,
      confirmed: tx.status?.confirmed === true,
      block_height: tx.status?.block_height ?? null,
    });
  }
  if (confirmedBitcoinChains < 2) issues.push("OTS_BITCOIN_CHAINS_INSUFFICIENT");

  if (options.live) {
    const live = options.live;
    if (live.ok !== true) issues.push("LIVE_BLOCKSTREAM_RECHECK_FAILED");
    else {
      if (live.block_hash !== bitcoin.block_hash) issues.push("LIVE_BLOCK_HASH_MISMATCH");
      if (live.block_height !== bitcoin.block_height) issues.push("LIVE_BLOCK_HEIGHT_MISMATCH");
      if (headerResult?.ok === true && live.header_merkle_root_internal_hex !== headerResult.merkle_root_internal_hex) {
        issues.push("LIVE_MERKLE_ROOT_MISMATCH");
      }
      const liveByTxid = new Map((live.transactions ?? []).map((tx) => [tx.txid, tx]));
      for (const tx of transactions) {
        const liveTx = liveByTxid.get(tx.txid);
        if (!liveTx || liveTx.confirmed !== true || liveTx.block_height !== bitcoin.block_height || liveTx.block_hash !== bitcoin.block_hash) {
          issues.push("LIVE_TX_STATUS_MISMATCH");
        }
      }
    }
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
    ots_proof_chain_verified: allChainsVerified,
    ots_bitcoin_chains_verified: confirmedBitcoinChains,
    ots_attestations: otsSummary,
    block_header: headerResult
      ? {
          verified: headerResult.ok,
          block_hash: headerResult.block_hash,
          merkle_root_internal_hex: headerResult.merkle_root_internal_hex,
          merkle_root_display_hex: headerResult.merkle_root_display_hex,
          block_time: headerResult.block_time,
        }
      : null,
    bitcoin: {
      block_height: bitcoin.block_height ?? null,
      block_hash: bitcoin.block_hash ?? null,
      block_time: bitcoin.block_time ?? null,
      transactions: txSummary,
    },
    live_recheck: options.live ?? null,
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
      "Closes CLOCK_ANCHOR_MISSING for this synthetic VAR/1 fixture body digest only. The leaf, RFC 6962 proof, full OTS proof tree, pending commitment, calendar upgrade proof, Bitcoin block-header merkle root and captured explorer confirmations are checked. This does not prove authority, policy, delivery or settlement.",
  };
}

export function loadFixtureAnchorCapture(file = FIXTURE_ANCHOR_CAPTURE_PATH) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function loadFixtureBlockHeader(file = FIXTURE_ANCHOR_BLOCK_HEADER_PATH) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/** Fetch fresh Blockstream evidence for the fixture block and calendar transactions. */
export async function fetchBlockstreamFixtureEvidence(capture, options = {}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("fetch is not available");
  const timeout = options.timeoutMs ?? 15000;
  const request = (url, asJson) =>
    fetchImpl(url, { signal: AbortSignal.timeout(timeout), headers: { accept: asJson ? "application/json" : "text/plain" } }).then(async (response) => {
      if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
      return asJson ? response.json() : (await response.text()).trim();
    });
  const height = capture.bitcoin?.block_height;
  const expectedHash = capture.bitcoin?.block_hash;
  if (!Number.isInteger(height) || typeof expectedHash !== "string") throw new Error("capture has no block height/hash");
  const base = "https://blockstream.info/api";
  const liveHeightHash = await request(`${base}/block-height/${height}`, false);
  const headerHex = await request(`${base}/block/${expectedHash}/header`, false);
  const blockJson = await request(`${base}/block/${expectedHash}`, true);
  const headerCheck = verifyBitcoinBlockHeader({
    header_hex: headerHex,
    expected_hash: expectedHash,
    expected_merkle_root_display_hex: blockJson.merkle_root,
    expected_time: blockJson.timestamp,
  });
  let ok =
    liveHeightHash === expectedHash &&
    blockJson.id === expectedHash &&
    blockJson.height === height &&
    headerCheck.ok === true;
  const transactions = [];
  for (const tx of capture.bitcoin?.transactions ?? []) {
    const status = await request(`${base}/tx/${tx.txid}/status`, true);
    const txOk = status.confirmed === true && status.block_height === height && status.block_hash === expectedHash;
    if (!txOk) ok = false;
    transactions.push({
      txid: tx.txid,
      calendar: tx.calendar ?? null,
      confirmed: status.confirmed === true,
      block_height: status.block_height ?? null,
      block_hash: status.block_hash ?? null,
      block_time: status.block_time ?? null,
      ok: txOk,
    });
  }
  return {
    ok,
    source: base,
    fetched_at: new Date().toISOString(),
    block_height: height,
    block_hash: expectedHash,
    header_hex: headerHex,
    header_merkle_root_internal_hex: headerCheck.merkle_root_internal_hex,
    header_merkle_root_display_hex: headerCheck.merkle_root_display_hex,
    api_merkle_root: blockJson.merkle_root,
    block_time: headerCheck.block_time,
    transactions,
  };
}

/** Verify the capture offline, then re-fetch the block header and transaction statuses live. */
export async function verifyFixtureAnchorLive(capture, options = {}) {
  const live = await fetchBlockstreamFixtureEvidence(capture, options);
  return computeFixtureAnchorVerdict(capture, { ...options, live });
}

async function main(argv) {
  const usageError = (message) => {
    process.stderr.write(
      "usage: clock-anchor.mjs --request [--write] | --verify-evidence <file> [--root <hex>] | --verify-fixture-anchor [file] [--live] | --verify-jwks-snapshot [file] [--root <hex>] [--digest <hex>] [--slot <slot>] [--same-slot <slot>] [--kid <kid>] [--key-x <x>] | --verify-jwks-manifest [file] [--root <hex>] [--raw-digest <hex>] [--jcs-digest <hex>] [--slot <slot>] [--same-slot <slot>] [--kid <kid>] [--key-x <x>]\n" +
        message +
        "\n",
    );
    return 2;
  };
  if (argv[0] === "--verify-jwks-manifest") {
    const hasFile = argv[1] && !argv[1].startsWith("--");
    const file = hasFile ? path.resolve(argv[1]) : null;
    let manifest = {};
    if (file) {
      try {
        manifest = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch (error) {
        return usageError("cannot read manifest: " + error.message);
      }
    }
    const options = {};
    const startIndex = hasFile ? 2 : 1;
    for (let i = startIndex; i < argv.length; i += 1) {
      const name = argv[i];
      const value = argv[i + 1];
      if (name === "--root") options.pinnedRootHash = value;
      else if (name === "--raw-digest") options.pinnedRawDigest = value;
      else if (name === "--jcs-digest") options.pinnedJcsDigest = value;
      else if (name === "--slot") options.expectedSlot = value;
      else if (name === "--same-slot") options.sameSlotAs = value;
      else if (name === "--kid") options.pinnedKid = value;
      else if (name === "--key-x") options.pinnedKeyX = value;
      else return usageError("unknown option: " + name);
      i += 1;
    }
    const result = verifyJwksSnapshotManifest(manifest, options);
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    return result.ok && result.closes_key_status_freshness ? 0 : 1;
  }
  if (argv[0] === "--verify-jwks-snapshot") {
    const hasFile = argv[1] && !argv[1].startsWith("--");
    const file = hasFile ? path.resolve(argv[1]) : null;
    let input = {};
    if (file) {
      try {
        input = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch (error) {
        return usageError("cannot read snapshot: " + error.message);
      }
    }
    const options = {};
    const startIndex = hasFile ? 2 : 1;
    for (let i = startIndex; i < argv.length; i += 1) {
      const name = argv[i];
      const value = argv[i + 1];
      if (name === "--root") options.pinnedRootHash = value;
      else if (name === "--digest") options.pinnedDigest = value;
      else if (name === "--slot") options.expectedSlot = value;
      else if (name === "--same-slot") options.sameSlotAs = value;
      else if (name === "--kid") options.pinnedKid = value;
      else if (name === "--key-x") options.pinnedKeyX = value;
      else return usageError("unknown option: " + name);
      i += 1;
    }
    const result = verifyJwksSnapshotAnchor(input, options);
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    return result.ok && result.closes_key_status_freshness ? 0 : 1;
  }
  if (argv[0] === "--verify-fixture-anchor") {
    let file = null;
    let live = false;
    for (const arg of argv.slice(1)) {
      if (arg === "--live") live = true;
      else if (arg.startsWith("--")) return usageError("unknown option: " + arg);
      else if (file !== null) return usageError("--verify-fixture-anchor accepts at most one file");
      else file = path.resolve(arg);
    }
    let capture;
    try {
      capture = loadFixtureAnchorCapture(file ?? FIXTURE_ANCHOR_CAPTURE_PATH);
    } catch (error) {
      return usageError("cannot read capture: " + error.message);
    }
    let result;
    if (live) {
      try {
        result = await verifyFixtureAnchorLive(capture);
      } catch (error) {
        return usageError("live Blockstream re-check failed: " + error.message);
      }
    } else {
      result = computeFixtureAnchorVerdict(capture);
    }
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
  process.exitCode = await main(process.argv.slice(2));
}
