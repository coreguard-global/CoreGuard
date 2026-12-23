import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_VECTOR_PATH,
  VECTOR_SHA256,
  evaluateVectors,
  loadVectors,
  runVectors,
} from "../../examples/cg-fs-conformance/run.mjs";
import { normalizeGrantManifest } from "../../packages/agent-commerce/first-seen.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const RUNNER = join(REPO, "examples", "cg-fs-conformance", "run.mjs");

test("CG-FS/1 conformance: the copied DSH family file is byte-pinned", () => {
  const loaded = loadVectors();
  assert.equal(loaded.digest, VECTOR_SHA256);
  assert.equal(loaded.vector.family, "first-seen");
  assert.equal(loaded.vector.version, "v1");
  assert.equal(loaded.vector.cases.length, 5);
  assert.equal(DEFAULT_VECTOR_PATH.endsWith("first-seen-v1.json"), true);
});

test("CG-FS/1 conformance: all five family verdicts replay from grant.tools alone", () => {
  const result = runVectors();
  assert.equal(result.ok, true);
  assert.equal(result.passed, 5);
  assert.equal(result.caseCount, 5);
  assert.equal(result.digestOk, true);
  assert.equal(result.cases.filter((c) => c.snapshotRecomputed).length, 4);

  assert.deepEqual(
    result.cases.map((c) => [c.id, c.expected, c.familyVerdict, c.coreVerdict, c.coreCode]),
    [
      ["FS1-bound", "BOUND", "BOUND", "MATCH", "MATCH"],
      ["FS2-drift-added", "DRIFT", "DRIFT", "FIRST_SEEN", "FIRST_SEEN"],
      ["FS3-unverifiable", "UNVERIFIABLE", "UNVERIFIABLE", "INVALID", "GRANT_DIGEST_MISMATCH"],
      ["FS4-drift-mutated", "DRIFT", "DRIFT", "FIRST_SEEN", "FIRST_SEEN"],
      ["FS5-bound-narrowed", "BOUND", "BOUND", "FIRST_SEEN", "FIRST_SEEN"],
    ],
  );

  // The narrowed surface stays inside the family's BOUND class, while the
  // stricter CG-FS/1 core still asks for re-consent on any grant-boundary
  // change. Keeping both rows prevents the conformance claim from hiding the
  // stricter behavior.
  const narrowed = result.cases.find((c) => c.id === "FS5-bound-narrowed");
  assert.equal(narrowed.familyVerdict, "BOUND");
  assert.equal(narrowed.coreVerdict, "FIRST_SEEN");
});

test("CG-FS/1 conformance: normalization is order-stable, so the snapshot does not depend on the grantor's key or transport order", () => {
  const first = normalizeGrantManifest([
    {
      name: "alpha",
      description: "A",
      inputSchema: { type: "object", properties: { a: { type: "string" }, b: { type: "number" } } },
    },
  ]);
  const reordered = normalizeGrantManifest([
    {
      inputSchema: { properties: { b: { type: "number" }, a: { type: "string" } }, type: "object" },
      description: "A",
      name: "alpha",
    },
  ]);
  assert.equal(first.ok, true);
  assert.equal(reordered.ok, true);
  assert.equal(first.manifestDigest, reordered.manifestDigest);
});

test("CG-FS/1 conformance: a changed expected verdict makes the replay fail", () => {
  const { vector } = loadVectors();
  const mutated = structuredClone(vector);
  mutated.cases[0].expected = "DRIFT";
  const result = evaluateVectors(mutated);
  assert.equal(result.ok, false);
  assert.equal(result.passed, 4);
  assert.equal(result.cases[0].pass, false);
});

test("CG-FS/1 conformance CLI exits 0 only on the pinned five-case pass", () => {
  const run = spawnSync(process.execPath, [RUNNER], { cwd: REPO, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /RESULT: 5\/5 PASS/);
  assert.match(run.stdout, /snapshots recomputed from the grant record alone: 4\/5/);
});
