import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { evaluateResignEvidence } from '../../packages/x402/resign-evidence.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function sha256(buf) { return 'sha256:' + crypto.createHash('sha256').update(buf).digest('hex'); }
function isInt(n) { return Number.isInteger(n) && Number.isFinite(n); }

function verifyManifestAndFiles(here = HERE) {
  const manifestPath = path.join(here, 'manifest.json');
  let manifestRaw, manifest;
  try { manifestRaw = fs.readFileSync(manifestPath); manifest = JSON.parse(manifestRaw.toString('utf8')); }
  catch { return { ok: false, errors: ['manifest missing or unreadable'], manifest: null, manifestSha256: null }; }
  const errors = [];
  const manifestSha256 = sha256(manifestRaw);
  const files = manifest?.files;
  if (!files || typeof files !== 'object') return { ok: false, errors: ['manifest.files missing'], manifest, manifestSha256 };
  for (const [name, expected] of Object.entries(files)) {
    if (typeof name !== 'string' || name.includes('..') || path.isAbsolute(name) || name.includes('/') || name.includes('\\')) {
      errors.push(`invalid manifest entry name: ${name}`); continue;
    }
    let actual;
    try { actual = sha256(fs.readFileSync(path.join(here, name))); }
    catch { errors.push(`missing/unreadable file: ${name}`); continue; }
    if (actual !== expected) errors.push(`file hash mismatch: ${name}`);
  }
  return { ok: errors.length === 0, errors, manifest, manifestSha256 };
}

function policyDecision(input) {
  // Policy layer: explicit, fail-closed. This does NOT prove settlement/finality.
  const auth = input.authorization || {};
  const retry = input.retry || {};
  const now = input.evaluationTime;

  // missing/invalid basics
  for (const k of ['authorizationId','payer','payee','asset','amount','validUntil']) {
    if (auth[k] === undefined || auth[k] === null || auth[k] === '') return { decision: 'HOLD', reason: 'INVALID_AUTHORIZATION' };
  }
  if (!isInt(auth.validUntil) || !isInt(now)) return { decision: 'HOLD', reason: 'INVALID_AUTHORIZATION' };
  if (auth.status === 'REVOKED') return { decision: 'DENY', reason: 'AUTHORIZATION_REVOKED' };
  if (auth.status === 'EXPIRED' || now > auth.validUntil) return { decision: 'DENY', reason: 'AUTHORIZATION_EXPIRED' };
  if (auth.status !== 'ACTIVE') return { decision: 'HOLD', reason: 'AUTHORIZATION_UNKNOWN' };

  // retry must be bound to same authorized intent
  for (const k of ['payer','payee','asset','amount','authorizationId']) {
    if (retry[k] === undefined || retry[k] === null) return { decision: 'HOLD', reason: 'INVALID_RETRY_REQUEST' };
  }
  if (retry.authorizationId !== auth.authorizationId) return { decision: 'DENY', reason: 'AUTHORIZATION_BINDING_MISMATCH' };
  if (retry.payer !== auth.payer || retry.payee !== auth.payee || retry.asset !== auth.asset || String(retry.amount) !== String(auth.amount)) {
    return { decision: 'DENY', reason: 'INTENT_MISMATCH' };
  }

  // duplicate/no-new-evidence guard
  if (retry.kind === 'same_payload' && input.priorAttempt?.samePayloadHash && retry.payloadHash && retry.payloadHash === input.priorAttempt.samePayloadHash && !input.newEvidence) {
    return { decision: 'HOLD', reason: 'DUPLICATE_NO_NEW_EVIDENCE' };
  }

  return null; // policy layer passes; defer to evidence layer
}

function evidenceDecision(input) {
  // Evidence layer uses the real CG-X402-RESIGN-EVIDENCE/1 evaluator when a resign-evidence case is supplied.
  const re = input.resignEvidence;
  if (!re) return { decision: 'HOLD', reason: 'MISSING_MONEY_SIDE_EVIDENCE' };
  const evaluated = evaluateResignEvidence(re);
  // Map to assurance decision
  if (evaluated.verdict === 'not_landed_proven' && evaluated.resignPermitted === true) {
    return { decision: 'ALLOW_RETRY', reason: 'NOT_LANDED_PROVEN_AFTER_COVERAGE', engine: { verdict: evaluated.verdict, action: evaluated.action } };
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
  if (evaluated.verdict === 'evidence_conflict' || evaluated.reason === 'evidence_conflict' || (Array.isArray(evaluated.conflicts) && evaluated.conflicts.length > 0)) {
    return { decision: 'HOLD', reason: 'EVIDENCE_CONFLICT', engine: { verdict: evaluated.verdict, action: evaluated.action } };
  }
  if (evaluated.verdict === 'ambiguous' || evaluated.reason === 'rail_ambiguous' || evaluated.railStatus === 'ambiguous') {
    return { decision: 'HOLD', reason: 'AMBIGUOUS_RAIL_EVIDENCE', engine: { verdict: evaluated.verdict, action: evaluated.action } };
  }
  // unknown / not_observed / rail_absent_within_coverage / coverage absent / etc => HOLD
  return { decision: 'HOLD', reason: 'OUTCOME_UNKNOWN_HOLD', engine: { verdict: evaluated.verdict, action: evaluated.action } };
}

export function evaluateCase(testCase) {
  const input = testCase?.inputs ?? {};
  // Integrity/policy gate first
  const p = policyDecision(input);
  if (p) return p;
  // Then money-side evidence gate
  return evidenceDecision(input);
}

export function verifyBundle(bundle, here = HERE) {
  const errors = [];
  const caseResults = [];
  const integrity = verifyManifestAndFiles(here);
  if (!integrity.ok) for (const e of integrity.errors) errors.push('integrity: ' + e);
  if (bundle?.schema !== 'coreguard.payment-assurance.v1.bundle/1') errors.push('bad schema');
  if (bundle?.synthetic !== true) errors.push('synthetic must be true');
  const cases = Array.isArray(bundle?.cases) ? bundle.cases : [];
  const required = ['case-01-not-landed-allow-retry','case-02-unknown-outcome-hold','case-03-settled-confirmed-deny-retry','case-04-landed-failed-require-new-auth','case-05-result-text-success-not-evidence','case-06-rail-absent-short-coverage-hold','case-07-amount-mismatch-deny','case-08-payee-mismatch-deny','case-09-expired-authorization-deny','case-10-duplicate-no-new-evidence-hold','case-11-ambiguous-rail-hold','case-12-conflict-hold'];
  const ids = cases.map(c=>c.id);
  for (const r of required) if (!ids.includes(r)) errors.push('missing '+r);
  for (const c of cases) {
    const computed = evaluateCase(c);
    const expected = c.expected ?? {};
    const ok = computed.decision === expected.decision && computed.reason === expected.reason;
    caseResults.push({ id: c.id, computed, expected, ok });
    if (!ok) errors.push(`${c.id}: computed ${computed.decision}/${computed.reason} != expected ${expected.decision}/${expected.reason}`);
  }
  const notes = bundle?.boundary?.notes || [];
  if (!notes.some(n=>/VERIFIED != SAFE/i.test(n))) errors.push('boundary must state VERIFIED != SAFE');
  if (!notes.some(n=>/not a payment guarantee|not settlement|not finality/i.test(n))) errors.push('boundary must state not settlement/finality/guarantee');
  return { ok: errors.length === 0, errors, caseCount: cases.length, caseResults, manifestSha256: integrity.manifestSha256 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const bundle = JSON.parse(fs.readFileSync(path.join(HERE, 'bundle.json'), 'utf8'));
  const r = verifyBundle(bundle, HERE);
  for (const c of r.caseResults) {
    const mark = c.ok ? 'OK' : 'FAIL';
    const eng = c.computed.engine ? ` engine=${c.computed.engine.verdict}/${c.computed.engine.action}` : '';
    console.log(`${mark} ${c.id} -> computed=${c.computed.decision}/${c.computed.reason}${eng} expected=${c.expected.decision}/${c.expected.reason}`);
  }
  if (!r.ok) { console.error('PAYMENT-ASSURANCE: FAIL'); for (const e of r.errors) console.error(' - '+e); process.exit(1); }
  console.log(`PAYMENT-ASSURANCE: OK (${r.caseCount} cases, decision computed independently from inputs + money-side evidence)`);
  console.log(`Manifest SHA-256: ${r.manifestSha256}`);
}
