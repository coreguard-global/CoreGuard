/**
 * x402 identical-offer race battery v0.1 single-source contract.
 *
 * `packages/x402/offer-race.mjs` is the executable form of the pre-registered
 * cases in `spec/x402-identical-offer-v0.1.json`; the packet's digest, identity,
 * cases and expectations are derived surfaces. These tests run
 * `scripts/x402-offer-race-sync.mjs` on the committed packet, then on mutated
 * copies, so the guard is proven to bite on identity drift, a case edit and an
 * expectation flip instead of trusting it because it printed OK.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SYNC = join(REPO, "scripts", "x402-offer-race-sync.mjs");
const PACKET = join(REPO, "spec", "x402-identical-offer-v0.1.json");

function run(packetPath) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const args = [SYNC];
  if (packetPath) args.push("--packet", packetPath);
  return spawnSync(process.execPath, args, { cwd: REPO, encoding: "utf8", env });
}

function mutatedCopy(mutate) {
  const dir = mkdtempSync(join(tmpdir(), "x402-offer-race-mutant-"));
  const copy = join(dir, "packet.json");
  const parsed = JSON.parse(readFileSync(PACKET, "utf8"));
  writeFileSync(copy, JSON.stringify(mutate(parsed), null, 2) + "\n", "utf8");
  return { copy, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("x402 offer race: committed packet and battery agree", () => {
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /OFFER-RACE-SYNC OK/);
  assert.match(r.stdout, /6\/6 checks agreed/);
});

test("x402 offer race: a packet edit moves the digest and is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({ ...p, frozenAt: "2026-12-19" }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL packet_digest/);
  } finally {
    cleanup();
  }
});

test("x402 offer race: turning the claim boundary into a safety claim is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({
    ...p,
    claimBoundary: "The fence wrapper is a safe settlement guarantee for identical offers.",
  }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL contract_identity/);
  } finally {
    cleanup();
  }
});

test("x402 offer race: collapsing the two key shapes into one purchase id is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({
    ...p,
    cases: p.cases.map((c) =>
      c.id === "A10b-first-accepted"
        ? { ...c, purchaseIds: ["offer-A10b-0001", "offer-A10b-0001"] }
        : c,
    ),
  }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL cases/);
  } finally {
    cleanup();
  }
});

test("x402 offer race: hiding the open window in the expectations is caught", () => {
  const { copy, cleanup } = mutatedCopy((p) => ({
    ...p,
    expectations: {
      ...p.expectations,
      "A10b-first-accepted": {
        ...p.expectations["A10b-first-accepted"],
        gateOnly: {
          ...p.expectations["A10b-first-accepted"].gateOnly,
          signerCalls: 1,
          commitments: 1,
        },
      },
    },
  }));
  try {
    const r = run(copy);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL expectations/);
  } finally {
    cleanup();
  }
});
