import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildJwksSnapshotManifest,
  computeFixtureAnchorVerdict,
  FIXTURE_ANCHOR_ROOT,
  JWKS_JCS_DOMAIN,
  JWKS_RAW_DOMAIN,
  loadFixtureAnchorCapture,
  loadFixtureBlockHeader,
  verifyFixtureAnchorLive,
  verifyJwksSnapshotManifest,
} from "../../examples/var1-offline-assurance/clock-anchor.mjs";
import {
  canonicalizeJcs,
  canonicalizeJcsText,
  jcsJwksDigest,
  parseJsonStrict,
  rawJwksDigest,
} from "../../examples/var1-offline-assurance/rfc8785-jcs.mjs";
import {
  parseOtsProof,
  verifyBitcoinBlockHeader,
  verifyOtsAttestationChain,
} from "../../examples/var1-offline-assurance/ots-proof.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..", "..");
const CLI = path.join(REPO, "examples", "var1-offline-assurance", "clock-anchor.mjs");
const MANIFEST_PATH = path.join(REPO, "examples", "var1-offline-assurance", "metrecept-jwks-snapshot-manifest-exercise.json");
const loadManifest = () => JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));

function manifestOptions(manifest) {
  return {
    pinnedRootHash: manifest.pinned.root,
    pinnedRawDigest: manifest.pinned.raw_digest,
    pinnedJcsDigest: manifest.pinned.jcs_digest,
    pinnedKid: manifest.pinned.kid,
    pinnedKeyX: manifest.pinned.key_x,
    sameSlotAs: manifest.pinned.slot,
    expectedSlot: manifest.pinned.slot,
  };
}

function expectCode(fn, code) {
  assert.throws(fn, (error) => error && error.code === code, `expected ${code}`);
}

test("RFC 8785 JCS: key ordering, UTF-16 order, numbers and minimal escapes", () => {
  const orderingInput =
    '{"\\u20ac":"Euro Sign","\\r":"Carriage Return","1":"One","\\ufb33":"Hebrew Letter Dalet With Dagesh","\\u0080":"Control","\\ud83d\\ude00":"Emoji: Grinning Face","\\u00f6":"Latin Small Letter O With Diaeresis"}';
  const orderingExpected =
    '{"\\r":"Carriage Return","1":"One","\u0080":"Control","\u00f6":"Latin Small Letter O With Diaeresis","\u20ac":"Euro Sign","\ud83d\ude00":"Emoji: Grinning Face","\ufb33":"Hebrew Letter Dalet With Dagesh"}';
  assert.equal(canonicalizeJcsText(orderingInput), orderingExpected);

  const numbers = { numbers: [333333333.33333329, 1e30, 4.5, 2e-3, 1e-27, 1e21, 1e-7, 1e-6, -0] };
  assert.equal(
    canonicalizeJcs(numbers),
    '{"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27,1e+21,1e-7,0.000001,0]}',
  );

  const strings = { s: "\u0000\b\t\n\f\r\u001f\"\\", euro: "€", emoji: "😀" };
  assert.equal(
    canonicalizeJcs(strings),
    '{"emoji":"😀","euro":"€","s":"\\u0000\\b\\t\\n\\f\\r\\u001f\\"\\\\"}',
  );

  assert.equal(canonicalizeJcs({ b: 1, a: [true, null, { z: 2, y: 1 }] }), '{"a":[true,null,{"y":1,"z":2}],"b":1}');
  assert.equal(canonicalizeJcs({ "\u0000": 1, "\u0001": 2 }), '{"\\u0000":1,"\\u0001":2}');
});

test("RFC 8785 JCS: duplicate keys, lone surrogates, non-finite numbers and bad syntax are rejected", () => {
  expectCode(() => parseJsonStrict('{"a":1,"a":2}'), "JCS_DUPLICATE_KEY");
  expectCode(() => parseJsonStrict('{"a":{"b":1,"b":2}}'), "JCS_DUPLICATE_KEY");
  expectCode(() => parseJsonStrict('"\\ud800"'), "JCS_LONE_SURROGATE");
  expectCode(() => parseJsonStrict('"\\udc00"'), "JCS_LONE_SURROGATE");
  expectCode(() => canonicalizeJcs({ s: "\ud800" }), "JCS_LONE_SURROGATE");
  expectCode(() => canonicalizeJcs(Number.NaN), "JCS_NUMBER_NOT_FINITE");
  expectCode(() => canonicalizeJcs(Number.POSITIVE_INFINITY), "JCS_NUMBER_NOT_FINITE");
  expectCode(() => parseJsonStrict("1e400"), "JCS_NUMBER_NOT_FINITE");
  expectCode(() => parseJsonStrict('{"a":1} trailing'), "JCS_SYNTAX");
  expectCode(() => parseJsonStrict('{"a":01}'), "JCS_SYNTAX");
  expectCode(() => parseJsonStrict("{'a':1}"), "JCS_SYNTAX");
  assert.equal(parseJsonStrict(' { "a" : 1 } ').a, 1);
});

test("JWKS manifest: raw and JCS digests are domain-separated and same-slot dual anchors close key freshness", () => {
  const manifest = loadManifest();
  const rawText = Buffer.from(manifest.raw_http_body_b64, "base64").toString("utf8");
  assert.notEqual(rawJwksDigest(rawText), jcsJwksDigest(rawText));
  assert.equal(JWKS_RAW_DOMAIN, "CG-VAR1:JWKS-SNAPSHOT:RAW:V1\u0000");
  assert.equal(JWKS_JCS_DOMAIN, "CG-VAR1:JWKS-SNAPSHOT:JCS:V1\u0000");
  assert.notEqual(manifest.raw_digest, manifest.jcs_digest);
  assert.notEqual(manifest.raw_digest, manifest.raw_http_body_sha256);

  const rebuilt = buildJwksSnapshotManifest(rawText, { activeKid: manifest.active_kid });
  assert.equal(rebuilt.raw_digest, manifest.raw_digest);
  assert.equal(rebuilt.jcs_digest, manifest.jcs_digest);
  assert.equal(rebuilt.raw_http_body_sha256, manifest.raw_http_body_sha256);
  assert.equal(rebuilt.jcs_canonical_utf8_b64, manifest.jcs_canonical_utf8_b64);

  const verdict = verifyJwksSnapshotManifest(manifest, manifestOptions(manifest));
  assert.equal(verdict.ok, true, JSON.stringify(verdict.issues));
  assert.deepEqual(verdict.issues, []);
  assert.equal(verdict.spec, "CG-VAR1-JWKS-SNAPSHOT-ANCHOR/2");
  assert.equal(verdict.pinned_raw_digest_matches, true);
  assert.equal(verdict.pinned_jcs_digest_matches, true);
  assert.equal(verdict.key_pinned, true);
  assert.equal(verdict.same_slot, true);
  assert.equal(verdict.raw_clock_anchor_status, "EXTERNALLY_ANCHORED_UNDER_PINNED_PROVIDER_ROOT");
  assert.equal(verdict.jcs_clock_anchor_status, "EXTERNALLY_ANCHORED_UNDER_PINNED_PROVIDER_ROOT");
  assert.equal(verdict.closes_key_status_freshness, true);
  assert.equal(verdict.key_status_freshness_status, "KEY_STATUS_ANCHORED_UNDER_PINNED_RAW_AND_JCS_SNAPSHOT");
  assert.ok(!verdict.remaining_gaps.includes("KEY_STATUS_FRESHNESS_NOT_ESTABLISHED"));
  assert.ok(verdict.remaining_gaps.includes("CLOCK_ANCHOR_MISSING"));
  assert.match(verdict.boundary, /does not prove absence of silent compromise/);
  assert.match(verdict.boundary, /split-view equivocation/);

  const cli = spawnSync(
    process.execPath,
    [
      CLI,
      "--verify-jwks-manifest",
      MANIFEST_PATH,
      "--root",
      manifest.pinned.root,
      "--raw-digest",
      manifest.pinned.raw_digest,
      "--jcs-digest",
      manifest.pinned.jcs_digest,
      "--slot",
      manifest.pinned.slot,
      "--same-slot",
      manifest.pinned.slot,
      "--kid",
      manifest.pinned.kid,
      "--key-x",
      manifest.pinned.key_x,
    ],
    { cwd: REPO, encoding: "utf8" },
  );
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  assert.match(cli.stdout, /KEY_STATUS_ANCHORED_UNDER_PINNED_RAW_AND_JCS_SNAPSHOT/);
});

test("JWKS manifest: raw tamper, canonical tamper, slot/root/leaf collision and missing pins fail closed", () => {
  const base = loadManifest();
  const opts = manifestOptions(base);
  const failing = [
    ["raw body changed", (m) => { const b = Buffer.from(m.raw_http_body_b64, "base64"); b[b.length - 2] ^= 1; m.raw_http_body_b64 = b.toString("base64"); }, {}],
    ["canonical bytes changed", (m) => { m.jcs_canonical_utf8_b64 = Buffer.from("{}", "utf8").toString("base64"); }, {}],
    ["raw digest replaced by JCS digest", (m) => { m.raw_digest = m.jcs_digest; }, {}],
    ["domain prefix changed", (m) => { m.domain_prefixes.jcs = "CG-VAR1:JWKS-SNAPSHOT:RAW:V1\u0000"; }, {}],
    ["evidence slot differs", (m) => { m.clock_anchor_evidence.jcs.slot_reference = "other-slot"; }, {}],
    ["evidence root differs", (m) => { m.clock_anchor_evidence.raw.tree.root_hash = "0".repeat(64); }, {}],
    ["leaf collision", (m) => { m.clock_anchor_evidence.raw.leaf_bytes_hex = m.clock_anchor_evidence.jcs.leaf_bytes_hex; }, {}],
    ["wrong pinned key", (m) => m, { pinnedKeyX: "A".repeat(43) }],
    ["wrong pinned root", (m) => m, { pinnedRootHash: "f".repeat(64) }],
    ["missing evidence", (m) => { delete m.clock_anchor_evidence; }, {}],
    ["duplicate key in raw JSON", (m) => { const raw = '{"keys":[],"keys":[]}'; m.raw_http_body_b64 = Buffer.from(raw, "utf8").toString("base64"); }, {}],
  ];
  for (const [name, mutate, override] of failing) {
    const copy = structuredClone(base);
    mutate(copy);
    const verdict = verifyJwksSnapshotManifest(copy, { ...opts, ...override });
    assert.equal(verdict.ok, false, name + " must fail issues=" + verdict.issues.join(","));
    assert.equal(verdict.closes_key_status_freshness, false, name);
    assert.ok(verdict.remaining_gaps.includes("KEY_STATUS_FRESHNESS_NOT_ESTABLISHED"), name);
  }
  for (const [name, override] of [
    ["no pinned raw digest", { pinnedRawDigest: undefined }],
    ["no pinned JCS digest", { pinnedJcsDigest: undefined }],
    ["no pinned root", { pinnedRootHash: undefined }],
  ]) {
    const verdict = verifyJwksSnapshotManifest(structuredClone(base), { ...opts, ...override });
    assert.equal(verdict.closes_key_status_freshness, false, name);
    assert.ok(verdict.remaining_gaps.includes("KEY_STATUS_FRESHNESS_NOT_ESTABLISHED"), name);
  }
  assert.equal(verifyJwksSnapshotManifest(null, opts).closes_key_status_freshness, false);
});

test("OTS proof: full tree, pending commitment and upgrade proof reach the Bitcoin block-header merkle root", () => {
  const capture = loadFixtureAnchorCapture();
  const header = loadFixtureBlockHeader();
  const headerResult = verifyBitcoinBlockHeader({
    header_hex: header.header_hex,
    expected_hash: capture.bitcoin.block_hash,
    expected_merkle_root_display_hex: header.merkle_root_display_hex,
    expected_time: capture.bitcoin.block_time,
  });
  assert.equal(headerResult.ok, true, JSON.stringify(headerResult.issues));
  assert.equal(headerResult.block_hash, "000000000000000000000f58b95908128ac8c439731ab41d56a4d461ba403d16");
  assert.equal(headerResult.merkle_root_internal_hex, "af145b7ff1dacc2a9c3ebc1c81a89af6fea85f00dbe685cd519d1506c893d9a8");
  assert.equal(headerResult.merkle_root_display_hex, "a8d993c806159d51cd85e6db005fa8fef69aa8811cbc3e9c2accdaf17f5b14af");
  assert.equal(headerResult.block_time, 1798083608);

  const proof = parseOtsProof(capture.inclusion.commitment.attestations[0].ots_b64, { expectedRootHex: FIXTURE_ANCHOR_ROOT });
  assert.equal(proof.attestations.length, 1);
  assert.equal(proof.attestations[0].type, "pending");
  assert.equal(proof.attestations[0].uri, "https://alice.btc.calendar.opentimestamps.org");

  const chains = capture.inclusion.commitment.attestations.map((att) =>
    verifyOtsAttestationChain({
      ots_b64: att.ots_b64,
      upgrade_b64: att.upgrade_b64,
      root_hex: FIXTURE_ANCHOR_ROOT,
      calendar: att.calendar,
    }),
  );
  assert.ok(chains.every((chain) => chain.ok), JSON.stringify(chains.map((chain) => chain.issues)));
  assert.equal(chains[0].bitcoin_attestations[0].height, 981385);
  assert.equal(chains[1].bitcoin_attestations[0].height, 981385);
  assert.equal(chains[0].bitcoin_attestations[0].digest_hex, headerResult.merkle_root_internal_hex);
  assert.equal(chains[1].bitcoin_attestations[0].digest_hex, headerResult.merkle_root_internal_hex);
  assert.equal(chains[2].bitcoin_attestations[0].height, 981394);
  assert.notEqual(chains[2].bitcoin_attestations[0].digest_hex, headerResult.merkle_root_internal_hex);

  const verdict = computeFixtureAnchorVerdict(capture);
  assert.equal(verdict.ok, true, JSON.stringify(verdict.issues));
  assert.equal(verdict.ots_proof_chain_verified, true);
  assert.equal(verdict.ots_bitcoin_chains_verified, 2);
  assert.equal(verdict.block_header.verified, true);
  assert.equal(verdict.closes_clock_anchor_missing, true);
  assert.equal(verdict.remaining_gaps.includes("CLOCK_ANCHOR_MISSING"), false);
  assert.equal(verdict.remaining_gaps.length, 5);

  // Tamper the calendar upgrade proof, the detached proof, and the block header.
  const tamperedUpgrade = loadFixtureAnchorCapture();
  const up = Buffer.from(tamperedUpgrade.inclusion.commitment.attestations[0].upgrade_b64, "base64");
  up[20] ^= 1;
  tamperedUpgrade.inclusion.commitment.attestations[0].upgrade_b64 = up.toString("base64");
  const tamperedChain = verifyOtsAttestationChain({
    ots_b64: tamperedUpgrade.inclusion.commitment.attestations[0].ots_b64,
    upgrade_b64: tamperedUpgrade.inclusion.commitment.attestations[0].upgrade_b64,
    root_hex: FIXTURE_ANCHOR_ROOT,
    calendar: tamperedUpgrade.inclusion.commitment.attestations[0].calendar,
  });
  assert.equal(tamperedChain.ok, true);
  assert.notEqual(tamperedChain.bitcoin_attestations[0].digest_hex, headerResult.merkle_root_internal_hex);
  const badUpgradeVerdict = computeFixtureAnchorVerdict(tamperedUpgrade);
  assert.equal(badUpgradeVerdict.ok, false);
  assert.ok(badUpgradeVerdict.issues.includes("OTS_BITCOIN_CHAIN_NOT_IN_EXPECTED_BLOCK"));
  assert.ok(badUpgradeVerdict.remaining_gaps.includes("CLOCK_ANCHOR_MISSING"));

  const malformedUpgrade = loadFixtureAnchorCapture();
  const malformed = Buffer.from(malformedUpgrade.inclusion.commitment.attestations[0].upgrade_b64, "base64");
  malformed[0] = 0xfe;
  malformedUpgrade.inclusion.commitment.attestations[0].upgrade_b64 = malformed.toString("base64");
  assert.equal(verifyOtsAttestationChain({
    ots_b64: malformedUpgrade.inclusion.commitment.attestations[0].ots_b64,
    upgrade_b64: malformedUpgrade.inclusion.commitment.attestations[0].upgrade_b64,
    root_hex: FIXTURE_ANCHOR_ROOT,
    calendar: malformedUpgrade.inclusion.commitment.attestations[0].calendar,
  }).ok, false);

  const tamperedDetached = Buffer.from(capture.inclusion.commitment.attestations[0].ots_b64, "base64");
  tamperedDetached[40] ^= 1;
  assert.equal(verifyOtsAttestationChain({
    ots_b64: tamperedDetached.toString("base64"),
    upgrade_b64: capture.inclusion.commitment.attestations[0].upgrade_b64,
    root_hex: FIXTURE_ANCHOR_ROOT,
    calendar: capture.inclusion.commitment.attestations[0].calendar,
  }).ok, false);

  const badHeaderHex = header.header_hex.slice(0, 100) + (header.header_hex[100] === "0" ? "1" : "0") + header.header_hex.slice(101);
  assert.equal(verifyBitcoinBlockHeader({ header_hex: badHeaderHex, expected_hash: header.block_hash }).ok, false);
  const badHeaderVerdict = computeFixtureAnchorVerdict(capture, {
    blockHeader: { ...header, merkle_root_display_hex: "0".repeat(64) },
  });
  assert.equal(badHeaderVerdict.ok, false);
  assert.ok(badHeaderVerdict.issues.includes("BITCOIN_HEADER_MERKLE_ROOT_MISMATCH"));
  assert.ok(badHeaderVerdict.remaining_gaps.includes("CLOCK_ANCHOR_MISSING"));
});

test("Blockstream live re-check: fresh block header and transaction statuses are validated and mismatches fail", async () => {
  const capture = loadFixtureAnchorCapture();
  const header = loadFixtureBlockHeader();
  const makeFetch = ({ badTx = false, badMerkle = false } = {}) => async (url) => {
    if (url.endsWith("/block-height/981385")) return new Response(`${capture.bitcoin.block_hash}\n`, { status: 200 });
    if (url.endsWith(`/block/${capture.bitcoin.block_hash}/header`)) return new Response(`${header.header_hex}\n`, { status: 200 });
    if (url.endsWith(`/block/${capture.bitcoin.block_hash}`)) {
      return new Response(JSON.stringify({
        id: capture.bitcoin.block_hash,
        height: capture.bitcoin.block_height,
        timestamp: capture.bitcoin.block_time,
        merkle_root: badMerkle ? "0".repeat(64) : header.merkle_root_display_hex,
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    const txid = url.split("/tx/")[1]?.split("/")[0];
    const tx = capture.bitcoin.transactions.find((entry) => entry.txid === txid);
    return new Response(JSON.stringify({
      confirmed: badTx && txid === tx?.txid ? false : true,
      block_height: capture.bitcoin.block_height,
      block_hash: capture.bitcoin.block_hash,
      block_time: capture.bitcoin.block_time,
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  const okVerdict = await verifyFixtureAnchorLive(capture, { fetchImpl: makeFetch() });
  assert.equal(okVerdict.ok, true, JSON.stringify(okVerdict.issues));
  assert.equal(okVerdict.live_recheck.ok, true);
  assert.equal(okVerdict.live_recheck.transactions.every((tx) => tx.ok === true), true);
  assert.equal(okVerdict.closes_clock_anchor_missing, true);

  const badTxVerdict = await verifyFixtureAnchorLive(capture, { fetchImpl: makeFetch({ badTx: true }) });
  assert.equal(badTxVerdict.live_recheck.ok, false);
  assert.equal(badTxVerdict.ok, false);
  assert.ok(badTxVerdict.issues.includes("LIVE_BLOCKSTREAM_RECHECK_FAILED"));
  assert.ok(badTxVerdict.remaining_gaps.includes("CLOCK_ANCHOR_MISSING"));

  const badMerkleVerdict = await verifyFixtureAnchorLive(capture, { fetchImpl: makeFetch({ badMerkle: true }) });
  assert.equal(badMerkleVerdict.live_recheck.ok, false);
  assert.equal(badMerkleVerdict.ok, false);
  assert.ok(badMerkleVerdict.issues.includes("LIVE_BLOCKSTREAM_RECHECK_FAILED"));
});
