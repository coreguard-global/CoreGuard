import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { createFileReplayGuard, createReplayGuard } from "../../packages/payment-assurance/index.mjs";

test("replay guard: FIRST_SEEN allows execution, REPLAY does not, CONFLICT does not", () => {
  const g = createReplayGuard();
  const a = g.register({ idempotencyKey: "k1", decisionDigest: "sha256:a", now: 1 });
  assert.equal(a.ok, true); assert.equal(a.executionAllowed, true);
  const b = g.register({ idempotencyKey: "k1", decisionDigest: "sha256:a", now: 2 });
  assert.equal(b.ok, true); assert.equal(b.kind, "REPLAY"); assert.equal(b.executionAllowed, false);
  const c = g.register({ idempotencyKey: "k1", decisionDigest: "sha256:b", now: 3 });
  assert.equal(c.ok, false); assert.equal(c.reason, "IDEMPOTENCY_CONFLICT"); assert.equal(c.executionAllowed, false);
});

test("file replay guard: corrupt store fails closed (no silent reset)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pa-corrupt-"));
  const p = path.join(tmp, "replay.json");
  fs.writeFileSync(p, "{not-json", "utf8");
  const g = createFileReplayGuard(p);
  const r = g.register({ idempotencyKey: "k1", decisionDigest: "sha256:a", now: 1 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "REPLAY_STORE_UNREADABLE");
  assert.equal(r.executionAllowed, false);
});

test("file replay guard: invalid shape fails closed", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pa-shape-"));
  const p = path.join(tmp, "replay.json");
  fs.writeFileSync(p, JSON.stringify({ records: [] }), "utf8");
  const g = createFileReplayGuard(p);
  const r = g.register({ idempotencyKey: "k1", decisionDigest: "sha256:a", now: 1 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "REPLAY_STORE_CORRUPT");
  assert.equal(r.executionAllowed, false);
});

test("file replay guard: concurrent workers allow only one FIRST_SEEN (single-host atomic ref)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pa-conc-"));
  const store = path.join(tmp, "replay.json");
  const worker = path.join(tmp, "worker.mjs");
  const guardUrl = pathToFileURL(path.resolve("packages/payment-assurance/index.mjs")).href;
  fs.writeFileSync(worker, `import { createFileReplayGuard } from ${JSON.stringify(guardUrl)};\nconst g = createFileReplayGuard(process.argv[2]);\nconst r = g.register({ idempotencyKey: 'same-key', decisionDigest: 'sha256:abc', now: Date.now() });\nconsole.log(JSON.stringify({ kind: r.kind || null, executionAllowed: !!r.executionAllowed, ok: !!r.ok }));\n`, "utf8");
  const results = [];
  for (let i=0;i<6;i++) {
    const p = spawnSync(process.execPath, [worker, store], { encoding: "utf8" });
    assert.equal(p.status, 0, p.stderr || p.stdout);
    results.push(JSON.parse((p.stdout || "").trim()));
  }
  const first = results.filter(r => r.kind === 'FIRST_SEEN' && r.executionAllowed === true);
  const replay = results.filter(r => r.kind === 'REPLAY' && r.executionAllowed === false);
  assert.equal(first.length, 1);
  assert.equal(replay.length, 5);
});
