import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  ANCHORED_BODY_DIGEST,
  ANCHORED_PROVIDER_LEAF_HEX,
  canonicalJwksDigest,
  JWKS_SNAPSHOT_SPEC,
  providerExternalLeaf,
  stableStringify,
  verifyClockAnchorEvidence,
  verifyJwksSnapshotAnchor,
} from "../../examples/var1-offline-assurance/clock-anchor.mjs";
import { leafHash, nodeHash } from "../../ops/production/integrations/witness.mjs";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const bodySlot = "synthetic-pilot:slot-42";
const pinnedKid = "M-PUkBdcJrORH_GeytXb4Tr-4dt9Ic1W-rmIPgDBVrM";
const pinnedX = "W6EjwpbxNWAEaF46G2ov9EAF35vhgyKWdyTfkfhlO04";

test("JWKS snapshot: canonical digest is stable and a same-slot seal closes key freshness", () => {
  const jwks = { keys: [{ kid: pinnedKid, kty: "OKP", crv: "Ed25519", alg: "EdDSA", x: pinnedX, status: "active" }] };
  const digest = canonicalJwksDigest(jwks);
  assert.equal(digest, stableStringify(jwks) && "sha256:" + sha256(Buffer.from(stableStringify(jwks), "utf8")));
  assert.equal(digest, canonicalJwksDigest(JSON.parse(JSON.stringify(jwks))));

  // Two leaves in one slot: body digest at index 0, JWKS digest at index 1.
  const bodyLeaf = providerExternalLeaf(ANCHORED_BODY_DIGEST);
  const jwksLeaf = providerExternalLeaf(digest);
  const root = nodeHash(leafHash(bodyLeaf), leafHash(jwksLeaf));
  const jwksEvidence = {
    spec: "CG-VAR1-CLOCK-ANCHOR-EVIDENCE/1",
    provider: "synthetic-pilot-only",
    subject_body_digest: digest,
    leaf_bytes_hex: jwksLeaf,
    slot_reference: bodySlot,
    anchored_at: "2026-06-01T00:00:00Z",
    tree: { tree_size: 2, root_hash: root },
    leaf_index: 1,
    inclusion_proof: [leafHash(bodyLeaf)],
  };

  const verdict = verifyJwksSnapshotAnchor(
    { jwks, jwks_digest: digest, clock_anchor_evidence: jwksEvidence, active_kid: pinnedKid },
    {
      pinnedDigest: digest,
      pinnedKid,
      pinnedKeyX: pinnedX,
      pinnedRootHash: root,
      sameSlotAs: bodySlot,
      expectedSlot: bodySlot,
    },
  );

  assert.equal(verdict.ok, true, JSON.stringify(verdict.issues));
  assert.deepEqual(verdict.issues, []);
  assert.equal(verdict.spec, JWKS_SNAPSHOT_SPEC);
  assert.equal(verdict.jwks_digest, digest);
  assert.equal(verdict.active_kid, pinnedKid);
  assert.equal(verdict.pinned_digest_matches, true);
  assert.equal(verdict.key_pinned, true);
  assert.equal(verdict.slot_reference, bodySlot);
  assert.equal(verdict.clock_anchor_status, "EXTERNALLY_ANCHORED_UNDER_PINNED_PROVIDER_ROOT");
  assert.equal(verdict.closes_key_status_freshness, true);
  assert.equal(verdict.key_status_freshness_status, "KEY_STATUS_ANCHORED_UNDER_PINNED_SNAPSHOT");
  assert.ok(!verdict.remaining_gaps.includes("KEY_STATUS_FRESHNESS_NOT_ESTABLISHED"));
  assert.ok(verdict.remaining_gaps.includes("CLOCK_ANCHOR_MISSING"));
});

test("JWKS snapshot: unpinned root, digest, key or slot mismatch fails closed", () => {
  const jwks = { keys: [{ kid: pinnedKid, kty: "OKP", crv: "Ed25519", alg: "EdDSA", x: pinnedX, status: "active" }] };
  const digest = canonicalJwksDigest(jwks);
  const bodyLeaf = providerExternalLeaf(ANCHORED_BODY_DIGEST);
  const jwksLeaf = providerExternalLeaf(digest);
  const root = nodeHash(leafHash(bodyLeaf), leafHash(jwksLeaf));
  const baseEvidence = {
    spec: "CG-VAR1-CLOCK-ANCHOR-EVIDENCE/1",
    provider: "synthetic-pilot-only",
    subject_body_digest: digest,
    leaf_bytes_hex: jwksLeaf,
    slot_reference: bodySlot,
    anchored_at: "2026-06-01T00:00:00Z",
    tree: { tree_size: 2, root_hash: root },
    leaf_index: 1,
    inclusion_proof: [leafHash(bodyLeaf)],
  };

  const cases = [
    ["unpinned root", (e) => e, { pinnedRootHash: "f".repeat(64) }],
    ["wrong digest pin", (e) => e, { pinnedDigest: "sha256:" + "0".repeat(64) }],
    ["wrong key", (e) => e, { pinnedKid: "other-kid" }],
    ["wrong key value", (e) => e, { pinnedKeyX: "A".repeat(43) }],
    ["different slot", (e) => e, { sameSlotAs: "other-slot" }],
    ["tampered proof", (e) => { e.inclusion_proof = ["00".repeat(32)]; }, {}],
    ["tampered leaf", (e) => { e.leaf_bytes_hex = "0".repeat(64); }, {}],
    ["missing evidence", () => null, {}],
  ];

  for (const [name, mutate, opts] of cases) {
    const evidence = mutate(structuredClone(baseEvidence));
    const verdict = verifyJwksSnapshotAnchor(
      evidence === null
        ? { jwks, jwks_digest: digest, active_kid: pinnedKid }
        : { jwks, jwks_digest: digest, clock_anchor_evidence: evidence, active_kid: pinnedKid },
      Object.assign(
        { pinnedDigest: digest, pinnedKid, pinnedKeyX: pinnedX, pinnedRootHash: root, sameSlotAs: bodySlot, expectedSlot: bodySlot },
        opts,
      ),
    );
    assert.equal(verdict.ok, false, name + " must fail");
    assert.equal(verdict.closes_key_status_freshness, false, name);
    assert.ok(verdict.remaining_gaps.includes("KEY_STATUS_FRESHNESS_NOT_ESTABLISHED"), name);
  }

  assert.equal(verifyJwksSnapshotAnchor(null).ok, false);
  assert.equal(verifyJwksSnapshotAnchor({}).ok, false);
});

test("JWKS snapshot: real clock-anchor verifier agrees on the sealed JWKS leaf", () => {
  const jwks = { keys: [{ kid: pinnedKid, kty: "OKP", crv: "Ed25519", alg: "EdDSA", x: pinnedX, status: "active" }] };
  const digest = canonicalJwksDigest(jwks);
  const bodyLeaf = providerExternalLeaf(ANCHORED_BODY_DIGEST);
  const jwksLeaf = providerExternalLeaf(digest);
  const root = nodeHash(leafHash(bodyLeaf), leafHash(jwksLeaf));
  const evidence = {
    spec: "CG-VAR1-CLOCK-ANCHOR-EVIDENCE/1",
    provider: "synthetic-pilot-only",
    subject_body_digest: digest,
    leaf_bytes_hex: jwksLeaf,
    slot_reference: bodySlot,
    anchored_at: "2026-06-01T00:00:00Z",
    tree: { tree_size: 2, root_hash: root },
    leaf_index: 1,
    inclusion_proof: [leafHash(bodyLeaf)],
  };
  const base = verifyClockAnchorEvidence(evidence, { bodyDigest: digest, pinnedRootHash: root });
  assert.equal(base.ok, true);
  assert.equal(base.closes_clock_anchor_missing, true);
  assert.equal(providerExternalLeaf(digest), jwksLeaf);
  assert.notEqual(leafHash(jwksLeaf), root);
});

test("JWKS snapshot: no pinned JWKS digest keeps key freshness open", () => {
  const jwks = { keys: [{ kid: pinnedKid, kty: "OKP", crv: "Ed25519", alg: "EdDSA", x: pinnedX, status: "active" }] };
  const digest = canonicalJwksDigest(jwks);
  const bodyLeaf = providerExternalLeaf(ANCHORED_BODY_DIGEST);
  const jwksLeaf = providerExternalLeaf(digest);
  const root = nodeHash(leafHash(bodyLeaf), leafHash(jwksLeaf));
  const evidence = {
    spec: "CG-VAR1-CLOCK-ANCHOR-EVIDENCE/1",
    provider: "synthetic-pilot-only",
    subject_body_digest: digest,
    leaf_bytes_hex: jwksLeaf,
    slot_reference: bodySlot,
    anchored_at: "2026-06-01T00:00:00Z",
    tree: { tree_size: 2, root_hash: root },
    leaf_index: 1,
    inclusion_proof: [leafHash(bodyLeaf)],
  };

  const verdict = verifyJwksSnapshotAnchor(
    { jwks, jwks_digest: digest, clock_anchor_evidence: evidence, active_kid: pinnedKid },
    {
      pinnedRootHash: root,
      sameSlotAs: bodySlot,
      expectedSlot: bodySlot,
      pinnedKid,
      pinnedKeyX: pinnedX,
    },
  );

  assert.equal(verdict.ok, true, JSON.stringify(verdict.issues));
  assert.equal(verdict.closes_key_status_freshness, false);
  assert.ok(verdict.remaining_gaps.includes("KEY_STATUS_FRESHNESS_NOT_ESTABLISHED"));
});

test("JWKS snapshot: no pinned key keeps key freshness open", () => {
  const jwks = { keys: [{ kid: pinnedKid, kty: "OKP", crv: "Ed25519", alg: "EdDSA", x: pinnedX, status: "active" }] };
  const digest = canonicalJwksDigest(jwks);
  const bodyLeaf = providerExternalLeaf(ANCHORED_BODY_DIGEST);
  const jwksLeaf = providerExternalLeaf(digest);
  const root = nodeHash(leafHash(bodyLeaf), leafHash(jwksLeaf));
  const evidence = {
    spec: "CG-VAR1-CLOCK-ANCHOR-EVIDENCE/1",
    provider: "synthetic-pilot-only",
    subject_body_digest: digest,
    leaf_bytes_hex: jwksLeaf,
    slot_reference: bodySlot,
    anchored_at: "2026-06-01T00:00:00Z",
    tree: { tree_size: 2, root_hash: root },
    leaf_index: 1,
    inclusion_proof: [leafHash(bodyLeaf)],
  };

  const verdict = verifyJwksSnapshotAnchor(
    { jwks, jwks_digest: digest, clock_anchor_evidence: evidence, active_kid: pinnedKid },
    {
      pinnedDigest: digest,
      pinnedRootHash: root,
      sameSlotAs: bodySlot,
      expectedSlot: bodySlot,
      pinnedKeyX: pinnedX,
    },
  );

  assert.equal(verdict.ok, true, JSON.stringify(verdict.issues));
  assert.equal(verdict.closes_key_status_freshness, false);
  assert.ok(verdict.remaining_gaps.includes("KEY_STATUS_FRESHNESS_NOT_ESTABLISHED"));
});

test("JWKS snapshot: unpinned key keeps key freshness open", () => {
  const jwks = { keys: [{ kid: pinnedKid, kty: "OKP", crv: "Ed25519", alg: "EdDSA", x: pinnedX, status: "active" }] };
  const digest = canonicalJwksDigest(jwks);
  const bodyLeaf = providerExternalLeaf(ANCHORED_BODY_DIGEST);
  const jwksLeaf = providerExternalLeaf(digest);
  const root = nodeHash(leafHash(bodyLeaf), leafHash(jwksLeaf));
  const evidence = {
    spec: "CG-VAR1-CLOCK-ANCHOR-EVIDENCE/1",
    provider: "synthetic-pilot-only",
    subject_body_digest: digest,
    leaf_bytes_hex: jwksLeaf,
    slot_reference: bodySlot,
    anchored_at: "2026-06-01T00:00:00Z",
    tree: { tree_size: 2, root_hash: root },
    leaf_index: 1,
    inclusion_proof: [leafHash(bodyLeaf)],
  };

  const verdict = verifyJwksSnapshotAnchor(
    { jwks, jwks_digest: digest, clock_anchor_evidence: evidence, active_kid: pinnedKid },
    {
      pinnedDigest: digest,
      pinnedRootHash: root,
      sameSlotAs: bodySlot,
      expectedSlot: bodySlot,
      pinnedKid: "other-kid",
      pinnedKeyX: pinnedX,
    },
  );

  assert.equal(verdict.ok, false);
  assert.equal(verdict.closes_key_status_freshness, false);
  assert.ok(verdict.remaining_gaps.includes("KEY_STATUS_FRESHNESS_NOT_ESTABLISHED"));
});
test("JWKS snapshot: tampered digest keeps key freshness open", () => {
  const jwks = { keys: [{ kid: pinnedKid, kty: "OKP", crv: "Ed25519", alg: "EdDSA", x: pinnedX, status: "active" }] };
  const digest = canonicalJwksDigest(jwks);
  const tamperedDigest = "sha256:" + "0".repeat(64);
  const bodyLeaf = providerExternalLeaf(ANCHORED_BODY_DIGEST);
  const jwksLeaf = providerExternalLeaf(digest);
  const root = nodeHash(leafHash(bodyLeaf), leafHash(jwksLeaf));
  const evidence = {
    spec: "CG-VAR1-CLOCK-ANCHOR-EVIDENCE/1",
    provider: "synthetic-pilot-only",
    subject_body_digest: tamperedDigest,
    leaf_bytes_hex: jwksLeaf,
    slot_reference: bodySlot,
    anchored_at: "2026-06-01T00:00:00Z",
    tree: { tree_size: 2, root_hash: root },
    leaf_index: 1,
    inclusion_proof: [leafHash(bodyLeaf)],
  };

  const verdict = verifyJwksSnapshotAnchor(
    { jwks, jwks_digest: tamperedDigest, clock_anchor_evidence: evidence, active_kid: pinnedKid },
    { pinnedDigest: digest, pinnedRootHash: root, sameSlotAs: bodySlot, expectedSlot: bodySlot, pinnedKid, pinnedKeyX: pinnedX },
  );

  assert.equal(verdict.closes_key_status_freshness, false);
  assert.ok(verdict.remaining_gaps.includes("KEY_STATUS_FRESHNESS_NOT_ESTABLISHED"));
});

test("JWKS snapshot: missing evidence keeps key freshness open", () => {
  const jwks = { keys: [{ kid: pinnedKid, kty: "OKP", crv: "Ed25519", alg: "EdDSA", x: pinnedX, status: "active" }] };
  const digest = canonicalJwksDigest(jwks);

  const verdict = verifyJwksSnapshotAnchor(
    { jwks, jwks_digest: digest, active_kid: pinnedKid },
    { pinnedDigest: digest, pinnedRootHash: "f".repeat(64), pinnedKid, pinnedKeyX: pinnedX },
  );

  assert.equal(verdict.ok, false);
  assert.ok(verdict.issues.includes("CLOCK_ANCHOR_EVIDENCE_MISSING"));
  assert.equal(verdict.closes_key_status_freshness, false);
  assert.ok(verdict.remaining_gaps.includes("KEY_STATUS_FRESHNESS_NOT_ESTABLISHED"));
});

test("JWKS snapshot: wrong slot keeps key freshness open", () => {
  const jwks = { keys: [{ kid: pinnedKid, kty: "OKP", crv: "Ed25519", alg: "EdDSA", x: pinnedX, status: "active" }] };
  const digest = canonicalJwksDigest(jwks);
  const bodyLeaf = providerExternalLeaf(ANCHORED_BODY_DIGEST);
  const jwksLeaf = providerExternalLeaf(digest);
  const root = nodeHash(leafHash(bodyLeaf), leafHash(jwksLeaf));
  const evidence = {
    spec: "CG-VAR1-CLOCK-ANCHOR-EVIDENCE/1",
    provider: "synthetic-pilot-only",
    subject_body_digest: digest,
    leaf_bytes_hex: jwksLeaf,
    slot_reference: bodySlot,
    anchored_at: "2026-06-01T00:00:00Z",
    tree: { tree_size: 2, root_hash: root },
    leaf_index: 1,
    inclusion_proof: [leafHash(bodyLeaf)],
  };

  const verdict = verifyJwksSnapshotAnchor(
    { jwks, jwks_digest: digest, clock_anchor_evidence: evidence, active_kid: pinnedKid },
    { pinnedDigest: digest, pinnedRootHash: root, sameSlotAs: "other-slot", expectedSlot: bodySlot, pinnedKid, pinnedKeyX: pinnedX },
  );

  assert.equal(verdict.ok, false);
  assert.ok(verdict.issues.includes("SLOT_NOT_SAME_AS_BODY"));
  assert.equal(verdict.closes_key_status_freshness, false);
  assert.ok(verdict.remaining_gaps.includes("KEY_STATUS_FRESHNESS_NOT_ESTABLISHED"));
});
