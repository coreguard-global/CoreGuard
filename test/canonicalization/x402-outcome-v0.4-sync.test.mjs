/**
 * x402 settlement-outcome v0.4 single-source contract.
 *
 * `spec/x402-settlement-outcome-v0.4.mjs` is the executable form of the rules
 * in `spec/x402-settlement-outcome-v0.4.json`; the packet's digest, vocabulary,
 * evidence kinds, lag metadata, bound provenance, reconcile rules, retention
 * floor, terminal-resolution rows and vectors are derived surfaces. These
 * tests run `scripts/x402-outcome-v0.4-sync.mjs` on the committed packet, then
 * on mutated copies, so the guard is proven to bite on lag metadata, bound
 * provenance, unknown distance, an un-authoritative negative and a seller
 * restart instead of trusting it because it printed OK.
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
  LAG_METADATA,
  normalizeLagMetadata,
  resolvePending,
} from "../../spec/x402-settlement-outcome-v0.4.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SYNC = join(REPO, "scripts", "x402-outcome-v0.4-sync.mjs");
const PACKET = join(REPO, "spec", "x402-settlement-outcome-v0.4.json");

function run(packetPath) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const args = [SYNC];
  if (packetPath) args.push("--packet", packetPath);
  return spawnSync(process.execPath, args, { cwd: REPO, encoding: "utf8", env });
}

function mutatedCopy(mutate) {
  const dir = mkdtempSync(join(tmpdir(), "x402-outcome-v04-mutant-"));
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

test("x402 outcome v0.4: committed packet and rules module agree", () => {
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /OUTCOME-V0\.4-SYNC OK/);
  assert.match(r.stdout, /11\/11 checks agreed/);
});

test("x402 outcome v0.4: a packet edit moves the digest and is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({ ...p, frozenAt: "2026-12-18" }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL packet_digest/);
  } finally {
    cleanup();
  }
});

test("x402 outcome v0.4: a vocabulary edit is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({
    ...p,
    clientOutcomes: p.clientOutcomes.map((o) => (o.name === "settlement_pending" ? { ...o, name: "invalid_transaction_state" } : o)),
  }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL outcome_vocabulary/);
  } finally {
    cleanup();
  }
});

test("x402 outcome v0.4: folding indexer_lag into lookup_failed is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({
    ...p,
    evidenceKinds: p.evidenceKinds.map((k) =>
      k.name === "indexer_lag" ? { ...k, resolvesTo: "refused" } : k,
    ),
  }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL evidence_kinds/);
  } finally {
    cleanup();
  }
});

test("x402 outcome v0.4: editing the lag metadata contract is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({
    ...p,
    lagMetadata: {
      ...p.lagMetadata,
      nextCheckHint: { ...p.lagMetadata.nextCheckHint, unknown: "recheck_now" },
    },
  }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL lag_metadata/);
  } finally {
    cleanup();
  }
});

test("x402 outcome v0.4: removing the bound provenance contract is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({
    ...p,
    lagMetadata: {
      ...p.lagMetadata,
      fields: p.lagMetadata.fields.filter((f) => f.name !== "lagBoundProvenance"),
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

test("x402 outcome v0.4: an indexer-lag case that flips to refused or no_record is caught", () => {
  for (const outcome of ["refused", "no_record"]) {
    const { copy, cleanup } = mutatedCopy(
      mutateVector(
        (v) => v.id === "authoritative-negative-mirror-lag",
        (c) => (c.evidence?.kind === "indexer_lag" ? { ...c, expected: { outcome } } : c),
      ),
    );
    try {
      const r = run(copy);
      assert.equal(r.status, 1, `${outcome}: ` + r.stdout + r.stderr);
      assert.match(r.stdout, /FAIL pending_vectors/);
    } finally {
      cleanup();
    }
  }
});

test("x402 outcome v0.4: treating unknown lag distance as zero is caught", () => {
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

test("x402 outcome v0.4: treating a claimed bound as observed is caught", () => {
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

test("x402 outcome v0.4: unknown distance stays unknown and a claimed bound never earns the bound hint", () => {
  const unknown = resolvePending({ evidence: { kind: "indexer_lag" } });
  assert.equal(unknown.outcome, "settlement_pending");
  assert.deepEqual(unknown.lag, { known: false });
  assert.equal(unknown.lag.lagSeconds, undefined);
  assert.equal(unknown.nextCheckHint, LAG_METADATA.nextCheckHint.unknown);

  const bareClaim = normalizeLagMetadata({ lagKnown: true });
  assert.deepEqual(bareClaim, { known: false });

  const claimed = resolvePending({
    evidence: { kind: "indexer_lag", lagKnown: true, lagBoundSeconds: 5, lagBoundProvenance: "claimed_by_indexer" },
  });
  assert.equal(claimed.outcome, "settlement_pending");
  assert.deepEqual(claimed.lag, {
    known: true,
    lagBoundSeconds: 5,
    lagBoundProvenance: "claimed_by_indexer",
  });
  assert.equal(claimed.nextCheckHint, LAG_METADATA.nextCheckHint.unknown);

  const missing = resolvePending({ evidence: { kind: "indexer_lag", lagKnown: true, lagBoundSeconds: 5 } });
  assert.deepEqual(missing.lag, {
    known: true,
    lagBoundSeconds: 5,
    lagBoundProvenance: "claimed_by_indexer",
  });
  assert.equal(missing.nextCheckHint, LAG_METADATA.nextCheckHint.unknown);

  const observed = resolvePending({
    evidence: { kind: "indexer_lag", lagKnown: true, lagBoundSeconds: 5, lagBoundProvenance: "observed_by_client" },
  });
  assert.equal(observed.outcome, "settlement_pending");
  assert.deepEqual(observed.lag, {
    known: true,
    lagBoundSeconds: 5,
    lagBoundProvenance: "observed_by_client",
  });
  assert.equal(observed.nextCheckHint, LAG_METADATA.nextCheckHint.observedLagBound);
  assert.deepEqual(LAG_BOUND_PROVENANCE, ["claimed_by_indexer", "observed_by_client"]);
});
