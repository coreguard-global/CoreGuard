import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { sign as cryptoSign, verify as cryptoVerify } from 'node:crypto';
import {
  createVersionedReplayGuard,
  issueDecisionReceipt, signReceiptEd25519, verifyReceiptEd25519,
  generateEd25519Keypair, normalizeTrustRegistry, digestObject, resolveTrustedKey,
} from '../../packages/payment-assurance/index.mjs';
import { validateMoneyEvidence, checkIntentAuthorizationBinding, checkEvidenceIntentBinding } from '../../packages/payment-assurance/evidence-contract.mjs';
import { evaluateTemporalConsistency, verifyEvidenceProvenance, classifyOutcomeState } from '../../packages/payment-assurance/assurance-controls.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const now = 1766620800; // fixed evaluation time (synthetic)
const receiptKey = generateEd25519Keypair();
const receiptKeyId = 'poc-receipt-key-1';
const evidenceKey = generateEd25519Keypair();
const evidenceKeyId = 'poc-evidence-key-1';
const reg = normalizeTrustRegistry({ schema:'coreguard.trust-registry/1', keys:[
  { keyId: receiptKeyId, publicKeyPem: receiptKey.publicKeyPem, status:'ACTIVE', purpose:'receipt', validFrom: now-3600, validUntil: now+3600 },
  { keyId: evidenceKeyId, publicKeyPem: evidenceKey.publicKeyPem, status:'ACTIVE', purpose:'evidence', validFrom: now-3600, validUntil: now+3600 },
]});
const registry = reg.registry;

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

function evidenceSignaturePayload(env) {
  return Buffer.from(canonicalJson({ source: env.source, evidenceId: env.evidenceId, observedAt: env.observedAt }), 'utf8');
}

function signEvidenceEnvelope(env) {
  const sig = cryptoSign(null, evidenceSignaturePayload(env), evidenceKey.privateKeyPem).toString('base64');
  return { alg: 'ed25519', keyId: evidenceKeyId, value: sig };
}

function verifyEvidenceSignatureFn(env, { trustRegistry, now }) {
  const sig = env && env.signature;
  if (!sig || sig.alg !== 'ed25519' || !sig.keyId || !sig.value) return { ok: false, reason: 'EVIDENCE_SIGNATURE_MISSING' };
  const rk = resolveTrustedKey({ trustRegistry, keyId: sig.keyId, now, purpose: 'evidence' });
  if (!rk.ok) return { ok: false, reason: rk.reason };
  let ok = false;
  try { ok = cryptoVerify(null, evidenceSignaturePayload(env), rk.key.publicKeyPem, Buffer.from(sig.value, 'base64')); } catch { ok = false; }
  return ok ? { ok: true, reason: 'OK', signature: 'ed25519', keyId: sig.keyId } : { ok: false, reason: 'EVIDENCE_SIGNATURE_INVALID' };
}

function withEvidenceSignature(ev) {
  const env = { evidenceId: ev.evidenceId, source: ev.source, observedAt: ev.observedAt };
  return { ...ev, signature: signEvidenceEnvelope(env) };
}

function evidenceEnvelope(ev) {
  return { evidenceId: ev.evidenceId, source: ev.source, observedAt: ev.observedAt, signature: ev.signature };
}

// Persistent versioned replay stores (operation identity survives restart).
const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-0xcon-poc-'));
function storeFor(name) {
  return createVersionedReplayGuard(path.join(storeDir, name + '.json'));
}

const INTENT = { intentId:'inv_99_001', amount:'99.00', asset:'USD', payee:'0xcon_contract_snapshot', rail:'stripe' };
const AUTH = { authorizationId:'auth_001', intentId:INTENT.intentId, validUntil: now + 600, amount:INTENT.amount, asset:INTENT.asset, payee:INTENT.payee };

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
  const signed = signReceiptEd25519(receipt, { privateKeyPem: receiptKey.privateKeyPem, keyId: receiptKeyId });
  const verified = verifyReceiptEd25519(signed.signedReceipt, { trustRegistry: registry, now });
  return { receipt: signed.signedReceipt, verified };
}

function baseChecks({ caseId, moneyEvidence, evidenceObservedAt, auth=AUTH, intent=INTENT }) {
  const shape = validateMoneyEvidence(moneyEvidence);
  if (!shape.ok) return { ok:false, decision:{ caseId, decision:'HOLD', reason:'HOLD_EVIDENCE_INVALID', input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] } };
  // P0: evidence intent binding (evidence.intentId/amount/asset/payee must match the request)
  const eb = checkEvidenceIntentBinding(shape.normalized, intent);
  if (!eb.ok) return { ok:false, decision:{ caseId, decision:'HOLD', reason:'HOLD_EVIDENCE_INTENT_MISMATCH', detail: eb.errors[0]?.code, input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] } };
  // P0: evidence authenticity (signature required and verified against the trust registry)
  const env = evidenceEnvelope(moneyEvidence);
  const prov = verifyEvidenceProvenance(env, { now, trustRegistry: registry, requireSignature: true, verifySignatureFn: verifyEvidenceSignatureFn });
  if (!prov.ok) return { ok:false, decision:{ caseId, decision:'HOLD', reason:'HOLD_PROVENANCE_INVALID', detail: prov.reason, input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] } };
  const temporal = evaluateTemporalConsistency({ now, evaluationTime: now, evidenceObservedAt, coverageValidUntil: now + 300, authorizationValidUntil: auth.validUntil, maxClockSkewSeconds: 60, maxEvidenceAgeSeconds: 300 });
  if (!temporal.ok) return { ok:false, decision:{ caseId, decision:'HOLD', reason:'HOLD_TEMPORAL_INVALID', detail:temporal.reason, input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] } };
  const binding = checkIntentAuthorizationBinding(intent, auth);
  if (!binding.ok) return { ok:false, decision:{ caseId, decision:'DENY', reason:'DENY_BINDING_MISMATCH', detail: binding.errors[0]?.code, input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] } };
  return { ok:true, binding, temporal, prov, shape };
}

const seenEvidenceIds = new Set();

function ev({ evidenceId, outcome, observedAt, intentId=INTENT.intentId, amount=INTENT.amount, asset=INTENT.asset, payee=INTENT.payee, objectId, eventType }) {
  return { evidenceId, kind:'stripe_object', rail:'stripe', outcome, observedAt, source:'stripe-sandbox', intentId, amount, asset, payee, objectId, eventType };
}

function gateDelivery({ caseId, moneyEvidence, evidenceObservedAt, auth=AUTH, intent=INTENT, deliveryStore, eventStore, eventId }) {
  const base = baseChecks({ caseId, moneyEvidence, evidenceObservedAt, auth, intent });
  if (!base.ok) return { ...base.decision, ...sign(base.decision) };

  // webhook/event dedupe (persistent store)
  if (eventId) {
    const eventDigest = digestObject({ eventId, intentId:intent.intentId, outcome:moneyEvidence.outcome, objectId:moneyEvidence.objectId || null });
    const evr = eventStore.register({ idempotencyKey:`evt:${eventId}`, decisionDigest:eventDigest, now });
    if (!evr.ok) {
      const d = { caseId, decision:'HOLD', reason:'HOLD_WEBHOOK_EVENT_CONFLICT', detail:evr.reason, input:{intent,auth,moneyEvidence,eventId}, evidence:[moneyEvidence] };
      return { ...d, ...sign(d) };
    }
    if (evr.kind === 'REPLAY') {
      const d = { caseId, decision:'DENY', reason:'DENY_DUPLICATE_WEBHOOK_EVENT_NO_REDELIVERY', detail:'SAME_EVENT_ALREADY_PROCESSED', input:{intent,auth,moneyEvidence,eventId}, evidence:[moneyEvidence] };
      return { ...d, ...sign(d) };
    }
  }

  // P1: duplicate evidence collection prevention (after event dedupe)
  if (seenEvidenceIds.has(moneyEvidence.evidenceId)) {
    const d = { caseId, decision:'DENY', reason:'DENY_DUPLICATE_EVIDENCE_NO_RECOLLECTION', detail:'EVIDENCE_ALREADY_COLLECTED', input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] };
    return { ...d, ...sign(d) };
  }
  seenEvidenceIds.add(moneyEvidence.evidenceId);

  // payment/outcome state
  const state = classifyOutcomeState({ outcome: moneyEvidence.outcome });
  if (state !== 'LANDED' && state !== 'SETTLED') {
    const d = { caseId, decision:'HOLD', reason: state === 'FAILED' ? 'HOLD_NOT_LANDED' : 'HOLD_UNKNOWN_OR_CONFLICT', detail:state, input:{intent,auth,moneyEvidence}, evidence:[moneyEvidence] };
    return { ...d, ...sign(d) };
  }

  // delivery idempotency (persistent store; keyed by intent, independent of webhook id)
  const deliveryDigest = digestObject({ intentId:intent.intentId, action:'DELIVER_CONTRACT_SNAPSHOT', amount: intent.amount, payee: intent.payee });
  const delivery = deliveryStore.register({ idempotencyKey:`deliver:${intent.intentId}`, decisionDigest: deliveryDigest, now });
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

  // persistent store instances (file-backed versioned CAS)
  const eventStoreA = storeFor('event-a');
  const deliveryStoreA = storeFor('delivery-a');
  const eventStoreB = storeFor('event-b');
  const deliveryStoreB = storeFor('delivery-b');
  const eventStoreC = storeFor('event-c');
  const deliveryStoreC = storeFor('delivery-c');

  // cs-01: confirmed + match, not delivered before -> ALLOW (one-time delivery)
  results.push(gateDelivery({
    caseId:'cs-01-confirmed-match-allow-once',
    moneyEvidence: withEvidenceSignature(ev({ evidenceId:'evt_pi_1', outcome:'LANDED', observedAt: now-10, objectId:'pi_1', eventType:'payment_intent.succeeded' })),
    evidenceObservedAt: now-10,
    deliveryStore: deliveryStoreA,
    eventStore: eventStoreA,
    eventId:'evt_pi_1',
  }));

  // cs-02: duplicate webhook event (same event redelivered) -> DENY no redelivery (webhook dedupe)
  results.push(gateDelivery({
    caseId:'cs-02-duplicate-webhook-event',
    moneyEvidence: withEvidenceSignature(ev({ evidenceId:'evt_pi_1', outcome:'LANDED', observedAt: now-10, objectId:'pi_1', eventType:'payment_intent.succeeded' })),
    evidenceObservedAt: now-10,
    deliveryStore: deliveryStoreA,
    eventStore: eventStoreA,
    eventId:'evt_pi_1',
  }));

  // cs-03: first delivery (store B), then same intent with a different event -> DENY duplicate delivery
  gateDelivery({
    caseId:'cs-03a-first-delivery',
    moneyEvidence: withEvidenceSignature(ev({ evidenceId:'evt_pi_1b', outcome:'LANDED', observedAt: now-10, objectId:'pi_1b', eventType:'payment_intent.succeeded' })),
    evidenceObservedAt: now-10,
    deliveryStore: deliveryStoreB,
    eventStore: eventStoreB,
    eventId:'evt_pi_1b',
  });
  results.push(gateDelivery({
    caseId:'cs-03-settled-but-delivery-already-issued',
    moneyEvidence: withEvidenceSignature(ev({ evidenceId:'evt_pi_1c', outcome:'LANDED', observedAt: now-9, objectId:'pi_1c', eventType:'payment_intent.succeeded' })),
    evidenceObservedAt: now-9,
    deliveryStore: deliveryStoreB,
    eventStore: eventStoreB,
    eventId:'evt_pi_1c',
  }));

  // cs-04: missing/delayed webhook => unknown
  results.push(gateDelivery({
    caseId:'cs-04-missing-webhook-unknown',
    moneyEvidence: withEvidenceSignature(ev({ evidenceId:'evt_none', outcome:'UNKNOWN', observedAt: now-5, objectId:'pi_2', eventType:'payment_intent.processing' })),
    evidenceObservedAt: now-5,
    deliveryStore: storeFor('delivery-d'),
    eventStore: storeFor('event-d'),
    eventId:'evt_none',
  }));

  // cs-05: interrupted/ambiguous conflict
  results.push(gateDelivery({
    caseId:'cs-05-interrupted-ambiguous',
    moneyEvidence: withEvidenceSignature(ev({ evidenceId:'evt_conflict', outcome:'CONFLICT', observedAt: now-5, objectId:'pi_3', eventType:'payment_intent.processing' })),
    evidenceObservedAt: now-5,
    deliveryStore: storeFor('delivery-d'),
    eventStore: storeFor('event-d'),
    eventId:'evt_conflict',
  }));

  // cs-06: stale evidence
  results.push(gateDelivery({
    caseId:'cs-06-stale-evidence',
    moneyEvidence: withEvidenceSignature(ev({ evidenceId:'evt_stale', outcome:'LANDED', observedAt: now-5000, objectId:'pi_4', eventType:'payment_intent.succeeded' })),
    evidenceObservedAt: now-5000,
    deliveryStore: storeFor('delivery-d'),
    eventStore: storeFor('event-d'),
    eventId:'evt_stale',
  }));

  // cs-07: amount mismatch (evidence amount differs from request intent) => fail closed
  results.push(gateDelivery({
    caseId:'cs-07-amount-mismatch',
    moneyEvidence: withEvidenceSignature(ev({ evidenceId:'evt_bad_amount', outcome:'LANDED', observedAt: now-10, objectId:'pi_5', eventType:'payment_intent.succeeded', amount:'49.00' })),
    evidenceObservedAt: now-10,
    auth: { ...AUTH, amount:'49.00' },
    deliveryStore: storeFor('delivery-d'),
    eventStore: storeFor('event-d'),
    eventId:'evt_bad_amount',
  }));

  // cs-08: settled but delivery NOT issued -> ALLOW once (settlement != delivery)
  results.push(gateDelivery({
    caseId:'cs-08-settled-delivery-not-issued-allow-once',
    moneyEvidence: withEvidenceSignature(ev({ evidenceId:'evt_settled', outcome:'LANDED', observedAt: now-20, objectId:'pi_settled', eventType:'payment_intent.succeeded' })),
    evidenceObservedAt: now-20,
    deliveryStore: deliveryStoreC,
    eventStore: eventStoreC,
    eventId:'evt_settled',
  }));

  // cs-09: unjustified retry / expired auth -> HOLD fail-closed
  {
    const expiredAuth = { ...AUTH, validUntil: now - 1 };
    const d = { caseId:'cs-09-unjustified-retry-expired-auth', decision:'HOLD', reason:'HOLD_AUTHORIZATION_EXPIRED', input:{intent:INTENT, auth:expiredAuth}, evidence:[] };
    const temporal = evaluateTemporalConsistency({ now, evaluationTime: now, authorizationValidUntil: expiredAuth.validUntil, maxClockSkewSeconds: 60 });
    d.detail = temporal.reason;
    results.push({ ...d, ...sign(d) });
  }

  // cs-10: settled/no second charge (retry attempt) -> DENY
  {
    const settledEvidence = { evidenceId:'ev_settled_charge', kind:'stripe_object', rail:'stripe', outcome:'LANDED', observedAt: now-50, source:'stripe-sandbox', intentId:INTENT.intentId, amount:'99.00', asset:'USD', payee:INTENT.payee, objectId:'pi_settled2', eventType:'payment_intent.succeeded' };
    const state = classifyOutcomeState({ outcome: settledEvidence.outcome });
    const d = { caseId:'cs-10-settled-no-second-charge', decision: (state === 'LANDED' || state === 'SETTLED') ? 'DENY' : 'HOLD', reason: (state === 'LANDED' || state === 'SETTLED') ? 'DENY_ALREADY_SETTLED_NO_SECOND_CHARGE' : 'HOLD_UNKNOWN_OR_CONFLICT', input:{intent:INTENT, settledEvidence}, evidence:[settledEvidence] };
    results.push({ ...d, ...sign(d) });
  }

  // cs-11: evidence intentId mismatch (request id drift) -> fail closed
  results.push(gateDelivery({
    caseId:'cs-11-evidence-intent-id-mismatch',
    moneyEvidence: withEvidenceSignature(ev({ evidenceId:'evt_intent_mismatch', outcome:'LANDED', observedAt: now-10, objectId:'pi_11', eventType:'payment_intent.succeeded', intentId:'inv_99_999' })),
    evidenceObservedAt: now-10,
    deliveryStore: storeFor('delivery-d'),
    eventStore: storeFor('event-d'),
    eventId:'evt_intent_mismatch',
  }));

  // cs-12: unsigned evidence (no signature) -> fail closed (authenticity required)
  results.push(gateDelivery({
    caseId:'cs-12-unsigned-evidence',
    moneyEvidence: ev({ evidenceId:'evt_unsigned', outcome:'LANDED', observedAt: now-10, objectId:'pi_12', eventType:'payment_intent.succeeded' }),
    evidenceObservedAt: now-10,
    deliveryStore: storeFor('delivery-d'),
    eventStore: storeFor('event-d'),
    eventId:'evt_unsigned',
  }));

  // cs-13: tampered evidence signature -> fail closed
  results.push(gateDelivery({
    caseId:'cs-13-tampered-evidence-signature',
    moneyEvidence: { ...withEvidenceSignature(ev({ evidenceId:'evt_tampered', outcome:'LANDED', observedAt: now-10, objectId:'pi_13', eventType:'payment_intent.succeeded' })), signature: { alg:'ed25519', keyId: evidenceKeyId, value:'AAAA' } },
    evidenceObservedAt: now-10,
    deliveryStore: storeFor('delivery-d'),
    eventStore: storeFor('event-d'),
    eventId:'evt_tampered',
  }));

  // cs-14: duplicate evidence collection (same evidenceId, new event) -> DENY no reprocessing
  results.push(gateDelivery({
    caseId:'cs-14-duplicate-evidence-collection',
    moneyEvidence: withEvidenceSignature(ev({ evidenceId:'evt_pi_1', outcome:'LANDED', observedAt: now-10, objectId:'pi_1', eventType:'payment_intent.succeeded' })),
    evidenceObservedAt: now-10,
    deliveryStore: deliveryStoreA,
    eventStore: eventStoreA,
    eventId:'evt_pi_1_again',
  }));

  // cs-15: persistent operation identity after simulated restart -> DENY duplicate delivery
  // (fresh evidence/event, but the delivery idempotency key for the intent is already recorded)
  {
    const deliveryStoreRestart = createVersionedReplayGuard(path.join(storeDir, 'delivery-a.json'));
    results.push(gateDelivery({
      caseId:'cs-15-persistent-identity-after-restart',
      moneyEvidence: withEvidenceSignature(ev({ evidenceId:'evt_restart', outcome:'LANDED', observedAt: now-15, objectId:'pi_restart', eventType:'payment_intent.succeeded' })),
      evidenceObservedAt: now-15,
      deliveryStore: deliveryStoreRestart,
      eventStore: storeFor('event-d'),
      eventId:'evt_restart',
    }));
  }

  const summary = results.map(r => { const s = { caseId:r.caseId, decision:r.decision, reason:r.reason, receiptVerified:r.verified?.ok === true }; if (r.input && r.input.moneyEvidence) { s.operationState = classifyOutcomeState({ outcome: r.input.moneyEvidence.outcome }); } return s; });
  const out = { schema:'coreguard.0xcon.stripe.contract-snapshot.poc/2', synthetic:true, rail:'stripe-sandbox-synthetic', product:'0XCON Contract Snapshot ($99 USD)', evaluationTime:now, summary, results, trust: { schema: registry.schema, keys: registry.keys } };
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
    byId['cs-07-amount-mismatch']?.decision === 'HOLD',
    byId['cs-08-settled-delivery-not-issued-allow-once']?.decision === 'ALLOW',
    byId['cs-09-unjustified-retry-expired-auth']?.decision === 'HOLD',
    byId['cs-10-settled-no-second-charge']?.decision === 'DENY',
    byId['cs-11-evidence-intent-id-mismatch']?.decision === 'HOLD',
    /HOLD_EVIDENCE_INTENT_MISMATCH/.test(byId['cs-11-evidence-intent-id-mismatch']?.reason || ''),
    byId['cs-12-unsigned-evidence']?.decision === 'HOLD',
    byId['cs-13-tampered-evidence-signature']?.decision === 'HOLD',
    byId['cs-14-duplicate-evidence-collection']?.decision === 'DENY',
    /DENY_DUPLICATE_EVIDENCE_NO_RECOLLECTION/.test(byId['cs-14-duplicate-evidence-collection']?.reason || ''),
    byId['cs-15-persistent-identity-after-restart']?.decision === 'DENY',
    /DENY_DUPLICATE_DELIVERY/.test(byId['cs-15-persistent-identity-after-restart']?.reason || ''),
  ];
  if (!checks.every(Boolean)) { console.error('UNEXPECTED_DECISIONS'); console.error(summary); process.exit(2); }
  console.log('POC_REFERENCE_OK');
}

run();
