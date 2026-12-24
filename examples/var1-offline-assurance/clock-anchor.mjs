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

function main(argv) {
  const usageError = (message) => {
    process.stderr.write(
      "usage: clock-anchor.mjs --request [--write] | --verify-evidence <file> [--root <hex>]\n" +
        message +
        "\n",
    );
    return 2;
  };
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
