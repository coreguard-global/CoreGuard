import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
function sha256(buf){ return crypto.createHash('sha256').update(buf).digest('hex'); }

export function verifyBundle(bundle) {
  const errors = [];
  if (bundle?.schema !== 'coreguard.vf-cg-02.v2.bundle/1') errors.push('bad schema');
  if (bundle?.synthetic !== true) errors.push('synthetic must be true');
  const ctx = bundle?.publicContext || {};
  for (const k of ['protocolVersion','syntheticInstance','chainDomain','mandateRevision','operation','approvedExecutor','evaluationEpoch']) {
    if (ctx[k] === undefined || ctx[k] === null) errors.push('missing publicContext.'+k);
  }
  const cases = Array.isArray(bundle?.cases) ? bundle.cases : [];
  const ids = cases.map(c=>c.id);
  for (const need of ['case-1-exact-match','case-2-changed-payee','case-3-revoked-or-expired-mandate']) {
    if (!ids.includes(need)) errors.push('missing '+need);
  }
  for (const c of cases) {
    if (!c.expected || !c.expected.decision || !c.expected.reason) errors.push(c.id+': missing expected decision/reason');
    if (c.id === 'case-1-exact-match') {
      if (c.expected.decision !== 'MATCH') errors.push('case-1 must be MATCH (policy input only; not execution authorization)');
      if (c.expected.reason !== 'MATCH_POLICY_INPUT_ONLY') errors.push('case-1 reason must make policy-only boundary explicit');
    }
    if (c.id === 'case-2-changed-payee') {
      if (c.expected.decision !== 'HOLD') errors.push('case-2 must HOLD');
    }
    if (c.id === 'case-3-revoked-or-expired-mandate') {
      if (c.expected.decision !== 'HOLD') errors.push('case-3 must HOLD');
      const pi = c.publicInputs || {};
      if (!(pi.revoked === true || pi.expired === true || pi.mandateStatus === 'revoked_or_expired')) errors.push('case-3 must show revoked/expired');
      if (!pi.revocationContext) errors.push('case-3 must include revocationContext');
    }
    // fail-closed rule: unknown/missing/invalid/revoked/expired never produce a match/pass
    const pi = c.publicInputs || {};
    const bad = pi.revoked === true || pi.expired === true || pi.mandateStatus === 'revoked_or_expired';
    if (bad && (c.expected.decision === 'PASS' || c.expected.decision === 'MATCH')) errors.push(c.id+': revoked/expired cannot MATCH/PASS');
  }
  const notes = bundle?.boundary?.notes || [];
  if (!notes.some(n=>/VERIFIED != SAFE|VERIFIED is not SAFE/i.test(n))) errors.push('boundary must state VERIFIED != SAFE');
  return { ok: errors.length === 0, errors, caseCount: cases.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const bundle = JSON.parse(fs.readFileSync(path.join(HERE,'bundle.json'),'utf8'));
  const r = verifyBundle(bundle);
  if (!r.ok) { console.error('VF-CG-02-v2: FAIL'); for (const e of r.errors) console.error(' - '+e); process.exit(1); }
  console.log(`VF-CG-02-v2: OK (${r.caseCount} cases)`);
}
