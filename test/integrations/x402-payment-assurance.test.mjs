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

test("x402 payment assurance verifier computes decisions independently from inputs (14 cases)", async () => {
  const { verifyBundle, evaluateCase } = await import("../../examples/x402-payment-assurance/verify.mjs");
  const bundle = load();
  const r = verifyBundle(bundle, DIR);
  assert.equal(r.ok, true, r.errors.join("; "));
  assert.equal(r.caseCount, 14);

  for (const c of bundle.cases) {
    const computed = evaluateCase(c);
    assert.deepEqual({ decision: computed.decision, reason: computed.reason }, c.expected, c.id);
    const withoutExpected = { ...c, expected: undefined };
    const computed2 = evaluateCase(withoutExpected);
    assert.deepEqual({ decision: computed2.decision, reason: computed2.reason }, c.expected, c.id + " without expected");
  }

  const byId = Object.fromEntries(bundle.cases.map((c) => [c.id, c]));
  assert.equal(byId["case-01-not-landed-fresh-auth-allow"].expected.decision, "ALLOW_RETRY_WITH_FRESH_AUTHORIZATION");
  assert.equal(byId["case-02-unknown-outcome-hold"].expected.decision, "HOLD");
  assert.equal(byId["case-03-settled-confirmed-deny-retry"].expected.decision, "DENY");
  assert.equal(byId["case-04-landed-failed-require-new-auth"].expected.decision, "REQUIRE_NEW_AUTHORIZATION");
  assert.equal(byId["case-07-amount-mismatch-deny"].expected.reason, "INTENT_MISMATCH");
  assert.equal(byId["case-10-duplicate-no-new-evidence-hold"].expected.reason, "DUPLICATE_NO_NEW_EVIDENCE");
  assert.equal(byId["case-12-conflict-hold"].expected.reason, "EVIDENCE_CONFLICT");
  assert.equal(byId["case-13-expiry-boundary-deny"].expected.reason, "AUTHORIZATION_EXPIRED");
  assert.equal(byId["case-14-fresh-auth-missing-hold"].expected.reason, "FRESH_AUTHORIZATION_REQUIRED");
});

test("x402 payment assurance hardened guards fail closed", async () => {
  const { evaluateCase } = await import("../../examples/x402-payment-assurance/verify.mjs");
  const bundle = load();
  const byId = Object.fromEntries(bundle.cases.map((c) => [c.id, JSON.parse(JSON.stringify(c))]));

  // expiry boundary must deny (== validUntil)
  const c13 = byId["case-13-expiry-boundary-deny"];
  assert.deepEqual({ decision: evaluateCase(c13).decision, reason: evaluateCase(c13).reason }, { decision: "DENY", reason: "AUTHORIZATION_EXPIRED" });

  // boolean newEvidence is NOT accepted as structured evidence
  const c1 = byId["case-01-not-landed-fresh-auth-allow"];
  c1.inputs.newEvidence = true;
  const rBool = evaluateCase(c1);
  assert.equal(rBool.decision, "HOLD");

  // missing fresh authorization blocks allow
  const c14 = byId["case-14-fresh-auth-missing-hold"];
  delete c14.inputs.retry.freshAuthorization;
  const rMissing = evaluateCase(c14);
  assert.equal(rMissing.decision, "HOLD");
  assert.equal(rMissing.reason, "FRESH_AUTHORIZATION_REQUIRED");

  // same payload with no new evidence holds even if kind is fresh_signature
  const c10 = byId["case-10-duplicate-no-new-evidence-hold"];
  c10.inputs.retry.kind = "fresh_signature";
  c10.inputs.retry.freshAuthorization = { authorizationId: "AUTH-PA-002", payer: "0.0.1001", payee: "0.0.9009", asset: "0.0.7208", amount: "4000", validUntil: 1766189800, status: "ACTIVE" };
  const rDup = evaluateCase(c10);
  assert.deepEqual({ decision: rDup.decision, reason: rDup.reason }, { decision: "HOLD", reason: "DUPLICATE_NO_NEW_EVIDENCE" });
});

test("x402 payment assurance fails closed on tampered manifest/bundle (real verifier, temp dir)", async () => {
  const { verifyBundle } = await import("../../examples/x402-payment-assurance/verify.mjs");
  const tmp = tmpCopy();
  const bundle = JSON.parse(fs.readFileSync(path.join(tmp, "bundle.json"), "utf8"));
  bundle.cases[0].inputs.authorization.amount = "9999";
  fs.writeFileSync(path.join(tmp, "bundle.json"), JSON.stringify(bundle, null, 2) + "\n");
  const r = verifyBundle(bundle, tmp);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes("integrity:")));
});

test("x402 payment assurance fails closed on malformed bundle/case inputs without throwing", async () => {
  const { verifyBundle, evaluateCase } = await import("../../examples/x402-payment-assurance/verify.mjs");
  const goodCase = load().cases[0];

  // Throwing getters in money-side evidence must become HOLD/EVALUATION_ERROR, never an exception or allow.
  const hostile = new Proxy({}, { get() { throw new Error("boom"); } });
  const evilCase = { ...goodCase, inputs: { ...goodCase.inputs, resignEvidence: hostile } };
  const computed = evaluateCase(evilCase);
  assert.equal(computed.decision, "HOLD");
  assert.equal(computed.reason, "EVALUATION_ERROR");

  // Malformed bundle shapes return ok:false with errors, never throw.
  const malformed = verifyBundle({ schema: "coreguard.payment-assurance.v1.bundle/1", synthetic: true, cases: [null, 7, { id: "" }], boundary: { notes: [] } }, DIR);
  assert.equal(malformed.ok, false);
  assert.ok(malformed.errors.includes("malformed case entry"));
  assert.equal(malformed.caseResults.length, 3);

  // Non-object manifest.files is rejected as integrity failure.
  const fsMod = await import("node:fs");
  const tmp = tmpCopy();
  const manifest = JSON.parse(fsMod.readFileSync(path.join(tmp, "manifest.json"), "utf8"));
  manifest.files = ["verify.mjs"];
  fsMod.writeFileSync(path.join(tmp, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  const badManifest = verifyBundle(load(), tmp);
  assert.equal(badManifest.ok, false);
  assert.ok(badManifest.errors.some((e) => e.startsWith("integrity:") || e.includes("manifest")));
});

test("x402 payment assurance manifest hashes match published bytes", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(DIR, "manifest.json"), "utf8"));
  for (const [name, expected] of Object.entries(manifest.files)) {
    assert.equal(sha256(path.join(DIR, name)), expected, name);
  }
});
