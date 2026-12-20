/**
 * x402 settlement-outcome v0.6 single-source contract.
 *
 * `spec/x402-settlement-outcome-v0.6.mjs` is the executable form of the rules
 * in `spec/x402-settlement-outcome-v0.6.json`; the packet's digest, vocabulary,
 * evidence kinds, lag metadata, earned bound provenance, reconcile rules,
 * retention floor, terminal-resolution rows and vectors are derived surfaces.
 * These tests run `scripts/x402-outcome-v0.6-sync.mjs` on the committed packet,
 * then on mutated copies, so the guard is proven to bite on the comparability
 * rule, the printed downgrade reasons, the tenth-case vector set, unknown
 * distance and a claimed bound treated as observed instead of trusting it
 * because it printed OK.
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
} from "../../spec/x402-settlement-outcome-v0.6.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SYNC = join(REPO, "scripts", "x402-outcome-v0.6-sync.mjs");
const PACKET = join(REPO, "spec", "x402-settlement-outcome-v0.6.json");

function run(packetPath) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const args = [SYNC];
  if (packetPath) args.push("--packet", packetPath);
  return spawnSync(process.execPath, args, { cwd: REPO, encoding: "utf8", env });
}

function mutatedCopy(mutate) {
  const dir = mkdtempSync(join(tmpdir(), "x402-outcome-v06-mutant-"));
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

const isBoundVector = (v) => v.id === "indexer-lag-bound-provenance";
const isObserved = (c) => c.evidence?.lagBoundProvenance === "observed_by_client";
const isMalformed = (c) => isObserved(c) && c.evidence?.consensusPosition === "0x1e240";
const isUnitMismatch = (c) => isObserved(c) && c.evidence?.consensusPosition === "123456 seconds";
const isOneRail = (c) =>
  isObserved(c) &&
  c.evidence?.consensusPosition === "123456" &&
  c.evidence?.indexedPosition === "123454" &&
  c.evidence?.consensusRail === "hedera-mainnet" &&
  c.evidence?.indexedRail === undefined;
const isNoRails = (c) =>
  isObserved(c) &&
  c.evidence?.consensusPosition === "123456" &&
  c.evidence?.indexedPosition === "123454" &&
  c.evidence?.consensusRail === undefined &&
  c.evidence?.indexedRail === undefined;
const isNoPositions = (c) =>
  isObserved(c) && c.evidence?.consensusPosition === undefined && c.evidence?.indexedPosition === undefined;

function acceptAsObserved(c) {
  const lag = { known: true };
  if (c.evidence?.consensusPosition !== undefined) lag.consensusPosition = c.evidence.consensusPosition;
  if (c.evidence?.indexedPosition !== undefined) lag.indexedPosition = c.evidence.indexedPosition;
  if (c.evidence?.consensusRail !== undefined) lag.consensusRail = c.evidence.consensusRail;
  if (c.evidence?.indexedRail !== undefined) lag.indexedRail = c.evidence.indexedRail;
  lag.lagBoundSeconds = c.evidence.lagBoundSeconds;
  lag.lagBoundProvenance = "observed_by_client";
  return {
    ...c,
    expected: {
      outcome: "settlement_pending",
      lag,
      nextCheckHint: "recheck_after_lag_bound",
    },
  };
}

test("x402 outcome v0.6: committed packet and rules module agree", () => {
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /OUTCOME-V0\.6-SYNC OK/);
  assert.match(r.stdout, /12\/12 checks agreed/);
});

test("x402 outcome v0.6: a packet edit moves the digest and is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({ ...p, frozenAt: "2026-12-20" }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL packet_digest/);
  } finally {
    cleanup();
  }
});

test("x402 outcome v0.6: turning the unearned-label downgrade into a rejection is caught", () => {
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

test("x402 outcome v0.6: removing the printed downgrade field is caught", () => {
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

test("x402 outcome v0.6: accepting an observed label with no positions as observed is caught", () => {
  const { copy, cleanup } = mutatedCopy(
    mutateVector(isBoundVector, (c) => (isNoPositions(c) ? acceptAsObserved(c) : c)),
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

test("x402 outcome v0.6: dropping the sixth (observed, no positions) case is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({
    ...p,
    vectors: p.vectors.map((v) =>
      v.id === "indexer-lag-bound-provenance"
        ? { ...v, cases: v.cases.filter((c) => !isNoPositions(c)) }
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

test("x402 outcome v0.6: treating a claimed bound as observed is caught", () => {
  const { copy, cleanup } = mutatedCopy(
    mutateVector(isBoundVector, (c) =>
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

test("x402 outcome v0.6: treating unknown lag distance as zero is caught", () => {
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

test("x402 outcome v0.6: accepting a malformed position as observed is caught", () => {
  const { copy, cleanup } = mutatedCopy(
    mutateVector(isBoundVector, (c) => (isMalformed(c) ? acceptAsObserved(c) : c)),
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

test("x402 outcome v0.6: accepting a unit/scale mismatch as observed is caught", () => {
  const { copy, cleanup } = mutatedCopy(
    mutateVector(isBoundVector, (c) => (isUnitMismatch(c) ? acceptAsObserved(c) : c)),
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

test("x402 outcome v0.6: accepting a one-sided rail label as observed is caught", () => {
  const { copy, cleanup } = mutatedCopy(
    mutateVector(isBoundVector, (c) => (isOneRail(c) ? acceptAsObserved(c) : c)),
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

test("x402 outcome v0.6: accepting both-absent rail labels as observed is caught", () => {
  const { copy, cleanup } = mutatedCopy(
    mutateVector(isBoundVector, (c) => (isNoRails(c) ? acceptAsObserved(c) : c)),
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

test("x402 outcome v0.6: dropping any of the new edge cases is caught", () => {
  for (const [name, predicate] of [
    ["malformed", isMalformed],
    ["unit mismatch", isUnitMismatch],
    ["one-sided rail", isOneRail],
    ["both-absent rails", isNoRails],
  ]) {
    const { copy, cleanup } = mutatedCopy((p) => ({
      ...p,
      vectors: p.vectors.map((v) =>
        v.id === "indexer-lag-bound-provenance"
          ? { ...v, cases: v.cases.filter((c) => !predicate(c)) }
          : v,
      ),
    }));
    try {
      const r = run(copy);
      assert.equal(r.status, 1, `${name}: ${r.stdout}${r.stderr}`);
      assert.match(r.stdout, /FAIL pending_vectors/, name);
      assert.match(r.stdout, /FAIL provenance_earned/, name);
    } finally {
      cleanup();
    }
  }
});

test("x402 outcome v0.6: provenance is earned by comparability and every unearned label downgrades with the reason printed", () => {
  assert.deepEqual(LAG_BOUND_PROVENANCE, ["claimed_by_indexer", "observed_by_client"]);
  assert.deepEqual(LAG_BOUND_PROVENANCE_DOWNGRADES, [
    "positions_missing",
    "position_malformed",
    "position_unit_mismatch",
    "rail_missing",
    "rail_mismatch",
  ]);
  assert.equal(LAG_METADATA.provenanceRule.unearned, LAG_PROVENANCE_RULE.unearned);

  const base = {
    kind: "indexer_lag",
    lagKnown: true,
    lagBoundSeconds: 5,
    lagBoundProvenance: "observed_by_client",
  };
  const expectDowngrade = (evidence, reason) => {
    const r = resolvePending({ evidence: { ...base, ...evidence } });
    assert.equal(r.outcome, "settlement_pending");
    assert.equal(r.lag.lagBoundProvenance, "claimed_by_indexer");
    assert.equal(r.lag.lagBoundProvenanceDowngrade, reason);
    assert.equal(r.nextCheckHint, LAG_METADATA.nextCheckHint.unknown);
    return r;
  };

  // missing positions
  expectDowngrade({}, "positions_missing");
  expectDowngrade({ consensusPosition: "123456" }, "positions_missing");
  // present but malformed (hex, negative, leading zero, decimal, separator)
  for (const bad of ["0x1e240", "-1", "0123", "123.0", "1,234", "123456blocks", "123456 BLOCKS"]) {
    expectDowngrade(
      { consensusPosition: bad, indexedPosition: "123454", consensusRail: "hedera-mainnet", indexedRail: "hedera-mainnet" },
      "position_malformed",
    );
  }
  // present but different unit/scale
  expectDowngrade(
    { consensusPosition: "123456 seconds", indexedPosition: "123456000 milliseconds", consensusRail: "hedera-mainnet", indexedRail: "hedera-mainnet" },
    "position_unit_mismatch",
  );
  expectDowngrade(
    { consensusPosition: "123456 blocks", indexedPosition: "123454", consensusRail: "hedera-mainnet", indexedRail: "hedera-mainnet" },
    "position_unit_mismatch",
  );
  // rail labels absent on one side only
  const oneRail = expectDowngrade(
    { consensusPosition: "123456", indexedPosition: "123454", consensusRail: "hedera-mainnet" },
    "rail_missing",
  );
  assert.equal(oneRail.lag.consensusRail, "hedera-mainnet");
  assert.equal(oneRail.lag.indexedRail, undefined);
  expectDowngrade(
    { consensusPosition: "123456", indexedPosition: "123454", indexedRail: "hedera-mainnet" },
    "rail_missing",
  );
  // both rail labels absent is the v0.3-shaped case and stays claimed
  expectDowngrade(
    { consensusPosition: "123456", indexedPosition: "123454" },
    "rail_missing",
  );
  // rail labels differ
  expectDowngrade(
    { consensusPosition: "123456", indexedPosition: "123454", consensusRail: "hedera-mainnet", indexedRail: "stellar-mainnet" },
    "rail_mismatch",
  );
  // precedence is deterministic
  expectDowngrade(
    { consensusPosition: "0x1e240", indexedPosition: "123454" },
    "position_malformed",
  );

  // both present, well-formed, same unit/scale and equal rails: earned.
  for (const positions of [
    { consensusPosition: "123456", indexedPosition: "123454" },
    { consensusPosition: "123456 blocks", indexedPosition: "123454 blocks" },
  ]) {
    const r = resolvePending({
      evidence: {
        ...base,
        ...positions,
        consensusRail: "hedera-mainnet",
        indexedRail: "hedera-mainnet",
      },
    });
    assert.equal(r.outcome, "settlement_pending");
    assert.equal(r.lag.lagBoundProvenance, "observed_by_client");
    assert.equal(r.lag.lagBoundProvenanceDowngrade, undefined);
    assert.equal(r.nextCheckHint, LAG_METADATA.nextCheckHint.observedLagBound);
  }

  // claimed label is never downgraded and carries no downgrade field.
  const claimed = resolvePending({
    evidence: { kind: "indexer_lag", lagKnown: true, lagBoundSeconds: 5, lagBoundProvenance: "claimed_by_indexer" },
  });
  assert.equal(claimed.lag.lagBoundProvenance, "claimed_by_indexer");
  assert.equal(claimed.lag.lagBoundProvenanceDowngrade, undefined);

  // the same rules hold through classifyLookup.
  const lookupBase = { intentDigest: "sha256:" + "1".repeat(64), termsDigest: "sha256:" + "2".repeat(64) };
  const viaLookup = classifyLookup({
    ...lookupBase,
    stored: null,
    indexerLag: {
      lagKnown: true,
      consensusPosition: "123456",
      indexedPosition: "123454",
      consensusRail: "hedera-mainnet",
      lagBoundSeconds: 5,
      lagBoundProvenance: "observed_by_client",
    },
  });
  assert.equal(viaLookup.outcome, "settlement_pending");
  assert.equal(viaLookup.reason, "indexer_lag");
  assert.equal(viaLookup.lag.lagBoundProvenance, "claimed_by_indexer");
  assert.equal(viaLookup.lag.lagBoundProvenanceDowngrade, "rail_missing");
  assert.equal(viaLookup.nextCheckHint, LAG_METADATA.nextCheckHint.unknown);
  assert.equal(normalizeLagMetadata({ lagKnown: true, lagBoundProvenance: "observed_by_client" }).known, false);
});
