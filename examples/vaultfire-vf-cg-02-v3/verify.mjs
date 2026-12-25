import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KNOWN_STATUS = new Set(['ACTIVE', 'REVOKED', 'SUSPENDED', 'UNKNOWN']);
const VALID_FOR_MATCH = new Set(['ACTIVE']);

function isInt(n) { return Number.isInteger(n) && Number.isFinite(n); }
function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function hashFile(fullPath) { return 'sha256:' + sha256(fs.readFileSync(fullPath)); }

function verifyManifestAndFiles(here = HERE) {
  const manifestPath = path.join(here, 'manifest.json');
  let manifestRaw, manifest;
  try {
    manifestRaw = fs.readFileSync(manifestPath);
    manifest = JSON.parse(manifestRaw.toString('utf8'));
  } catch {
    return { ok: false, errors: ['manifest missing or unreadable'], manifest: null, manifestSha256: null };
  }
  const errors = [];
  const manifestSha256 = 'sha256:' + sha256(manifestRaw);
  const files = manifest?.files;
  if (!files || typeof files !== 'object') {
    return { ok: false, errors: ['manifest.files missing'], manifest, manifestSha256 };
  }
  const required = ['README.md','wire-format-v3.schema.json','authority-status-active.json','authority-status-revoked.json','bundle.json','verify.mjs','build.mjs'];
  for (const name of required) {
    if (!files[name]) errors.push(`manifest missing required file entry: ${name}`);
  }
  for (const [name, expected] of Object.entries(files)) {
    if (typeof name !== 'string' || name.includes('..') || path.isAbsolute(name) || name.includes('/') || name.includes('\\')) {
      errors.push(`invalid manifest entry name: ${name}`);
      continue;
    }
    const full = path.join(here, name);
    let actual;
    try { actual = hashFile(full); } catch { errors.push(`missing/unreadable file: ${name}`); continue; }
    if (actual !== expected) errors.push(`file hash mismatch: ${name}`);
  }
  return { ok: errors.length === 0, errors, manifest, manifestSha256 };
}

function loadAuthorityStore(bundle, storeFile, here = HERE, integrity) {
  // fail closed unless manifest/file integrity has been verified
  if (!integrity || integrity.ok !== true) {
    return { error: 'UNVERIFIABLE_STATUS', store: null, reason: 'manifest integrity not verified' };
  }
  if (typeof storeFile !== 'string' || storeFile.includes('..') || path.isAbsolute(storeFile) || storeFile.includes('/') || storeFile.includes('\\')) {
    return { error: 'UNVERIFIABLE_STATUS', store: null };
  }
  // store file must be covered by verified manifest
  const manifestFiles = integrity.manifest?.files || {};
  if (!manifestFiles[storeFile]) {
    return { error: 'UNVERIFIABLE_STATUS', store: null, reason: 'store file not in verified manifest' };
  }
  const full = path.join(here, storeFile);
  let raw, store;
  try { raw = fs.readFileSync(full); store = JSON.parse(raw.toString('utf8')); } catch { return { error: 'UNVERIFIABLE_STATUS', store: null }; }
  // re-check hash against manifest (defense in depth)
  const actual = 'sha256:' + sha256(raw);
  if (actual !== manifestFiles[storeFile]) return { error: 'UNVERIFIABLE_STATUS', store: null, reason: 'store hash mismatch' };

  if (store?.authoritativeForFixture !== true) return { error: 'UNVERIFIABLE_STATUS', store: null };
  if (store?.schema !== 'coreguard.vf-cg-02.v3.authority-status-store/1') return { error: 'UNVERIFIABLE_STATUS', store: null };
  if (store?.syntheticInstance !== bundle?.publicContext?.syntheticInstance) return { error: 'UNVERIFIABLE_STATUS', store: null };
  if (store?.mandateId !== bundle?.publicContext?.mandateId) return { error: 'UNVERIFIABLE_STATUS', store: null };
  if (store?.mandateRevision !== bundle?.publicContext?.mandateRevision) return { error: 'UNVERIFIABLE_STATUS', store: null };
  if (typeof store?.sourceId !== 'string' || store.sourceId.length === 0) return { error: 'UNVERIFIABLE_STATUS', store: null };
  if (!Array.isArray(store?.records)) return { error: 'UNVERIFIABLE_STATUS', store: null };
  // record ids must be unique
  const ids = store.records.map(r => r?.recordId);
  if (new Set(ids).size !== ids.length) return { error: 'UNVERIFIABLE_STATUS', store: null };

  store._integrityVerified = true;
  store._verifiedManifestSha256 = integrity.manifestSha256;
  store._verifiedFile = storeFile;
  return { error: null, store };
}

function resolveRecord(store, recordId) {
  if (typeof recordId !== 'string' || recordId.length === 0) return null;
  const matches = store.records.filter(r => r && r.recordId === recordId);
  if (matches.length !== 1) return null;
  return matches[0];
}

export function evaluateCase(testCase, publicContext, authorityStore) {
  const input = testCase?.inputs ?? {};
  const evalTime = input.evaluationTime;
  const maxAge = publicContext?.maxStatusAgeSeconds;

  // fail closed: only accept a store that passed manifest/file integrity verification
  if (!authorityStore || authorityStore._integrityVerified !== true) {
    return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
  }
  if (authorityStore.authoritativeForFixture !== true) {
    return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
  }

  const recordId = input.authorityStatusRecordId;
  if (typeof recordId !== 'string' || recordId.length === 0) {
    return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
  }
  const rec = resolveRecord(authorityStore, recordId);
  if (!rec) {
    return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
  }

  // identity/revision/instance binding must be consistent
  const bindings = [
    [input.syntheticInstance, publicContext.syntheticInstance, authorityStore.syntheticInstance],
    [input.mandateId, publicContext.mandateId, authorityStore.mandateId],
    [input.mandateRevision, publicContext.mandateRevision, authorityStore.mandateRevision],
    [input.operation, publicContext.operation],
    [input.approvedExecutorRole, publicContext.approvedExecutor?.role],
  ];
  for (const group of bindings) {
    if (group.some(v => v === undefined || v === null || v === '')) return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
    const first = group[0];
    if (!group.every(v => v === first)) return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
  }
  // case must reference the same store file that was verified/loaded
  if (typeof input.authorityStoreFile !== 'string' || input.authorityStoreFile !== authorityStore._verifiedFile) {
    return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
  }
  if (typeof authorityStore.sourceId !== 'string' || authorityStore.sourceId.length === 0) return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
  if (!isInt(rec.statusSequence) || rec.statusSequence < 0) return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };

  // status must be known/recognized
  if (typeof rec.status !== 'string' || !KNOWN_STATUS.has(rec.status)) {
    return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
  }

  // observedAt validity; observation later than evaluation time is unverifiable
  if (!isInt(evalTime) || !isInt(rec.observedAt) || !isInt(maxAge) || maxAge < 0) {
    return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
  }
  if (rec.observedAt > evalTime) {
    return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
  }

  // freshness window. Exactly maxAge is within window; older than maxAge is stale.
  const age = evalTime - rec.observedAt;
  if (age > maxAge) {
    return { decision: 'HOLD', reason: 'STALE_STATUS' };
  }

  // expiry boundary / expired
  if (!isInt(rec.expiry)) return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
  if (evalTime >= rec.expiry) {
    return { decision: 'HOLD', reason: 'REVOKED_OR_EXPIRED' };
  }

  // revocation effective at or before evaluation
  if (rec.revocationEffectiveAt !== null && rec.revocationEffectiveAt !== undefined) {
    if (!isInt(rec.revocationEffectiveAt)) return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
    if (rec.revocationEffectiveAt <= evalTime) {
      return { decision: 'HOLD', reason: 'REVOKED_OR_EXPIRED' };
    }
  }
  // explicit REVOKED status is fail-closed revoked
  if (rec.status === 'REVOKED') {
    return { decision: 'HOLD', reason: 'REVOKED_OR_EXPIRED' };
  }

  // status must be ACTIVE to be eligible
  if (!VALID_FOR_MATCH.has(rec.status)) {
    return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
  }

  // intent commitment match
  const approved = publicContext.approvedIntentCommitment;
  const prepared = input.preparedIntentCommitment;
  if (typeof approved !== 'string' || typeof prepared !== 'string' || approved.length === 0 || prepared.length === 0) {
    return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
  }
  if (prepared !== approved) {
    return { decision: 'HOLD', reason: 'MISMATCH' };
  }

  return { decision: 'MATCH', reason: 'MATCH_POLICY_INPUT_ONLY' };
}

export function verifyBundle(bundle, here = HERE) {
  const errors = [];
  const caseResults = [];
  if (bundle?.schema !== 'coreguard.vf-cg-02.v3.bundle/1') errors.push('bad schema');
  if (bundle?.synthetic !== true) errors.push('synthetic must be true');
  const ctx = bundle?.publicContext ?? {};
  for (const k of ['protocolVersion','syntheticInstance','chainDomain','mandateId','mandateRevision','operation','approvedExecutor','evaluationTime','maxStatusAgeSeconds','approvedIntentCommitment']) {
    if (ctx[k] === undefined || ctx[k] === null || ctx[k] === '') errors.push('missing publicContext.'+k);
  }
  if (ctx.maxStatusAgeSeconds !== 10) errors.push('maxStatusAgeSeconds must be 10 (illustrative test parameter)');

  const integrity = verifyManifestAndFiles(here);
  if (!integrity.ok) {
    for (const e of integrity.errors) errors.push('integrity: ' + e);
  }

  const cases = Array.isArray(bundle?.cases) ? bundle.cases : [];
  const ids = cases.map(c=>c.id);
  for (const need of ['case-1-exact-match','case-2-intent-mismatch','case-3-isolated-revocation','case-4-stale-active','case-5-boundary-freshness','case-6-future-observation','case-7-unknown-authority','case-8-expiry-boundary']) {
    if (!ids.includes(need)) errors.push('missing '+need);
  }

  // cache loaded stores by filename
  const stores = new Map();
  function getStore(file) {
    if (stores.has(file)) return stores.get(file);
    const r = loadAuthorityStore(bundle, file, here, integrity);
    stores.set(file, r);
    return r;
  }

  for (const c of cases) {
    const storeFile = c?.inputs?.authorityStoreFile;
    const { store, error } = (typeof storeFile === 'string') ? getStore(storeFile) : { store: null, error: 'UNVERIFIABLE_STATUS' };
    const computed = evaluateCase(c, ctx, store);
    const expected = c.expected ?? {};
    const ok = computed.decision === expected.decision && computed.reason === expected.reason;
    caseResults.push({ id: c.id, computed, expected, ok, storeError: error || null });
    if (!ok) errors.push(`${c.id}: computed ${computed.decision}/${computed.reason} != expected ${expected.decision}/${expected.reason}`);
  }

  // cross-check: case 1 and 3 share observation window, case 3 is revoked with future expiry
  const c1 = cases.find(c=>c.id==='case-1-exact-match');
  const c3 = cases.find(c=>c.id==='case-3-isolated-revocation');
  if (c1 && c3) {
    const s1 = getStore(c1.inputs.authorityStoreFile).store;
    const s3 = getStore(c3.inputs.authorityStoreFile).store;
    const r1 = s1 ? resolveRecord(s1, c1.inputs.authorityStatusRecordId) : null;
    const r3 = s3 ? resolveRecord(s3, c3.inputs.authorityStatusRecordId) : null;
    if (r1 && r3 && r1.observedAt !== r3.observedAt) errors.push('case-1 and case-3 must share same authority observation window');
    if (r3 && (r3.expiry ?? 0) <= ctx.evaluationTime) errors.push('case-3 expiry must remain in the future');
    if (r3 && !((r3.revocationEffectiveAt ?? Infinity) <= ctx.evaluationTime)) errors.push('case-3 revocation must be effective at/before evaluationTime');
    if (c1.inputs.authorityStoreFile === c3.inputs.authorityStoreFile) errors.push('case-1 and case-3 must use separate authority snapshots');
  }
  const c5 = cases.find(c=>c.id==='case-5-boundary-freshness');
  if (c5) {
    const s5 = getStore(c5.inputs.authorityStoreFile).store;
    const r5 = s5 ? resolveRecord(s5, c5.inputs.authorityStatusRecordId) : null;
    if (!r5 || (ctx.evaluationTime - r5.observedAt) !== 10) errors.push('case-5 must be exactly 10 seconds old');
  }
  const c8 = cases.find(c=>c.id==='case-8-expiry-boundary');
  if (c8) {
    const s8 = getStore(c8.inputs.authorityStoreFile).store;
    const r8 = s8 ? resolveRecord(s8, c8.inputs.authorityStatusRecordId) : null;
    if (!r8 || r8.expiry !== ctx.evaluationTime) errors.push('case-8 expiry must equal evaluationTime');
  }

  const notes = bundle?.boundary?.notes || [];
  if (!notes.some(n=>/VERIFIED != SAFE/i.test(n))) errors.push('boundary must state VERIFIED != SAFE');
  if (!notes.some(n=>/review input only/i.test(n))) errors.push('boundary must state match is review input only');

  return { ok: errors.length === 0, errors, caseCount: cases.length, caseResults, manifestSha256: integrity.manifestSha256 };
}

export { verifyManifestAndFiles, loadAuthorityStore };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const bundle = JSON.parse(fs.readFileSync(path.join(HERE, 'bundle.json'), 'utf8'));
  const r = verifyBundle(bundle, HERE);
  for (const c of r.caseResults) {
    const mark = c.ok ? 'OK' : 'FAIL';
    console.log(`${mark} ${c.id} -> computed=${c.computed.decision}/${c.computed.reason} expected=${c.expected.decision}/${c.expected.reason}`);
  }
  if (!r.ok) { console.error('VF-CG-02-v3: FAIL'); for (const e of r.errors) console.error(' - '+e); process.exit(1); }
  console.log(`VF-CG-02-v3: OK (${r.caseCount} cases, decision computed independently from pinned authority store + inputs)`);
  console.log(`Manifest SHA-256: ${r.manifestSha256}`);
}
