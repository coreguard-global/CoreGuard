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
  computeFixtureAnchorVerdict,
  FIXTURE_ANCHOR_BLOCK_HEIGHT,
  FIXTURE_ANCHOR_CAPTURE_PATH,
  FIXTURE_ANCHOR_CAPTURE_SPEC,
  FIXTURE_ANCHOR_ROOT,
  FIXTURE_ANCHOR_SLOT,
  loadFixtureAnchorCapture,
} from "../../examples/var1-offline-assurance/clock-anchor.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..", "..");
const CLI = path.join(REPO, "examples", "var1-offline-assurance", "clock-anchor.mjs");
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const run = (args) => spawnSync(process.execPath, args, { cwd: REPO, encoding: "utf8" });

test("VAR1 fixture anchor: Metrecept slot 20261224T02Z closes CLOCK_ANCHOR_MISSING for the synthetic fixture only", () => {
  const capture = loadFixtureAnchorCapture();
  assert.equal(capture.spec, FIXTURE_ANCHOR_CAPTURE_SPEC);
  assert.equal(sha256(fs.readFileSync(FIXTURE_ANCHOR_CAPTURE_PATH)), "1243ced171b3511fcdcd17c4389887eadc5d59dcce20f7b1861bf76636b09151");
  assert.equal(capture.subject.body_digest, ANCHORED_BODY_DIGEST);
  assert.equal(capture.inclusion.slot, "20261224T02Z");
  assert.equal(capture.inclusion.leaf_sha256, "d213051b20c129aa8a742719501adad349c30e5060ca736dfd047d8abd96c034");
  assert.equal(capture.inclusion.root_sha256, "efca21082edbe4474732dbfcfda595f75a3387253525cad80632e8e241513674");
  assert.equal(capture.bitcoin.block_height, 981385);

  const verdict = computeFixtureAnchorVerdict(capture);
  assert.equal(verdict.ok, true, JSON.stringify(verdict.issues));
  assert.deepEqual(verdict.issues, []);
  assert.equal(verdict.subject_body_digest, ANCHORED_BODY_DIGEST);
  assert.equal(verdict.leaf_sha256, ANCHORED_PROVIDER_LEAF_HEX);
  assert.equal(verdict.leaf_sha256, verdict.leaf_sha256.toLowerCase());
  assert.equal(verdict.rfc6962_leaf_hash, FIXTURE_ANCHOR_ROOT);
  assert.equal(verdict.root_sha256, FIXTURE_ANCHOR_ROOT);
  assert.equal(verdict.slot_reference, FIXTURE_ANCHOR_SLOT);
  assert.equal(verdict.leaf_index, 0);
  assert.equal(verdict.tree_size, 1);
  assert.equal(verdict.inclusion_proof_verified, true);
  assert.equal(verdict.ots_digest_matches_root, true);
  assert.equal(verdict.ots_attestations.length, 3);
  assert.ok(verdict.ots_attestations.every((a) => a.digest_matches_root === true));
  assert.equal(verdict.bitcoin.block_height, FIXTURE_ANCHOR_BLOCK_HEIGHT);
  assert.equal(verdict.bitcoin.block_hash, "000000000000000000000f58b95908128ac8c439731ab41d56a4d461ba403d16");
  assert.equal(verdict.bitcoin.block_time, 1798083608);
  assert.deepEqual(verdict.bitcoin.transactions.map((t) => t.txid), [
    "85e5f1fe21b9062a60b24eb5e1d53b067f0da929a190de6b434bbbb452d0b121",
    "e24d10dc25dc9783b5fc00e8e9e7e4d9d05f53ea743022743ff63688ee92e33a",
  ]);
  assert.ok(verdict.bitcoin.transactions.every((t) => t.confirmed === true && t.block_height === 981385));
  assert.equal(verdict.closes_clock_anchor_missing, true);
  assert.equal(verdict.clock_anchor_status, "EXTERNALLY_ANCHORED_OTS_AND_BITCOIN_FIXTURE");
  assert.deepEqual(verdict.remaining_gaps, [
    "ACCOUNTABLE_OWNER_NOT_ESTABLISHED",
    "KEY_STATUS_FRESHNESS_NOT_ESTABLISHED",
    "POLICY_EFFECTIVENESS_NOT_ESTABLISHED",
    "GLOBAL_SINGLE_USE_NOT_ESTABLISHED",
    "DELIVERY_AND_RAIL_SETTLEMENT_NOT_ESTABLISHED",
  ]);
  assert.match(verdict.boundary, /synthetic VAR\/1 fixture body digest only/);
  assert.doesNotMatch(JSON.stringify(capture), /api[_-]?key|bearer|password|secret/i);

  const cli = run([CLI, "--verify-fixture-anchor"]);
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  assert.match(cli.stdout, /EXTERNALLY_ANCHORED_OTS_AND_BITCOIN_FIXTURE/);
});

test("VAR1 fixture anchor: tampered capture fails closed; CLI exits 1/2 on bad input", () => {
  const base = loadFixtureAnchorCapture();
  const cases = [
    ["root", (c) => { c.inclusion.root_sha256 = "0".repeat(64); c.proof.root = "0".repeat(64); }, /ROOT_HASH_NOT_PINNED|COMMITMENT_DIGEST_MISMATCH/],
    ["leaf", (c) => { c.inclusion.leaf_sha256 = "0".repeat(64); }, /INCLUSION_LEAF_MISMATCH/],
    ["subject digest", (c) => { c.subject.body_digest = "sha256:" + "0".repeat(64); }, /SUBJECT_BODY_DIGEST_MISMATCH|INCLUSION_DIGEST_MISMATCH/],
    ["receipt id", (c) => { c.subject.receipt_id = "urn:sha256:" + "0".repeat(64); }, /RECEIPT_ID_MISMATCH/],
    ["slot", (c) => { c.slot_reference = "20261224T01Z"; }, /SLOT_REFERENCE_MISMATCH/],
    ["proof path", (c) => { c.proof.path = ["00".repeat(32)]; }, /PROOF_PATH_MISMATCH/],
    ["proof leaf", (c) => { c.proof.leaf = "0".repeat(64); }, /PROOF_LEAF_MISMATCH/],
    ["open slot", (c) => { c.inclusion.status = "open"; }, /INCLUSION_STATUS_NOT_COMMITTED/],
    ["ots digest", (c) => { const b = Buffer.from(c.inclusion.commitment.attestations[0].ots_b64, "base64"); b[40] ^= 1; c.inclusion.commitment.attestations[0].ots_b64 = b.toString("base64"); }, /OTS_DIGEST_NOT_ROOT/],
    ["proof ots", (c) => { c.proof.ots = "AAAA"; }, /PROOF_OTS_NOT_IN_ATTESTATIONS/],
    ["tx unconfirmed", (c) => { c.bitcoin.transactions[0].status.confirmed = false; }, /BITCOIN_TX_NOT_CONFIRMED/],
    ["tx height", (c) => { c.bitcoin.transactions[0].status.block_height = 981386; }, /BITCOIN_TX_HEIGHT_MISMATCH/],
    ["tx block hash", (c) => { c.bitcoin.transactions[0].status.block_hash = "0".repeat(64); }, /BITCOIN_TX_BLOCK_HASH_MISMATCH/],
    ["calendar tx", (c) => { c.bitcoin.transactions[0].txid = "0".repeat(64); }, /OTS_CALENDAR_TX_MISMATCH/],
    ["spec", (c) => { c.spec = "CG-VAR1-METRECEPT-FIXTURE-ANCHOR/2"; }, /CAPTURE_SPEC/],
  ];
  for (const [name, mutate, expected] of cases) {
    const copy = structuredClone(base);
    mutate(copy);
    const verdict = computeFixtureAnchorVerdict(copy);
    assert.equal(verdict.ok, false, name + " must fail");
    assert.ok(verdict.issues.some((i) => expected.test(i)), name + " issues=" + verdict.issues.join(","));
    assert.equal(verdict.closes_clock_anchor_missing, false, name);
    assert.ok(verdict.remaining_gaps.includes("CLOCK_ANCHOR_MISSING"), name);
  }
  assert.equal(computeFixtureAnchorVerdict(null).ok, false);
  assert.equal(computeFixtureAnchorVerdict(base, { expectedSlot: "20261224T01Z" }).ok, false);
  assert.equal(computeFixtureAnchorVerdict(base, { expectedRoot: "f".repeat(64) }).ok, false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "var1-fixture-anchor-test-"));
  try {
    const bad = structuredClone(base);
    bad.inclusion.status = "open";
    const badPath = path.join(dir, "bad.json");
    fs.writeFileSync(badPath, JSON.stringify(bad, null, 2) + "\n");
    const rejected = run([CLI, "--verify-fixture-anchor", badPath]);
    assert.equal(rejected.status, 1, rejected.stdout + rejected.stderr);
    assert.equal(run([CLI, "--verify-fixture-anchor", path.join(dir, "missing.json")]).status, 2);
    assert.equal(run([CLI, "--verify-fixture-anchor", badPath, "extra"]).status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
