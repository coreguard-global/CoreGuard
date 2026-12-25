import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sha256 = (b) => 'sha256:' + crypto.createHash('sha256').update(b).digest('hex');
const isInt = (n) => Number.isInteger(n) && Number.isFinite(n);
const str = (v) => typeof v === 'string' && v.length > 0;

function readJson(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }

function verifyManifestIntegrity(dir, expectedManifestSha256, requirePin) {
  const manifestPath = path.join(dir, 'manifest.json');
  let raw;
  try { raw = fs.readFileSync(manifestPath); } catch { return { ok:false, reason:'MANIFEST_UNREADABLE', errors:['manifest unreadable'], manifestSha256:null, manifest:null }; }
  const manifestSha256 = sha256(raw);
  if (requirePin && !str(expectedManifestSha256)) return { ok:false, reason:'MANIFEST_PIN_REQUIRED', errors:['external manifest pin required (--expected-manifest-sha256)'], manifestSha256, manifest:null };
  if (str(expectedManifestSha256) && manifestSha256 !== expectedManifestSha256) return { ok:false, reason:'MANIFEST_PIN_MISMATCH', errors:['manifest pin mismatch'], manifestSha256, manifest:null };
  let manifest;
  try { manifest = JSON.parse(raw.toString('utf8')); } catch { return { ok:false, reason:'MANIFEST_INVALID', errors:['manifest invalid json'], manifestSha256, manifest:null }; }
  const files = manifest?.files;
  if (!files || typeof files !== 'object') return { ok:false, reason:'MANIFEST_INVALID', errors:['manifest.files missing'], manifestSha256, manifest }; 
  const errors = [];
  for (const [name, expected] of Object.entries(files)) {
    if (!str(name) || name.includes('..') || name.includes('/') || name.includes('\\') || path.isAbsolute(name)) { errors.push(`invalid entry:${name}`); continue; }
    let actual;
    try { actual = sha256(fs.readFileSync(path.join(dir, name))); } catch { errors.push(`missing:${name}`); continue; }
    if (actual !== expected) errors.push(`hash_mismatch:${name}`);
  }
  return { ok: errors.length===0, reason: errors.length? 'MANIFEST_INTEGRITY_FAIL':'OK', errors, manifestSha256, manifest };
}

function loadStore(dir, file) {
  if (!str(file) || file.includes('..') || file.includes('/') || file.includes('\\')) return { ok:false, reason:'UNVERIFIABLE_STATUS' };
  let store;
  try { store = readJson(path.join(dir, file)); } catch { return { ok:false, reason:'UNVERIFIABLE_STATUS' }; }
  const rec = store?.record;
  if (!str(store?.authoritySource) || !str(store?.storeId) || !rec || typeof rec !== 'object') return { ok:false, reason:'UNVERIFIABLE_STATUS' };
  // explicit source check
  if (store.authoritySource !== 'vaultfire:authority:synthetic:v1') return { ok:false, reason:'UNVERIFIABLE_STATUS' };
  if (!str(rec.recordId) || !str(rec.mandateId) || !isInt(rec.mandateRevision) || !str(rec.status) || !isInt(rec.statusSequence) || !isInt(rec.observedAt)) return { ok:false, reason:'UNVERIFIABLE_STATUS' };
  if (!['ACTIVE','REVOKED'].includes(rec.status)) return { ok:false, reason:'UNVERIFIABLE_STATUS' };
  if (rec.statusSequence < 1) return { ok:false, reason:'UNVERIFIABLE_STATUS' };
  return { ok:true, store, rec };
}

function evalCase(c, bundle, dir) {
  const inp = c?.inputs || {};
  const ctx = bundle?.publicContext || {};
  const agreed = ctx.agreedEvaluationTime;
  if (!isInt(agreed) || !isInt(inp.evaluationTime) || inp.evaluationTime !== agreed) return { decision:'HOLD', reason:'INVALID_CONTEXT' };

  const inv = inp.invoice || {};
  const mand = inp.mandate || {};
  const ref = inp.authorityStore || {};
  // basic required fields
  for (const [obj, fields] of [[inv,['invoiceId','merchantId','amount','currency','asset','payee','intentHash']],[mand,['mandateId','mandateRevision','merchantId','amountLimit','currency','asset','payee','intentHash','expiresAt']]]) {
    for (const f of fields) if (obj[f] === undefined || obj[f] === null || obj[f] === '') return { decision:'HOLD', reason:'INVALID_CONTEXT' };
  }
  if (!isInt(mand.mandateRevision) || !isInt(mand.expiresAt)) return { decision:'HOLD', reason:'INVALID_CONTEXT' };

  // load and bind authority record
  const loaded = loadStore(dir, ref.file);
  if (!loaded.ok) return { decision:'HOLD', reason:'UNVERIFIABLE_STATUS' };
  const { store, rec } = loaded;
  if (ref.recordId !== rec.recordId) return { decision:'HOLD', reason:'UNVERIFIABLE_STATUS' };
  // binding to mandate
  if (rec.mandateId !== mand.mandateId || rec.mandateRevision !== mand.mandateRevision) return { decision:'HOLD', reason:'UNVERIFIABLE_STATUS' };
  // source/sequence already validated

  const now = inp.evaluationTime;
  const maxAge = ctx.maxStatusAgeSeconds;
  if (!isInt(maxAge) || maxAge < 0) return { decision:'HOLD', reason:'INVALID_CONTEXT' };
  if (rec.observedAt > now) return { decision:'HOLD', reason:'UNVERIFIABLE_STATUS' };
  if ((now - rec.observedAt) > maxAge) return { decision:'HOLD', reason:'STALE_STATUS' };

  // expiry boundary fail-closed
  if (now >= mand.expiresAt) return { decision:'HOLD', reason:'REVOKED_OR_EXPIRED' };
  if (rec.status === 'REVOKED') return { decision:'HOLD', reason:'REVOKED_OR_EXPIRED' };
  if (rec.status !== 'ACTIVE') return { decision:'HOLD', reason:'UNVERIFIABLE_STATUS' };

  // field match (conformance)
  const match = inv.merchantId === mand.merchantId && inv.amount === mand.amountLimit && inv.currency === mand.currency && inv.asset === mand.asset && inv.payee === mand.payee && inv.intentHash === mand.intentHash;
  if (!match) return { decision:'HOLD', reason:'MISMATCH' };
  return { decision:'MATCH', reason:'ALL_FIELDS_MATCH_WITH_FRESH_ACTIVE_AUTHORITY' };
}

export function evaluateCase(c, bundle, dir = HERE) { return evalCase(c, bundle, dir); }

export function verifyBundle(bundle, dir = HERE, opts = {}) {
  const errors = [];
  const caseResults = [];
  const requirePin = opts.requirePin ?? bundle?.publicContext?.requireExternalManifestPin ?? false;
  const expectedManifestSha256 = opts.expectedManifestSha256 ?? null;
  const integrity = verifyManifestIntegrity(dir, expectedManifestSha256, requirePin);
  if (!integrity.ok) for (const e of integrity.errors) errors.push('integrity: ' + e);

  if (bundle?.schema !== 'vaultfire.vf-cg-03.bundle/1') errors.push('bad schema');
  if (bundle?.synthetic !== true) errors.push('synthetic must be true');
  const cases = Array.isArray(bundle?.cases) ? bundle.cases : [];
  const required = ['case-01-invoice-preparation-match','case-02-recipient-mismatch-hold','case-03-amount-mismatch-hold','case-04-intent-mismatch-hold','case-05-revoked-authority-hold','case-06-stale-authority-hold','case-07-missing-authority-hold','case-08-expired-before-evaluation-hold','case-09-expiry-boundary-hold','case-10-authority-source-mismatch-hold'];
  const ids = cases.map(c=>c.id);
  for (const r of required) if (!ids.includes(r)) errors.push('missing '+r);

  for (const c of cases) {
    const computed = integrity.ok ? evalCase(c, bundle, dir) : { decision:'HOLD', reason:'UNVERIFIABLE_STATUS' };
    const expected = c.expected || {};
    const ok = computed.decision === expected.decision && computed.reason === expected.reason;
    caseResults.push({ id: c.id, ok, computed, expected });
    if (!ok) errors.push(`${c.id}: computed ${computed.decision}/${computed.reason} != expected ${expected.decision}/${expected.reason}`);
  }
  const notes = bundle?.boundary?.notes || [];
  if (!notes.some(n => /MATCH/.test(n) && /review input only/i.test(n))) errors.push('boundary must state MATCH is review input only');
  if (!notes.some(n => /HOLD\/UNVERIFIABLE|fail closed/i.test(n))) errors.push('boundary must state fail-closed');
  return { ok: errors.length === 0, errors, caseCount: cases.length, caseResults, manifestSha256: integrity.manifestSha256 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argIdx = process.argv.indexOf('--expected-manifest-sha256');
  const expectedManifestSha256 = argIdx >= 0 ? process.argv[argIdx + 1] : null;
  const requirePin = process.argv.includes('--require-manifest-pin');
  const bundle = readJson(path.join(HERE, 'bundle.json'));
  const r = verifyBundle(bundle, HERE, { expectedManifestSha256, requirePin });
  for (const c of r.caseResults) console.log(`${c.ok ? 'OK':'FAIL'} ${c.id} -> computed=${c.computed.decision}/${c.computed.reason} expected=${c.expected.decision}/${c.expected.reason}`);
  if (!r.ok) { console.error('VF-CG-03: FAIL'); for (const e of r.errors) console.error(' - ' + e); process.exit(1); }
  console.log(`VF-CG-03: OK (${r.caseCount} cases, decision computed independently)`);
  console.log(`Manifest SHA-256: ${r.manifestSha256}`);
  if (!expectedManifestSha256) console.log('NOTE: no external manifest pin supplied (use --require-manifest-pin --expected-manifest-sha256 <sha256:...> for independent cross-verification).');
}
