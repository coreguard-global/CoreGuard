import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { evaluateResignEvidence } from '../../packages/x402/resign-evidence.mjs';
import { verifyPinnedManifest, issueDecisionReceipt, digestObject } from '../../packages/payment-assurance/index.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function sha256(buf) { return 'sha256:' + crypto.createHash('sha256').update(buf).digest('hex'); }
function isInt(n) { return Number.isInteger(n) && Number.isFinite(n); }
function nonEmptyStr(v) { return typeof v === 'string' && v.length > 0; }
function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }

function verifyManifestAndFiles(here = HERE, expectedManifestSha256 = null, requirePin = false) {
  const r = verifyPinnedManifest({ dir: here, expectedManifestSha256, requirePin });
  return { ok: r.ok, errors: r.errors, manifest: r.manifest ?? null, manifestSha256: r.manifestSha256, reason: r.reason };
}

function validNewEvidence(ev, now, purchaseId = null) {
  // P0 hardening: boolean is NOT evidence. Require structured, bound evidence reference.
  if (ev === false || ev === null || ev === undefined) return { ok: false, reason: 'NEW_EVIDENCE_REQUIRED' };
  if (ev === true) return { ok: false, reason: 'INVALID_NEW_EVIDENCE' }; // boolean not accepted
  if (typeof ev !== 'object' || Array.isArray(ev)) return { ok: false, reason: 'INVALID_NEW_EVIDENCE' };
  if (!nonEmptyStr(ev.source) || !nonEmptyStr(ev.digest) || !isInt(ev.observedAt)) return { ok: false, reason: 'INVALID_NEW_EVIDENCE' };
  if (!/^sha256:[a-f0-9]{64}$/i.test(ev.digest)) return { ok: false, reason: 'INVALID_NEW_EVIDENCE' };
  if (ev.observedAt > now) return { ok: false, reason: 'INVALID_NEW_EVIDENCE' }; // future observation
  if (ev.boundToPurchaseId !== undefined && !nonEmptyStr(ev.boundToPurchaseId)) return { ok: false, reason: 'INVALID_NEW_EVIDENCE' };
  if (purchaseId && nonEmptyStr(ev.boundToPurchaseId) && ev.boundToPurchaseId !== purchaseId) return { ok: false, reason: 'INVALID_NEW_EVIDENCE' };
  return { ok: true };
}

function policyDecision(input) {
  const auth = input.authorization || {};
  const retry = input.retry || {};
  const now = input.evaluationTime;

  for (const k of ['authorizationId','payer','payee','asset','amount','validUntil']) {
    if (auth[k] === undefined || auth[k] === null || auth[k] === '') return { decision: 'HOLD', reason: 'INVALID_AUTHORIZATION' };
  }
  if (!isInt(auth.validUntil) || !isInt(now)) return { decision: 'HOLD', reason: 'INVALID_AUTHORIZATION' };
  if (auth.status === 'REVOKED') return { decision: 'DENY', reason: 'AUTHORIZATION_REVOKED' };
  // P0: expiry boundary is fail-closed (at or after validUntil => expired)
  if (auth.status === 'EXPIRED' || now >= auth.validUntil) return { decision: 'DENY', reason: 'AUTHORIZATION_EXPIRED' };
  if (auth.status !== 'ACTIVE') return { decision: 'HOLD', reason: 'AUTHORIZATION_UNKNOWN' };

  for (const k of ['payer','payee','asset','amount','authorizationId']) {
    if (retry[k] === undefined || retry[k] === null) return { decision: 'HOLD', reason: 'INVALID_RETRY_REQUEST' };
  }
  // Intent must always match original authorized intent
  if (retry.payer !== auth.payer || retry.payee !== auth.payee || retry.asset !== auth.asset || String(retry.amount) !== String(auth.amount)) {
    return { decision: 'DENY', reason: 'INTENT_MISMATCH' };
  }

  // duplicate/no-new-evidence guard (covers same_payload and any replay with no new evidence)
  const samePayload = input.priorAttempt?.samePayloadHash && retry.payloadHash && retry.payloadHash === input.priorAttempt.samePayloadHash;
  if (samePayload) {
    const ne = validNewEvidence(input.newEvidence, now, input?.resignEvidence?.attempt?.purchaseId ?? null);
    if (!ne.ok) return { decision: 'HOLD', reason: 'DUPLICATE_NO_NEW_EVIDENCE' };
  }

  return null;
}

function evidenceDecision(input) {
  const re = input.resignEvidence;
  if (!re) return { decision: 'HOLD', reason: 'MISSING_MONEY_SIDE_EVIDENCE' };
  const evaluated = evaluateResignEvidence(re);
  const now = input.evaluationTime;
  const auth = input.authorization || {};
  const retry = input.retry || {};

  if (evaluated.verdict === 'not_landed_proven' && evaluated.resignPermitted === true) {
    // P0: engine requires fresh authorization with new validity window.
    // Allow only when retry presents a fresh authorization (new id, active, not expired, same intent).
    if (retry.kind !== 'fresh_signature') {
      return { decision: 'HOLD', reason: 'FRESH_AUTHORIZATION_REQUIRED', engine: { verdict: evaluated.verdict, action: evaluated.action } };
    }
    const fresh = retry.freshAuthorization;
    if (!fresh || typeof fresh !== 'object') {
      return { decision: 'HOLD', reason: 'FRESH_AUTHORIZATION_REQUIRED', engine: { verdict: evaluated.verdict, action: evaluated.action } };
    }
    if (!nonEmptyStr(fresh.authorizationId) || fresh.authorizationId === auth.authorizationId) {
      return { decision: 'HOLD', reason: 'FRESH_AUTHORIZATION_REQUIRED', engine: { verdict: evaluated.verdict, action: evaluated.action } };
    }
    if (fresh.payer !== auth.payer || fresh.payee !== auth.payee || fresh.asset !== auth.asset || String(fresh.amount) !== String(auth.amount)) {
      return { decision: 'DENY', reason: 'INTENT_MISMATCH', engine: { verdict: evaluated.verdict, action: evaluated.action } };
    }
    if (fresh.status !== 'ACTIVE' || !isInt(fresh.validUntil) || now >= fresh.validUntil) {
      return { decision: 'HOLD', reason: 'FRESH_AUTHORIZATION_INVALID', engine: { verdict: evaluated.verdict, action: evaluated.action } };
    }
    const ne = validNewEvidence(input.newEvidence, now, input?.resignEvidence?.attempt?.purchaseId ?? null);
    if (!ne.ok) return { decision: 'HOLD', reason: ne.reason === 'INVALID_NEW_EVIDENCE' ? 'INVALID_NEW_EVIDENCE' : 'NEW_EVIDENCE_REQUIRED', engine: { verdict: evaluated.verdict, action: evaluated.action } };
    return { decision: 'ALLOW_RETRY_WITH_FRESH_AUTHORIZATION', reason: 'NOT_LANDED_PROVEN_AFTER_COVERAGE', engine: { verdict: evaluated.verdict, action: evaluated.action } };
  }

  if (evaluated.verdict === 'landed_failed' && evaluated.newAuthorizationRequired === true) {
    return { decision: 'REQUIRE_NEW_AUTHORIZATION', reason: 'LANDED_FAILED_NEW_AUTH_REQUIRED', engine: { verdict: evaluated.verdict, action: evaluated.action } };
  }
  if (evaluated.verdict === 'settled_confirmed') {
    return { decision: 'DENY', reason: 'ALREADY_SETTLED_CONFIRMED', engine: { verdict: evaluated.verdict, action: evaluated.action } };
  }
  if (evaluated.verdict === 'invalid_attempt') {
    return { decision: 'HOLD', reason: 'INVALID_EVIDENCE', engine: { verdict: evaluated.verdict, action: evaluated.action } };
  }
  if (evaluated.verdict === 'evidence_conflict' || (Array.isArray(evaluated.conflicts) && evaluated.conflicts.length > 0)) {
    return { decision: 'HOLD', reason: 'EVIDENCE_CONFLICT', engine: { verdict: evaluated.verdict, action: evaluated.action } };
  }
  if (evaluated.verdict === 'ambiguous' || evaluated.reason === 'rail_ambiguous' || evaluated.railStatus === 'ambiguous') {
    return { decision: 'HOLD', reason: 'AMBIGUOUS_RAIL_EVIDENCE', engine: { verdict: evaluated.verdict, action: evaluated.action } };
  }
  return { decision: 'HOLD', reason: 'OUTCOME_UNKNOWN_HOLD', engine: { verdict: evaluated.verdict, action: evaluated.action } };
}

export function evaluateCase(testCase) {
  // Fail closed on malformed input: an exception must never become an implicit allow.
  try {
    const input = (testCase && typeof testCase === 'object' && testCase.inputs && typeof testCase.inputs === 'object') ? testCase.inputs : {};
    const p = policyDecision(input);
    if (p) return p;
    return evidenceDecision(input);
  } catch {
    return { decision: 'HOLD', reason: 'EVALUATION_ERROR' };
  }
}

export function verifyBundle(bundle, here = HERE) {
  const errors = [];
  const caseResults = [];
  const expectedManifestSha256 = bundle?.publicContext?.expectedManifestSha256 ?? null;
  const requirePin = bundle?.publicContext?.requireManifestPin === true;
  const integrity = verifyManifestAndFiles(here, expectedManifestSha256, requirePin);
  if (!integrity.ok) for (const e of integrity.errors) errors.push('integrity: ' + e);
  if (bundle?.schema !== 'coreguard.payment-assurance.v1.bundle/1') errors.push('bad schema');
  if (bundle?.synthetic !== true) errors.push('synthetic must be true');
  const cases = Array.isArray(bundle?.cases) ? bundle.cases : [];
  const required = ['case-01-not-landed-fresh-auth-allow','case-02-unknown-outcome-hold','case-03-settled-confirmed-deny-retry','case-04-landed-failed-require-new-auth','case-05-result-text-success-not-evidence','case-06-rail-absent-short-coverage-hold','case-07-amount-mismatch-deny','case-08-payee-mismatch-deny','case-09-expired-authorization-deny','case-10-duplicate-no-new-evidence-hold','case-11-ambiguous-rail-hold','case-12-conflict-hold','case-13-expiry-boundary-deny','case-14-fresh-auth-missing-hold'];
  const ids = cases.map(c => isObj(c) ? c.id : undefined);
  for (const r of required) if (!ids.includes(r)) errors.push('missing '+r);
  for (const c of cases) {
    const id = isObj(c) ? c.id : undefined;
    if (!isObj(c) || typeof id !== 'string' || id === '') {
      caseResults.push({ id: id ?? null, computed: null, expected: null, ok: false });
      errors.push('malformed case entry');
      continue;
    }
    const computed = evaluateCase(c);
    const expected = isObj(c.expected) ? c.expected : {};
    const ok = computed.decision === expected.decision && computed.reason === expected.reason;
    caseResults.push({ id, computed, expected, ok });
    if (!ok) errors.push(`${id}: computed ${computed.decision}/${computed.reason} != expected ${expected.decision}/${expected.reason}`);
  }
  const notes = bundle?.boundary?.notes || [];
  if (!notes.some(n=>/VERIFIED != SAFE/i.test(n))) errors.push('boundary must state VERIFIED != SAFE');
  if (!notes.some(n=>/not a payment guarantee|not settlement|not finality/i.test(n))) errors.push('boundary must state not settlement/finality/guarantee');
  return { ok: errors.length === 0, errors, caseCount: cases.length, caseResults, manifestSha256: integrity.manifestSha256 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argIdx = process.argv.indexOf('--expected-manifest-sha256');
  const expectedManifestSha256 = argIdx >= 0 ? process.argv[argIdx + 1] : null;
  const requirePin = process.argv.includes('--require-manifest-pin');
  const bundle = JSON.parse(fs.readFileSync(path.join(HERE, 'bundle.json'), 'utf8'));
  if (expectedManifestSha256) bundle.publicContext = { ...(bundle.publicContext||{}), expectedManifestSha256 };
  if (requirePin) bundle.publicContext = { ...(bundle.publicContext||{}), requireManifestPin: true };
  const r = verifyBundle(bundle, HERE);
  for (const c of r.caseResults) {
    const mark = c.ok ? 'OK' : 'FAIL';
    const eng = c.computed.engine ? ` engine=${c.computed.engine.verdict}/${c.computed.engine.action}` : '';
    console.log(`${mark} ${c.id} -> computed=${c.computed.decision}/${c.computed.reason}${eng} expected=${c.expected.decision}/${c.expected.reason}`);
  }
  if (!r.ok) { console.error('PAYMENT-ASSURANCE: FAIL'); for (const e of r.errors) console.error(' - '+e); process.exit(1); }
  const receipt = issueDecisionReceipt({
    evaluationTime: bundle?.publicContext?.evaluationTime ?? null,
    caseId: 'bundle',
    decision: 'PACK_VERIFIED',
    reason: 'ALL_CASES_COMPUTED',
    inputDigest: digestObject({ schema: bundle?.schema, caseCount: r.caseCount, cases: bundle?.cases?.map(c=>({id:c.id, expected:c.expected})) }),
    evidenceDigests: (bundle?.cases||[]).map(c => digestObject(c.inputs)),
    manifestSha256: r.manifestSha256,
    notes: ['Synthetic/offline review pack receipt. Not a payment guarantee.']
  });
  console.log(`PAYMENT-ASSURANCE: OK (${r.caseCount} cases, decision computed independently from inputs + money-side evidence)`);
  console.log(`Manifest SHA-256: ${r.manifestSha256}`);
  console.log(`Receipt digest: ${receipt.receiptDigest}`);
}
