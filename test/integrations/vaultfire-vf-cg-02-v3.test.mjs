import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.resolve(HERE, "../../examples/vaultfire-vf-cg-02-v3");
const sha256 = (p) => "sha256:" + crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");

test("VF-CG-02 v3 verifier computes decisions independently from inputs (8 cases)", async () => {
  const { verifyBundle, evaluateCase } = await import("../../examples/vaultfire-vf-cg-02-v3/verify.mjs");
  const bundle = JSON.parse(fs.readFileSync(path.join(DIR, "bundle.json"), "utf8"));
  const r = verifyBundle(bundle);
  assert.equal(r.ok, true, r.errors.join("; "));
  assert.equal(r.caseCount, 8);

  // prove the decision is computed (not copied from expected)
  for (const c of bundle.cases) {
    const computed = evaluateCase(c, bundle.publicContext);
    assert.deepEqual(computed, c.expected, c.id);
    // sanity: evaluator did not need expected
    const withoutExpected = { ...c, expected: undefined };
    const computed2 = evaluateCase(withoutExpected, bundle.publicContext);
    assert.deepEqual(computed2, c.expected, c.id + " without expected");
  }

  const byId = Object.fromEntries(bundle.cases.map((c) => [c.id, c]));
  assert.equal(byId["case-1-exact-match"].expected.decision, "MATCH");
  assert.equal(byId["case-2-intent-mismatch"].expected.reason, "MISMATCH");
  assert.equal(byId["case-3-isolated-revocation"].expected.reason, "REVOKED_OR_EXPIRED");
  assert.equal(byId["case-4-stale-active"].expected.reason, "STALE_STATUS");
  assert.equal(byId["case-5-boundary-freshness"].expected.decision, "MATCH");
  assert.equal(byId["case-6-future-observation"].expected.reason, "UNVERIFIABLE_STATUS");
  assert.equal(byId["case-7-unknown-authority"].expected.reason, "UNVERIFIABLE_STATUS");
  assert.equal(byId["case-8-expiry-boundary"].expected.reason, "REVOKED_OR_EXPIRED");
  // case 1 and 3 share same observation window; case 3 expiry is future
  assert.equal(byId["case-1-exact-match"].inputs.authorityRecord.observedAt, byId["case-3-isolated-revocation"].inputs.authorityRecord.observedAt);
  assert.ok(byId["case-3-isolated-revocation"].inputs.authorityRecord.expiry > bundle.publicContext.evaluationTime);
});

test("VF-CG-02 v3 manifest hashes match published bytes", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(DIR, "manifest.json"), "utf8"));
  for (const [name, expected] of Object.entries(manifest.files)) {
    assert.equal(sha256(path.join(DIR, name)), expected, name);
  }
});
