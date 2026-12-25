import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.resolve(HERE, "../../examples/vaultfire-vf-cg-02-v3");
const sha256 = (p) => "sha256:" + crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const load = () => {
  const bundle = JSON.parse(fs.readFileSync(path.join(DIR, "bundle.json"), "utf8"));
  const store = JSON.parse(fs.readFileSync(path.join(DIR, "authority-status.json"), "utf8"));
  return { bundle, store };
};

test("VF-CG-02 v3 verifier computes decisions independently from pinned authority store + inputs (8 cases)", async () => {
  const { verifyBundle, evaluateCase } = await import("../../examples/vaultfire-vf-cg-02-v3/verify.mjs");
  const { bundle, store } = load();
  const r = verifyBundle(bundle, DIR);
  assert.equal(r.ok, true, r.errors.join("; "));
  assert.equal(r.caseCount, 8);

  // prove the decision is computed from pinned store + inputs (not copied from expected)
  for (const c of bundle.cases) {
    const computed = evaluateCase(c, bundle.publicContext, store);
    assert.deepEqual(computed, c.expected, c.id);
    const withoutExpected = { ...c, expected: undefined };
    const computed2 = evaluateCase(withoutExpected, bundle.publicContext, store);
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
  // case 1 and 3 share same observation window; case 3 expiry is future; both records exist in pinned store
  const r1 = store.records.find((r) => r.recordId === byId["case-1-exact-match"].inputs.authorityStatusRecordId);
  const r3 = store.records.find((r) => r.recordId === byId["case-3-isolated-revocation"].inputs.authorityStatusRecordId);
  assert.equal(r1.observedAt, r3.observedAt);
  assert.ok(r3.expiry > bundle.publicContext.evaluationTime);
  assert.equal(r1.status, "ACTIVE");
  assert.equal(r3.status, "REVOKED");
  assert.equal(r3.statusSequence, 8);
});

test("VF-CG-02 v3 fails closed when pinned authority store is tampered or missing", async () => {
  const { verifyBundle, evaluateCase } = await import("../../examples/vaultfire-vf-cg-02-v3/verify.mjs");
  const { bundle, store } = load();

  // tamper: flip revocation record to ACTIVE without updating reference/meaning -> decision must change (becomes MATCH/hold depending) so comparison fails
  const tampered = JSON.parse(JSON.stringify(store));
  const seq8 = tampered.records.find((r) => r.recordId === "asr-001-seq8");
  seq8.status = "ACTIVE";
  seq8.revocationEffectiveAt = null;
  const r1 = verifyBundleAgainstStore(bundle, tampered, evaluateCase);
  assert.equal(r1.ok, false);
  assert.ok(r1.errors.some((e) => e.includes("case-3-isolated-revocation")));

  // tamper: change sourceId -> UNVERIFIABLE
  const tampered2 = JSON.parse(JSON.stringify(store));
  tampered2.records.forEach((r) => { r.sourceId = "evil-source"; });
  const r2 = verifyBundleAgainstStore(bundle, tampered2, evaluateCase);
  assert.equal(r2.ok, false);
  assert.ok(r2.caseResults.every((c) => c.computed.reason === "UNVERIFIABLE_STATUS"));

  // tamper: store not authoritative
  const tampered3 = JSON.parse(JSON.stringify(store));
  tampered3.authoritativeForFixture = false;
  const r3 = verifyBundleAgainstStore(bundle, tampered3, evaluateCase);
  assert.equal(r3.ok, false);

  // missing record (case 7 already) + explicit missing
  const c7 = bundle.cases.find((c) => c.id === "case-7-unknown-authority");
  assert.deepEqual(evaluateCase(c7, bundle.publicContext, store), { decision: "HOLD", reason: "UNVERIFIABLE_STATUS" });

  function verifyBundleAgainstStore(bundle, store, evaluateCase) {
    // local copy of verify logic using provided store
    const errors = [];
    const caseResults = [];
    const ctx = bundle.publicContext;
    for (const c of bundle.cases) {
      const computed = evaluateCase(c, ctx, store);
      const expected = c.expected ?? {};
      const ok = computed.decision === expected.decision && computed.reason === expected.reason;
      caseResults.push({ id: c.id, computed, expected, ok });
      if (!ok) errors.push(`${c.id}: computed ${computed.decision}/${computed.reason} != expected ${expected.decision}/${expected.reason}`);
    }
    return { ok: errors.length === 0, errors, caseResults };
  }
});

test("VF-CG-02 v3 manifest hashes match published bytes", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(DIR, "manifest.json"), "utf8"));
  for (const [name, expected] of Object.entries(manifest.files)) {
    assert.equal(sha256(path.join(DIR, name)), expected, name);
  }
});
