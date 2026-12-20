import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { deriveSettlementView } from "../../packages/x402/two-authorities.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PACKET = join(REPO, "spec", "x402-two-authorities-v0.1.json");
const NODE_LEG = join(REPO, "packages", "x402", "two-authorities.mjs");
const PY_LEG = join(REPO, "implementations", "python", "x402_two_authorities.py");
const SYNC = join(REPO, "scripts", "x402-two-authorities-sync.mjs");
const work = mkdtempSync(join(tmpdir(), "cg-x402-two-authorities-"));

test.after(() => rmSync(work, { recursive: true, force: true }));

function run(cmd, args) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(cmd, args, { cwd: REPO, encoding: "utf8", env });
}

test("x402 two authorities: the frozen packet runs 11/11 with byte-identical Node and Python output", () => {
  const raw = readFileSync(PACKET);
  const packet = JSON.parse(raw.toString("utf8"));
  const normalized = Buffer.from(JSON.stringify(packet, null, 2) + "\n", "utf8");
  assert.equal(normalized.length, 17709);
  assert.equal(createHash("sha256").update(normalized).digest("hex"), "553b5e64a0832dfc75a0b187ed124eaa50e9fd16f777137fb494a20f5bc4619b");
  assert.equal(packet.packetId, "x402-two-authorities-v0.1");
  assert.equal(packet.spec, "CG-X402-TWO-AUTHORITIES/1");
  assert.equal(packet.vectors.length, 11);
  assert.equal(packet.precedence.length, 9);

  const nodeRun = run(process.execPath, [NODE_LEG, "--packet", PACKET]);
  const pyRun = run("python3", [PY_LEG, "--packet", PACKET]);
  assert.equal(nodeRun.status, 0, nodeRun.stdout + nodeRun.stderr);
  assert.equal(pyRun.status, 0, pyRun.stdout + pyRun.stderr);
  assert.equal(nodeRun.stdout, pyRun.stdout, "Node and Python must print identical bytes");
  assert.equal(nodeRun.stdout.split("\n").filter(Boolean).length, 1, "one canonical JSON line");
  const report = JSON.parse(nodeRun.stdout);
  assert.equal(report.packet, "x402-two-authorities-v0.1");
  assert.equal(report.spec, "CG-X402-TWO-AUTHORITIES/1");
  assert.equal(report.passed, 11);
  assert.equal(report.failed, 0);
  assert.ok(report.cases.every((c) => c.ok));
  const byId = new Map(report.cases.map((c) => [c.id, c.view]));
  assert.equal(byId.get("store-settled-rail-observed").verdict, "settlement_observed");
  assert.equal(byId.get("store-settled-rail-absent").verdict, "settlement_pending");
  assert.equal(byId.get("store-settled-rail-absent").reason, "rail_absent");
  assert.equal(byId.get("rail-success-store-signed").reason, "store_not_settled");
  assert.equal(byId.get("multi-fault-malformed-beats-unbound-and-mismatch").reason, "rail_malformed");
  assert.equal(byId.get("multi-fault-transaction-mismatch-beats-rail-failed").reason, "rail_transaction_mismatch");
  assert.equal(byId.get("rail-success-without-store-row").verdict, "no_purchase");

  const sync = run(process.execPath, [SYNC]);
  assert.equal(sync.status, 0, sync.stdout + sync.stderr);
  assert.match(sync.stdout, /11\/11 vectors · node and python byte-identical/);
  assert.match(sync.stdout, /3\/3 checks agreed/);
  assert.match(sync.stdout, /TWO-AUTHORITIES-SYNC OK/);
  assert.ok(raw.equals(readFileSync(PACKET)), "the packet bytes must not change");
});

test("x402 two authorities: a mutated expectation fails identically in both legs and the derivation does not mutate inputs", () => {
  const base = JSON.parse(readFileSync(PACKET, "utf8"));
  const mutated = structuredClone(base);
  mutated.vectors[0].expected.verdict = "settlement_pending";
  const badPath = join(work, "mutated-expectation.json");
  writeFileSync(badPath, JSON.stringify(mutated, null, 2) + "\n");

  const nodeRun = run(process.execPath, [NODE_LEG, "--packet", badPath]);
  const pyRun = run("python3", [PY_LEG, "--packet", badPath]);
  assert.equal(nodeRun.status, 1);
  assert.equal(pyRun.status, 1);
  assert.equal(nodeRun.stdout, pyRun.stdout, "both legs must report the same mismatch bytes");
  const report = JSON.parse(nodeRun.stdout);
  assert.equal(report.failed, 1);
  assert.equal(report.passed, 10);
  const failed = report.cases.filter((c) => !c.ok);
  assert.deepEqual(failed.map((c) => c.id), ["store-settled-rail-observed"]);
  assert.equal(failed[0].view.verdict, "settlement_observed");

  // Negative controls on the derivation itself.
  const store = structuredClone(base.vectors[0].store);
  const rail = structuredClone(base.vectors[0].rail);
  const storeBefore = JSON.stringify(store);
  const railBefore = JSON.stringify(rail);
  assert.equal(deriveSettlementView({ store, rail }).verdict, "settlement_observed");
  assert.equal(deriveSettlementView({ store, rail: null }).verdict, "settlement_pending");
  assert.equal(deriveSettlementView({ store: null, rail }).verdict, "no_purchase");
  assert.equal(deriveSettlementView({ store, rail: { ...rail, feeCharged: "100" } }).reason, "rail_malformed");
  assert.equal(deriveSettlementView({ store, rail: { ...rail, feeCharged: -1 } }).reason, "rail_malformed");
  assert.equal(deriveSettlementView({ store, rail: { ...rail, result: "MAYBE" } }).reason, "rail_malformed");
  assert.equal(JSON.stringify(store), storeBefore, "the store row must not be mutated");
  assert.equal(JSON.stringify(rail), railBefore, "the rail observation must not be mutated");

  const usage = run(process.execPath, [NODE_LEG, "--packet"]);
  assert.equal(usage.status, 2);
  const missing = run("python3", [PY_LEG, "--packet", join(work, "missing.json")]);
  assert.equal(missing.status, 2);
});
