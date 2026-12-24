import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.resolve(HERE, "../../examples/vaultfire-vf-cg-02-v2");
const sha256 = (p) => "sha256:" + crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");

test("VF-CG-02 v2 format-only bundle verifies (3 cases, fail-closed)", async () => {
  const { verifyBundle } = await import("../../examples/vaultfire-vf-cg-02-v2/verify.mjs");
  const bundle = JSON.parse(fs.readFileSync(path.join(DIR, "bundle.json"), "utf8"));
  const r = verifyBundle(bundle);
  assert.equal(r.ok, true, r.errors.join("; "));
  assert.equal(r.caseCount, 3);
  const byId = Object.fromEntries(bundle.cases.map((c) => [c.id, c]));
  assert.equal(byId["case-1-exact-match"].expected.decision, "MATCH");
  assert.equal(byId["case-1-exact-match"].expected.reason, "MATCH_POLICY_INPUT_ONLY");
  assert.equal(byId["case-2-changed-payee"].expected.decision, "HOLD");
  assert.equal(byId["case-3-revoked-or-expired-mandate"].expected.decision, "HOLD");
  assert.equal(byId["case-3-revoked-or-expired-mandate"].publicInputs.revoked, true);
  assert.equal(byId["case-3-revoked-or-expired-mandate"].publicInputs.expired, true);
  assert.ok(byId["case-3-revoked-or-expired-mandate"].publicInputs.revocationContext);
  for (const k of ["protocolVersion","syntheticInstance","chainDomain","mandateRevision","operation","approvedExecutor","evaluationEpoch"]) {
    assert.notEqual(bundle.publicContext[k], undefined, k);
  }
});

test("VF-CG-02 v2 manifest hashes match published bytes", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(DIR, "manifest.json"), "utf8"));
  for (const [name, expected] of Object.entries(manifest.files)) {
    assert.equal(sha256(path.join(DIR, name)), expected, name);
  }
});
