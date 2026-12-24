import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { canonicalize } from "../../packages/canonical/index.js";
const PYTHON3 = process.platform === "win32" ? "python" : "python3";
process.env.PYTHONIOENCODING = process.env.PYTHONIOENCODING || "utf-8";
const normNL = (s) => (typeof s === 'string' ? s.replace(/\r\n/g, '\n') : s);

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const HARNESS = join(ROOT, "scripts/x402-one-purchase-one-permit.mjs");
const packDir = mkdtempSync(join(tmpdir(), "cg-x402-pilot-test-"));
const dirtyDir = mkdtempSync(join(tmpdir(), "cg-x402-pilot-dirty-"));
const run = spawnSync(process.execPath, [HARNESS, "--out", packDir], { cwd: ROOT, encoding: "utf8" });

function verify(dir) {
  return spawnSync(PYTHON3, [join(dir, "verify_pack.py")], { cwd: dir, encoding: "utf8" });
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function rewritePack(dir, mutate) {
  const packPath = join(dir, "pack.json");
  const pack = JSON.parse(readFileSync(packPath, "utf8"));
  mutate(pack);
  writeFileSync(packPath, JSON.stringify(pack, null, 2) + "\n");
  const manifestPath = join(dir, "manifest.sha256");
  const lines = readFileSync(manifestPath, "utf8").split("\n");
  const next = lines.map((line) =>
    line.endsWith("  pack.json") ? `${sha256File(packPath)}  pack.json` : line
  );
  writeFileSync(manifestPath, next.join("\n"));
}

function resealRow(row) {
  const { digest: _old, ...rest } = row;
  row.digest = "sha256:" + createHash("sha256").update(canonicalize(rest), "utf8").digest("hex");
}

test.after(() => {
  rmSync(packDir, { recursive: true, force: true });
  rmSync(dirtyDir, { recursive: true, force: true });
});

test("x402 one-purchase-one-permit: the five-row pack is written and the stdlib verifier accepts it", () => {
  assert.equal(run.status, 0, `${run.stderr}\n${run.stdout}`);
  assert.match(run.stdout, /X402-ONE-PURCHASE-ONE-PERMIT 5\/5 PASS/);
  assert.match(run.stdout, /controls 2\/2/);
  assert.match(run.stdout, /findings 2 \(recorded, not passes\)/);
  assert.match(run.stdout, /PACK VERIFY OK/);

  const pack = JSON.parse(readFileSync(join(packDir, "pack.json"), "utf8"));
  assert.equal(pack.schema, "coreguard-x402-pilot-evidence/1");
  assert.deepEqual(
    pack.rows.map((r) => r.id),
    ["first-create", "concurrent-32-same-key", "replay-after-settlement", "changed-intent-conflict", "fresh-id-second-purchase"]
  );
  assert.equal(pack.summary.pass, 5);
  assert.equal(pack.summary.fail, 0);
  assert.ok(pack.rows.every((r) => r.verdict === "PASS"));
  assert.equal(pack.controls.length, 2);
  assert.equal(pack.findings.length, 2);
  assert.ok(pack.controls.every((c) => c.verdict === "PASS"));
  assert.ok(pack.findings.every((f) => f.verdict === "FINDING" && f.disposition === "recorded-finding-not-pass"));

  const race = pack.rows[1].observed;
  assert.equal(race.attempts, 32);
  assert.equal(race.reservedCount, 1);
  assert.equal(race.loserCount, 31);
  assert.equal(race.signerCalls, 1);
  assert.equal(race.paidRequests, 1);
  assert.equal(race.gateRowsAfter, 2);
  assert.deepEqual(race.loserCodes, Object.keys(race.outcomeCounts).filter((k) => k !== "RESERVED").sort());

  const replay = pack.rows[2].observed;
  assert.equal(replay.outcome, "RECEIPT_REPLAY");
  assert.equal(replay.receiptTransaction, pack.inputs.mockSettlementTxForRacePurchase);
  assert.equal(replay.signerCalls, 0);

  const changed = pack.rows[3].observed;
  assert.deepEqual(changed.probes.map((p) => p.outcome), ["INTENT_MISMATCH", "INTENT_MISMATCH"]);
  assert.ok(changed.probes.every((p) => p.http === 409 && p.signerCalls === 0));

  const verified = verify(packDir);
  assert.equal(verified.status, 0, `${verified.stderr}\n${verified.stdout}`);
  assert.match(verified.stdout, /PACK VERIFY OK/);
});

test("x402 one-purchase-one-permit: the verifier rejects a stale manifest, a resealed tampered count, a swapped intent digest and a wrong purchase ID", () => {
  assert.equal(run.status, 0, `${run.stderr}\n${run.stdout}`);

  // Negative control 1: tampered count with the old manifest -> manifest mismatch.
  const d1 = join(dirtyDir, "stale-manifest");
  cpSync(packDir, d1, { recursive: true });
  const p1 = JSON.parse(readFileSync(join(d1, "pack.json"), "utf8"));
  p1.rows[0].observed.signerCalls = 2;
  writeFileSync(join(d1, "pack.json"), JSON.stringify(p1, null, 2) + "\n");
  const v1 = verify(d1);
  assert.equal(v1.status, 1);
  assert.match(v1.stderr, /manifest sha256 mismatch for pack\.json/);

  // Negative control 2: tampered count, row resealed and manifest updated ->
  // the re-derived invariant must still refuse it.
  const d2 = join(dirtyDir, "resealed-count");
  cpSync(packDir, d2, { recursive: true });
  rewritePack(d2, (pack) => {
    pack.rows[0].observed.signerCalls = 2;
    resealRow(pack.rows[0]);
  });
  const v2 = verify(d2);
  assert.equal(v2.status, 1);
  assert.match(v2.stderr, /row 1: signer\/paid delta is not exactly one/);

  // Negative control 3: edited intent without re-deriving the digest.
  const d3 = join(dirtyDir, "swapped-intent");
  cpSync(packDir, d3, { recursive: true });
  rewritePack(d3, (pack) => {
    pack.inputs.intent.amount = "999";
  });
  const v3 = verify(d3);
  assert.equal(v3.status, 1);
  assert.match(v3.stderr, /inputs\.intent: intent digest .* != re-derived/);

  // Negative control 4: wrong purchase ID in the pinned inputs.
  const d4 = join(dirtyDir, "wrong-purchase-id");
  cpSync(packDir, d4, { recursive: true });
  rewritePack(d4, (pack) => {
    pack.inputs.purchaseIds.fresh = pack.inputs.purchaseIds.race;
  });
  const v4 = verify(d4);
  assert.equal(v4.status, 1);
  assert.match(v4.stderr, /inputs\.purchaseIds is .*expected the five pinned IDs/);
});
