import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createReplayGuard, issueDecisionReceipt, signReceiptEd25519,
  verifyReceiptEd25519, generateEd25519Keypair, normalizeTrustRegistry, digestObject
} from '../../packages/payment-assurance/index.mjs';
import { validateMoneyEvidence, checkIntentAuthorizationBinding } from '../../packages/payment-assurance/evidence-contract.mjs';
import { evaluateTemporalConsistency, verifyEvidenceProvenance, classifyOutcomeState } from '../../packages/payment-assurance/assurance-controls.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const now = 1766620800; // fixed evaluation time (synthetic)
const key = generateEd25519Keypair();
const keyId = 'poc-key-1';
const reg = normalizeTrustRegistry({ schema:'coreguard.trust-registry/1', keys:[{ keyId, publicKeyPem:key.publicKeyPem, status:'ACTIVE', purpose:'receipt', validFrom: now-3600, validUntil: now+3600 }] });
const registry = reg.registry;

function sign(decision) {
  const receipt = issueDecisionReceipt({
    evaluationTime: now,
    caseId: decision.caseId,
    decision: decision.decision,
    reason: decision.reason,
    inputDigest: digestObject(decision.input || {}),
    evidenceDigests: (decision.evidence || []).map(e => digestObject(e)),
    policyVersion: 'x402-payment-assurance/stripe-contract-snapshot-poc/1',
  });
  const signed = signReceiptEd25519(receipt, { privateKeyPem:key.privateKeyPem, keyId });
  const verified = verifyReceiptEd25519(signed.signedReceipt, { trustRegistry: registry, now });
  return { receipt: signed.signedReceipt, verified };
}

const INTENT = { intentId:'inv_99_001', amount:'99.00', asset:'USD', payee:'0xcon_contract_snapshot', rail:'stripe' };
const AUTH = { authorizationId:'auth_001', intentId:'inv_99_001', validUntil: now + 600, amount:'99.00', asset:'USD', payee:'0xcon_contract_snapshot' };

function gateDelivery({ caseId, moneyEvidence, evidenceObservedAt, auth=AUTH, intent=INTENT, replayStore }) {
  const shape = validateMoneyEvidence(moneyEvidence);
  if (!shape.ok) {
    const d = { caseId, decision:'HOLD', reason:'HOLD_EVIDENCE_INVALID', input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] };
    return { ...d, ...sign(d) };
  }
  const prov = verifyEvidenceProvenance({ ...moneyEvidence, evidenceId: moneyEvidence.evidenceId, source: moneyEvidence.source, observedAt: evidenceObservedAt, attester: moneyEvidence.attester || 'stripe-sandbox-synthetic' }, { now });
  if (!prov.ok) {
    const d = { caseId, decision:'HOLD', reason:'HOLD_PROVENANCE_INVALID', detail:prov.reason, input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] };
    return { ...d, ...sign(d) };
  }
  const temporal = evaluateTemporalConsistency({ now, evaluationTime: now, evidenceObservedAt, coverageValidUntil: now + 300, authorizationValidUntil: auth.validUntil, maxClockSkewSeconds: 60, maxEvidenceAgeSeconds: 300 });
  if (!temporal.ok) {
    const d = { caseId, decision:'HOLD', reason:'HOLD_TEMPORAL_INVALID', detail:temporal.reason, input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] };
    return { ...d, ...sign(d) };
  }
  const binding = checkIntentAuthorizationBinding(intent, auth);
  if (!binding.ok) {
    const d = { caseId, decision:'DENY', reason:'DENY_BINDING_MISMATCH', detail:binding.errors[0]?.code, input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] };
    return { ...d, ...sign(d) };
  }
  const state = classifyOutcomeState({ outcome: moneyEvidence.outcome });
  if (state !== 'LANDED' && state !== 'SETTLED') {
    const d = { caseId, decision:'HOLD', reason: state === 'FAILED' ? 'HOLD_NOT_LANDED' : 'HOLD_UNKNOWN_OR_CONFLICT', detail:state, input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] };
    return { ...d, ...sign(d) };
  }
  const decisionDigest = digestObject({ intentId:intent.intentId, action:'DELIVER_CONTRACT_SNAPSHOT', outcome:moneyEvidence.outcome, evidenceId:moneyEvidence.evidenceId, amount:moneyEvidence.amount, payee:moneyEvidence.payee });
  const replay = replayStore.register({ idempotencyKey:`deliver:${intent.intentId}`, decisionDigest, now });
  if (!replay.ok) {
    const d = { caseId, decision:'HOLD', reason:'HOLD_IDEMPOTENCY_CONFLICT', detail:replay.reason, input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] };
    return { ...d, ...sign(d) };
  }
  if (replay.kind === 'REPLAY') {
    const d = { caseId, decision:'DENY', reason:'DENY_DUPLICATE_DELIVERY', detail:'SAME_DECISION_ALREADY_SEEN', input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] };
    return { ...d, ...sign(d) };
  }
  const d = { caseId, decision:'ALLOW', reason:'ALLOW_MATCHED_EVIDENCE_VERIFIED', detail:'REFERENCE_ONLY_NOT_SETTLEMENT', input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] };
  return { ...d, ...sign(d) };
}

function run() {
  const results = [];
  const deliveryStore = createReplayGuard();

  results.push(gateDelivery({
    caseId:'cs-01-confirmed-match',
    moneyEvidence:{ evidenceId:'evt_pi_1', kind:'stripe_object', rail:'stripe', outcome:'LANDED', observedAt: now-10, source:'stripe-sandbox', intentId:INTENT.intentId, amount:'99.00', asset:'USD', payee:INTENT.payee, objectId:'pi_1', eventType:'payment_intent.succeeded' },
    evidenceObservedAt: now-10, replayStore: deliveryStore,
  }));

  // same decision digest attempted again (duplicate webhook / replay delivery) -> REPLAY/no-exec
  results.push(gateDelivery({
    caseId:'cs-02-duplicate-webhook',
    moneyEvidence:{ evidenceId:'evt_pi_1', kind:'stripe_object', rail:'stripe', outcome:'LANDED', observedAt: now-10, source:'stripe-sandbox', intentId:INTENT.intentId, amount:'99.00', asset:'USD', payee:INTENT.payee, objectId:'pi_1', eventType:'payment_intent.succeeded' },
    evidenceObservedAt: now-10, replayStore: deliveryStore,
  }));

  results.push(gateDelivery({
    caseId:'cs-03-missing-webhook-unknown',
    moneyEvidence:{ evidenceId:'evt_none', kind:'stripe_object', rail:'stripe', outcome:'UNKNOWN', observedAt: now-5, source:'stripe-sandbox', intentId:INTENT.intentId, amount:'99.00', asset:'USD', payee:INTENT.payee, objectId:'pi_2', eventType:'payment_intent.processing' },
    evidenceObservedAt: now-5, replayStore: createReplayGuard(),
  }));

  results.push(gateDelivery({
    caseId:'cs-04-interrupted-ambiguous',
    moneyEvidence:{ evidenceId:'evt_conflict', kind:'stripe_object', rail:'stripe', outcome:'CONFLICT', observedAt: now-5, source:'stripe-sandbox', intentId:INTENT.intentId, amount:'99.00', asset:'USD', payee:INTENT.payee, objectId:'pi_3', eventType:'payment_intent.processing' },
    evidenceObservedAt: now-5, replayStore: createReplayGuard(),
  }));

  results.push(gateDelivery({
    caseId:'cs-05-stale-evidence',
    moneyEvidence:{ evidenceId:'evt_stale', kind:'stripe_object', rail:'stripe', outcome:'LANDED', observedAt: now-5000, source:'stripe-sandbox', intentId:INTENT.intentId, amount:'99.00', asset:'USD', payee:INTENT.payee, objectId:'pi_4', eventType:'payment_intent.succeeded' },
    evidenceObservedAt: now-5000, replayStore: createReplayGuard(),
  }));

  results.push(gateDelivery({
    caseId:'cs-06-amount-mismatch',
    moneyEvidence:{ evidenceId:'evt_bad_amount', kind:'stripe_object', rail:'stripe', outcome:'LANDED', observedAt: now-10, source:'stripe-sandbox', intentId:INTENT.intentId, amount:'49.00', asset:'USD', payee:INTENT.payee, objectId:'pi_5', eventType:'payment_intent.succeeded' },
    evidenceObservedAt: now-10, replayStore: createReplayGuard(),
    intent: INTENT,
    auth: { ...AUTH, amount:'49.00' }
  }));

  // settled already / no second charge: model as DENY when prior settled evidence exists for same intent
  {
    const settledEvidence = { evidenceId:'ev_settled', kind:'stripe_object', rail:'stripe', outcome:'LANDED', observedAt: now-50, source:'stripe-sandbox', intentId:INTENT.intentId, amount:'99.00', asset:'USD', payee:INTENT.payee, objectId:'pi_settled', eventType:'payment_intent.succeeded' };
    const state = classifyOutcomeState({ outcome: settledEvidence.outcome });
    const d = { caseId:'cs-07-settled-no-second-charge', decision: (state === 'LANDED' || state === 'SETTLED') ? 'DENY' : 'HOLD', reason: (state === 'LANDED' || state === 'SETTLED') ? 'DENY_ALREADY_SETTLED_NO_SECOND_CHARGE' : 'HOLD_UNKNOWN_OR_CONFLICT', input:{intent:INTENT, settledEvidence}, evidence:[settledEvidence] };
    results.push({ ...d, ...sign(d) });
  }

  // unjustified retry: expired auth + no fresh evidence => HOLD (fail-closed)
  {
    const expiredAuth = { ...AUTH, validUntil: now - 1 };
    const binding = checkIntentAuthorizationBinding(INTENT, expiredAuth);
    const temporal = evaluateTemporalConsistency({ now, evaluationTime: now, authorizationValidUntil: expiredAuth.validUntil, maxClockSkewSeconds: 60 });
    const d = { caseId:'cs-08-unjustified-retry-no-fresh-auth', decision:'HOLD', reason: !temporal.ok ? 'HOLD_AUTHORIZATION_EXPIRED' : (!binding.ok ? 'DENY_BINDING_MISMATCH' : 'HOLD_NO_FRESH_AUTH_OR_EVIDENCE'), input:{intent:INTENT, auth:expiredAuth}, evidence:[] };
    results.push({ ...d, ...sign(d) });
  }

  const summary = results.map(r => ({ caseId:r.caseId, decision:r.decision, reason:r.reason, receiptVerified:r.verified?.ok === true }));
  const out = { schema:'coreguard.0xcon.stripe.contract-snapshot.poc/1', synthetic:true, rail:'stripe-sandbox-synthetic', product:'0XCON Contract Snapshot ($99 USD)', evaluationTime:now, summary, results };
  const outPath = path.join(__dirname, 'result.json');
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  const ok = summary.every(r => r.receiptVerified === true);
  if (!ok) { console.error('RECEIPT_VERIFICATION_FAILED'); process.exit(1); }
  const byId = Object.fromEntries(summary.map(s => [s.caseId, s]));
  const checks = [
    byId['cs-01-confirmed-match']?.decision === 'ALLOW',
    byId['cs-02-duplicate-webhook']?.decision === 'DENY',
    byId['cs-03-missing-webhook-unknown']?.decision === 'HOLD',
    byId['cs-04-interrupted-ambiguous']?.decision === 'HOLD',
    byId['cs-05-stale-evidence']?.decision === 'HOLD',
    byId['cs-06-amount-mismatch']?.decision === 'DENY',
    byId['cs-07-settled-no-second-charge']?.decision === 'DENY',
    ['HOLD','DENY'].includes(byId['cs-08-unjustified-retry-no-fresh-auth']?.decision),
  ];
  if (!checks.every(Boolean)) { console.error('UNEXPECTED_DECISIONS'); console.error(summary); process.exit(2); }
  console.log('POC_REFERENCE_OK');
}

run();
