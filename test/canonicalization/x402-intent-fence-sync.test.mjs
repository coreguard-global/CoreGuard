/**
 * x402 cross-purchase intent fence v0.1 single-source contract.
 *
 * `packages/x402/intent-fence.mjs` is the executable form of the rules in
 * `spec/x402-intent-fence-v0.1.json`; the packet's digest, identity, decisions,
 * retention rule, rules and vector are derived surfaces. These tests run
 * `scripts/x402-intent-fence-sync.mjs` on the committed packet, then on mutated
 * copies, so the guard is proven to bite on identity drift, retention drift,
 * a decision edit and a vector flip instead of trusting it because it printed OK.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SYNC = join(REPO, "scripts", "x402-intent-fence-sync.mjs");
const PACKET = join(REPO, "spec", "x402-intent-fence-v0.1.json");

function run(packetPath) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const args = [SYNC];
  if (packetPath) args.push("--packet", packetPath);
  return spawnSync(process.execPath, args, { cwd: REPO, encoding: "utf8", env });
}

function mutatedCopy(mutate) {
  const dir = mkdtempSync(join(tmpdir(), "x402-intent-fence-mutant-"));
  const copy = join(dir, "packet.json");
  const parsed = JSON.parse(readFileSync(PACKET, "utf8"));
  writeFileSync(copy, JSON.stringify(mutate(parsed), null, 2) + "\n", "utf8");
  return { copy, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("x402 intent fence: committed packet and rules module agree", () => {
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /INTENT-FENCE-SYNC OK/);
  assert.match(r.stdout, /7\/7 checks agreed/);
});

test("x402 intent fence: a packet edit moves the digest and is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({ ...p, frozenAt: "2026-12-18" }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL packet_digest/);
  } finally {
    cleanup();
  }
});

test("x402 intent fence: turning it into a purchase identity is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({
    ...p,
    fenceKey: "purchaseId",
    purchaseIdentity: "the fence key is the purchase identity",
  }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL contract_identity/);
  } finally {
    cleanup();
  }
});

test("x402 intent fence: editing the own-retention rule is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({
    ...p,
    retention: { ...p.retention, floor: "artifactRetentionSeconds" },
  }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL retention/);
  } finally {
    cleanup();
  }
});

test("x402 intent fence: editing a decision is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({
    ...p,
    decisions: p.decisions.map((d) =>
      d.name === "FENCE_HELD" ? { ...d, meaning: "the new purchase is merged into the old one" } : d,
    ),
  }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL decisions/);
  } finally {
    cleanup();
  }
});

test("x402 intent fence: editing a fence rule is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({
    ...p,
    rules: p.rules.map((rule) => (rule.includes("never a purchaseId") ? "the fence key is a purchaseId" : rule)),
  }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL rules/);
  } finally {
    cleanup();
  }
});

test("x402 intent fence: a held case that flips to opened or merged is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({
    ...p,
    vectors: p.vectors.map((v) => ({
      ...v,
      cases: v.cases.map((c) =>
        c.name === "second-purchase-held"
          ? { ...c, expected: { code: "FENCE_OPENED", retainedUntil: 1200 } }
          : c,
      ),
    })),
  }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL vectors/);
  } finally {
    cleanup();
  }
});
