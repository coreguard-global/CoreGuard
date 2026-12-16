/**
 * x402 settlement-outcome single-source contract.
 *
 * `spec/x402-settlement-outcome-v0.1.mjs` is the executable form of the rules
 * in `spec/x402-settlement-outcome-v0.1.json`; the packet's digest, vocabulary,
 * reconcile rules, retention floor and terminal-resolution rows are derived
 * surfaces. These tests run `scripts/x402-outcome-sync.mjs` on the committed
 * packet, then on mutated copies, so the guard is proven to bite rather than
 * trusted because it printed OK.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SYNC = join(REPO, "scripts", "x402-outcome-sync.mjs");
const PACKET = join(REPO, "spec", "x402-settlement-outcome-v0.1.json");

function run(packetPath) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const args = [SYNC];
  if (packetPath) args.push("--packet", packetPath);
  return spawnSync(process.execPath, args, { cwd: REPO, encoding: "utf8", env });
}

function mutatedCopy(mutate) {
  const dir = mkdtempSync(join(tmpdir(), "x402-outcome-mutant-"));
  const copy = join(dir, "packet.json");
  const parsed = JSON.parse(readFileSync(PACKET, "utf8"));
  writeFileSync(copy, JSON.stringify(mutate(parsed), null, 2) + "\n", "utf8");
  return { copy, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("x402 outcome: committed packet and rules module agree", () => {
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /OUTCOME-SYNC OK/);
  assert.match(r.stdout, /8\/8 checks agreed/);
});

test("x402 outcome: a packet edit moves the digest and is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({ ...p, frozenAt: "2026-12-17" }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL packet_digest/);
  } finally {
    cleanup();
  }
});

test("x402 outcome: a vocabulary edit is caught", () => {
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

test("x402 outcome: a retention-floor rule edit is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({
    ...p,
    retentionFloor: { ...p.retentionFloor, rule: "cacheTtlSeconds" },
  }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL retention_floor/);
  } finally {
    cleanup();
  }
});

test("x402 outcome: a terminal-resolution row edit is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({
    ...p,
    terminalResolution: p.terminalResolution.map((row) =>
      row.to === "settled" ? { ...row, evidence: "timeout" } : row,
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

test("x402 outcome: a pending-vector edit is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({
    ...p,
    vectors: p.vectors.map((v) => ({
      ...v,
      cases: v.cases.map((c) =>
        c.evidence?.kind === "timeout" ? { ...c, expected: { outcome: "settled" } } : c,
      ),
    })),
  }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL pending_vector/);
  } finally {
    cleanup();
  }
});
