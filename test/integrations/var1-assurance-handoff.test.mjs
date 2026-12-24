import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { buildBaselineReport, serializeReport, VAR1_RECEIPT_ID } from "../../examples/var1-offline-assurance/assurance.mjs";
import {
  buildHandoffFiles,
  createHandoffZip,
  HANDOFF_ARCHIVE_PATH,
  parseHandoffZip,
  verifyHandoffZip,
} from "../../examples/var1-offline-assurance/handoff.mjs";
import {
  ANCHORED_BODY_DIGEST,
  ANCHORED_LEAF_BYTES_HEX,
  ANCHORED_PROVIDER_LEAF_HEX,
  buildClockAnchorRequest,
  CLOCK_ANCHOR_EVIDENCE_SPEC,
  CLOCK_ANCHOR_REQUEST_PATH,
  METRECEPT_EXTERNAL_LEAF_ALGO,
  verifyClockAnchorEvidence,
} from "../../examples/var1-offline-assurance/clock-anchor.mjs";
import { leafHash, nodeHash } from "../../ops/production/integrations/witness.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..", "..");
const EXAMPLE = path.join(REPO, "examples", "var1-offline-assurance");
const HANDOFF_CLI = path.join(EXAMPLE, "handoff.mjs");
const CLOCK_CLI = path.join(EXAMPLE, "clock-anchor.mjs");
const HANDOFF_SHA = "895db6deba90d7bf07f98255bbbbee7d74ceefe0d31d88f5eb03073dc6415ab0";
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const run = (args) => spawnSync(process.execPath, args, { cwd: REPO, encoding: "utf8" });

test("VAR1 handoff: committed ZIP is deterministic, has the five intake files and passes every pin", () => {
  const built = buildHandoffFiles();
  const fresh = createHandoffZip(built);
  const committed = fs.readFileSync(HANDOFF_ARCHIVE_PATH);
  assert.ok(fresh.equals(committed), "fresh ZIP must equal the committed archive byte for byte");
  assert.equal(committed.length, 23709);
  assert.equal(sha256(committed), HANDOFF_SHA);
  assert.deepEqual(Object.keys(built.files), ["var1-receipt.json", "var1-intent.json", "baseline.json", "pins.json", "manifest.json"]);

  const parsed = parseHandoffZip(committed);
  assert.equal(parsed.ok, true, JSON.stringify(parsed.issues));
  assert.deepEqual(Object.keys(parsed.members).sort(), [...Object.keys(built.files)].sort());
  const manifest = JSON.parse(parsed.members["manifest.json"].toString("utf8"));
  assert.deepEqual(manifest.self_excluded, ["manifest.json"]);
  assert.equal(Object.hasOwn(manifest.files, "manifest.json"), false);
  assert.deepEqual(Object.keys(manifest.files).sort(), ["baseline.json", "pins.json", "var1-intent.json", "var1-receipt.json"]);
  for (const [name, entry] of Object.entries(manifest.files)) {
    assert.equal(entry.sha256, sha256(parsed.members[name]), name);
    assert.equal(entry.bytes, parsed.members[name].length, name);
    assert.ok(entry.source_pin.length > 0, name);
  }
  assert.deepEqual(parsed.members["baseline.json"], Buffer.from(serializeReport(buildBaselineReport()), "utf8"));
  const pins = JSON.parse(parsed.members["pins.json"].toString("utf8"));
  assert.equal(pins.issuer.key_id, "503d8ee46d581c649966569ae095e27041de83322e8e0480e5539e00d2d5d874");
  assert.match(pins.issuer.public_key_pem, /BEGIN PUBLIC KEY/);
  assert.deepEqual(Object.keys(pins.validity_window).slice(0, 3), ["not_before", "not_after", "evaluated_at"]);
  assert.equal(pins.validity_window.not_before, null);
  assert.equal(pins.validity_window.not_after, null);
  assert.equal(pins.subject.receipt_id, VAR1_RECEIPT_ID);

  const verified = verifyHandoffZip(committed);
  assert.equal(verified.ok, true, JSON.stringify(verified.issues));
  assert.equal(verified.archive_sha256, HANDOFF_SHA);
  assert.equal(verified.offline_result, "VERIFIED");
  assert.deepEqual(verified.issues, []);
});

test("VAR1 handoff: tampered archive, pins, manifest and missing files fail closed; CLI exits 0/1/2", () => {
  const good = fs.readFileSync(HANDOFF_ARCHIVE_PATH);

  const tamperedPins = buildHandoffFiles();
  tamperedPins.files["pins.json"] = Buffer.from(
    tamperedPins.files["pins.json"].toString("utf8").replace(/503d8ee4[0-9a-f]+/, "0".repeat(64)),
    "utf8",
  );
  const badPins = verifyHandoffZip(createHandoffZip(tamperedPins));
  assert.equal(badPins.ok, false);
  assert.ok(badPins.issues.includes("MANIFEST_SHA_pins.json"));
  assert.ok(badPins.issues.includes("PINS_KEY_ID_MISMATCH"));

  const tamperedManifest = buildHandoffFiles();
  const manifest = JSON.parse(tamperedManifest.files["manifest.json"].toString("utf8"));
  manifest.files["var1-receipt.json"].sha256 = "0".repeat(64);
  tamperedManifest.files["manifest.json"] = Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8");
  const badManifest = verifyHandoffZip(createHandoffZip(tamperedManifest));
  assert.equal(badManifest.ok, false);
  assert.ok(badManifest.issues.includes("MANIFEST_SHA_var1-receipt.json"));

  const missing = buildHandoffFiles();
  missing.order = missing.order.filter((name) => name !== "baseline.json");
  delete missing.files["baseline.json"];
  const badMissing = verifyHandoffZip(createHandoffZip(missing));
  assert.equal(badMissing.ok, false);
  assert.ok(badMissing.issues.includes("MISSING_MEMBER_baseline.json"));

  const flipped = Buffer.from(good);
  const at = flipped.indexOf(Buffer.from("VAR/1"));
  assert.ok(at > 0);
  flipped[at + 4] ^= 0x01;
  const badByte = verifyHandoffZip(flipped);
  assert.equal(badByte.ok, false);
  assert.ok(badByte.issues.some((issue) => /CRC_MISMATCH|MANIFEST_SHA|RECEIPT_NOT_JSON/.test(issue)));

  assert.equal(run([HANDOFF_CLI]).status, 0, "check mode must pass on the committed archive");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "var1-handoff-test-"));
  try {
    const badPath = path.join(dir, "bad.zip");
    fs.writeFileSync(badPath, flipped);
    const rejected = run([HANDOFF_CLI, "--verify", badPath]);
    assert.equal(rejected.status, 1, rejected.stdout + rejected.stderr);
    assert.match(rejected.stdout, /handoff verify: FAIL/);
    const outPath = path.join(dir, "out.zip");
    const out = run([HANDOFF_CLI, "--out", outPath]);
    assert.equal(out.status, 0, out.stdout + out.stderr);
    assert.ok(fs.readFileSync(outPath).equals(good), "--out must build identical bytes");
    assert.equal(run([HANDOFF_CLI, "--verify"]).status, 2);
    assert.equal(run([HANDOFF_CLI, "--bogus"]).status, 2);
    assert.equal(run([HANDOFF_CLI, "--verify", path.join(dir, "missing.zip")]).status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("VAR1 clock anchor: request binds the receipt body digest and RFC 6962 proof closes only that gap", () => {
  const request = buildClockAnchorRequest();
  const committed = JSON.parse(fs.readFileSync(CLOCK_ANCHOR_REQUEST_PATH, "utf8"));
  assert.deepEqual(committed, request, "committed clock-anchor-request.json must match the builder");
  assert.equal(request.record.receipt_id, VAR1_RECEIPT_ID);
  assert.equal(request.record.body_digest, ANCHORED_BODY_DIGEST);
  assert.equal(request.leaf.subject_digest_hex, ANCHORED_LEAF_BYTES_HEX);
  assert.equal(request.leaf.leaf_encoding, METRECEPT_EXTERNAL_LEAF_ALGO);
  assert.equal(request.leaf.leaf_bytes_hex, ANCHORED_PROVIDER_LEAF_HEX);
  assert.equal(request.leaf.rfc6962_leaf_hash, leafHash(ANCHORED_PROVIDER_LEAF_HEX));

  const h0 = leafHash(ANCHORED_PROVIDER_LEAF_HEX);
  const h1 = leafHash("11".repeat(32));
  const h2 = leafHash("22".repeat(32));
  const h3 = leafHash("33".repeat(32));
  const left = nodeHash(h0, h1);
  const right = nodeHash(h2, h3);
  const root = nodeHash(left, right);
  const evidence = {
    spec: CLOCK_ANCHOR_EVIDENCE_SPEC,
    provider: "synthetic-pilot-only",
    receipt_id: VAR1_RECEIPT_ID,
    subject_body_digest: ANCHORED_BODY_DIGEST,
    leaf_bytes_hex: ANCHORED_PROVIDER_LEAF_HEX,
    slot_reference: "synthetic-pilot:slot-42",
    anchored_at: "2026-06-01T00:00:00Z",
    tree: { tree_size: 4, root_hash: root },
    leaf_index: 0,
    inclusion_proof: [h1, right],
  };

  const unpinned = verifyClockAnchorEvidence(evidence);
  assert.equal(unpinned.ok, true, JSON.stringify(unpinned.issues));
  assert.equal(unpinned.inclusion_proof_verified, true);
  assert.equal(unpinned.closes_clock_anchor_missing, false);
  assert.equal(unpinned.clock_anchor_status, "INCLUSION_PROOF_CONSISTENT_ROOT_NOT_PINNED");
  assert.ok(unpinned.remaining_gaps.includes("CLOCK_ANCHOR_MISSING"));

  const pinned = verifyClockAnchorEvidence(evidence, { pinnedRootHash: root });
  assert.equal(pinned.ok, true, JSON.stringify(pinned.issues));
  assert.equal(pinned.closes_clock_anchor_missing, true);
  assert.equal(pinned.clock_anchor_status, "EXTERNALLY_ANCHORED_UNDER_PINNED_PROVIDER_ROOT");
  assert.equal(pinned.remaining_gaps.includes("CLOCK_ANCHOR_MISSING"), false);
  assert.equal(pinned.remaining_gaps.length, 5);
  for (const code of [
    "ACCOUNTABLE_OWNER_NOT_ESTABLISHED",
    "KEY_STATUS_FRESHNESS_NOT_ESTABLISHED",
    "POLICY_EFFECTIVENESS_NOT_ESTABLISHED",
    "GLOBAL_SINGLE_USE_NOT_ESTABLISHED",
    "DELIVERY_AND_RAIL_SETTLEMENT_NOT_ESTABLISHED",
  ]) {
    assert.ok(pinned.remaining_gaps.includes(code), code);
  }

  const badProof = structuredClone(evidence);
  badProof.inclusion_proof = [h1, "00".repeat(32)];
  assert.equal(verifyClockAnchorEvidence(badProof, { pinnedRootHash: root }).ok, false);

  const badLeaf = structuredClone(evidence);
  badLeaf.leaf_bytes_hex = "ff".repeat(32);
  assert.ok(verifyClockAnchorEvidence(badLeaf).issues.includes("LEAF_BYTES_DO_NOT_MATCH_BODY_DIGEST"));

  const badDigest = structuredClone(evidence);
  badDigest.subject_body_digest = "sha256:" + "ab".repeat(32);
  assert.ok(verifyClockAnchorEvidence(badDigest).issues.includes("SUBJECT_BODY_DIGEST_MISMATCH"));

  const badReceipt = structuredClone(evidence);
  badReceipt.receipt_id = "urn:sha256:" + "0".repeat(64);
  assert.ok(verifyClockAnchorEvidence(badReceipt).issues.includes("RECEIPT_ID_MISMATCH"));

  const badSlot = structuredClone(evidence);
  badSlot.slot_reference = "";
  assert.ok(verifyClockAnchorEvidence(badSlot).issues.includes("SLOT_REFERENCE_MISSING"));

  assert.ok(
    verifyClockAnchorEvidence(evidence, { pinnedRootHash: "f".repeat(64) }).issues.includes("ROOT_HASH_NOT_PINNED"),
  );

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "var1-clock-test-"));
  try {
    const goodPath = path.join(dir, "evidence.json");
    fs.writeFileSync(goodPath, JSON.stringify(evidence, null, 2) + "\n");
    const accepted = run([CLOCK_CLI, "--verify-evidence", goodPath, "--root", root]);
    assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
    assert.match(accepted.stdout, /EXTERNALLY_ANCHORED_UNDER_PINNED_PROVIDER_ROOT/);
    const tamperedPath = path.join(dir, "bad.json");
    fs.writeFileSync(tamperedPath, JSON.stringify(badProof, null, 2) + "\n");
    assert.equal(run([CLOCK_CLI, "--verify-evidence", tamperedPath, "--root", root]).status, 1);
    assert.equal(run([CLOCK_CLI, "--verify-evidence"]).status, 2);
    assert.equal(run([CLOCK_CLI, "--bogus"]).status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("VAR1 handoff: approved Metrecept sentence is present, bounded and not a partnership claim", () => {
  const readme = fs.readFileSync(path.join(EXAMPLE, "README.md"), "utf8");
  const doc = fs.readFileSync(path.join(REPO, "docs", "VAR1-OFFLINE-ASSURANCE-BASELINE-2026-12-23.md"), "utf8");
  const sentence =
    "The free baseline covers what a stranger can check offline from the supplied bytes. Where a live dispute or a counterparty needs more — an existence time bound, or a signed report — that step is an external-assurance engagement; Metrecept's £250 evidence pack is one such layer.";
  const normalizedReadme = readme.replace(/\s+/g, " ");
  assert.ok(normalizedReadme.includes(sentence), "README must quote the approved sentence verbatim");
  assert.match(readme, /No partnership, endorsement, adoption/);
  assert.match(doc, /No partnership|no partnership/);
  assert.match(readme, /What VERIFIED means here/);
  assert.match(readme, /OFFLINE_VERIFIED_IS_NOT_TIME_PROOF/);
  assert.match(readme, /PIN_VALIDITY_EVALUATED_AT_SIGNED_ISSUED_AT/);
  const attrs = fs.readFileSync(path.join(REPO, ".gitattributes"), "utf8");
  assert.match(attrs, /examples\/var1-offline-assurance\/\*\* -text/);
});
