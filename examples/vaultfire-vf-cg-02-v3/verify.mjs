import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const KNOWN_STATUS = new Set(['ACTIVE', 'REVOKED', 'SUSPENDED', 'UNKNOWN']);
const VALID_FOR_MATCH = new Set(['ACTIVE']);

function isInt(n) { return Number.isInteger(n) && Number.isFinite(n); }

function loadAuthorityStore(bundle, here = HERE) {
  const ref = bundle?.authorityStatusReference;
  if (!ref || ref.authoritativeForFixture !== true) return { error: 'UNVERIFIABLE_STATUS', store: null };
  const storeFile = ref.storeFile;
  if (typeof storeFile !== 'string' || storeFile.includes('..') || path.isAbsolute(storeFile)) {
    return { error: 'UNVERIFIABLE_STATUS', store: null };
  }
  const full = path.join(here, storeFile);
  let store;
  try { store = JSON.parse(fs.readFileSync(full, 'utf8')); } catch { return { error: 'UNVERIFIABLE_STATUS', store: null }; }
  // store must be declared authoritative and bind to same fixture identity
  if (store?.authoritativeForFixture !== true) return { error: 'UNVERIFIABLE_STATUS', store: null };
  if (store?.storeId !== ref.storeId) return { error: 'UNVERIFIABLE_STATUS', store: null };
  if (store?.storeId !== bundle?.publicContext?.authoritativeStatusStoreId) return { error: 'UNVERIFIABLE_STATUS', store: null };
  if (store?.syntheticInstance !== bundle?.publicContext?.syntheticInstance) return { error: 'UNVERIFIABLE_STATUS', store: null };
  if (store?.mandateId !== bundle?.publicContext?.mandateId) return { error: 'UNVERIFIABLE_STATUS', store: null };
  if (store?.mandateRevision !== bundle?.publicContext?.mandateRevision) return { error: 'UNVERIFIABLE_STATUS', store: null };
  if (!Array.isArray(store?.records)) return { error: 'UNVERIFIABLE_STATUS', store: null };
  return { error: null, store };
}

function resolveRecord(store, recordId) {
  if (typeof recordId !== 'string' || recordId.length === 0) return null;
  const matches = store.records.filter(r => r && r.recordId === recordId);
  if (matches.length !== 1) return null; // missing or ambiguous
  return matches[0];
}

export function evaluateCase(testCase, publicContext, authorityStore) {
  const input = testCase?.inputs ?? {};
  const evalTime = input.evaluationTime;
  const maxAge = publicContext?.maxStatusAgeSeconds;

  // 1) missing reference / store
  if (!authorityStore || authorityStore.authoritativeForFixture !== true) {
    return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
  }
  const recordId = input.authorityStatusRecordId;
  if (typeof recordId !== 'string' || recordId.length === 0) {
    return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
  }
  const rec = resolveRecord(authorityStore, recordId);
  if (!rec) {
    return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' }; // missing reference
  }

  // 2) identity/revision/instance binding must be consistent across context + store + case + record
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
  if (typeof rec.sourceId !== 'string' || rec.sourceId.length === 0) return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
  if (rec.sourceId !== authorityStore.storeId) return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
  if (!isInt(rec.statusSequence) || rec.statusSequence < 0) return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };

  // 3) status must be known/recognized
  if (typeof rec.status !== 'string' || !KNOWN_STATUS.has(rec.status)) {
    return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
  }

  // 4) observedAt validity; observation later than evaluation time is unverifiable
  if (!isInt(evalTime) || !isInt(rec.observedAt) || !isInt(maxAge) || maxAge < 0) {
    return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
  }
  if (rec.observedAt > evalTime) {
    return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
  }

  // 5) freshness window (illustrative). Exactly maxAge is within window; older than maxAge is stale.
  const age = evalTime - rec.observedAt;
  if (age > maxAge) {
    return { decision: 'HOLD', reason: 'STALE_STATUS' };
  }

  // 6) expiry boundary / expired
  if (!isInt(rec.expiry)) return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
  if (evalTime >= rec.expiry) {
    return { decision: 'HOLD', reason: 'REVOKED_OR_EXPIRED' };
  }

  // 7) revocation effective at or before evaluation
  if (rec.revocationEffectiveAt !== null && rec.revocationEffectiveAt !== undefined) {
    if (!isInt(rec.revocationEffectiveAt)) return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
    if (rec.revocationEffectiveAt <= evalTime) {
      return { decision: 'HOLD', reason: 'REVOKED_OR_EXPIRED' };
    }
  }
  // explicit REVOKED status is fail-closed revoked even without timestamp
  if (rec.status === 'REVOKED') {
    return { decision: 'HOLD', reason: 'REVOKED_OR_EXPIRED' };
  }

  // 8) status must be ACTIVE to be eligible
  if (!VALID_FOR_MATCH.has(rec.status)) {
    return { decision: 'HOLD', reason: 'UNVERIFIABLE_STATUS' };
  }

  // 9) intent commitment match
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
  for (const k of ['protocolVersion','syntheticInstance','chainDomain','mandateId','mandateRevision','operation','approvedExecutor','evaluationTime','maxStatusAgeSeconds','authoritativeStatusStoreId','approvedIntentCommitment']) {
    if (ctx[k] === undefined || ctx[k] === null || ctx[k] === '') errors.push('missing publicContext.'+k);
  }
  if (ctx.maxStatusAgeSeconds !== 10) errors.push('maxStatusAgeSeconds must be 10 (illustrative test parameter)');

  const { error: storeError, store } = loadAuthorityStore(bundle, here);
  if (storeError || !store) errors.push('authoritative status store missing/invalid: ' + (storeError || 'unknown'));

  const cases = Array.isArray(bundle?.cases) ? bundle.cases : [];
  const ids = cases.map(c=>c.id);
  for (const need of ['case-1-exact-match','case-2-intent-mismatch','case-3-isolated-revocation','case-4-stale-active','case-5-boundary-freshness','case-6-future-observation','case-7-unknown-authority','case-8-expiry-boundary']) {
    if (!ids.includes(need)) errors.push('missing '+need);
  }

  for (const c of cases) {
    const computed = evaluateCase(c, ctx, store);
    const expected = c.expected ?? {};
    const ok = computed.decision === expected.decision && computed.reason === expected.reason;
    caseResults.push({ id: c.id, computed, expected, ok });
    if (!ok) errors.push(`${c.id}: computed ${computed.decision}/${computed.reason} != expected ${expected.decision}/${expected.reason}`);
  }

  // cross-check: exact match and isolated revocation share same observation window
  const c1 = cases.find(c=>c.id==='case-1-exact-match');
  const c3 = cases.find(c=>c.id==='case-3-isolated-revocation');
  if (c1 && c3 && store) {
    const r1 = resolveRecord(store, c1.inputs?.authorityStatusRecordId);
    const r3 = resolveRecord(store, c3.inputs?.authorityStatusRecordId);
    if (!r1 || !r3) errors.push('case-1/case-3 records must exist in pinned store');
    if (r1 && r3 && r1.observedAt !== r3.observedAt) errors.push('case-1 and case-3 must share same authority observation window');
    if (r3 && (r3.expiry ?? 0) <= ctx.evaluationTime) errors.push('case-3 expiry must remain in the future');
    if (r3 && !((r3.revocationEffectiveAt ?? Infinity) <= ctx.evaluationTime)) errors.push('case-3 revocation must be effective at/before evaluationTime');
  }
  const c5 = cases.find(c=>c.id==='case-5-boundary-freshness');
  if (c5 && store) {
    const r5 = resolveRecord(store, c5.inputs?.authorityStatusRecordId);
    if (!r5 || (ctx.evaluationTime - r5.observedAt) !== 10) errors.push('case-5 must be exactly 10 seconds old');
  }
  const c8 = cases.find(c=>c.id==='case-8-expiry-boundary');
  if (c8 && store) {
    const r8 = resolveRecord(store, c8.inputs?.authorityStatusRecordId);
    if (!r8 || r8.expiry !== ctx.evaluationTime) errors.push('case-8 expiry must equal evaluationTime');
  }

  const notes = bundle?.boundary?.notes || [];
  if (!notes.some(n=>/VERIFIED != SAFE/i.test(n))) errors.push('boundary must state VERIFIED != SAFE');
  if (!notes.some(n=>/review input only/i.test(n))) errors.push('boundary must state match is review input only');

  return { ok: errors.length === 0, errors, caseCount: cases.length, caseResults };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const bundle = JSON.parse(fs.readFileSync(path.join(HERE, 'bundle.json'), 'utf8'));
  const r = verifyBundle(bundle, HERE);
  for (const c of r.caseResults) {
    const mark = c.ok ? 'OK' : 'FAIL';
    console.log(`${mark} ${c.id} -> computed=${c.computed.decision}/${c.computed.reason} expected=${c.expected.decision}/${c.expected.reason}`);
  }
  if (!r.ok) { console.error('VF-CG-02-v3: FAIL'); for (const e of r.errors) console.error(' - '+e); process.exit(1); }
  console.log(`VF-CG-02-v3: OK (${r.caseCount} cases, decision computed independently from pinned authority store + inputs)`);
}
