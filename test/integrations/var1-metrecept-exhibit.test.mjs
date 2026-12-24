import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  ANCHORED_BODY_DIGEST,
  ANCHORED_PROVIDER_LEAF_HEX,
  buildClockAnchorRequest,
  CLOCK_ANCHOR_REQUEST_PATH,
  METRECEPT_EXTERNAL_LEAF_ALGO,
  providerExternalLeaf,
} from "../../examples/var1-offline-assurance/clock-anchor.mjs";
import {
  computeMetreceptExhibitVerdict,
  loadMetreceptExhibit,
  METRECEPT_ACTIVE_KID,
  METRECEPT_ACTIVE_SPKI_SHA256,
  METRECEPT_ACTIVE_X,
  METRECEPT_BLOCK_HEIGHT,
  METRECEPT_EXHIBIT_DIGEST,
  METRECEPT_EXHIBIT_LEAF,
  METRECEPT_EXHIBIT_PATH,
  METRECEPT_EXHIBIT_ROOT,
  METRECEPT_EXHIBIT_SPEC,
} from "../../examples/var1-offline-assurance/metrecept-exhibit.mjs";
import { leafHash } from "../../ops/production/integrations/witness.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..", "..");
const EXAMPLE = path.join(REPO, "examples", "var1-offline-assurance");
const CLI = path.join(EXAMPLE, "metrecept-exhibit.mjs");
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const run = (args) => spawnSync(process.execPath, args, { cwd: REPO, encoding: "utf8" });
const getJws = (exhibit) => Buffer.from(exhibit.receipt.jws_base64, "base64").toString("ascii");
const setJws = (exhibit, jws) => { exhibit.receipt.jws_base64 = Buffer.from(jws, "ascii").toString("base64"); };

test("Metrecept exhibit: receipt, EdDSA signature, leaf, root, OTS root and Bitcoin statuses verify offline", () => {
  const exhibit = loadMetreceptExhibit();
  assert.equal(exhibit.spec, METRECEPT_EXHIBIT_SPEC);
  assert.equal(sha256(fs.readFileSync(METRECEPT_EXHIBIT_PATH)), "ce650c297175f0aef632a6a957c4caf2c6094f246ff2fc35fc4590fc082bb8cc");
  assert.equal(getJws(exhibit).length, 908);
  assert.equal(sha256(Buffer.from(getJws(exhibit), "ascii")), METRECEPT_EXHIBIT_DIGEST);

  const verdict = computeMetreceptExhibitVerdict(exhibit);
  assert.equal(verdict.ok, true, JSON.stringify(verdict.issues));
  assert.deepEqual(verdict.issues, []);
  assert.equal(verdict.subject_digest_sha256, "a23783e0c7f8ff3cd1ccc85e33d69c212152f9c0ea6c816a72e48e46f35ff152");
  assert.equal(verdict.leaf_encoding, METRECEPT_EXTERNAL_LEAF_ALGO);
  assert.equal(verdict.leaf_sha256, "f09d99166d5a931315c314046064cecf47763ed3fd64f7448fb0c912b6489d26");
  assert.equal(verdict.leaf_sha256, providerExternalLeaf(verdict.subject_digest_sha256));
  assert.equal(verdict.rfc6962_leaf_hash, "78a57f4916b35e8dafaf02537e1db94a9fe8a63a8d3bcc15647a6ca2f62d975f");
  assert.equal(verdict.root_sha256, verdict.rfc6962_leaf_hash);
  assert.equal(verdict.eddsa_signature_verified, true);
  assert.equal(verdict.receipt_kid, "M-PUkBdcJrORH_GeytXb4Tr-4dt9Ic1W-rmIPgDBVrM");
  assert.equal(verdict.receipt_kid, METRECEPT_ACTIVE_KID);
  assert.equal(exhibit.jwks.keys.find((k) => k.kid === METRECEPT_ACTIVE_KID).x, METRECEPT_ACTIVE_X);
  assert.equal(METRECEPT_ACTIVE_SPKI_SHA256, "ffcb07e1f4975a465b740ac549d1a573fcb03a2fe5663721652ebe562dcc87a6");
  assert.equal(verdict.receipt_kind, "cache_miss");
  assert.equal(verdict.receipt_admit, "allow");
  assert.equal(verdict.receipt_synthetic, true);
  assert.equal(verdict.synthetic_reason, "mock_provider");
  assert.equal(verdict.slot_reference, "20261222T23Z");
  assert.equal(verdict.leaf_index, 0);
  assert.equal(verdict.tree_size, 1);
  assert.equal(verdict.inclusion_proof_verified, true);
  assert.equal(verdict.ots_digest_matches_root, true);
  assert.equal(verdict.ots_attestations.length, 3);
  assert.ok(verdict.ots_attestations.every((a) => a.digest_matches_root === true));
  assert.equal(verdict.bitcoin.block_height, 981250);
  assert.equal(verdict.bitcoin.block_height, METRECEPT_BLOCK_HEIGHT);
  assert.equal(verdict.bitcoin.block_hash, "0000000000000000000037e0d04dbba3ccccd52084c4c11c0315769a61535677");
  assert.equal(verdict.bitcoin.block_time, 1797985736);
  assert.deepEqual(verdict.bitcoin.transactions.map((t) => t.txid), [
    "c56006cbc4c506ebd77a2d5db231b4a0f4e81d1fa157b2ae25f014bef1275b0a",
    "dc49ea8c0b062259b59c3bdaf098a7dcc24def3e0ad0fdd7b33dca7d2053b355",
  ]);
  assert.ok(verdict.bitcoin.transactions.every((t) => t.confirmed === true && t.block_height === 981250));
  assert.equal(verdict.closes_clock_anchor_missing, true);
  assert.equal(verdict.clock_anchor_status, "EXTERNALLY_ANCHORED_OTS_AND_BITCOIN_EXHIBIT");
  assert.deepEqual(verdict.remaining_gaps, [
    "ACCOUNTABLE_OWNER_NOT_ESTABLISHED",
    "KEY_STATUS_FRESHNESS_NOT_ESTABLISHED",
    "POLICY_EFFECTIVENESS_NOT_ESTABLISHED",
    "GLOBAL_SINGLE_USE_NOT_ESTABLISHED",
    "DELIVERY_AND_RAIL_SETTLEMENT_NOT_ESTABLISHED",
  ]);
  assert.match(verdict.boundary, /synthetic demo receipt/);
  assert.equal(run([CLI]).status, 0);
});

test("Metrecept exhibit: every tampered leg fails closed; CLI exits 0/1/2", () => {
  const base = loadMetreceptExhibit();
  const cases = [
    ["jws", (e) => { const j = getJws(e); setJws(e, j.slice(0, -1) + (j.endsWith("A") ? "B" : "A")); }, /RECEIPT_DIGEST_NOT_PINNED|RECEIPT_SHA256_FIELD_MISMATCH/],
    ["jws signature", (e) => { const p = getJws(e).split("."); const sig = Buffer.from(p[2], "base64url"); sig[0] ^= 1; setJws(e, p[0] + "." + p[1] + "." + sig.toString("base64url")); }, /RECEIPT_SIGNATURE_INVALID/],
    ["inclusion digest", (e) => { e.inclusion.digest_sha256 = "0".repeat(64); }, /INCLUSION_DIGEST_MISMATCH/],
    ["inclusion leaf", (e) => { e.inclusion.leaf_sha256 = "0".repeat(64); }, /INCLUSION_LEAF_MISMATCH/],
    ["proof leaf", (e) => { e.proof.leaf = "0".repeat(64); }, /PROOF_LEAF_MISMATCH/],
    ["root", (e) => { e.inclusion.root_sha256 = "0".repeat(64); e.proof.root = "0".repeat(64); }, /ROOT_HASH_NOT_PINNED|COMMITMENT_DIGEST_MISMATCH/],
    ["leaf algo", (e) => { e.inclusion.leaf_algo = "sha256(raw-digest)"; }, /LEAF_ALGO_UNEXPECTED/],
    ["jwks retired", (e) => { e.jwks.keys.find((k) => k.kid === e.receipt.parsed_header.kid).status = "retired"; }, /JWKS_KEY_RETIRED/],
    ["jwks key", (e) => { e.jwks.keys.find((k) => k.kid === e.receipt.parsed_header.kid).x = "A".repeat(43); }, /JWKS_KEY_VALUE_NOT_PINNED|JWKS_SPKI_NOT_PINNED|RECEIPT_SIGNATURE_INVALID|JWKS_KEY_INVALID/],
    ["jwks missing", (e) => { e.jwks.keys = []; }, /JWKS_KEY_NOT_FOUND/],
    ["ots digest", (e) => { const b = Buffer.from(e.inclusion.commitment.attestations[0].ots_b64, "base64"); b[40] ^= 1; e.inclusion.commitment.attestations[0].ots_b64 = b.toString("base64"); }, /OTS_DIGEST_NOT_ROOT/],
    ["proof ots", (e) => { e.proof.ots = "AAAA"; }, /PROOF_OTS_NOT_IN_ATTESTATIONS/],
    ["bitcoin unconfirmed", (e) => { e.bitcoin.transactions[0].status.confirmed = false; }, /BITCOIN_TX_NOT_CONFIRMED/],
    ["bitcoin height", (e) => { e.bitcoin.transactions[0].status.block_height = 981251; }, /BITCOIN_TX_HEIGHT_MISMATCH/],
    ["bitcoin hash", (e) => { e.bitcoin.transactions[0].status.block_hash = "0".repeat(64); }, /BITCOIN_TX_BLOCK_HASH_MISMATCH/],
    ["calendar tx", (e) => { e.bitcoin.transactions[0].txid = "0".repeat(64); }, /OTS_CALENDAR_TX_MISMATCH/],
    ["slot", (e) => { e.slot_reference = "20261222T22Z"; }, /SLOT_REFERENCE_MISMATCH/],
    ["spec", (e) => { e.spec = "CG-VAR1-METRECEPT-CLOCK-EXHIBIT/2"; }, /EXHIBIT_SPEC/],
  ];
  for (const [name, mutate, expected] of cases) {
    const copy = structuredClone(base);
    mutate(copy);
    const verdict = computeMetreceptExhibitVerdict(copy);
    assert.equal(verdict.ok, false, name + " must fail");
    assert.ok(verdict.issues.some((issue) => expected.test(issue)), name + " issues=" + verdict.issues.join(","));
    assert.equal(verdict.closes_clock_anchor_missing, false, name);
    assert.ok(verdict.remaining_gaps.includes("CLOCK_ANCHOR_MISSING"), name);
  }
  assert.equal(computeMetreceptExhibitVerdict(null).ok, false);
  assert.equal(computeMetreceptExhibitVerdict(base, { expectedRoot: "f".repeat(64) }).ok, false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "metrecept-exhibit-test-"));
  try {
    const bad = structuredClone(base);
    bad.bitcoin.transactions[0].status.confirmed = false;
    const badPath = path.join(dir, "bad.json");
    fs.writeFileSync(badPath, JSON.stringify(bad, null, 2) + "\n");
    const rejected = run([CLI, "--verify-exhibit", badPath]);
    assert.equal(rejected.status, 1, rejected.stdout + rejected.stderr);
    const good = run([CLI, "--verify-exhibit", METRECEPT_EXHIBIT_PATH]);
    assert.equal(good.status, 0, good.stdout + good.stderr);
    assert.match(good.stdout, /EXTERNALLY_ANCHORED_OTS_AND_BITCOIN_EXHIBIT/);
    assert.equal(run([CLI, "--verify-exhibit", path.join(dir, "missing.json")]).status, 2);
    assert.equal(run([CLI, "--bogus"]).status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Metrecept exhibit: clock-anchor request uses the provider leaf encoding and pins the fixture leaf", () => {
  const request = buildClockAnchorRequest();
  const committed = JSON.parse(fs.readFileSync(CLOCK_ANCHOR_REQUEST_PATH, "utf8"));
  assert.deepEqual(committed, request);
  assert.equal(sha256(fs.readFileSync(CLOCK_ANCHOR_REQUEST_PATH)), "30cd6d9a6d4eb554d35677a9a2c1b2520c63e85ced2be37382b0e693fbc9c3dc");
  assert.equal(request.leaf.leaf_encoding, "sha256('metrecept-clock-external-leaf/v1' || digest32)");
  assert.equal(request.leaf.subject_digest_hex, "ac271dbc5681d2a719f22fc248efe0df89fe8cfb86df526e35291b21ad4cef90");
  assert.equal(request.leaf.leaf_bytes_hex, "d213051b20c129aa8a742719501adad349c30e5060ca736dfd047d8abd96c034");
  assert.equal(request.leaf.leaf_bytes_hex, providerExternalLeaf(ANCHORED_BODY_DIGEST));
  assert.equal(request.leaf.leaf_bytes_hex, ANCHORED_PROVIDER_LEAF_HEX);
  assert.equal(request.leaf.rfc6962_leaf_hash, "efca21082edbe4474732dbfcfda595f75a3387253525cad80632e8e241513674");
  assert.equal(request.leaf.rfc6962_leaf_hash, leafHash(ANCHORED_PROVIDER_LEAF_HEX));
  assert.notEqual(ANCHORED_PROVIDER_LEAF_HEX, ANCHORED_BODY_DIGEST);
  const readme = fs.readFileSync(path.join(EXAMPLE, "README.md"), "utf8");
  assert.match(readme, /30cd6d9a/);
  assert.match(readme, /metrecept-clock-external-leaf\/v1/);
});

test("Metrecept exhibit: docs carry the #340 carried-octet mapping and the exact exhibit digests", () => {
  const doc = fs.readFileSync(path.join(REPO, "docs", "ACP-340-EVIDENCE-DIGEST-MAPPING.md"), "utf8");
  const readme = fs.readFileSync(path.join(EXAMPLE, "README.md"), "utf8");
  const baselineDoc = fs.readFileSync(path.join(REPO, "docs", "VAR1-OFFLINE-ASSURANCE-BASELINE-2026-12-23.md"), "utf8");
  const var1Bytes = fs.readFileSync(path.join(EXAMPLE, "fixtures", "var1-receipt.json"));
  const nachweisBytes = fs.readFileSync(path.join(REPO, "test", "fixtures", "nachweis", "demo-allow-reduced.json"));
  assert.equal(sha256(var1Bytes), "5ef764922585a8dd51672a289b0503673d8e5c69864688d9b0c6d491e65cdb00");
  assert.equal(sha256(nachweisBytes), "cd0d57a1599b4e2ab188e5863e13f81e7d8492c79f3cb74faf58c6dfe708176b");
  const pretty = Buffer.from(JSON.stringify(JSON.parse(var1Bytes.toString("utf8")), null, 2), "utf8");
  assert.notEqual(sha256(pretty), sha256(var1Bytes), "reformatting changes carried-octet digest");
  assert.ok(doc.includes(sha256(var1Bytes)));
  assert.ok(doc.includes("urn:sha256:" + sha256(var1Bytes)));
  assert.ok(doc.includes("sha256:ac271dbc5681d2a719f22fc248efe0df89fe8cfb86df526e35291b21ad4cef90"));
  assert.ok(doc.includes(sha256(nachweisBytes)));
  assert.ok(doc.includes("3cbb6b2c1031230eb49f3f7169812d2cc9ffd9123ec140287739334bb4136e6b"));
  assert.match(doc, /exact carried octets/);
  assert.match(doc, /\[prevHash, intent, decision, reasons, railRef, createdAt, rest\]/);
  assert.match(doc, /7986374545/);
  assert.ok(readme.includes("ce650c297175f0aef632a6a957c4caf2c6094f246ff2fc35fc4590fc082bb8cc"));
  assert.match(readme, /synthetic=true/);
  assert.match(readme, /does not close|stay open|closes `CLOCK_ANCHOR_MISSING` for that exhibit only/);
  assert.ok(baselineDoc.includes("683cc70874202becddee8783bb6be011038bb58d07d8377b5b65a97f88ff2a1d") || baselineDoc.includes("metrecept-clock-exhibit.json"));
  assert.match(baselineDoc, /ACP-340-EVIDENCE-DIGEST-MAPPING/);
});
