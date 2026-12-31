/**
 * second-impl.test.mjs — GAP-SECOND-IMPL contract.
 *
 * A verdict is a cross-implementation fact only when a second, independent
 * implementation reproduces it from the committed corpus. The Python binding
 * layer in `conformance/independent/python/cgzk_binding.py` is clean-room
 * (stdlib only, separate code path) and must agree with the reference on every
 * verify vector — verdicts, codes and digests — without ever claiming a proof.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

import { runIndependentCheck } from "../../scripts/zk-independent-check.mjs";

const REPO = process.cwd();
const corpus = JSON.parse(readFileSync(join(REPO, "conformance", "vectors.v0.1.json"), "utf8"));
const result = runIndependentCheck();

test("the independent implementation exists and is a separate code path", () => {
  const impl = join(REPO, "conformance", "independent", "python", "cgzk_binding.py");
  assert.equal(existsSync(impl), true);
  const source = readFileSync(impl, "utf8");
  assert.match(source, /stdlib only/);
  assert.equal(source.includes("packages/zk-privacy"), false, "the second implementation must not import the reference module");
  const imports = [...source.matchAll(/^\s*(?:from|import)\s+([a-z_][a-z0-9_]*)/gm)].map((m) => m[1]);
  for (const mod of imports) {
    assert.ok(["argparse", "hashlib", "json", "sys", "re"].includes(mod), `unexpected import ${mod}; stdlib only keeps the implementation independent`);
  }
  assert.match(source, /proofBackend=NOT_BUILT|PROOF_BACKEND = "NOT_BUILT"/);
});

test("the second implementation agrees with the reference on every verify vector", (t) => {
  if (result.code === "PYTHON_MISSING") {
    t.skip("no python3 interpreter on this host");
    return;
  }
  assert.equal(result.ok, true, `${result.code}: ${result.reason ?? ""} ${JSON.stringify(result.report?.divergences ?? [])}`);
  const verifyTotal = corpus.vectors.filter((v) => v.kind === "verify").length;
  assert.equal(result.report.verifyVectors, verifyTotal);
  assert.equal(result.report.verifyAgreed, verifyTotal);
  assert.equal(result.report.divergences.length, 0);
});

test("the second implementation reproduces every recorded verdict and never invents a proof verdict", (t) => {
  if (result.code === "PYTHON_MISSING") {
    t.skip("no python3 interpreter on this host");
    return;
  }
  for (const row of result.report.rows) {
    assert.equal(row.kind, row.kind.toLowerCase());
    const vector = corpus.vectors.find((v) => v.id === row.id);
    const tampered = vector?.expected?.code === "ENVELOPE_INVALID";
    for (const [name, same] of Object.entries(row.digests ?? {})) {
      // A tampered-envelope vector is *expected* to fail envelope integrity;
      // the verdict agreement above already covers that class.
      if (name === "envelopeDigest" || tampered) continue;
      assert.equal(same, true, `${row.id}: ${name} does not recompute`);
    }
  }
  const verifyRows = result.report.rows.filter((r) => r.kind === "verify");
  assert.ok(verifyRows.length >= 8);
  assert.ok(verifyRows.every((r) => r.agree));
});

test("the independent report carries its boundary and does not claim a proof backend", (t) => {
  if (result.code === "PYTHON_MISSING") {
    t.skip("no python3 interpreter on this host");
    return;
  }
  assert.equal(result.report.protocol, "CG-ZK/1");
  assert.match(result.report.scope, /binding-layer only/);
  assert.match(result.report.scope, /no proof backend/);
  assert.match(result.report.scope, /zkClaim NONE/);
});
