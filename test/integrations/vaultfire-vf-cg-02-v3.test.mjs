import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.resolve(HERE, "../../examples/vaultfire-vf-cg-02-v3");
const sha256 = (p) => "sha256:" + crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const load = (dir = DIR) => {
  const bundle = JSON.parse(fs.readFileSync(path.join(dir, "bundle.json"), "utf8"));
  const active = JSON.parse(fs.readFileSync(path.join(dir, "authority-status-active.json"), "utf8"));
  const revoked = JSON.parse(fs.readFileSync(path.join(dir, "authority-status-revoked.json"), "utf8"));
  return { bundle, active, revoked };
};
function tmpCopy(src = DIR) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vf-cg-02-v3-"));
  for (const name of fs.readdirSync(src)) fs.copyFileSync(path.join(src, name), path.join(tmp, name));
  return tmp;
}

test("VF-CG-02 v3 verifier computes decisions independently from pinned authority store + inputs (8 cases)", async () => {
  const { verifyBundle, evaluateCase, loadAuthorityStore, verifyManifestAndFiles } = await import("../../examples/vaultfire-vf-cg-02-v3/verify.mjs");
  const { bundle, active, revoked } = load();
  const r = verifyBundle(bundle, DIR);
  assert.equal(r.ok, true, r.errors.join("; "));
  assert.equal(r.caseCount, 8);

  const integrity = verifyManifestAndFiles(DIR);
  assert.equal(integrity.ok, true, integrity.errors.join("; "));
  const activeLoaded = loadAuthorityStore(bundle, "authority-status-active.json", DIR, integrity).store;
  const revokedLoaded = loadAuthorityStore(bundle, "authority-status-revoked.json", DIR, integrity).store;
  assert.ok(activeLoaded._integrityVerified);
  assert.ok(revokedLoaded._integrityVerified);

  for (const c of bundle.cases) {
    const store = c.inputs.authorityStoreFile === "authority-status-revoked.json" ? revokedLoaded : activeLoaded;
    const computed = evaluateCase(c, bundle.publicContext, store);
    assert.deepEqual(computed, c.expected, c.id);
    const withoutExpected = { ...c, expected: undefined };
    const computed2 = evaluateCase(withoutExpected, bundle.publicContext, store);
    assert.deepEqual(computed2, c.expected, c.id + " without expected");
  }

  const byId = Object.fromEntries(bundle.cases.map((c) => [c.id, c]));
  assert.equal(byId["case-1-exact-match"].expected.decision, "MATCH");
  assert.equal(byId["case-3-isolated-revocation"].expected.reason, "REVOKED_OR_EXPIRED");
  const r1 = active.records.find((x) => x.recordId === byId["case-1-exact-match"].inputs.authorityStatusRecordId);
  const r3 = revoked.records.find((x) => x.recordId === byId["case-3-isolated-revocation"].inputs.authorityStatusRecordId);
  assert.equal(r1.observedAt, r3.observedAt);
  assert.ok(r3.expiry > bundle.publicContext.evaluationTime);
  assert.equal(byId["case-1-exact-match"].inputs.authorityStoreFile, "authority-status-active.json");
  assert.equal(byId["case-3-isolated-revocation"].inputs.authorityStoreFile, "authority-status-revoked.json");
});

test("VF-CG-02 v3 tampered authority store fails closed at integrity and decision layers (real verifier, temp dir)", async () => {
  const { verifyBundle, evaluateCase, loadAuthorityStore, verifyManifestAndFiles } = await import("../../examples/vaultfire-vf-cg-02-v3/verify.mjs");
  const tmp = tmpCopy();
  const storePath = path.join(tmp, "authority-status-revoked.json");
  const tampered = JSON.parse(fs.readFileSync(storePath, "utf8"));
  const seq8 = tampered.records.find((r) => r.recordId === "asr-revoked-seq8");
  seq8.status = "ACTIVE";
  seq8.revocationEffectiveAt = null;
  fs.writeFileSync(storePath, JSON.stringify(tampered, null, 2) + "\n");

  // integrity must fail because manifest hash no longer matches
  const integrity = verifyManifestAndFiles(tmp);
  assert.equal(integrity.ok, false);
  assert.ok(integrity.errors.some((e) => e.includes("authority-status-revoked.json")));

  // loading the tampered store through the real loader must be refused
  const loaded = loadAuthorityStore(JSON.parse(fs.readFileSync(path.join(tmp, "bundle.json"), "utf8")), "authority-status-revoked.json", tmp, integrity);
  assert.equal(loaded.store, null);
  assert.equal(loaded.error, "UNVERIFIABLE_STATUS");

  // even if someone passes the tampered object directly, evaluateCase must fail closed because it is not integrity-verified
  const bundle = JSON.parse(fs.readFileSync(path.join(DIR, "bundle.json"), "utf8")); // original bundle
  const case3 = bundle.cases.find((c) => c.id === "case-3-isolated-revocation");
  const direct = evaluateCase(case3, bundle.publicContext, { ...tampered, authoritativeForFixture: true, _integrityVerified: false, _verifiedFile: "authority-status-revoked.json" });
  assert.deepEqual(direct, { decision: "HOLD", reason: "UNVERIFIABLE_STATUS" });

  // full verifyBundle on tampered temp dir must fail (integrity error + no MATCH)
  const result = verifyBundle(JSON.parse(fs.readFileSync(path.join(tmp, "bundle.json"), "utf8")), tmp);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes("integrity:")));
  const c3 = result.caseResults.find((c) => c.id === "case-3-isolated-revocation");
  assert.equal(c3.computed.decision, "HOLD");
  assert.equal(c3.computed.reason, "UNVERIFIABLE_STATUS");
});

test("VF-CG-02 v3 tampered source/authority binding fails closed", async () => {
  const { verifyBundle } = await import("../../examples/vaultfire-vf-cg-02-v3/verify.mjs");
  const tmp = tmpCopy();
  const storePath = path.join(tmp, "authority-status-active.json");
  const tampered = JSON.parse(fs.readFileSync(storePath, "utf8"));
  tampered.sourceId = "evil-source";
  fs.writeFileSync(storePath, JSON.stringify(tampered, null, 2) + "\n");
  const result = verifyBundle(JSON.parse(fs.readFileSync(path.join(tmp, "bundle.json"), "utf8")), tmp);
  assert.equal(result.ok, false);
  // integrity fails first (hash mismatch) => all cases unverifiable
  assert.ok(result.caseResults.every((c) => c.computed.decision === "HOLD" && c.computed.reason === "UNVERIFIABLE_STATUS"));
});

test("VF-CG-02 v3 manifest hashes match published bytes", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(DIR, "manifest.json"), "utf8"));
  for (const [name, expected] of Object.entries(manifest.files)) {
    assert.equal(sha256(path.join(DIR, name)), expected, name);
  }
});

test("VF-CG-02 v3 python differential verifier agrees", () => {
  const py = process.platform === "win32" ? "python" : "python3";
  const r = spawnSync(py, [path.join(DIR, "verify.py")], { encoding: "utf8" });
  // if python not present, skip rather than false-fail on weird env
  if (r.error && r.error.code === "ENOENT") return;
  assert.equal(r.status, 0, (r.stdout || "") + "\n" + (r.stderr || ""));
  assert.match(r.stdout, /VF-CG-02-v3 \(python\): OK \(8 cases/);
});
