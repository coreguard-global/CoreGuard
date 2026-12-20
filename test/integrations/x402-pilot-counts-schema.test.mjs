import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  SCHEMA_PATH,
  countsFromCoreGuardPack,
  validateCounts,
} from "../../scripts/x402-pilot-counts-validate.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const HARNESS = join(ROOT, "scripts/x402-one-purchase-one-permit.mjs");
const VALIDATOR = join(ROOT, "scripts/x402-pilot-counts-validate.mjs");
const work = mkdtempSync(join(tmpdir(), "cg-x402-pilot-counts-"));
const packDir = join(work, "pack");
const run = spawnSync(process.execPath, [HARNESS, "--out", packDir], { cwd: ROOT, encoding: "utf8" });

test.after(() => rmSync(work, { recursive: true, force: true }));

const clone = (value) => JSON.parse(JSON.stringify(value));
const errorAt = (result, path, fragment) =>
  result.ok === false && result.errors.some((e) => e.path === path && e.message.includes(fragment));

test("x402 pilot counts schema: the draft schema validates the counts derived from CoreGuard's actual pilot pack", () => {
  assert.equal(run.status, 0, `${run.stderr}\n${run.stdout}`);
  const schema = JSON.parse(readFileSync(SCHEMA_PATH, "utf8"));
  assert.equal(schema.$id, "coreguard://x402/pilot-five-row-counts/1");
  assert.match(schema.$comment, /Not posted to the x402 thread/);

  const packPath = join(packDir, "pack.json");
  const before = readFileSync(packPath);
  const pack = JSON.parse(before.toString("utf8"));
  const counts = countsFromCoreGuardPack(pack);

  assert.equal(counts.system, "coreguard");
  assert.equal(counts.pin, pack.pins.coreguardCommit);
  assert.equal(counts.rows.length, 5);
  assert.deepEqual(counts.rows[0], {
    rowId: "row-1",
    reservations: 1,
    signerPermits: 1,
    paidShapedRequests: 1,
    gatewayOutcome: { reserved: 1 },
    rowsCreated: 1,
  });
  assert.deepEqual(counts.rows[2], {
    rowId: "row-3",
    reservations: 0,
    signerPermits: 0,
    paidShapedRequests: 0,
    gatewayOutcome: { receipt_replay: 1 },
    rowsCreated: 0,
  });
  assert.deepEqual(counts.rows[3], {
    rowId: "row-4",
    reservations: 0,
    signerPermits: 0,
    paidShapedRequests: 0,
    gatewayOutcome: { intent_mismatch: 2 },
    rowsCreated: 0,
  });
  assert.deepEqual(counts.rows[4], {
    rowId: "row-5",
    reservations: 1,
    signerPermits: 1,
    paidShapedRequests: 1,
    gatewayOutcome: { reserved: 1 },
    rowsCreated: 1,
  });
  const race = counts.rows[1];
  assert.equal(race.rowId, "row-2");
  assert.equal(race.reservations, 1);
  assert.equal(race.signerPermits, 1);
  assert.equal(race.paidShapedRequests, 1);
  assert.equal(race.rowsCreated, 1);
  assert.equal(race.gatewayOutcome.reserved, 1);
  assert.deepEqual(Object.keys(race.gatewayOutcome).sort(), ["pending", "replay", "reserved"]);
  assert.equal(Object.values(race.gatewayOutcome).reduce((a, b) => a + b, 0), 32);
  assert.equal(race.gatewayOutcome.pending + race.gatewayOutcome.replay, 31);

  const result = validateCounts(counts);
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);

  const cli = spawnSync(process.execPath, [VALIDATOR, "--from-pack", packPath, "--json"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(cli.status, 0, `${cli.stderr}\n${cli.stdout}`);
  const out = JSON.parse(cli.stdout);
  assert.equal(out.ok, true);
  assert.deepEqual(out.counts, counts);

  assert.ok(before.equals(readFileSync(packPath)), "the pilot pack bytes must not change");
});

test("x402 pilot counts schema: the validator rejects malformed count documents and the CLI exits 1", () => {
  assert.equal(run.status, 0, `${run.stderr}\n${run.stdout}`);
  const base = countsFromCoreGuardPack(JSON.parse(readFileSync(join(packDir, "pack.json"), "utf8")));

  const cases = [
    ["missing signerPermits", (d) => { delete d.rows[1].signerPermits; }, "$.rows[1].signerPermits", "is required"],
    ["negative rowsCreated", (d) => { d.rows[0].rowsCreated = -1; }, "$.rows[0].rowsCreated", ">= 0"],
    ["bad outcome label", (d) => { d.rows[0].gatewayOutcome = { Reserved: 1 }; }, "$.rows[0].gatewayOutcome.Reserved", "property name must match"],
    ["extra row field", (d) => { d.rows[0].verdict = "PASS"; }, "$.rows[0].verdict", "is not allowed"],
    ["duplicate row id", (d) => { d.rows[4].rowId = "row-1"; }, "$.rows", "must contain at most 1 matching item"],
    ["missing row id", (d) => { d.rows = d.rows.slice(0, 4); }, "$.rows", "must have at least 5 items"],
    ["fractional count", (d) => { d.rows[0].gatewayOutcome.reserved = 1.5; }, "$.rows[0].gatewayOutcome.reserved", "must be integer"],
    ["string count", (d) => { d.rows[0].signerPermits = "1"; }, "$.rows[0].signerPermits", "must be integer"],
    ["wrong format", (d) => { d.format = "x402-five-row-counts/2"; }, "$.format", "must equal"],
    ["wrong system", (d) => { d.system = "other"; }, "$.system", "must be one of"],
    ["short pin", (d) => { d.pin = "abc"; }, "$.pin", "length >= 7"],
    ["extra top field", (d) => { d.notes = "x"; }, "$.notes", "is not allowed"],
  ];
  for (const [name, mutate, path, fragment] of cases) {
    const doc = clone(base);
    mutate(doc);
    const result = validateCounts(doc);
    assert.equal(result.ok, false, `${name} must fail`);
    assert.ok(errorAt(result, path, fragment), `${name}: expected ${path} ${fragment}, got ${JSON.stringify(result.errors)}`);
  }

  const bad = clone(base);
  bad.rows[2].reservations = -1;
  const badPath = join(work, "bad-counts.json");
  writeFileSync(badPath, JSON.stringify(bad, null, 2) + "\n");
  const cli = spawnSync(process.execPath, [VALIDATOR, badPath], { cwd: ROOT, encoding: "utf8" });
  assert.equal(cli.status, 1);
  assert.match(cli.stdout, /X402-PILOT-COUNTS INVALID/);
  assert.match(cli.stdout, /\$\.rows\[2\]\.reservations: must be >= 0/);

  const usage = spawnSync(process.execPath, [VALIDATOR], { cwd: ROOT, encoding: "utf8" });
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /usage:/);
});

test("x402 pilot counts schema: the published CoreGuard counts file validates and keeps its pinned counts", () => {
  const PUBLIC_COUNTS = join(ROOT, "docs/x402-pilot-five-row-counts-coreguard.json");
  const raw = readFileSync(PUBLIC_COUNTS);
  assert.equal(createHash("sha256").update(raw).digest("hex"), "1a3f16ab2e3dca20f27b96fa5bbdff23d84392bc80d6dfed323f982eddf57260");
  const doc = JSON.parse(raw.toString("utf8"));

  const result = validateCounts(doc);
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);

  const cli = spawnSync(process.execPath, [VALIDATOR, PUBLIC_COUNTS], { cwd: ROOT, encoding: "utf8" });
  assert.equal(cli.status, 0, `${cli.stderr}\n${cli.stdout}`);
  assert.match(cli.stdout, /X402-PILOT-COUNTS OK — 5 rows · system coreguard · pin 83d20d31e8d76fdb9fbf7c314d0917fa8f0694d7/);

  assert.deepEqual(doc, {
    format: "x402-five-row-counts/1",
    system: "coreguard",
    pin: "83d20d31e8d76fdb9fbf7c314d0917fa8f0694d7",
    rows: [
      { rowId: "row-1", reservations: 1, signerPermits: 1, paidShapedRequests: 1, gatewayOutcome: { reserved: 1 }, rowsCreated: 1 },
      { rowId: "row-2", reservations: 1, signerPermits: 1, paidShapedRequests: 1, gatewayOutcome: { replay: 20, reserved: 1, pending: 11 }, rowsCreated: 1 },
      { rowId: "row-3", reservations: 0, signerPermits: 0, paidShapedRequests: 0, gatewayOutcome: { receipt_replay: 1 }, rowsCreated: 0 },
      { rowId: "row-4", reservations: 0, signerPermits: 0, paidShapedRequests: 0, gatewayOutcome: { intent_mismatch: 2 }, rowsCreated: 0 },
      { rowId: "row-5", reservations: 1, signerPermits: 1, paidShapedRequests: 1, gatewayOutcome: { reserved: 1 }, rowsCreated: 1 },
    ],
  });
});
