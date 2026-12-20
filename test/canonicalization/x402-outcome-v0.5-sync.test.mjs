/**
 * x402 settlement-outcome v0.5 single-source contract.
 *
 * `spec/x402-settlement-outcome-v0.5.mjs` is the executable form of the rules
 * in `spec/x402-settlement-outcome-v0.5.json`; the packet's digest, vocabulary,
 * evidence kinds, lag metadata, earned bound provenance, reconcile rules,
 * retention floor, terminal-resolution rows and vectors are derived surfaces.
 * These tests run `scripts/x402-outcome-v0.5-sync.mjs` on the committed packet,
 * then on mutated copies, so the guard is proven to bite on the earned
 * provenance rule, the downgrade print, the sixth (observed, no positions)
 * case, unknown distance and a claimed bound treated as observed instead of
 * trusting it because it printed OK.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import {
  LAG_BOUND_PROVENANCE,
  LAG_BOUND_PROVENANCE_DOWNGRADES,
  LAG_METADATA,
  LAG_PROVENANCE_RULE,
  classifyLookup,
  normalizeLagMetadata,
  resolvePending,
} from "../../spec/x402-settlement-outcome-v0.5.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SYNC = join(REPO, "scripts", "x402-outcome-v0.5-sync.mjs");
const PACKET = join(REPO, "spec", "x402-settlement-outcome-v0.5.json");

function run(packetPath) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const args = [SYNC];
  if (packetPath) args.push("--packet", packetPath);
  return spawnSync(process.execPath, args, { cwd: REPO, encoding: "utf8", env });
}

function mutatedCopy(mutate) {
  const dir = mkdtempSync(join(tmpdir(), "x402-outcome-v05-mutant-"));
  const copy = join(dir, "packet.json");
  const parsed = JSON.parse(readFileSync(PACKET, "utf8"));
  writeFileSync(copy, JSON.stringify(mutate(parsed), null, 2) + "\n", "utf8");
  return { copy, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function mutateVector(predicate, mutateCase) {
  return (p) => ({
    ...p,
    vectors: p.vectors.map((v) =>
      predicate(v) ? { ...v, cases: v.cases.map(mutateCase) } : v,
    ),
  });
}

test("x402 outcome v0.5: committed packet and rules module agree", () => {
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /OUTCOME-V0\.5-SYNC OK/);
  assert.match(r.stdout, /12\/12 checks agreed/);
});

test("x402 outcome v0.5: a packet edit moves the digest and is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({ ...p, frozenAt: "2026-12-19" }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL packet_digest/);
  } finally {
    cleanup();
  }
});

test("x402 outcome v0.5: turning the unearned-label downgrade into a rejection is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({
    ...p,
    lagMetadata: {
      ...p.lagMetadata,
      provenanceRule: { ...p.lagMetadata.provenanceRule, unearned: "an unearned observed label is rejected as an error" },
    },
  }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL lag_metadata/);
    assert.match(r.stdout, /FAIL bound_provenance/);
  } finally {
    cleanup();
  }
});

test("x402 outcome v0.5: removing the printed downgrade field is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({
    ...p,
    lagMetadata: {
      ...p.lagMetadata,
      fields: p.lagMetadata.fields.filter((f) => f.name !== "lagBoundProvenanceDowngrade"),
    },
  }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL bound_provenance/);
  } finally {
    cleanup();
  }
});

test("x402 outcome v0.5: accepting an observed label with no positions as observed is caught", () => {
  const { copy, cleanup } = mutatedCopy(
    mutateVector(
      (v) => v.id === "indexer-lag-bound-provenance",
      (c) =>
        c.evidence?.lagBoundProvenance === "observed_by_client" &&
        c.evidence?.lagBoundSeconds !== undefined &&
        c.evidence?.consensusPosition === undefined &&
        c.evidence?.indexedPosition === undefined
          ? {
              ...c,
              expected: {
                outcome: "settlement_pending",
                lag: { known: true, lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" },
                nextCheckHint: "recheck_after_lag_bound",
              },
            }
          : c,
    ),
  );
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL pending_vectors/);
    assert.match(r.stdout, /FAIL provenance_earned/);
  } finally {
    cleanup();
  }
});

test("x402 outcome v0.5: dropping the sixth (observed, no positions) case is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({
    ...p,
    vectors: p.vectors.map((v) =>
      v.id === "indexer-lag-bound-provenance"
        ? {
            ...v,
            cases: v.cases.filter(
              (c) =>
                !(
                  c.evidence?.lagBoundProvenance === "observed_by_client" &&
                  c.evidence?.consensusPosition === undefined &&
                  c.evidence?.indexedPosition === undefined
                ),
            ),
          }
        : v,
    ),
  }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL pending_vectors/);
    assert.match(r.stdout, /FAIL provenance_earned/);
  } finally {
    cleanup();
  }
});

test("x402 outcome v0.5: treating a claimed bound as observed is caught", () => {
  const { copy, cleanup } = mutatedCopy(
    mutateVector(
      (v) => v.id === "indexer-lag-bound-provenance",
      (c) =>
        c.evidence?.lagBoundProvenance === "claimed_by_indexer" && c.evidence?.lagSeconds === undefined
          ? {
              ...c,
              expected: {
                outcome: "settlement_pending",
                lag: { known: true, lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" },
                nextCheckHint: "recheck_after_lag_bound",
              },
            }
          : c,
    ),
  );
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL pending_vectors/);
  } finally {
    cleanup();
  }
});

test("x402 outcome v0.5: treating unknown lag distance as zero is caught", () => {
  const { copy, cleanup } = mutatedCopy(
    mutateVector(
      (v) => v.id === "indexer-lag-distance-metadata",
      (c) =>
        c.evidence?.kind === "indexer_lag" && c.evidence?.lagKnown === true && c.evidence?.lagSeconds === undefined && c.evidence?.lagBoundSeconds === undefined
          ? {
              ...c,
              expected: {
                outcome: "settlement_pending",
                lag: { known: true, lagSeconds: 0 },
                nextCheckHint: "recheck_after_observed_lag",
              },
            }
          : c,
    ),
  );
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL pending_vectors/);
  } finally {
    cleanup();
  }
});

test("x402 outcome v0.5: provenance is earned by positions and an unearned observed label downgrades with the reason printed", () => {
  assert.deepEqual(LAG_BOUND_PROVENANCE, ["claimed_by_indexer", "observed_by_client"]);
  assert.deepEqual(LAG_BOUND_PROVENANCE_DOWNGRADES, ["positions_missing", "rail_mismatch"]);
  assert.equal(LAG_METADATA.provenanceRule.unearned, LAG_PROVENANCE_RULE.unearned);

  // observed-labelled, no positions: downgraded to claimed, never an error.
  const noPositions = resolvePending({
    evidence: { kind: "indexer_lag", lagKnown: true, lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" },
  });
  assert.equal(noPositions.outcome, "settlement_pending");
  assert.deepEqual(noPositions.lag, {
    known: true,
    lagBoundSeconds: 5,
    lagBoundProvenance: "claimed_by_indexer",
    lagBoundProvenanceDowngrade: "positions_missing",
  });
  assert.equal(noPositions.nextCheckHint, LAG_METADATA.nextCheckHint.unknown);

  // only one position: still downgraded.
  const onePosition = normalizeLagMetadata({
    lagKnown: true,
    consensusPosition: "123456",
    lagBoundSeconds: 5,
    lagBoundProvenance: "observed_by_client",
  });
  assert.equal(onePosition.lagBoundProvenance, "claimed_by_indexer");
  assert.equal(onePosition.lagBoundProvenanceDowngrade, "positions_missing");

  // both positions, different rails: downgraded with rail_mismatch, positions kept.
  const railMismatch = resolvePending({
    evidence: {
      kind: "indexer_lag",
      lagKnown: true,
      consensusPosition: "123456",
      indexedPosition: "123454",
      consensusRail: "hedera-mainnet",
      indexedRail: "stellar-mainnet",
      lagBoundSeconds: 5,
      lagBoundProvenance: "observed_by_client",
    },
  });
  assert.equal(railMismatch.lag.lagBoundProvenance, "claimed_by_indexer");
  assert.equal(railMismatch.lag.lagBoundProvenanceDowngrade, "rail_mismatch");
  assert.equal(railMismatch.lag.consensusPosition, "123456");
  assert.equal(railMismatch.lag.indexedPosition, "123454");
  assert.equal(railMismatch.nextCheckHint, LAG_METADATA.nextCheckHint.unknown);

  // both positions, same rail: honored and earns the bound hint.
  const sameRail = resolvePending({
    evidence: {
      kind: "indexer_lag",
      lagKnown: true,
      consensusPosition: "123456",
      indexedPosition: "123454",
      consensusRail: "hedera-mainnet",
      indexedRail: "hedera-mainnet",
      lagBoundSeconds: 5,
      lagBoundProvenance: "observed_by_client",
    },
  });
  assert.equal(sameRail.lag.lagBoundProvenance, "observed_by_client");
  assert.equal(sameRail.lag.lagBoundProvenanceDowngrade, undefined);
  assert.equal(sameRail.nextCheckHint, LAG_METADATA.nextCheckHint.observedLagBound);

  // both positions, no rail labels: comparable, honored.
  const noRails = resolvePending({
    evidence: {
      kind: "indexer_lag",
      lagKnown: true,
      consensusPosition: "123456",
      indexedPosition: "123454",
      lagBoundSeconds: 5,
      lagBoundProvenance: "observed_by_client",
    },
  });
  assert.equal(noRails.lag.lagBoundProvenance, "observed_by_client");
  assert.equal(noRails.nextCheckHint, LAG_METADATA.nextCheckHint.observedLagBound);

  // claimed label is never downgraded and carries no downgrade field.
  const claimed = resolvePending({
    evidence: { kind: "indexer_lag", lagKnown: true, lagBoundSeconds: 5, lagBoundProvenance: "claimed_by_indexer" },
  });
  assert.equal(claimed.lag.lagBoundProvenance, "claimed_by_indexer");
  assert.equal(claimed.lag.lagBoundProvenanceDowngrade, undefined);

  // the same rule holds through classifyLookup.
  const base = { intentDigest: "sha256:" + "1".repeat(64), termsDigest: "sha256:" + "2".repeat(64) };
  const viaLookup = classifyLookup({
    ...base,
    stored: null,
    indexerLag: { lagKnown: true, lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" },
  });
  assert.equal(viaLookup.outcome, "settlement_pending");
  assert.equal(viaLookup.reason, "indexer_lag");
  assert.equal(viaLookup.lag.lagBoundProvenance, "claimed_by_indexer");
  assert.equal(viaLookup.lag.lagBoundProvenanceDowngrade, "positions_missing");
  assert.equal(viaLookup.nextCheckHint, LAG_METADATA.nextCheckHint.unknown);
});
