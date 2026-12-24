import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { recordHash, resolveNachweisExport } from "../../packages/agent-commerce/profiles/nachweis-v1.mjs";
const PYTHON3 = process.platform === "win32" ? "python" : "python3";
process.env.PYTHONIOENCODING = process.env.PYTHONIOENCODING || "utf-8";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SCRIPT = fileURLToPath(new URL("../../implementations/python/nachweis_v1.py", import.meta.url));
const FIXTURE = JSON.parse(
  readFileSync(new URL("../fixtures/nachweis/demo-allow-reduced.json", import.meta.url), "utf8"),
);

const hasPython = spawnSync(PYTHON3, ["--version"], { encoding: "utf8" }).status === 0;
const python = (args) =>
  spawnSync(PYTHON3, [SCRIPT, "--json", ...args], { cwd: ROOT, encoding: "utf8" });

function view(result) {
  return { ok: result.ok, codes: result.codes, checks: result.checks, decision: result.decision ?? null };
}

test("the Python port and the Node resolver agree on the committed fixture", { skip: hasPython ? false : "python3 not installed" }, () => {
  const run = python([]);
  assert.equal(run.status, 0, run.stderr);
  const out = JSON.parse(run.stdout);
  assert.deepEqual(out.ids, FIXTURE.records.map((r) => recordHash(r)));
  assert.deepEqual(out.ids, FIXTURE.records.map((r) => r.hash));

  const clean = resolveNachweisExport(FIXTURE, out.ids[2]);
  assert.deepEqual(view(out.resolve), view(clean));
});

test("both implementations return the same codes for an edited amount", { skip: hasPython ? false : "python3 not installed" }, () => {
  const run = python(["--set", "amount=12.01"]);
  assert.equal(run.status, 0, run.stderr);
  const out = JSON.parse(run.stdout);

  const edited = structuredClone(FIXTURE);
  edited.records.find((r) => r.kind === "execution").amount = "12.01";
  const expected = resolveNachweisExport(edited, out.ids[2]);
  assert.deepEqual(view(out.resolve), view(expected));
  assert.deepEqual(out.resolve.codes, ["HASH_MISMATCH", "AMOUNT_DRIFT"]);
});

test("both implementations agree on the pinned #17 edge fixtures", { skip: hasPython ? false : "python3 not installed" }, () => {
  const script = [
    "import json, sys",
    `sys.path.insert(0, ${JSON.stringify(ROOT + "/implementations/python")})`,
    "import nachweis_v1",
    "d = json.load(open(sys.argv[1], encoding='utf-8'))",
    "print(json.dumps(nachweis_v1.resolve_nachweis_export(d['export'], d['receipt_id'])))",
  ].join("\n");
  for (const file of ["prokura-execution-intent-null.json", "prokura-ref-not-decision.json"]) {
    const path = fileURLToPath(new URL(`../fixtures/nachweis/${file}`, import.meta.url));
    const fixture = JSON.parse(readFileSync(path, "utf8"));
    const run = spawnSync(PYTHON3, ["-c", script, path], { cwd: ROOT, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    const py = JSON.parse(run.stdout);
    const js = resolveNachweisExport(fixture.export, fixture.receipt_id);
    assert.deepEqual(view(py), view(js), file);
    assert.equal(py.ok, fixture.expect.ok, file);
    assert.deepEqual(py.codes, fixture.expect.codes, file);
  }
});
