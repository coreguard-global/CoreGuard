/**
 * x402 settlement-outcome v0.2 single-source contract.
 *
 * `spec/x402-settlement-outcome-v0.2.mjs` is the executable form of the rules
 * in `spec/x402-settlement-outcome-v0.2.json`; the packet's digest, vocabulary,
 * evidence kinds, reconcile rules, retention floor, terminal-resolution rows
 * and vectors are derived surfaces. These tests run
 * `scripts/x402-outcome-v0.2-sync.mjs` on the committed packet, then on
 * mutated copies, so the guard is proven to bite on indexer lag, an
 * un-authoritative negative and a seller restart instead of trusting it because
 * it printed OK.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SYNC = join(REPO, "scripts", "x402-outcome-v0.2-sync.mjs");
const PACKET = join(REPO, "spec", "x402-settlement-outcome-v0.2.json");

function run(packetPath) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const args = [SYNC];
  if (packetPath) args.push("--packet", packetPath);
  return spawnSync(process.execPath, args, { cwd: REPO, encoding: "utf8", env });
}

function mutatedCopy(mutate) {
  const dir = mkdtempSync(join(tmpdir(), "x402-outcome-v02-mutant-"));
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

test("x402 outcome v0.2: committed packet and rules module agree", () => {
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /OUTCOME-V0\.2-SYNC OK/);
  assert.match(r.stdout, /9\/9 checks agreed/);
});

test("x402 outcome v0.2: a packet edit moves the digest and is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({ ...p, frozenAt: "2026-12-17" }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL packet_digest/);
  } finally {
    cleanup();
  }
});

test("x402 outcome v0.2: a vocabulary edit is caught", () => {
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

test("x402 outcome v0.2: folding indexer_lag into lookup_failed is caught", () => {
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

test("x402 outcome v0.2: a refused terminal row that treats mirror absence as authoritative is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({
    ...p,
    terminalResolution: p.terminalResolution.map((row) =>
      row.to === "refused" ? { ...row, evidence: "not in the mirror yet" } : row,
    ),
  }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL terminal_resolution/);
  } finally {
    cleanup();
  }
});

test("x402 outcome v0.2: an indexer-lag case that flips to refused or no_record is caught", () => {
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

test("x402 outcome v0.2: a negative that is not authoritative for the operation cannot flip to refused", () => {
  const { copy, cleanup } = mutatedCopy(
    mutateVector(
      (v) => v.id === "authoritative-negative-mirror-lag",
      (c) =>
        c.evidence?.kind === "authoritative_negative" && c.evidence?.authoritativeForOperation === false
          ? { ...c, evidence: { ...c.evidence, authoritativeForOperation: true } }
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

test("x402 outcome v0.2: a seller-restart case that re-runs the job or refuses as unknown is caught", () => {
  const rerun = mutatedCopy(
    mutateVector(
      (v) => v.id === "pending-across-seller-restart",
      (c) =>
        c.evidence?.chainStateReceiptMatches === true
          ? { ...c, expected: { ...c.expected, rerun: true } }
          : c,
    ),
  );
  try {
    const r = run(rerun.copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL pending_vectors/);
  } finally {
    rerun.cleanup();
  }
  const refused = mutatedCopy(
    mutateVector(
      (v) => v.id === "pending-across-seller-restart",
      (c) =>
        c.evidence?.chainStateReceiptMatches === false && c.evidence?.lookupFailed === true
          ? { ...c, expected: { outcome: "refused" } }
          : c,
    ),
  );
  try {
    const r = run(refused.copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL pending_vectors/);
  } finally {
    refused.cleanup();
  }
});
