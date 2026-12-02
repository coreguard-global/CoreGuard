import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { buildMap } from "../../scripts/ci-map.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("CI map: every workflow and every job is represented, with a timeout", () => {
  const map = buildMap();
  assert.ok(map.workflows.length >= 13, `expected the committed workflow set, found ${map.workflows.length}`);
  for (const w of map.workflows) {
    assert.ok(w.jobs.length > 0, `${w.file} has no jobs`);
    for (const j of w.jobs) assert.ok(Number.isInteger(j.timeout), `${w.file}:${j.id} has no integer timeout`);
  }
});

test("CI map: deterministic and generated files are current", () => {
  assert.deepEqual(buildMap(), buildMap());
  const out = execFileSync(process.execPath, ["scripts/ci-map.mjs", "--check"], { cwd: REPO, encoding: "utf8" });
  assert.match(out, /CI-MAP: OK/);
});

test("CI map: a synthetic workflow is included (the map is derived, not hardcoded)", () => {
  const root = mkdtempSync(join(tmpdir(), "cg-ci-map-"));
  try {
    mkdirSync(join(root, ".github", "workflows"), { recursive: true });
    writeFileSync(join(root, ".github", "workflows", "z.yml"), "name: Z\non: push\npermissions: {contents: read}\nconcurrency: {group: z}\njobs:\n  z:\n    runs-on: ubuntu-latest\n    timeout-minutes: 1\n    steps:\n      - run: echo z\n", "utf8");
    const map = buildMap(root);
    assert.equal(map.workflows.length, 1);
    assert.equal(map.workflows[0].file, "z.yml");
    assert.equal(map.workflows[0].jobs[0].timeout, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
