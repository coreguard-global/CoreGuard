import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.resolve(HERE, "../../examples/vaultfire-vf-cg-03");
const sha256 = (p) => "sha256:" + crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const load = () => JSON.parse(fs.readFileSync(path.join(DIR, "bundle.json"), "utf8"));
function tmpCopy() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vf-cg-03-"));
  for (const n of fs.readdirSync(DIR)) fs.copyFileSync(path.join(DIR,n), path.join(tmp,n));
  return tmp;
}

test("VF-CG-03 verifier computes decisions independently (10 cases) and manifest pin is required", async () => {
  const { verifyBundle, evaluateCase } = await import("../../examples/vaultfire-vf-cg-03/verify.mjs");
  const bundle = load();
  const manifest = JSON.parse(fs.readFileSync(path.join(DIR,'manifest.json'),'utf8'));
  // pin required
  const noPin = verifyBundle(bundle, DIR, { expectedManifestSha256: null, requirePin: true });
  assert.equal(noPin.ok, false);
  assert.ok(noPin.errors.some(e => e.includes('external manifest pin required')));

  const pin = sha256(path.join(DIR,'manifest.json'));
  const r = verifyBundle(bundle, DIR, { expectedManifestSha256: pin, requirePin: true });
  assert.equal(r.ok, true, r.errors.join("; "));
  assert.equal(r.caseCount, 10);

  for (const c of bundle.cases) {
    const computed = evaluateCase(c, bundle, DIR);
    assert.deepEqual({ decision: computed.decision, reason: computed.reason }, c.expected, c.id);
  }

  // python verifier matches
  const pyCmd = process.platform === 'win32' ? 'python' : 'python3';
  const py = spawnSync(pyCmd, [path.join(DIR,'verify.py'), '--expected-manifest-sha256', pin], { encoding: 'utf8' });
  assert.equal(py.status, 0, py.stderr + py.stdout);
  assert.match(py.stdout, /VF-CG-03: OK/);
});

test("VF-CG-03 fails closed on wrong pin, tampered store, and wrong sequence/source", async () => {
  const { verifyBundle } = await import("../../examples/vaultfire-vf-cg-03/verify.mjs");
  const bundle = load();

  // wrong pin
  const badPin = verifyBundle(bundle, DIR, { expectedManifestSha256: 'sha256:'+'0'.repeat(64), requirePin: true });
  assert.equal(badPin.ok, false);
  assert.ok(badPin.errors.some(e => e.includes('pin mismatch')));

  // tampered authority store
  const tmp = tmpCopy();
  const storePath = path.join(tmp, 'authority-active.json');
  const store = JSON.parse(fs.readFileSync(storePath,'utf8'));
  store.record.status = 'REVOKED';
  fs.writeFileSync(storePath, JSON.stringify(store, null, 2));
  const pin = sha256(path.join(tmp,'manifest.json'));
  const r = verifyBundle(JSON.parse(fs.readFileSync(path.join(tmp,'bundle.json'),'utf8')), tmp, { expectedManifestSha256: pin, requirePin: true });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => e.includes('integrity:')));

  // wrong-sequence store used by a case should be UNVERIFIABLE
  const tmp2 = tmpCopy();
  const b2 = JSON.parse(fs.readFileSync(path.join(tmp2,'bundle.json'),'utf8'));
  b2.cases[0].inputs.authorityStore = { file: 'authority-bad-seq.json', recordId: 'AS-001-BADSEQ' };
  fs.writeFileSync(path.join(tmp2,'bundle.json'), JSON.stringify(b2,null,2));
  // rebuild manifest for tmp2? no - but we want decision-level fail closed (manifest still valid for files except bundle hash now broken)
  // So test decision function directly on bad-seq case using original bundle+dir
  const { evaluateCase } = await import("../../examples/vaultfire-vf-cg-03/verify.mjs");
  const c = { inputs: { evaluationTime: 1766188805, invoice: bundle.cases[0].inputs.invoice, mandate: bundle.cases[0].inputs.mandate, authorityStore: { file: 'authority-bad-seq.json', recordId: 'AS-001-BADSEQ' } } };
  const d = evaluateCase(c, bundle, DIR);
  assert.deepEqual(d, { decision:'HOLD', reason:'UNVERIFIABLE_STATUS' });
});
