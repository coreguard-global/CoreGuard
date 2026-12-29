import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

const ROOT = process.cwd();
const VERIFY = path.join(ROOT, "examples", "vaultfire-model-a", "verify.mjs");
const MANIFEST = path.join(ROOT, "examples", "vaultfire-model-a", "manifest.json");

function sha256File(p) {
  return "sha256:" + createHash("sha256").update(fs.readFileSync(p)).digest("hex");
}

test("Model A replay-store: durable consumption records REVIEW_ONLY and blocks replay on next run", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-ma-replay-"));
  const store = path.join(dir, "replay-store.json");
  const pin = sha256File(MANIFEST);

  const first = spawnSync(process.execPath, [VERIFY, "--expected-manifest-sha256", pin, "--replay-store", store], {
    cwd: ROOT, encoding: "utf8"
  });
  assert.equal(first.status, 0, first.stdout + "\n" + first.stderr);
  assert.match(first.stdout, /VAULTFIRE-MODEL-A: OK/);
  assert.equal(fs.existsSync(store), true);
  const recorded = JSON.parse(fs.readFileSync(store, "utf8"));
  assert.equal(recorded.schema, "coreguard.vf-model-a.replay-store/1");
  assert.ok(Array.isArray(recorded.consumed_replay_digests));
  assert.equal(recorded.consumed_replay_digests.length, 2); // A01 + A07b are REVIEW_ONLY

  // Second run against same store: A01 was REVIEW_ONLY before but now must be rejected as replay.
  const second = spawnSync(process.execPath, [VERIFY, "--expected-manifest-sha256", pin, "--replay-store", store], {
    cwd: ROOT, encoding: "utf8"
  });
  assert.notEqual(second.status, 0);
  assert.match(second.stdout, /A01 -> computed=HOLD\/REPLAY_CONSUMED expected=REVIEW_ONLY\/ALL_CHECKS_MATCH/);
  assert.match(second.stdout, /VAULTFIRE-MODEL-A: FAIL/);
});
