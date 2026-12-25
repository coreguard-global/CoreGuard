import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.resolve(HERE, "../../examples/x402-payment-assurance");
const sha256 = (p) => "sha256:" + crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const load = (dir = DIR) => JSON.parse(fs.readFileSync(path.join(dir, "bundle.json"), "utf8"));
function tmpCopy(src = DIR) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "x402-pa-"));
  for (const name of fs.readdirSync(src)) fs.copyFileSync(path.join(src, name), path.join(tmp, name));
  return tmp;
}

test("x402 payment assurance verifier computes decisions independently from inputs (12 cases)", async () => {
  const { verifyBundle, evaluateCase } = await import("../../examples/x402-payment-assurance/verify.mjs");
  const bundle = load();
  const r = verifyBundle(bundle, DIR);
  assert.equal(r.ok, true, r.errors.join("; "));
  assert.equal(r.caseCount, 12);

  for (const c of bundle.cases) {
    const computed = evaluateCase(c);
    assert.deepEqual({ decision: computed.decision, reason: computed.reason }, c.expected, c.id);
    const withoutExpected = { ...c, expected: undefined };
    const computed2 = evaluateCase(withoutExpected);
    assert.deepEqual({ decision: computed2.decision, reason: computed2.reason }, c.expected, c.id + " without expected");
  }

  const byId = Object.fromEntries(bundle.cases.map((c) => [c.id, c]));
  assert.equal(byId["case-01-not-landed-allow-retry"].expected.decision, "ALLOW_RETRY");
  assert.equal(byId["case-02-unknown-outcome-hold"].expected.decision, "HOLD");
  assert.equal(byId["case-03-settled-confirmed-deny-retry"].expected.decision, "DENY");
  assert.equal(byId["case-04-landed-failed-require-new-auth"].expected.decision, "REQUIRE_NEW_AUTHORIZATION");
  assert.equal(byId["case-07-amount-mismatch-deny"].expected.reason, "INTENT_MISMATCH");
  assert.equal(byId["case-10-duplicate-no-new-evidence-hold"].expected.reason, "DUPLICATE_NO_NEW_EVIDENCE");
  assert.equal(byId["case-12-conflict-hold"].expected.reason, "EVIDENCE_CONFLICT");
});

test("x402 payment assurance fails closed on tampered manifest/bundle (real verifier, temp dir)", async () => {
  const { verifyBundle } = await import("../../examples/x402-payment-assurance/verify.mjs");
  const tmp = tmpCopy();
  // tamper bundle: flip expected (should not make a wrong decision pass) and also tamper a case input
  const bundle = JSON.parse(fs.readFileSync(path.join(tmp, "bundle.json"), "utf8"));
  bundle.cases[0].inputs.authorization.amount = "9999"; // break intent binding; but also manifest will fail because bundle bytes changed
  fs.writeFileSync(path.join(tmp, "bundle.json"), JSON.stringify(bundle, null, 2) + "\n");
  const r = verifyBundle(bundle, tmp);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes("integrity:")));
});

test("x402 payment assurance manifest hashes match published bytes", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(DIR, "manifest.json"), "utf8"));
  for (const [name, expected] of Object.entries(manifest.files)) {
    assert.equal(sha256(path.join(DIR, name)), expected, name);
  }
});
