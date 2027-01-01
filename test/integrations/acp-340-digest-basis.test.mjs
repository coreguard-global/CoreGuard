import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";

import {
  CHAIN_FIXTURE_DIR,
  DIGEST_BASIS_SPEC,
  REPRESENTATIONS,
  SIGNED_CHAIN_FIXTURE_FILE,
  digestRow,
  internalRecordHashRow,
  representationBytes,
  sha256Digest,
  verifyChainSignaturePosture,
  verifyDigestBasis,
} from "../../examples/acp-evidence-link/digest-basis.mjs";
import { PROKURA_FIXTURE_DIR } from "../../examples/acp-evidence-link/prokura-interop.mjs";
import { classifyRecord } from "../../examples/acp-evidence-link/link-scope.mjs";
import { resolveNachweisExport } from "../../packages/agent-commerce/profiles/nachweis-v1.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..", "..");
const PACK_DIR = path.join(REPO, PROKURA_FIXTURE_DIR);
const CHAIN_DIR = path.join(REPO, CHAIN_FIXTURE_DIR);

const chainBytes = fs.readFileSync(path.join(CHAIN_DIR, "chain-export.json"));
const chainVector = JSON.parse(fs.readFileSync(path.join(CHAIN_DIR, "vector-refid-chain.json"), "utf8"));
const chainDoc = JSON.parse(chainBytes.toString("utf8"));

test("ACP #340 digest basis: refId-chain fixture resolves through VAR/1 §8 and classifies in scope", () => {
  const cited = chainVector.checkout_session.evidence.record_digest;
  assert.equal(cited, sha256Digest(chainBytes));
  assert.equal(chainVector.order_event.evidence.record_digest, cited);
  assert.equal(chainVector.record_file, "chain-export.json");
  assert.equal(chainVector.expected.outcome, "in_scope_resolved");
  assert.equal(chainDoc.records.length, 2);
  assert.equal(chainDoc.records[0].kind, "pay");
  assert.equal(chainDoc.records[1].kind, "execution");
  assert.equal(chainDoc.records[1].refId, chainDoc.records[0].id);

  const resolver = resolveNachweisExport(chainDoc, chainVector.receipt_id);
  assert.equal(resolver.ok, true, JSON.stringify(resolver.codes));
  assert.deepEqual(resolver.codes, []);
  assert.equal(resolver.decision.id, "dec-acp340-chain-0001");
  assert.equal(resolver.decision.kind, "pay");
  assert.equal(resolver.decision.hash, "MATCH");
  assert.equal(resolver.intent, "MATCH");
  assert.deepEqual(resolver.drift, []);

  const classification = classifyRecord({ bytes: chainBytes, linkDigest: cited });
  assert.equal(classification.outcome, "in_scope_resolved");
  assert.equal(classification.is_failure, false);
  assert.equal(classification.resolver_applicable, true);
  assert.deepEqual(classification.resolver_codes, []);
  assert.equal(classification.carried_bytes, chainBytes.length);
  assert.equal(classification.carried_digest, cited);
});

test("ACP #340 digest basis: a missing representation returns representation_missing and hashes nothing", () => {
  const pretty = fs.readFileSync(path.join(PACK_DIR, "receipt-allow.json"));
  const cited = sha256Digest(pretty);
  const result = digestRow({ scope: "link:receipt-allow:record_digest", digest: cited }, pretty);
  assert.equal(result.verdict, "representation_missing");
  assert.equal(result.representation, null);
  assert.equal(result.computed_digest, null);
  assert.equal(result.bytes_hashed, null);
  assert.equal(result.ok, false);
  assert.equal(result.received_bytes, pretty.length);

  const unknown = digestRow({ scope: "link:receipt-allow:record_digest", representation: "sha256-of-guess", digest: cited }, pretty);
  assert.equal(unknown.verdict, "representation_unsupported");
  assert.equal(unknown.computed_digest, null);
  assert.equal(unknown.bytes_hashed, null);
  assert.equal(unknown.ok, false);
});

test("ACP #340 digest basis: each row names its representation and prints the byte count beside the hash", () => {
  const pretty = fs.readFileSync(path.join(PACK_DIR, "receipt-allow.json"));
  const cited = sha256Digest(pretty);
  const row = digestRow({
    scope: "link:receipt-allow:record_digest",
    representation: "exact-wire-bytes",
    digest: cited,
  }, pretty);
  assert.equal(row.verdict, "match");
  assert.equal(row.ok, true);
  assert.equal(row.scope, "link:receipt-allow:record_digest");
  assert.equal(row.representation, "exact-wire-bytes");
  assert.equal(row.bytes_hashed, 4394);
  assert.equal(row.received_bytes, 4394);
  assert.equal(row.computed_digest, cited);

  const wrong = digestRow({
    scope: "link:receipt-allow:record_digest_as_jcs_body",
    representation: "jcs-canonical-json",
    digest: cited,
  }, pretty);
  assert.equal(wrong.verdict, "digest_mismatch");
  assert.equal(wrong.ok, false);
  assert.equal(wrong.scope, "link:receipt-allow:record_digest_as_jcs_body");
  assert.equal(wrong.representation, "jcs-canonical-json");
  assert.equal(wrong.reason, "digest_differs_under_the_named_representation");
  assert.ok(wrong.bytes_hashed > 0);
  assert.notEqual(wrong.computed_digest, cited);
  assert.deepEqual(REPRESENTATIONS, [
    "exact-wire-bytes",
    "jcs-canonical-json",
    "complete-body-after-content-decoding",
  ]);
});

test("ACP #340 digest basis: body-after-content-decoding and exact-wire-bytes differ for compressed bytes", () => {
  const pretty = fs.readFileSync(path.join(PACK_DIR, "receipt-allow.json"));
  const cited = sha256Digest(pretty);
  const compressed = gzipSync(pretty);
  const decoded = digestRow({
    scope: "transport:receipt-allow:after_content_decoding",
    representation: "complete-body-after-content-decoding",
    contentEncoding: "gzip",
    digest: cited,
  }, compressed);
  assert.equal(decoded.verdict, "match");
  assert.equal(decoded.bytes_hashed, pretty.length);
  assert.equal(decoded.content_encoding_applied, "gzip");
  assert.equal(decoded.received_bytes, compressed.length);
  assert.notEqual(decoded.bytes_hashed, decoded.received_bytes);

  const wire = digestRow({
    scope: "transport:receipt-allow:exact_wire_bytes_compressed",
    representation: "exact-wire-bytes",
    digest: cited,
  }, compressed);
  assert.equal(wire.verdict, "digest_mismatch");
  assert.equal(wire.bytes_hashed, compressed.length);

  assert.equal(representationBytes({ representation: "complete-body-after-content-decoding", bytes: compressed, contentEncoding: "br" }).reason, "content_encoding_unsupported");
  assert.equal(representationBytes({ representation: "jcs-canonical-json", bytes: Buffer.from("not json") }).reason, "json_unreadable_for_jcs");
});

test("ACP #340 digest basis: the refId chain reports carried digest and internal record hashes separately", () => {
  const cited = chainVector.checkout_session.evidence.record_digest;
  const execution = chainDoc.records.find((r) => r.kind === "execution");
  const decision = chainDoc.records.find((r) => r.kind === "pay");
  const executionRow = internalRecordHashRow(execution, "refid-chain:execution:internal_record_hash");
  const decisionRow = internalRecordHashRow(decision, "refid-chain:decision:internal_record_hash");
  assert.equal(executionRow.verdict, "match");
  assert.equal(executionRow.representation, "jcs-canonical-json");
  assert.equal(executionRow.input, "profile_field_array");
  assert.ok(executionRow.bytes_hashed > 0);
  assert.equal(executionRow.computed_digest, "sha256:" + execution.hash);
  assert.equal(decisionRow.verdict, "match");
  assert.equal(decisionRow.computed_digest, "sha256:" + decision.hash);
  assert.notEqual(executionRow.computed_digest, cited);

  const wrong = digestRow({
    scope: "link:refid-chain:internal_record_hash_as_record_digest",
    representation: "exact-wire-bytes",
    digest: "sha256:" + execution.hash,
  }, chainBytes);
  assert.equal(wrong.verdict, "digest_mismatch");
  assert.equal(wrong.scope, "link:refid-chain:internal_record_hash_as_record_digest");
  assert.equal(wrong.representation, "exact-wire-bytes");
  assert.equal(wrong.bytes_hashed, chainBytes.length);
});

test("ACP #340 signature boundary: unsigned claim stays unverified and the signed companion is checked as a separate property", () => {
  const signedBytes = fs.readFileSync(path.join(CHAIN_DIR, SIGNED_CHAIN_FIXTURE_FILE));
  const result = verifyDigestBasis({ packDir: PACK_DIR, chainDir: CHAIN_DIR });
  assert.equal(result.all_outcomes_as_expected, true, JSON.stringify(result.unexpected));

  const sigRows = Object.fromEntries(result.signed_chain.signature_rows.map((r) => [r.scope, r]));
  const unsigned = sigRows["signature:refid-chain-unsigned:claim"];
  assert.equal(unsigned.signature_status, "NOT_CLAIMED");
  assert.equal(unsigned.signature_claimed, false);
  assert.equal(unsigned.signature_checks_run, false);
  assert.equal(unsigned.ok, null);
  assert.deepEqual(unsigned.record_signatures, []);

  const signedRow = sigRows["signature:refid-chain-signed:pinned_key"];
  const signedVectorBytes = fs.readFileSync(path.join(CHAIN_DIR, "vector-refid-chain-signed.json"));
  const signedVectorSha256 = crypto.createHash("sha256").update(signedVectorBytes).digest("hex");
  assert.equal(signedRow.signature_status, "VALID");
  assert.equal(signedRow.ok, true);
  assert.equal(signedRow.key_pin, "MATCH");
  assert.equal(signedRow.key_pin_matches_server, true);
  assert.equal(signedRow.pin_separate_from_checked_bytes, true);
  assert.deepEqual(signedRow.pin_source, { kind: "separate_vector", sha256: signedVectorSha256 });
  assert.equal(signedRow.checks.key_pinned, true);
  assert.equal(signedRow.checks.pin_separate_from_checked_bytes, true);
  assert.equal(signedRow.checks.record_hash, true);
  assert.equal(signedRow.checks.record_signature, true);
  assert.equal(signedRow.checks.export_proof, true);
  assert.equal(signedRow.checks.proof_key_matches_server, true);
  assert.equal(signedRow.record_signatures.length, 2);
  for (const row of signedRow.record_signatures) {
    assert.equal(row.hash_recomputed, true);
    assert.equal(row.signature_present, true);
    assert.equal(row.signature_valid, true);
    assert.equal(row.message, "raw_32_byte_record_hash");
    assert.equal(row.message_bytes, 32);
  }
  assert.equal(signedRow.export_proof.present, true);
  assert.equal(signedRow.export_proof.valid, true);
  assert.ok(signedRow.export_proof.message_bytes > 0);

  const wrongPin = sigRows["signature:refid-chain-signed:wrong_pinned_key"];
  assert.equal(wrongPin.signature_status, "KEY_NOT_PINNED");
  assert.equal(wrongPin.ok, false);
  assert.equal(wrongPin.pin_separate_from_checked_bytes, true);
  assert.equal(wrongPin.checks.key_pinned, false);
  assert.equal(wrongPin.checks.record_signature, true);

  const tampered = sigRows["signature:refid-chain-signed:tampered_signature"];
  assert.equal(tampered.signature_status, "INVALID");
  assert.equal(tampered.ok, false);
  assert.equal(tampered.checks.record_signature, false);
  assert.equal(tampered.checks.export_proof, false);

  assert.equal(result.signed_chain.signature_rows.length, 6);
  const unpinnedRow = sigRows["signature:refid-chain-signed:unpinned_key"];
  assert.equal(unpinnedRow.signature_status, "VALID_UNPINNED");
  assert.equal(unpinnedRow.ok, false);
  assert.equal(unpinnedRow.key_pin, "UNPINNED");
  assert.equal(unpinnedRow.key_pin_ok, null);
  assert.equal(unpinnedRow.pin_separate_from_checked_bytes, null);
  assert.equal(unpinnedRow.checks.key_pinned, null);
  assert.equal(unpinnedRow.checks.record_signature, true);
  assert.equal(unpinnedRow.checks.export_proof, true);

  const sameBytesPin = sigRows["signature:refid-chain-signed:pin_from_same_bytes"];
  assert.equal(sameBytesPin.signature_status, "KEY_NOT_PINNED");
  assert.equal(sameBytesPin.ok, false);
  assert.equal(sameBytesPin.key_pin, "NOT_SEPARATE");
  assert.equal(sameBytesPin.key_pin_matches_server, true);
  assert.equal(sameBytesPin.pin_separate_from_checked_bytes, false);
  assert.equal(sameBytesPin.key_pin_ok, false);
  assert.deepEqual(sameBytesPin.pin_source, {
    kind: "export_bytes",
    sha256: crypto.createHash("sha256").update(signedBytes).digest("hex"),
  });
  assert.equal(sameBytesPin.checks.key_pinned, false);
  assert.equal(sameBytesPin.checks.pin_separate_from_checked_bytes, false);
  assert.equal(sameBytesPin.checks.record_signature, true);
  assert.equal(sameBytesPin.checks.export_proof, true);
  assert.ok(sameBytesPin.issues.includes("PIN_NOT_SEPARATE_FROM_CHECKED_BYTES"));

  // The two highlighted rows are explicit pairs: neither check implies the other.
  assert.equal(result.independence.rule, "digest_check_and_signature_check_are_independent_axes");
  assert.equal(result.independence.rows.length, 7);
  for (const row of result.independence.rows) {
    assert.equal(row.matches_expectation, true, JSON.stringify(row));
  }
  const independence = Object.fromEntries(result.independence.rows.map((r) => [r.scope, r]));
  const keyNotPinned = independence["independence:signed_wrong_pin"];
  assert.equal(keyNotPinned.digest_verdict, "match");
  assert.equal(keyNotPinned.digest_ok, true);
  assert.equal(keyNotPinned.signature_status, "KEY_NOT_PINNED");
  assert.equal(keyNotPinned.signature_ok, false);
  assert.equal(keyNotPinned.key_pin, "MISMATCH");
  const signatureValidDigestMismatch = independence["independence:signed_digest_mismatch_signature_valid"];
  assert.equal(signatureValidDigestMismatch.digest_verdict, "digest_mismatch");
  assert.equal(signatureValidDigestMismatch.digest_ok, false);
  assert.equal(signatureValidDigestMismatch.signature_status, "VALID");
  assert.equal(signatureValidDigestMismatch.signature_ok, true);
  assert.equal(signatureValidDigestMismatch.key_pin, "MATCH");
  const unpinnedPair = independence["independence:signed_unpinned"];
  assert.equal(unpinnedPair.digest_verdict, "match");
  assert.equal(unpinnedPair.signature_status, "VALID_UNPINNED");
  assert.equal(unpinnedPair.signature_ok, false);
  assert.equal(unpinnedPair.key_pin, "UNPINNED");
  const unsignedPair = independence["independence:unsigned_chain"];
  assert.equal(unsignedPair.digest_verdict, "match");
  assert.equal(unsignedPair.signature_status, "NOT_CLAIMED");
  assert.equal(unsignedPair.signature_ok, null);
  const sameBytesPair = independence["independence:signed_pin_from_same_bytes"];
  assert.equal(sameBytesPair.digest_verdict, "match");
  assert.equal(sameBytesPair.digest_ok, true);
  assert.equal(sameBytesPair.signature_status, "KEY_NOT_PINNED");
  assert.equal(sameBytesPair.signature_ok, false);
  assert.equal(sameBytesPair.key_pin, "NOT_SEPARATE");
  assert.equal(sameBytesPair.pin_separate_from_checked_bytes, false);

  const digestRows = Object.fromEntries(result.signed_chain.rows.map((r) => [r.scope, r]));
  assert.equal(digestRows["link:refid-chain-signed:record_digest"].verdict, "match");
  assert.equal(digestRows["link:refid-chain-signed:unsigned_companion_digest_cited"].verdict, "digest_mismatch");
  assert.equal(digestRows["link:refid-chain-signed:record_digest_as_jcs_body"].verdict, "digest_mismatch");
  assert.equal(result.signed_chain.tampered_signature.digest_row.verdict, "digest_mismatch");
  assert.equal(result.signed_chain.tampered_signature.signature_status, "INVALID");
  assert.equal(result.signed_chain.link_digest, sha256Digest(signedBytes));
  assert.notEqual(result.signed_chain.link_digest, result.chain.expectations.link_digest);
  assert.equal(result.signed_chain.expectations.resolver_ok, true);
  assert.equal(result.signed_chain.expectations.outcome, "in_scope_resolved");
  assert.equal(result.signed_chain.expectations.record_hashes_equal_unsigned_companion, true);
  assert.equal(result.signed_chain.classification.outcome, "in_scope_resolved");

  const unpinned = verifyChainSignaturePosture(signedBytes);
  assert.equal(unpinned.status, "VALID_UNPINNED");
  assert.equal(unpinned.ok, false);
  assert.equal(unpinned.key_pin_ok, null);
  assert.equal(unpinned.pin_separate_from_checked_bytes, null);

  // A key match without separate pin provenance is not verified.
  const docServer = JSON.parse(signedBytes.toString("utf8")).server;
  const noPinSource = verifyChainSignaturePosture(signedBytes, { pinnedServer: docServer });
  assert.equal(noPinSource.status, "KEY_NOT_PINNED");
  assert.equal(noPinSource.ok, false);
  assert.equal(noPinSource.key_pin, "NOT_SEPARATE");
  assert.equal(noPinSource.key_pin_matches_server, true);
  assert.equal(noPinSource.pin_separate_from_checked_bytes, false);
  assert.ok(noPinSource.issues.includes("PIN_SOURCE_MISSING_OR_INVALID"));

  // Even a differently labelled source is rejected when its digest is the checked bytes.
  const sameShaSource = verifyChainSignaturePosture(signedBytes, {
    pinnedServer: docServer,
    pinSource: { kind: "separate_vector", sha256: crypto.createHash("sha256").update(signedBytes).digest("hex") },
  });
  assert.equal(sameShaSource.status, "KEY_NOT_PINNED");
  assert.equal(sameShaSource.ok, false);
  assert.equal(sameShaSource.key_pin, "NOT_SEPARATE");
  assert.equal(sameShaSource.pin_separate_from_checked_bytes, false);
  assert.ok(sameShaSource.issues.includes("PIN_NOT_SEPARATE_FROM_CHECKED_BYTES"));
});

test("ACP #340 digest basis: full run matches every expectation and surfaces nothing unexpected", () => {
  const result = verifyDigestBasis({ packDir: PACK_DIR, chainDir: CHAIN_DIR });
  assert.equal(result.spec, DIGEST_BASIS_SPEC);
  assert.equal(result.all_outcomes_as_expected, true, JSON.stringify(result.unexpected));
  assert.deepEqual(result.unexpected, []);
  assert.equal(result.pack.rows.length, 9);
  assert.equal(result.chain.rows.length, 4);
  assert.equal(result.chain.internal_rows.length, 2);
  for (const row of [...result.pack.rows, ...result.chain.rows]) {
    assert.equal(row.matches_expectation, true, `${row.scope}: ${row.verdict}`);
    if (["match", "digest_mismatch"].includes(row.verdict)) {
      assert.equal(typeof row.bytes_hashed, "number");
      assert.ok(row.bytes_hashed > 0);
      assert.match(row.computed_digest, /^sha256:[0-9a-f]{64}$/);
    }
    if (row.verdict === "representation_missing") {
      assert.equal(row.computed_digest, null);
    }
  }
  assert.equal(result.chain.expectations.outcome, "in_scope_resolved");
  assert.equal(result.chain.expectations.observed_outcome, "in_scope_resolved");
  assert.equal(result.chain.expectations.resolver_ok, true);
  assert.deepEqual(result.chain.expectations.resolver_codes, []);
  assert.equal(result.chain.expectations.decision_id, "dec-acp340-chain-0001");
  assert.equal(result.chain.expectations.intent, "MATCH");
  assert.equal(result.chain.expectations.bytes, chainBytes.length);
  assert.equal(result.chain.classification.outcome, "in_scope_resolved");
  const prettyJcs = result.pack.rows.find((r) => r.scope === "export_proof:receipt-allow:jcs_body");
  const compactJcs = result.pack.rows.find((r) => r.scope === "export_proof:receipt-allow-compact:jcs_body");
  assert.equal(prettyJcs.computed_digest, compactJcs.computed_digest);
  assert.equal(prettyJcs.bytes_hashed, compactJcs.bytes_hashed);
  assert.equal(prettyJcs.verdict, "match");
  assert.equal(compactJcs.verdict, "match");
  assert.equal(sha256Digest(chainBytes), chainVector.checkout_session.evidence.record_digest);
  assert.equal(crypto.createHash("sha256").update(chainBytes).digest("hex"), chainVector.checkout_session.evidence.record_digest.slice("sha256:".length));
});
