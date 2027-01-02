#!/usr/bin/env node
/**
 * digest-basis.mjs — CG-ACP-340-DIGEST-BASIS/1.
 *
 * Makes the digest representation explicit on every row, so a reviewer can see
 * which hash a mismatch belongs to without reading the classifier source.
 *
 * ACP #340 `evidence.record_digest` is SHA-256 over the exact carried octets
 * (`exact-wire-bytes`). A proof over a canonical body hashes the RFC 8785 JCS
 * form (`jcs-canonical-json`). An HTTP body after `Content-Encoding` removal is
 * a third form (`complete-body-after-content-decoding`). All three can be
 * correct answers to different questions for the same bytes; the same digest
 * read under the wrong representation is a mismatch at a named scope.
 *
 * Each row names its representation and prints the byte count beside the hash.
 * A row with no representation name returns `representation_missing` rather
 * than guessing. An unknown name returns `representation_unsupported`; neither
 * hashes anything.
 *
 * Also carries a synthetic unsigned fixture whose execution record has a real
 * `refId` chain (`fixtures/refid-chain`): VAR/1 §8 resolves it, so the in-scope
 * path is exercised on a chain, not only on the synthetic boundary rows.
 *
 * A separate signed companion (`chain-export-signed.json`) keeps the same two
 * records and adds throwaway TEST-key Ed25519 record signatures over the raw
 * 32-byte record hash plus an export proof over JCS(body without proof).
 * Signature rows are checked in a separate section and never stand in for the
 * link digest: a valid signature does not show that a receiver held the cited
 * digest, and a matching digest does not show a signature is valid.
 *
 * Offline and deterministic. No network, no clock, no gate, no settlement.
 * VERIFIED != SAFE; PASS != SAFE.
 */
import { createHash, verify as edVerify } from "node:crypto";
import { gunzipSync, gzipSync, inflateSync } from "node:zlib";
import fs from "node:fs";
import path from "node:path";

import { canonicalize } from "../../packages/canonical/index.js";
import { recordFields, recordHash, resolveNachweisExport } from "../../packages/agent-commerce/profiles/nachweis-v1.mjs";
import { PROKURA_FIXTURE_DIR, didKeyEd25519 } from "./prokura-interop.mjs";
import { classifyRecord } from "./link-scope.mjs";

export const DIGEST_BASIS_SPEC = "CG-ACP-340-DIGEST-BASIS/1";
export const DIGEST_BASIS_BOUNDARY =
  "Offline digest-representation rows and one synthetic unsigned refId-chain fixture with a signed companion. Signature rows check a throwaway test key pinned in the fixture only. No network, no clock, no gate, no delivery, no settlement. A representation label names what was hashed; it does not prove the record's claim. VERIFIED != SAFE; PASS != SAFE.";
export const SIGNATURE_BOUNDARY =
  "Synthetic fixture signatures only, against a throwaway test key pinned in the vector. No key validity window, rotation, revocation, mandate credential, gate, delivery, settlement, network or clock check. A valid signature does not show that evidence.record_digest matches what a receiver held, and a matching link digest does not show a signature is valid. VERIFIED != SAFE; PASS != SAFE.";

export const CHAIN_FIXTURE_DIR = "examples/acp-evidence-link/fixtures/refid-chain";
export const SIGNED_CHAIN_FIXTURE_FILE = "chain-export-signed.json";
export const SIGNED_CHAIN_VECTOR_FILE = "vector-refid-chain-signed.json";
export const REPRESENTATIONS = Object.freeze([
  "exact-wire-bytes",
  "jcs-canonical-json",
  "complete-body-after-content-decoding",
]);

const asBuffer = (bytes) => (Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes));
const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const bareDid = (value) => (typeof value === "string" ? value.split("#")[0] : value);

/** SHA-256 over exact bytes, as sha256:<64 lowercase hex>. */
export function sha256Digest(bytes) {
  return "sha256:" + sha256Hex(asBuffer(bytes));
}

/**
 * Turn received bytes into the bytes a named representation asks for.
 * Returns `{ ok: false, reason }` instead of hashing when the representation
 * cannot be produced from what is actually received.
 */
export function representationBytes({ representation, bytes, contentEncoding = null }) {
  const raw = asBuffer(bytes);
  if (representation === "exact-wire-bytes") {
    return { ok: true, input: "received_octets", bytes: raw, content_encoding_applied: null };
  }
  if (representation === "jcs-canonical-json") {
    let parsed;
    try {
      parsed = JSON.parse(raw.toString("utf8"));
    } catch {
      return { ok: false, input: "rfc8785_of_parsed_json", bytes: null, reason: "json_unreadable_for_jcs" };
    }
    try {
      const canonical = canonicalize(parsed);
      return {
        ok: true,
        input: "rfc8785_of_parsed_json",
        bytes: Buffer.from(canonical, "utf8"),
        content_encoding_applied: null,
      };
    } catch {
      return { ok: false, input: "rfc8785_of_parsed_json", bytes: null, reason: "jcs_canonicalization_failed" };
    }
  }
  if (representation === "complete-body-after-content-decoding") {
    const enc = typeof contentEncoding === "string" ? contentEncoding.trim().toLowerCase() : "";
    try {
      if (enc === "" || enc === "identity") {
        return { ok: true, input: "identity_body", bytes: raw, content_encoding_applied: "identity" };
      }
      if (enc === "gzip" || enc === "x-gzip") {
        return { ok: true, input: "gzip_decoded_body", bytes: gunzipSync(raw), content_encoding_applied: "gzip" };
      }
      if (enc === "deflate") {
        return { ok: true, input: "deflate_decoded_body", bytes: inflateSync(raw), content_encoding_applied: "deflate" };
      }
      return { ok: false, input: `content_encoding:${enc}`, bytes: null, reason: "content_encoding_unsupported" };
    } catch {
      return { ok: false, input: `content_encoding:${enc}`, bytes: null, reason: "content_decoding_failed" };
    }
  }
  return { ok: false, input: null, bytes: null, reason: "representation_unsupported" };
}

/**
 * Verify one digest row. `row` is `{ scope, representation, digest,
 * contentEncoding? }`. The result always carries scope, representation,
 * received_bytes, bytes_hashed (beside computed_digest), and the verdict.
 * Missing or unknown representation names never hash anything.
 */
export function digestRow(row, bytes) {
  const raw = asBuffer(bytes);
  const representation = typeof row?.representation === "string" ? row.representation.trim() : "";
  const cited = typeof row?.digest === "string" ? row.digest : null;
  const base = {
    spec: DIGEST_BASIS_SPEC,
    scope: row?.scope ?? null,
    representation: representation || null,
    cited_digest: cited,
    received_bytes: raw.length,
    bytes_hashed: null,
    input: null,
    content_encoding_applied: null,
    computed_digest: null,
    verdict: null,
    ok: false,
    reason: null,
  };
  if (!representation) {
    return { ...base, verdict: "representation_missing", reason: "row_does_not_name_the_representation_it_hashed" };
  }
  if (!REPRESENTATIONS.includes(representation)) {
    return { ...base, verdict: "representation_unsupported", reason: "not_one_of_the_named_representations" };
  }
  if (cited === null) {
    return { ...base, verdict: "digest_missing", reason: "row_does_not_cite_a_digest" };
  }
  const got = representationBytes({ representation, bytes: raw, contentEncoding: row?.contentEncoding ?? null });
  if (!got.ok) {
    return { ...base, input: got.input, verdict: "representation_unavailable", reason: got.reason };
  }
  const computed = sha256Digest(got.bytes);
  const match = computed === cited;
  return {
    ...base,
    input: got.input,
    content_encoding_applied: got.content_encoding_applied,
    bytes_hashed: got.bytes.length,
    computed_digest: computed,
    verdict: match ? "match" : "digest_mismatch",
    ok: match,
    reason: match ? null : "digest_differs_under_the_named_representation",
  };
}

/**
 * The profile-internal record hash, with the same treatment: SHA-256 over the
 * RFC 8785 JCS form of the profile field array, with a byte count beside the
 * hash. This is a different digest from the carried `evidence.record_digest`
 * even though both can be called "the record hash".
 */
export function internalRecordHashRow(record, scope) {
  const array = [
    record.prevHash ?? null,
    record.intent ?? null,
    record.decision ?? null,
    record.reasons ?? null,
    record.railRef ?? null,
    record.createdAt ?? null,
    recordFields(record),
  ];
  const bytes = Buffer.from(canonicalize(array), "utf8");
  const computed = sha256Digest(bytes);
  const stored = typeof record.hash === "string" ? "sha256:" + record.hash : null;
  return {
    spec: DIGEST_BASIS_SPEC,
    scope,
    representation: "jcs-canonical-json",
    input: "profile_field_array",
    bytes_hashed: bytes.length,
    computed_digest: computed,
    stored_record_hash: stored,
    verdict: stored !== null && computed === stored ? "match" : "digest_mismatch",
    ok: stored !== null && computed === stored,
  };
}

/**
 * Verify the record/export signature posture of a chain export, separately from
 * the link digest. No signature field, server key or export proof is treated as
 * a claim: that case returns `NOT_CLAIMED` with `ok: null`, never `VALID`.
 *
 * A signature counts as verified only under a key pinned separately from the
 * bytes being checked. A caller supplying `pinnedServer` MUST also supply
 * `pinSource: { kind, sha256 }` naming the separate artifact the pin came from.
 * A pin taken from the record or export bytes themselves (a same-bytes sha256,
 * or kind `same_bytes`, `record`, `export` or `checked_bytes`) reports
 * `KEY_NOT_PINNED` with `key_pin: "NOT_SEPARATE"`, never `VALID`, even when the
 * key value matches the export's `server` did:key. Signatures are verified over
 * the raw 32-byte record `hash` and the export proof over JCS(body without
 * proof). The fixture key is a throwaway TEST key; this checks no validity
 * window, rotation, revocation, mandate credential or gate.
 */
export function verifyChainSignaturePosture(input, { pinnedServer = null, pinSource = null } = {}) {
  const bytes = asBuffer(input);
  const checkedSha256 = sha256Hex(bytes);
  const base = {
    spec: DIGEST_BASIS_SPEC,
    signature_claimed: false,
    claimed: { server: false, record_signatures: 0, export_proof: false },
    server: null,
    pinned_server: pinnedServer ?? null,
    pin_source: null,
    pin_separate_from_checked_bytes: null,
    key_mode: "synthetic_test_key_only",
    key_pin: "NOT_CHECKED",
    key_pin_ok: null,
    key_pin_matches_server: null,
    checks_run: false,
    checks: {
      server_key_parse: false,
      key_pinned: null,
      pin_separate_from_checked_bytes: null,
      record_hash: false,
      record_signature: false,
      export_proof: false,
      proof_key_matches_server: false,
    },
    record_signatures: [],
    export_proof: {
      present: false,
      valid: false,
      verification_method_matches_server: null,
      message: "jcs_body_without_proof",
      message_bytes: null,
    },
    status: "NOT_CLAIMED",
    ok: null,
    issues: [],
    boundary: SIGNATURE_BOUNDARY,
  };
  let doc;
  try {
    doc = JSON.parse(bytes.toString("utf8"));
  } catch {
    return { ...base, status: "INVALID", ok: false, issues: ["EXPORT_JSON_INVALID"] };
  }
  if (!isObj(doc)) {
    return { ...base, status: "INVALID", ok: false, issues: ["EXPORT_NOT_OBJECT"] };
  }
  const records = Array.isArray(doc.records) ? doc.records.filter(isObj) : [];
  const hasServer = typeof doc.server === "string" && doc.server.length > 0;
  const recordSignatures = records.filter((r) => typeof r.signature === "string").length;
  const hasProof = isObj(doc.proof) && typeof doc.proof.signature === "string";
  const claimed = hasServer || recordSignatures > 0 || hasProof;
  if (!claimed) {
    return {
      ...base,
      server: doc.server ?? null,
      claimed: { server: hasServer, record_signatures: recordSignatures, export_proof: hasProof },
      status: "NOT_CLAIMED",
      ok: null,
      issues: ["NO_SIGNATURE_CLAIM"],
    };
  }

  const serverKey = didKeyEd25519(doc.server);
  const pinned = pinnedServer !== null;
  const source = pinned && isObj(pinSource) ? pinSource : null;
  const sourceKind = source && typeof source.kind === "string" ? source.kind : null;
  const sourceSha256 = source && typeof source.sha256 === "string" ? source.sha256 : null;
  const pinFromSameBytes = pinned && (
    sourceKind === "same_bytes"
    || sourceKind === "record"
    || sourceKind === "export"
    || sourceKind === "checked_bytes"
    || (sourceSha256 !== null && sourceSha256 === checkedSha256)
  );
  const pinSourceValid = pinned && sourceKind !== null
    && sourceSha256 !== null && /^[0-9a-f]{64}$/.test(sourceSha256);
  const pinSeparate = pinned ? (pinSourceValid && !pinFromSameBytes) : null;
  const pinOk = pinned
    ? typeof doc.server === "string" && typeof pinnedServer === "string" && bareDid(doc.server) === bareDid(pinnedServer)
    : null;
  const pinAccepted = pinned && pinSeparate === true && pinOk === true;
  const pinSourceRecord = pinned
    ? { kind: sourceKind, sha256: sourceSha256 }
    : null;
  const issues = [];
  if (!serverKey) issues.push("SERVER_KEY_UNSUPPORTED");
  if (!hasServer) issues.push("SERVER_FIELD_MISSING");
  if (pinned && !pinSeparate) {
    issues.push(pinFromSameBytes ? "PIN_NOT_SEPARATE_FROM_CHECKED_BYTES" : "PIN_SOURCE_MISSING_OR_INVALID");
  }
  if (pinned && pinOk !== true) issues.push("SERVER_KEY_NOT_PINNED");
  if (records.length === 0) issues.push("EXPORT_RECORDS_MISSING");

  const recordRows = [];
  let allHashes = records.length > 0;
  let allSignatures = records.length > 0;
  for (const record of records) {
    let recomputed = null;
    try {
      recomputed = recordHash(record);
    } catch {
      recomputed = null;
    }
    const hashOk = recomputed !== null && recomputed === record.hash;
    const sigPresent = typeof record.signature === "string";
    const message = /^[0-9a-f]{64}$/.test(String(record.hash)) ? Buffer.from(record.hash, "hex") : null;
    let sigOk = false;
    if (serverKey && sigPresent && message) {
      try {
        sigOk = edVerify(null, message, serverKey, Buffer.from(record.signature, "base64"));
      } catch {
        sigOk = false;
      }
    }
    if (!hashOk) issues.push("RECORD_HASH_MISMATCH");
    if (!sigPresent) issues.push("RECORD_SIGNATURE_MISSING");
    else if (!sigOk) issues.push("RECORD_SIGNATURE_FAIL");
    recordRows.push({
      id: record.id ?? null,
      kind: record.kind ?? null,
      hash_recomputed: hashOk,
      signature_present: sigPresent,
      signature_valid: sigOk,
      message: "raw_32_byte_record_hash",
      message_bytes: message ? message.length : null,
    });
    allHashes = allHashes && hashOk;
    allSignatures = allSignatures && sigPresent && sigOk;
  }

  let proofOk = false;
  let proofMethodOk = false;
  let proofBytes = null;
  if (hasProof) {
    const { proof, ...body } = doc;
    proofBytes = Buffer.from(canonicalize(body), "utf8");
    if (serverKey) {
      try {
        proofOk = edVerify(null, proofBytes, serverKey, Buffer.from(proof.signature, "base64"));
      } catch {
        proofOk = false;
      }
    }
    proofMethodOk = typeof proof.verificationMethod !== "string"
      || bareDid(proof.verificationMethod) === bareDid(doc.server);
    if (!proofOk) issues.push("EXPORT_PROOF_FAIL");
    if (!proofMethodOk) issues.push("EXPORT_PROOF_KEY_MISMATCH");
  } else {
    issues.push("EXPORT_PROOF_MISSING");
  }

  const cryptoOk = serverKey !== null && allHashes && allSignatures && proofOk && proofMethodOk;
  let status = "INVALID";
  if (cryptoOk) {
    if (!pinned) status = "VALID_UNPINNED";
    else if (pinAccepted) status = "VALID";
    else status = "KEY_NOT_PINNED";
  }
  const keyPin = pinned
    ? (pinOk !== true ? "MISMATCH" : pinSeparate === true ? "MATCH" : "NOT_SEPARATE")
    : "UNPINNED";
  return {
    ...base,
    signature_claimed: true,
    claimed: { server: hasServer, record_signatures: recordSignatures, export_proof: hasProof },
    server: doc.server ?? null,
    pinned_server: pinnedServer ?? null,
    pin_source: pinSourceRecord,
    pin_separate_from_checked_bytes: pinSeparate,
    key_pin: keyPin,
    key_pin_ok: pinned ? pinAccepted : null,
    key_pin_matches_server: pinOk,
    checks_run: true,
    checks: {
      server_key_parse: serverKey !== null,
      key_pinned: pinned ? pinAccepted : null,
      pin_separate_from_checked_bytes: pinSeparate,
      record_hash: allHashes,
      record_signature: allSignatures,
      export_proof: proofOk,
      proof_key_matches_server: proofMethodOk,
    },
    record_signatures: recordRows,
    export_proof: {
      present: hasProof,
      valid: proofOk,
      verification_method_matches_server: hasProof ? proofMethodOk : null,
      message: "jcs_body_without_proof",
      message_bytes: proofBytes ? proofBytes.length : null,
    },
    status,
    ok: status === "VALID",
    issues,
  };
}

function signatureRow(scope, posture, expectedStatus) {
  return {
    spec: DIGEST_BASIS_SPEC,
    scope,
    signature_status: posture.status,
    signature_claimed: posture.signature_claimed,
    signature_checks_run: posture.checks_run,
    pin_source: posture.pin_source,
    pin_separate_from_checked_bytes: posture.pin_separate_from_checked_bytes,
    key_pin: posture.key_pin,
    key_pin_ok: posture.key_pin_ok,
    key_pin_matches_server: posture.key_pin_matches_server,
    checks: posture.checks,
    record_signatures: posture.record_signatures,
    export_proof: posture.export_proof,
    issues: posture.issues,
    expected_status: expectedStatus,
    matches_expectation: posture.status === expectedStatus,
    ok: posture.ok,
    boundary: posture.boundary,
  };
}

function independenceRow(scope, digest, signature, expectation) {
  const digestVerdict = digest ? digest.verdict : null;
  const digestOk = digest ? digest.ok === true : null;
  const signatureStatus = signature ? signature.signature_status : null;
  const signatureOk = signature ? signature.ok : null;
  const keyPin = signature ? signature.key_pin : null;
  const pinSeparate = signature ? signature.pin_separate_from_checked_bytes : null;
  return {
    spec: DIGEST_BASIS_SPEC,
    scope,
    digest_verdict: digestVerdict,
    digest_ok: digestOk,
    signature_status: signatureStatus,
    signature_ok: signatureOk,
    key_pin: keyPin,
    pin_separate_from_checked_bytes: pinSeparate,
    expected_digest_verdict: expectation.digest,
    expected_signature_status: expectation.signature,
    expected_key_pin: expectation.key_pin,
    expected_pin_separate: expectation.pin_separate,
    matches_expectation:
      digestVerdict === expectation.digest &&
      signatureStatus === expectation.signature &&
      keyPin === expectation.key_pin &&
      pinSeparate === expectation.pin_separate,
    boundary: SIGNATURE_BOUNDARY,
  };
}

function withExpectation(row, bytes) {
  const result = digestRow(row, bytes);
  const expected = row.expect ?? "match";
  return { ...result, expected_verdict: expected, matches_expectation: result.verdict === expected };
}

/**
 * Build and verify the representation rows for the Prokura pack and the
 * synthetic refId chain. Every row carries its expected verdict so an
 * unexpected result is surfaced by name.
 */
export function verifyDigestBasis({
  packDir = path.resolve(PROKURA_FIXTURE_DIR),
  chainDir = path.resolve(CHAIN_FIXTURE_DIR),
} = {}) {
  const packPretty = fs.readFileSync(path.join(packDir, "receipt-allow.json"));
  const packCompact = fs.readFileSync(path.join(packDir, "receipt-allow-compact.json"));
  const allowVector = JSON.parse(fs.readFileSync(path.join(packDir, "vector-allow-settled.json"), "utf8"));
  const linkDigest = allowVector.checkout_session.evidence.record_digest;
  const prettyDoc = JSON.parse(packPretty.toString("utf8"));
  const { proof: _proof, ...prettyBody } = prettyDoc;
  const compactDoc = JSON.parse(packCompact.toString("utf8"));
  const { proof: _compactProof, ...compactBody } = compactDoc;
  const prettyBodyBytes = Buffer.from(JSON.stringify(prettyBody), "utf8");
  const compactBodyBytes = Buffer.from(JSON.stringify(compactBody), "utf8");
  const proofBytes = Buffer.from(canonicalize(prettyBody), "utf8");
  const proofDigest = sha256Digest(proofBytes);
  const packGzip = gzipSync(packPretty);

  const packRows = [
    withExpectation({
      scope: "link:receipt-allow:record_digest",
      representation: "exact-wire-bytes",
      digest: linkDigest,
      expect: "match",
    }, packPretty),
    withExpectation({
      scope: "link:receipt-allow-compact:record_digest",
      representation: "exact-wire-bytes",
      digest: linkDigest,
      expect: "digest_mismatch",
    }, packCompact),
    withExpectation({
      scope: "export_proof:receipt-allow:jcs_body",
      representation: "jcs-canonical-json",
      digest: proofDigest,
      expect: "match",
    }, prettyBodyBytes),
    withExpectation({
      scope: "export_proof:receipt-allow-compact:jcs_body",
      representation: "jcs-canonical-json",
      digest: proofDigest,
      expect: "match",
    }, compactBodyBytes),
    withExpectation({
      scope: "link:receipt-allow:record_digest_as_jcs_body",
      representation: "jcs-canonical-json",
      digest: linkDigest,
      expect: "digest_mismatch",
    }, packPretty),
    withExpectation({
      scope: "link:receipt-allow:missing_representation",
      digest: linkDigest,
      expect: "representation_missing",
    }, packPretty),
    withExpectation({
      scope: "link:receipt-allow:unknown_representation",
      representation: "sha256-of-guess",
      digest: linkDigest,
      expect: "representation_unsupported",
    }, packPretty),
    withExpectation({
      scope: "transport:receipt-allow:after_content_decoding",
      representation: "complete-body-after-content-decoding",
      contentEncoding: "gzip",
      digest: linkDigest,
      expect: "match",
    }, packGzip),
    withExpectation({
      scope: "transport:receipt-allow:exact_wire_bytes_compressed",
      representation: "exact-wire-bytes",
      digest: linkDigest,
      expect: "digest_mismatch",
    }, packGzip),
  ];

  const chainBytes = fs.readFileSync(path.join(chainDir, "chain-export.json"));
  const chainVector = JSON.parse(fs.readFileSync(path.join(chainDir, "vector-refid-chain.json"), "utf8"));
  const chainDoc = JSON.parse(chainBytes.toString("utf8"));
  const signedChainBytes = fs.readFileSync(path.join(chainDir, SIGNED_CHAIN_FIXTURE_FILE));
  const signedChainVectorBytes = fs.readFileSync(path.join(chainDir, SIGNED_CHAIN_VECTOR_FILE));
  const signedChainVector = JSON.parse(signedChainVectorBytes.toString("utf8"));
  const signedChainDoc = JSON.parse(signedChainBytes.toString("utf8"));
  const separatePinSource = { kind: "separate_vector", sha256: sha256Hex(signedChainVectorBytes) };
  const sameBytesPinSource = { kind: "export_bytes", sha256: sha256Hex(signedChainBytes) };
  const citedChainDigest = chainVector.checkout_session.evidence.record_digest;
  const executionRecord = chainDoc.records.find((r) => r.kind === "execution") ?? null;
  const decisionRecord = chainDoc.records.find((r) => r.kind === "pay") ?? null;
  const resolver = resolveNachweisExport(chainDoc, chainVector.receipt_id);
  const classification = classifyRecord({ bytes: chainBytes, linkDigest: citedChainDigest });
  const internalRows = [
    internalRecordHashRow(executionRecord, "refid-chain:execution:internal_record_hash"),
    internalRecordHashRow(decisionRecord, "refid-chain:decision:internal_record_hash"),
  ];
  const chainRows = [
    withExpectation({
      scope: "link:refid-chain:record_digest",
      representation: "exact-wire-bytes",
      digest: citedChainDigest,
      expect: "match",
    }, chainBytes),
    withExpectation({
      scope: "link:refid-chain:internal_record_hash_as_record_digest",
      representation: "exact-wire-bytes",
      digest: executionRecord ? "sha256:" + executionRecord.hash : null,
      expect: "digest_mismatch",
    }, chainBytes),
    withExpectation({
      scope: "link:refid-chain:record_digest_as_jcs_body",
      representation: "jcs-canonical-json",
      digest: citedChainDigest,
      expect: "digest_mismatch",
    }, chainBytes),
    withExpectation({
      scope: "link:refid-chain:missing_representation",
      digest: citedChainDigest,
      expect: "representation_missing",
    }, chainBytes),
  ];

  const citedSignedDigest = signedChainVector.checkout_session?.evidence?.record_digest ?? null;
  const signedChainResolver = resolveNachweisExport(signedChainDoc, signedChainVector.receipt_id);
  const signedChainClassification = classifyRecord({ bytes: signedChainBytes, linkDigest: citedSignedDigest });
  const signedExecutionRecord = signedChainDoc.records.find((r) => r.kind === "execution") ?? null;
  const signedDecisionRecord = signedChainDoc.records.find((r) => r.kind === "pay") ?? null;
  const signedRows = [
    withExpectation({
      scope: "link:refid-chain-signed:record_digest",
      representation: "exact-wire-bytes",
      digest: citedSignedDigest,
      expect: "match",
    }, signedChainBytes),
    withExpectation({
      scope: "link:refid-chain-signed:unsigned_companion_digest_cited",
      representation: "exact-wire-bytes",
      digest: citedChainDigest,
      expect: "digest_mismatch",
    }, signedChainBytes),
    withExpectation({
      scope: "link:refid-chain-signed:record_digest_as_jcs_body",
      representation: "jcs-canonical-json",
      digest: citedSignedDigest,
      expect: "digest_mismatch",
    }, signedChainBytes),
  ];

  const unsignedPosture = verifyChainSignaturePosture(chainBytes);
  const signedPosture = verifyChainSignaturePosture(signedChainBytes, {
    pinnedServer: signedChainVector.server ?? null,
    pinSource: separatePinSource,
  });
  const wrongPinPosture = verifyChainSignaturePosture(signedChainBytes, {
    pinnedServer: prettyDoc.server ?? null,
    pinSource: separatePinSource,
  });
  const unpinnedPosture = verifyChainSignaturePosture(signedChainBytes);
  const selfPinPosture = verifyChainSignaturePosture(signedChainBytes, {
    pinnedServer: signedChainDoc.server ?? null,
    pinSource: sameBytesPinSource,
  });
  const tamperedDoc = JSON.parse(signedChainBytes.toString("utf8"));
  const originalSignature = tamperedDoc.records[0].signature;
  tamperedDoc.records[0].signature = (originalSignature[0] === "A" ? "B" : "A") + originalSignature.slice(1);
  const tamperedBytes = Buffer.from(JSON.stringify(tamperedDoc, null, 2) + "\n", "utf8");
  const tamperedPosture = verifyChainSignaturePosture(tamperedBytes, {
    pinnedServer: signedChainVector.server ?? null,
    pinSource: separatePinSource,
  });
  const sigUnsigned = signatureRow("signature:refid-chain-unsigned:claim", unsignedPosture, "NOT_CLAIMED");
  const sigPinned = signatureRow("signature:refid-chain-signed:pinned_key", signedPosture, "VALID");
  const sigWrongPin = signatureRow("signature:refid-chain-signed:wrong_pinned_key", wrongPinPosture, "KEY_NOT_PINNED");
  const sigUnpinned = signatureRow("signature:refid-chain-signed:unpinned_key", unpinnedPosture, "VALID_UNPINNED");
  const sigSelfPin = signatureRow("signature:refid-chain-signed:pin_from_same_bytes", selfPinPosture, "KEY_NOT_PINNED");
  const sigTampered = signatureRow("signature:refid-chain-signed:tampered_signature", tamperedPosture, "INVALID");
  const signatureRows = [sigUnsigned, sigPinned, sigWrongPin, sigUnpinned, sigSelfPin, sigTampered];
  const tamperedDigestRow = withExpectation({
    scope: "link:refid-chain-signed:tampered_signature_record_digest",
    representation: "exact-wire-bytes",
    digest: citedSignedDigest,
    expect: "digest_mismatch",
  }, tamperedBytes);
  const independenceRows = [
    independenceRow("independence:unsigned_chain", chainRows[0], sigUnsigned, {
      digest: "match",
      signature: "NOT_CLAIMED",
      key_pin: "NOT_CHECKED",
      pin_separate: null,
    }),
    independenceRow("independence:signed_pinned", signedRows[0], sigPinned, {
      digest: "match",
      signature: "VALID",
      key_pin: "MATCH",
      pin_separate: true,
    }),
    independenceRow("independence:signed_wrong_pin", signedRows[0], sigWrongPin, {
      digest: "match",
      signature: "KEY_NOT_PINNED",
      key_pin: "MISMATCH",
      pin_separate: true,
    }),
    independenceRow("independence:signed_unpinned", signedRows[0], sigUnpinned, {
      digest: "match",
      signature: "VALID_UNPINNED",
      key_pin: "UNPINNED",
      pin_separate: null,
    }),
    independenceRow("independence:signed_pin_from_same_bytes", signedRows[0], sigSelfPin, {
      digest: "match",
      signature: "KEY_NOT_PINNED",
      key_pin: "NOT_SEPARATE",
      pin_separate: false,
    }),
    independenceRow("independence:signed_digest_mismatch_signature_valid", signedRows[1], sigPinned, {
      digest: "digest_mismatch",
      signature: "VALID",
      key_pin: "MATCH",
      pin_separate: true,
    }),
    independenceRow("independence:signed_tampered", tamperedDigestRow, sigTampered, {
      digest: "digest_mismatch",
      signature: "INVALID",
      key_pin: "MATCH",
      pin_separate: true,
    }),
  ];
  const signedExpectations = {
    outcome: signedChainVector.expected?.outcome ?? null,
    observed_outcome: signedChainClassification.outcome,
    outcome_matches: signedChainClassification.outcome === signedChainVector.expected?.outcome,
    resolver_ok: signedChainResolver.ok === true,
    resolver_codes: signedChainResolver.codes,
    decision_id: signedChainResolver.decision?.id ?? null,
    decision_id_matches: (signedChainResolver.decision?.id ?? null) === (signedChainVector.decision_id ?? null),
    intent: signedChainResolver.intent,
    reached: signedChainResolver.reached,
    bytes: signedChainBytes.length,
    link_digest: citedSignedDigest,
    unsigned_link_digest: citedChainDigest,
    execution_id: signedExecutionRecord?.id ?? null,
    decision_record_id: signedDecisionRecord?.id ?? null,
    record_hashes_equal_unsigned_companion:
      signedExecutionRecord?.hash === executionRecord?.hash
      && signedDecisionRecord?.hash === decisionRecord?.hash,
    signature_status: signedPosture.status,
  };

  const unexpected = [
    ...packRows.filter((r) => !r.matches_expectation).map((r) => ({ scope: r.scope, verdict: r.verdict, expected: r.expected_verdict })),
    ...chainRows.filter((r) => !r.matches_expectation).map((r) => ({ scope: r.scope, verdict: r.verdict, expected: r.expected_verdict })),
    ...internalRows.filter((r) => !r.ok).map((r) => ({ scope: r.scope, verdict: r.verdict })),
    ...signedRows.filter((r) => !r.matches_expectation).map((r) => ({ scope: r.scope, verdict: r.verdict, expected: r.expected_verdict })),
    ...signatureRows.filter((r) => !r.matches_expectation).map((r) => ({ scope: r.scope, verdict: r.signature_status, expected: r.expected_status })),
    ...independenceRows.filter((r) => !r.matches_expectation).map((r) => ({ scope: r.scope, digest: r.digest_verdict, signature: r.signature_status, key_pin: r.key_pin, pin_separate: r.pin_separate_from_checked_bytes, expected_digest: r.expected_digest_verdict, expected_signature: r.expected_signature_status, expected_key_pin: r.expected_key_pin, expected_pin_separate: r.expected_pin_separate })),
  ];
  if (!tamperedDigestRow.matches_expectation) unexpected.push({ scope: tamperedDigestRow.scope, verdict: tamperedDigestRow.verdict, expected: tamperedDigestRow.expected_verdict });
  if (!signedExpectations.outcome_matches) unexpected.push({ scope: "refid-chain-signed:outcome", verdict: signedExpectations.observed_outcome, expected: signedExpectations.outcome });
  if (!signedExpectations.resolver_ok) unexpected.push({ scope: "refid-chain-signed:resolver", verdict: "not_resolved", codes: signedChainResolver.codes });
  if (!signedExpectations.decision_id_matches) unexpected.push({ scope: "refid-chain-signed:decision_id", verdict: signedExpectations.decision_id, expected: signedChainVector.decision_id ?? null });
  if (!signedExpectations.record_hashes_equal_unsigned_companion) unexpected.push({ scope: "refid-chain-signed:record_hashes", verdict: "differ_from_unsigned_companion" });
  const chainExpectations = {
    outcome: chainVector.expected?.outcome ?? null,
    observed_outcome: classification.outcome,
    outcome_matches: classification.outcome === chainVector.expected?.outcome,
    resolver_ok: resolver.ok === true,
    resolver_codes: resolver.codes,
    decision_id: resolver.decision?.id ?? null,
    decision_id_matches: (resolver.decision?.id ?? null) === (chainVector.decision_id ?? null),
    intent: resolver.intent,
    reached: resolver.reached,
    bytes: chainBytes.length,
    link_digest: citedChainDigest,
    execution_id: executionRecord?.id ?? null,
    decision_record_id: decisionRecord?.id ?? null,
  };
  if (!chainExpectations.outcome_matches) unexpected.push({ scope: "refid-chain:outcome", verdict: classification.outcome, expected: chainExpectations.outcome });
  if (!chainExpectations.resolver_ok) unexpected.push({ scope: "refid-chain:resolver", verdict: "not_resolved", codes: resolver.codes });
  if (!chainExpectations.decision_id_matches) unexpected.push({ scope: "refid-chain:decision_id", verdict: chainExpectations.decision_id, expected: chainVector.decision_id ?? null });

  return {
    spec: DIGEST_BASIS_SPEC,
    boundary: DIGEST_BASIS_BOUNDARY,
    representations: REPRESENTATIONS,
    pack: {
      pretty_bytes: packPretty.length,
      compact_bytes: packCompact.length,
      link_digest: linkDigest,
      proof_body_bytes: proofBytes.length,
      proof_body_digest: proofDigest,
      rows: packRows,
    },
    chain: {
      vector_file: "vector-refid-chain.json",
      record_file: "chain-export.json",
      expectations: chainExpectations,
      classification: {
        outcome: classification.outcome,
        verdict: classification.verdict,
        record_class: classification.record_class,
        resolver_applicable: classification.resolver_applicable,
        carried_digest: classification.carried_digest,
        carried_bytes: classification.carried_bytes,
        internal_record_hash: classification.internal_record_hash,
      },
      internal_rows: internalRows,
      rows: chainRows,
    },
    signed_chain: {
      vector_file: SIGNED_CHAIN_VECTOR_FILE,
      record_file: SIGNED_CHAIN_FIXTURE_FILE,
      bytes: signedChainBytes.length,
      link_digest: citedSignedDigest,
      unsigned_companion_digest: citedChainDigest,
      expectations: signedExpectations,
      classification: {
        outcome: signedChainClassification.outcome,
        verdict: signedChainClassification.verdict,
        record_class: signedChainClassification.record_class,
        resolver_applicable: signedChainClassification.resolver_applicable,
        carried_digest: signedChainClassification.carried_digest,
        carried_bytes: signedChainClassification.carried_bytes,
      },
      signature_rows: signatureRows,
      tampered_signature: {
        digest_row: tamperedDigestRow,
        signature_status: tamperedPosture.status,
        issues: tamperedPosture.issues,
      },
      rows: signedRows,
    },
    independence: {
      rule: "digest_check_and_signature_check_are_independent_axes",
      rows: independenceRows,
    },
    all_outcomes_as_expected: unexpected.length === 0,
    unexpected,
  };
}

export default verifyDigestBasis;
