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
  // race split is timing-sensitive: some attempts may resolve as replay or remain pending
  const keys = Object.keys(race.gatewayOutcome).sort();
  assert.deepEqual(keys.filter(k => !["pending", "replay", "reserved"].includes(k)), []);
  assert.ok(keys.includes("reserved"));
  assert.ok(keys.includes("pending") || keys.includes("replay"), "race non-reserved outcome must be pending or replay");
  assert.equal(Object.values(race.gatewayOutcome).reduce((a, b) => a + b, 0), 32);
  assert.equal((race.gatewayOutcome.pending || 0) + (race.gatewayOutcome.replay || 0), 31);

  const result = validateCounts(counts);
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);

  const cli = spawnSync(process.execPath, [VALIDATOR, "--from-pack", packPath, "--json"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(cli.status, 0, `${cli.stderr}\n${cli.stdout}`);
  const out = JSON.parse(cli.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.semantic, false);
  assert.deepEqual(out.counts, counts);

  const countsPath = join(work, "derived-counts.json");
  writeFileSync(countsPath, JSON.stringify(counts, null, 2) + "\n");
  const shapeCli = spawnSync(process.execPath, [VALIDATOR, countsPath], { cwd: ROOT, encoding: "utf8" });
  assert.equal(shapeCli.status, 0, `${shapeCli.stderr}\n${shapeCli.stdout}`);
  assert.match(shapeCli.stdout, /shape only — no semantic recount/);

  const recount = spawnSync(process.execPath, [VALIDATOR, "--recount", packPath, countsPath, "--json"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(recount.status, 0, `${recount.stderr}\n${recount.stdout}`);
  const recounted = JSON.parse(recount.stdout);
  assert.equal(recounted.ok, true);
  assert.equal(recounted.mode, "recount");
  assert.equal(recounted.semantic, true);
  assert.deepEqual(recounted.errors, []);
  assert.deepEqual(recounted.counts, counts);

  // Boundra's mutation: signerPermits 2 passes the shape check but must fail a semantic recount.
  const mutated = clone(counts);
  mutated.rows[1].signerPermits = 2;
  assert.equal(validateCounts(mutated).ok, true, "shape-only validation accepts signerPermits 2 (known boundary)");
  const mutatedPath = join(work, "derived-counts-signer-permits-2.json");
  writeFileSync(mutatedPath, JSON.stringify(mutated, null, 2) + "\n");
  const recountMutated = spawnSync(process.execPath, [VALIDATOR, "--recount", packPath, mutatedPath], { cwd: ROOT, encoding: "utf8" });
  assert.equal(recountMutated.status, 1, `${recountMutated.stderr}\n${recountMutated.stdout}`);
  assert.match(recountMutated.stdout, /X402-PILOT-COUNTS RECOUNT MISMATCH/);
  assert.match(recountMutated.stdout, /\$\.rows\[1\]\.signerPermits: recount from pack gives 1, document has 2/);

  assert.ok(before.equals(readFileSync(packPath)), "the pilot pack bytes must not change");
});

test("x402 pilot counts schema: race split accepts pending-only or replay-only non-reserved outcomes (timing regression)", () => {
  // Regression for CI shard failure: the row-2 race may produce reserved+pending only (no replay key)
  // or reserved+replay only (no pending key) depending on timing. All three splits are valid as long
  // as reserved==1 and pending+replay==31 and total==32.
  assert.equal(run.status, 0, `${run.stderr}\n${run.stdout}`);
  const base = countsFromCoreGuardPack(JSON.parse(readFileSync(join(packDir, "pack.json"), "utf8")));
  for (const outcome of [
    { reserved: 1, pending: 31 },
    { reserved: 1, replay: 31 },
    { reserved: 1, pending: 11, replay: 20 },
  ]) {
    const doc = structuredClone(base);
    doc.rows[1].gatewayOutcome = outcome;
    const result = validateCounts(doc);
    assert.deepEqual(result.errors, [], `shape must accept outcome ${JSON.stringify(outcome)}`);
    assert.equal(result.ok, true);
    const race = doc.rows[1];
    const keys = Object.keys(race.gatewayOutcome).sort();
    assert.deepEqual(keys.filter((k) => !["pending", "replay", "reserved"].includes(k)), []);
    assert.ok(keys.includes("reserved"));
    assert.ok(keys.includes("pending") || keys.includes("replay"));
    assert.equal(Object.values(race.gatewayOutcome).reduce((a, b) => a + b, 0), 32);
    assert.equal((race.gatewayOutcome.pending || 0) + (race.gatewayOutcome.replay || 0), 31);
  }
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

  const BOUNDRA_COUNTS = join(ROOT, "docs/x402-pilot-five-row-counts-boundra.json");
  const rawBoundra = readFileSync(BOUNDRA_COUNTS);
  assert.equal(createHash("sha256").update(rawBoundra).digest("hex"), "f6526eb56f35d86995358afbeba73aafd2479cd9f1a84e04bd333654c870d7c3");
  const boundra = JSON.parse(rawBoundra.toString("utf8"));
  assert.equal(validateCounts(boundra).ok, true);
  assert.deepEqual(boundra.rows[1].gatewayOutcome, { replay: 31, reserved: 1 });
  assert.deepEqual(boundra.rows[3].gatewayOutcome, { conflict: 2 });
  assert.equal(Object.values(boundra.rows[1].gatewayOutcome).reduce((a, b) => a + b, 0), 32);

  const cliBoundra = spawnSync(process.execPath, [VALIDATOR, BOUNDRA_COUNTS], { cwd: ROOT, encoding: "utf8" });
  assert.equal(cliBoundra.status, 0, `${cliBoundra.stderr}\n${cliBoundra.stdout}`);
  assert.match(cliBoundra.stdout, /X402-PILOT-COUNTS OK — 5 rows · system boundra · pin 62e63c515e8183cb06814d512a299b8b7f762999/);
  assert.match(cliBoundra.stdout, /shape only — no semantic recount/);

  const crossRecount = spawnSync(process.execPath, [VALIDATOR, "--recount", join(packDir, "pack.json"), BOUNDRA_COUNTS], { cwd: ROOT, encoding: "utf8" });
  assert.equal(crossRecount.status, 1, `${crossRecount.stderr}\n${crossRecount.stdout}`);
  assert.match(crossRecount.stdout, /X402-PILOT-COUNTS RECOUNT MISMATCH/);
  assert.match(crossRecount.stdout, /\$\.system: recount from pack gives "coreguard", document has "boundra"/);
});
