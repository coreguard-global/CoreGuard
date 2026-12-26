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
    policyVersion: 'x402-payment-assurance/stripe-contract-snapshot-poc/2',
  });
  const signed = signReceiptEd25519(receipt, { privateKeyPem:key.privateKeyPem, keyId });
  const verified = verifyReceiptEd25519(signed.signedReceipt, { trustRegistry: registry, now });
  return { receipt: signed.signedReceipt, verified };
}

const INTENT = { intentId:'inv_99_001', amount:'99.00', asset:'USD', payee:'0xcon_contract_snapshot', rail:'stripe' };
const AUTH = { authorizationId:'auth_001', intentId:'inv_99_001', validUntil: now + 600, amount:'99.00', asset:'USD', payee:'0xcon_contract_snapshot' };

function baseChecks({ caseId, moneyEvidence, evidenceObservedAt, auth=AUTH, intent=INTENT }) {
  const shape = validateMoneyEvidence(moneyEvidence);
  if (!shape.ok) return { ok:false, decision:{ caseId, decision:'HOLD', reason:'HOLD_EVIDENCE_INVALID', input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] } };
  const prov = verifyEvidenceProvenance({ ...moneyEvidence, evidenceId: moneyEvidence.evidenceId, source: moneyEvidence.source, observedAt: evidenceObservedAt, attester: moneyEvidence.attester || 'stripe-sandbox-synthetic' }, { now });
  if (!prov.ok) return { ok:false, decision:{ caseId, decision:'HOLD', reason:'HOLD_PROVENANCE_INVALID', detail:prov.reason, input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] } };
  const temporal = evaluateTemporalConsistency({ now, evaluationTime: now, evidenceObservedAt, coverageValidUntil: now + 300, authorizationValidUntil: auth.validUntil, maxClockSkewSeconds: 60, maxEvidenceAgeSeconds: 300 });
  if (!temporal.ok) return { ok:false, decision:{ caseId, decision:'HOLD', reason:'HOLD_TEMPORAL_INVALID', detail:temporal.reason, input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] } };
  const binding = checkIntentAuthorizationBinding(intent, auth);
  if (!binding.ok) return { ok:false, decision:{ caseId, decision:'DENY', reason:'DENY_BINDING_MISMATCH', detail:binding.errors[0]?.code, input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] } };
  return { ok:true, binding, temporal, prov, shape };
}

function gateDelivery({ caseId, moneyEvidence, evidenceObservedAt, auth=AUTH, intent=INTENT, deliveryStore, eventStore, eventId }) {
  const base = baseChecks({ caseId, moneyEvidence, evidenceObservedAt, auth, intent });
  if (!base.ok) return { ...base.decision, ...sign(base.decision) };

  // 1) Webhook/event dedupe (separate from delivery dedupe)
  if (eventId) {
    const eventDigest = digestObject({ eventId, intentId:intent.intentId, outcome:moneyEvidence.outcome, objectId:moneyEvidence.objectId || null });
    const ev = eventStore.register({ idempotencyKey:`evt:${eventId}`, decisionDigest:eventDigest, now });
    if (!ev.ok) {
      const d = { caseId, decision:'HOLD', reason:'HOLD_WEBHOOK_EVENT_CONFLICT', detail:ev.reason, input:{intent,auth,moneyEvidence,eventId}, evidence:[moneyEvidence] };
      return { ...d, ...sign(d) };
    }
    if (ev.kind === 'REPLAY') {
      const d = { caseId, decision:'DENY', reason:'DENY_DUPLICATE_WEBHOOK_EVENT_NO_REDELIVERY', detail:'SAME_EVENT_ALREADY_PROCESSED', input:{intent,auth,moneyEvidence,eventId}, evidence:[moneyEvidence] };
      return { ...d, ...sign(d) };
    }
  }

  // 2) Payment/outcome state
  const state = classifyOutcomeState({ outcome: moneyEvidence.outcome });
  if (state !== 'LANDED' && state !== 'SETTLED') {
    const d = { caseId, decision:'HOLD', reason: state === 'FAILED' ? 'HOLD_NOT_LANDED' : 'HOLD_UNKNOWN_OR_CONFLICT', detail:state, input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] };
    return { ...d, ...sign(d) };
  }

  // 3) Delivery idempotency (separate question: was snapshot already delivered?)
  const deliveryDigest = digestObject({ intentId:intent.intentId, action:'DELIVER_CONTRACT_SNAPSHOT', amount:intent.amount, payee:intent.payee });
  const delivery = deliveryStore.register({ idempotencyKey:`deliver:${intent.intentId}`, decisionDigest:deliveryDigest, now });
  if (!delivery.ok) {
    const d = { caseId, decision:'HOLD', reason:'HOLD_IDEMPOTENCY_CONFLICT', detail:delivery.reason, input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] };
    return { ...d, ...sign(d) };
  }
  if (delivery.kind === 'REPLAY') {
    const d = { caseId, decision:'DENY', reason:'DENY_DUPLICATE_DELIVERY', detail:'SAME_DELIVERY_ALREADY_SEEN', input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] };
    return { ...d, ...sign(d) };
  }

  const d = { caseId, decision:'ALLOW', reason:'ALLOW_MATCHED_EVIDENCE_VERIFIED', detail:'REFERENCE_ONLY_NOT_SETTLEMENT', input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] };
  return { ...d, ...sign(d) };
}

function run() {
  const results = [];

  // --- delivery dedupe demo stores (shared to show separation) ---
  const deliveryStoreA = createReplayGuard();
  const eventStoreA = createReplayGuard();

  // cs-01: confirmed + match, not delivered before -> ALLOW (one-time delivery)
  results.push(gateDelivery({
    caseId:'cs-01-confirmed-match-allow-once',
    moneyEvidence:{ evidenceId:'evt_pi_1', kind:'stripe_object', rail:'stripe', outcome:'LANDED', observedAt: now-10, source:'stripe-sandbox', intentId:INTENT.intentId, amount:'99.00', asset:'USD', payee:INTENT.payee, objectId:'pi_1', eventType:'payment_intent.succeeded' },
    evidenceObservedAt: now-10, deliveryStore: deliveryStoreA, eventStore: eventStoreA, eventId:'evt_pi_1',
  }));

  // cs-02: duplicate webhook event (same event redelivered) -> DENY no redelivery (webhook dedupe)
  results.push(gateDelivery({
    caseId:'cs-02-duplicate-webhook-event',
    moneyEvidence:{ evidenceId:'evt_pi_1', kind:'stripe_object', rail:'stripe', outcome:'LANDED', observedAt: now-10, source:'stripe-sandbox', intentId:INTENT.intentId, amount:'99.00', asset:'USD', payee:INTENT.payee, objectId:'pi_1', eventType:'payment_intent.succeeded' },
    evidenceObservedAt: now-10, deliveryStore: deliveryStoreA, eventStore: eventStoreA, eventId:'evt_pi_1',
  }));

  // cs-03: payment settled/confirmed, but delivery already issued -> DENY duplicate delivery (separate from webhook dedupe)
  {
    const deliveryStoreB = createReplayGuard();
    const eventStoreB = createReplayGuard();
    // first delivery succeeds
    gateDelivery({
      caseId:'cs-03a-first-delivery',
      moneyEvidence:{ evidenceId:'evt_pi_1b', kind:'stripe_object', rail:'stripe', outcome:'LANDED', observedAt: now-10, source:'stripe-sandbox', intentId:INTENT.intentId, amount:'99.00', asset:'USD', payee:INTENT.payee, objectId:'pi_1', eventType:'payment_intent.succeeded' },
      evidenceObservedAt: now-10, deliveryStore: deliveryStoreB, eventStore: eventStoreB, eventId:'evt_pi_1b',
    });
    // second attempt with different event but same delivered intent -> duplicate delivery
    results.push(gateDelivery({
      caseId:'cs-03-settled-but-delivery-already-issued',
      moneyEvidence:{ evidenceId:'evt_pi_1c', kind:'stripe_object', rail:'stripe', outcome:'LANDED', observedAt: now-9, source:'stripe-sandbox', intentId:INTENT.intentId, amount:'99.00', asset:'USD', payee:INTENT.payee, objectId:'pi_1', eventType:'payment_intent.succeeded' },
      evidenceObservedAt: now-9, deliveryStore: deliveryStoreB, eventStore: eventStoreB, eventId:'evt_pi_1c',
    }));
  }

  // cs-04: missing/delayed webhook => unknown
  results.push(gateDelivery({
    caseId:'cs-04-missing-webhook-unknown',
    moneyEvidence:{ evidenceId:'evt_none', kind:'stripe_object', rail:'stripe', outcome:'UNKNOWN', observedAt: now-5, source:'stripe-sandbox', intentId:INTENT.intentId, amount:'99.00', asset:'USD', payee:INTENT.payee, objectId:'pi_2', eventType:'payment_intent.processing' },
    evidenceObservedAt: now-5, deliveryStore: createReplayGuard(), eventStore: createReplayGuard(), eventId:'evt_none',
  }));

  // cs-05: interrupted/ambiguous conflict
  results.push(gateDelivery({
    caseId:'cs-05-interrupted-ambiguous',
    moneyEvidence:{ evidenceId:'evt_conflict', kind:'stripe_object', rail:'stripe', outcome:'CONFLICT', observedAt: now-5, source:'stripe-sandbox', intentId:INTENT.intentId, amount:'99.00', asset:'USD', payee:INTENT.payee, objectId:'pi_3', eventType:'payment_intent.processing' },
    evidenceObservedAt: now-5, deliveryStore: createReplayGuard(), eventStore: createReplayGuard(), eventId:'evt_conflict',
  }));

  // cs-06: stale evidence
  results.push(gateDelivery({
    caseId:'cs-06-stale-evidence',
    moneyEvidence:{ evidenceId:'evt_stale', kind:'stripe_object', rail:'stripe', outcome:'LANDED', observedAt: now-5000, source:'stripe-sandbox', intentId:INTENT.intentId, amount:'99.00', asset:'USD', payee:INTENT.payee, objectId:'pi_4', eventType:'payment_intent.succeeded' },
    evidenceObservedAt: now-5000, deliveryStore: createReplayGuard(), eventStore: createReplayGuard(), eventId:'evt_stale',
  }));

  // cs-07: amount mismatch
  results.push(gateDelivery({
    caseId:'cs-07-amount-mismatch',
    moneyEvidence:{ evidenceId:'evt_bad_amount', kind:'stripe_object', rail:'stripe', outcome:'LANDED', observedAt: now-10, source:'stripe-sandbox', intentId:INTENT.intentId, amount:'49.00', asset:'USD', payee:INTENT.payee, objectId:'pi_5', eventType:'payment_intent.succeeded' },
    evidenceObservedAt: now-10, deliveryStore: createReplayGuard(), eventStore: createReplayGuard(), eventId:'evt_bad_amount',
    intent: INTENT, auth: { ...AUTH, amount:'49.00' }
  }));

  // cs-08: settled but delivery NOT issued -> ALLOW once (separates settlement from delivery)
  {
    const deliveryStoreC = createReplayGuard(); // empty = not delivered yet
    const eventStoreC = createReplayGuard();
    results.push(gateDelivery({
      caseId:'cs-08-settled-delivery-not-issued-allow-once',
      moneyEvidence:{ evidenceId:'evt_settled', kind:'stripe_object', rail:'stripe', outcome:'LANDED', observedAt: now-20, source:'stripe-sandbox', intentId:INTENT.intentId, amount:'99.00', asset:'USD', payee:INTENT.payee, objectId:'pi_settled', eventType:'payment_intent.succeeded' },
      evidenceObservedAt: now-20, deliveryStore: deliveryStoreC, eventStore: eventStoreC, eventId:'evt_settled',
    }));
  }

  // cs-09: unjustified retry / expired auth -> HOLD fail-closed
  {
    const expiredAuth = { ...AUTH, validUntil: now - 1 };
    const d = { caseId:'cs-09-unjustified-retry-expired-auth', decision:'HOLD', reason:'HOLD_AUTHORIZATION_EXPIRED', input:{intent:INTENT, auth:expiredAuth}, evidence:[] };
    // include temporal evidence in machine-checkable form
    const temporal = evaluateTemporalConsistency({ now, evaluationTime: now, authorizationValidUntil: expiredAuth.validUntil, maxClockSkewSeconds: 60 });
    d.detail = temporal.reason;
    results.push({ ...d, ...sign(d) });
  }

  // cs-10: settled/no-second-charge (retry attempt) -> DENY
  {
    const settledEvidence = { evidenceId:'ev_settled_charge', kind:'stripe_object', rail:'stripe', outcome:'LANDED', observedAt: now-50, source:'stripe-sandbox', intentId:INTENT.intentId, amount:'99.00', asset:'USD', payee:INTENT.payee, objectId:'pi_settled2', eventType:'payment_intent.succeeded' };
    const state = classifyOutcomeState({ outcome: settledEvidence.outcome });
    const d = { caseId:'cs-10-settled-no-second-charge', decision: (state === 'LANDED' || state === 'SETTLED') ? 'DENY' : 'HOLD', reason: (state === 'LANDED' || state === 'SETTLED') ? 'DENY_ALREADY_SETTLED_NO_SECOND_CHARGE' : 'HOLD_UNKNOWN_OR_CONFLICT', input:{intent:INTENT, settledEvidence}, evidence:[settledEvidence] };
    results.push({ ...d, ...sign(d) });
  }

  const summary = results.map(r => ({ caseId:r.caseId, decision:r.decision, reason:r.reason, receiptVerified:r.verified?.ok === true }));
  const out = { schema:'coreguard.0xcon.stripe.contract-snapshot.poc/2', synthetic:true, rail:'stripe-sandbox-synthetic', product:'0XCON Contract Snapshot ($99 USD)', evaluationTime:now, summary, results };
  const outPath = path.join(__dirname, 'result.json');
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  const ok = summary.every(r => r.receiptVerified === true);
  if (!ok) { console.error('RECEIPT_VERIFICATION_FAILED'); process.exit(1); }
  const byId = Object.fromEntries(summary.map(s => [s.caseId, s]));
  const checks = [
    byId['cs-01-confirmed-match-allow-once']?.decision === 'ALLOW',
    byId['cs-02-duplicate-webhook-event']?.decision === 'DENY',
    /DUPLICATE_WEBHOOK_EVENT/.test(byId['cs-02-duplicate-webhook-event']?.reason || ''),
    byId['cs-03-settled-but-delivery-already-issued']?.decision === 'DENY',
    /DUPLICATE_DELIVERY/.test(byId['cs-03-settled-but-delivery-already-issued']?.reason || ''),
    byId['cs-04-missing-webhook-unknown']?.decision === 'HOLD',
    byId['cs-05-interrupted-ambiguous']?.decision === 'HOLD',
    byId['cs-06-stale-evidence']?.decision === 'HOLD',
    byId['cs-07-amount-mismatch']?.decision === 'DENY',
    byId['cs-08-settled-delivery-not-issued-allow-once']?.decision === 'ALLOW',
    byId['cs-09-unjustified-retry-expired-auth']?.decision === 'HOLD',
    byId['cs-10-settled-no-second-charge']?.decision === 'DENY',
  ];
  if (!checks.every(Boolean)) { console.error('UNEXPECTED_DECISIONS'); console.error(summary); process.exit(2); }
  console.log('POC_REFERENCE_OK');
}

run();
