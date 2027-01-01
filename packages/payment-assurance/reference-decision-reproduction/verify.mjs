#!/usr/bin/env node
/**
 * Independent Decision Reproduction Verifier (reference, synthetic-only)
 * - Does NOT import original SDK decision-making implementation.
 * - Uses Node crypto for SHA-256/Ed25519 only (shared cryptographic dependency).
 */
import fs from 'node:fs';
import { createHash, verify as cryptoVerify, createPublicKey } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseStrictJson } from './strict-json.mjs';
const RAW_VERIFIED = Symbol('coreguard.rawVerified');
import { verifyBundleAttestation, BUNDLE_SCHEMA_V2, ATTESTATION_SCHEMA, digestObject as digestObjectAtt } from './attestation.mjs';

export const BUNDLE_SCHEMA_V1 = 'coreguard.decision-reproduction-bundle/1';
export const BUNDLE_SCHEMA = BUNDLE_SCHEMA_V1; // legacy name
export const BUNDLE_SCHEMA_V2_NAME = BUNDLE_SCHEMA_V2;
export const RECEIPT_SCHEMA = 'coreguard.payment-assurance.receipt/1';
export const POLICY_SCHEMA = 'coreguard.decision-policy-snapshot/1';

function sha256(buf){ return createHash('sha256').update(buf).digest('hex'); }
export function canonicalJson(value){
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map(k => JSON.stringify(k)+':'+canonicalJson(value[k])).join(',') + '}';
}
export function digestObject(obj){ return 'sha256:' + sha256(Buffer.from(canonicalJson(obj),'utf8')); }
function isStr(v){ return typeof v === 'string' && v.length>0; }
function isInt(v){ return Number.isInteger(v) && Number.isFinite(v); }
function fail(code, detail={}, extra={}){ return { ok:false, code, ...extra, detail }; }

function normalizeTrustRegistry(registry){
  if (!registry || typeof registry !== 'object') return { ok:false, reason:'TRUST_MATERIAL_UNAVAILABLE' };
  const keys = Array.isArray(registry.keys) ? registry.keys : null;
  if (!keys) return { ok:false, reason:'TRUST_MATERIAL_UNAVAILABLE' };
  const out=[];
  for (const k of keys){
    if (!k || typeof k !== 'object' || !isStr(k.keyId) || !isStr(k.publicKeyPem) || !isStr(k.status)) return { ok:false, reason:'TRUST_MATERIAL_UNAVAILABLE' };
    if (!['ACTIVE','REVOKED'].includes(k.status)) return { ok:false, reason:'TRUST_MATERIAL_UNAVAILABLE' };
    if (k.validFrom !== undefined && !isInt(k.validFrom)) return { ok:false, reason:'TRUST_MATERIAL_UNAVAILABLE' };
    if (k.validUntil !== undefined && !isInt(k.validUntil)) return { ok:false, reason:'TRUST_MATERIAL_UNAVAILABLE' };
    out.push(k);
  }
  return { ok:true, registry:{ schema: registry.schema || 'coreguard.trust-registry/1', keys: out } };
}
function resolveTrustedKey({ trustRegistry, keyId, now, purpose='receipt' }){
  const norm = normalizeTrustRegistry(trustRegistry);
  if(!norm.ok) return norm;
  const k = norm.registry.keys.find(x=>x.keyId===keyId);
  if(!k) return { ok:false, reason:'TRUST_MATERIAL_UNAVAILABLE' };
  if(k.status==='REVOKED') return { ok:false, reason:'SIGNATURE_INVALID', detail:'TRUST_KEY_REVOKED' };
  if(k.purpose && k.purpose!==purpose && k.purpose!=='any') return { ok:false, reason:'SIGNATURE_INVALID', detail:'TRUST_KEY_PURPOSE_MISMATCH' };
  if(isInt(k.validFrom) && isInt(now) && now < k.validFrom) return { ok:false, reason:'SIGNATURE_INVALID', detail:'TRUST_KEY_NOT_YET_VALID' };
  if(isInt(k.validUntil) && isInt(now) && now >= k.validUntil) return { ok:false, reason:'SIGNATURE_INVALID', detail:'TRUST_KEY_EXPIRED' };
  try { createPublicKey(k.publicKeyPem); } catch { return { ok:false, reason:'TRUST_MATERIAL_UNAVAILABLE', detail:'TRUST_KEY_INVALID' }; }
  return { ok:true, key:k };
}

function verifyReceiptIntegrity(receipt){
  if(!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return { ok:false, reason:'RECEIPT_INVALID', detail:'receipt must be object' };
  const { receiptDigest, receiptId, signature, ...body } = receipt;
  if(!isStr(receiptDigest) || !/^sha256:[a-f0-9]{64}$/.test(receiptDigest)) return { ok:false, reason:'RECEIPT_INVALID', detail:'receiptDigest' };
  const recomputed = digestObject(body);
  if(recomputed !== receiptDigest) return { ok:false, reason:'RECEIPT_INVALID', detail:'RECEIPT_DIGEST_MISMATCH', recomputed };
  const expectedId = 'pa_' + receiptDigest.slice('sha256:'.length, 'sha256:'.length+16);
  if(receiptId !== expectedId) return { ok:false, reason:'RECEIPT_INVALID', detail:'RECEIPT_ID_MISMATCH' };
  if(body.schema !== RECEIPT_SCHEMA) return { ok:false, reason:'RECEIPT_INVALID', detail:'receipt schema' };
  return { ok:true, receiptDigest, receiptId, body };
}
function verifyReceiptSignature(signedReceipt, trustRegistry, now){
  if(!signedReceipt || typeof signedReceipt !== 'object') return { ok:false, reason:'RECEIPT_INVALID', detail:'signed receipt missing' };
  const integrity = verifyReceiptIntegrity(signedReceipt);
  if(!integrity.ok) return integrity;
  const sig = signedReceipt.signature;
  if(!sig || typeof sig !== 'object') return { ok:false, reason:'SIGNATURE_INVALID', detail:'missing signature' };
  if(sig.alg !== 'ed25519' || !isStr(sig.keyId) || !isStr(sig.value)) return { ok:false, reason:'SIGNATURE_INVALID', detail:'signature shape/alg' };
  const rk = resolveTrustedKey({ trustRegistry, keyId: sig.keyId, now, purpose:'receipt' });
  if(!rk.ok) return rk;
  const payload = Buffer.from(canonicalJson({ receiptDigest: signedReceipt.receiptDigest, receiptId: signedReceipt.receiptId }), 'utf8');
  let valid=false;
  try { valid = cryptoVerify(null, payload, rk.key.publicKeyPem, Buffer.from(sig.value,'base64')); } catch { valid=false; }
  if(!valid) return { ok:false, reason:'SIGNATURE_INVALID', detail:'ed25519 verify failed' };
  return { ok:true, keyId: sig.keyId };
}

const ALLOWED_BUNDLE_KEYS_V1 = new Set(['schema','bundleId','bundleDigest','operation','evaluation','policy','trust','inputs','originalOutput','environment','createdAt']);
const ALLOWED_BUNDLE_KEYS_V2 = new Set(['schema','bundleId','bundleDigest','operation','evaluation','policy','trust','inputs','originalOutput','environment','createdAt','attestation','priorStateDigest']);
function validateBundleShape(bundle){
  if(!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) return fail('UNSUPPORTED_SCHEMA','bundle must be object');
  const isV2 = bundle.schema === BUNDLE_SCHEMA_V2_NAME;
  const isV1 = bundle.schema === BUNDLE_SCHEMA_V1;
  if(!isV1 && !isV2) return fail('UNSUPPORTED_SCHEMA','bundle.schema');
  const allowed = isV2 ? ALLOWED_BUNDLE_KEYS_V2 : ALLOWED_BUNDLE_KEYS_V1;
  for (const k of Object.keys(bundle)) if(!allowed.has(k)) return fail('UNSUPPORTED_SCHEMA','unsupported field: '+k);
  for (const k of ['bundleId','bundleDigest','operation','evaluation','policy','trust','inputs','originalOutput']){
    if(!(k in bundle)) return fail('EVIDENCE_INCOMPLETE','missing ' + k);
  }
  if(!isStr(bundle.bundleId) || !isStr(bundle.bundleDigest)) return fail('EVIDENCE_INCOMPLETE','bundleId/bundleDigest');
  if(!/^sha256:[a-f0-9]{64}$/.test(bundle.bundleDigest)) return fail('UNSUPPORTED_SCHEMA','bundleDigest format');
  const op=bundle.operation, ev=bundle.evaluation, pol=bundle.policy, tr=bundle.trust, inp=bundle.inputs, out=bundle.originalOutput;
  if(!op || typeof op!=='object') return fail('EVIDENCE_INCOMPLETE','operation');
  if(!isStr(op.operationId) || !isStr(op.intentId)) return fail('EVIDENCE_INCOMPLETE','operation ids');
  if(!ev || typeof ev!=='object' || !isInt(ev.evaluationTime)) return fail('EVIDENCE_INCOMPLETE','evaluationTime');
  if(ev.timeSource !== 'caller-supplied') return fail('TIME_UNTRUSTED','timeSource must be caller-supplied');
  if(!pol || typeof pol!=='object') return fail('POLICY_UNAVAILABLE','policy');
  if(!isStr(pol.policyId) || !isStr(pol.policyVersion) || !isStr(pol.policyDigest)) return fail('POLICY_UNAVAILABLE','policy identity');
  if(!(pol.manifestSha256 === null || isStr(pol.manifestSha256))) return fail('POLICY_UNAVAILABLE','manifestSha256');
  if(pol.schema !== POLICY_SCHEMA) return fail('UNSUPPORTED_SCHEMA','policy.schema');
  if(!tr || typeof tr!=='object') return fail('TRUST_MATERIAL_UNAVAILABLE','trust');
  if(!inp || typeof inp!=='object') return fail('EVIDENCE_INCOMPLETE','inputs');
  if(!out || typeof out!=='object') return fail('EVIDENCE_INCOMPLETE','originalOutput');
  if(!out.receipt || typeof out.receipt!=='object') return fail('EVIDENCE_INCOMPLETE','originalOutput.receipt');
  if(bundle.schema === BUNDLE_SCHEMA_V2_NAME){
    if(!isStr(bundle.priorStateDigest)) return fail('EVIDENCE_INCOMPLETE','priorStateDigest');
    if(!inp.priorState || typeof inp.priorState !== 'object' || Array.isArray(inp.priorState)) return fail('EVIDENCE_INCOMPLETE','priorState');
    const psKeys = new Set(['eventRecords','deliveryRecords']);
    for (const k of Object.keys(inp.priorState)) if(!psKeys.has(k)) return fail('UNSUPPORTED_SCHEMA','priorState unsupported field: '+k);
    if(typeof inp.priorState.eventRecords !== 'object' || Array.isArray(inp.priorState.eventRecords) || inp.priorState.eventRecords===null) return fail('EVIDENCE_INCOMPLETE','eventRecords');
    if(typeof inp.priorState.deliveryRecords !== 'object' || Array.isArray(inp.priorState.deliveryRecords) || inp.priorState.deliveryRecords===null) return fail('EVIDENCE_INCOMPLETE','deliveryRecords');
    if(!bundle.attestation || typeof bundle.attestation !== 'object') return fail('BUNDLE_AUTHENTICITY_INVALID','attestation required for v2');
    if(!inp.evidenceManifest || typeof inp.evidenceManifest !== 'object') return fail('EVIDENCE_INCOMPLETE','evidenceManifest required for v2');
  }
  return { ok:true };
}

function verifyBundleDigest(bundle){
  const { bundleDigest, bundleId, attestation, ...body } = bundle;
  const recomputed = digestObject(body);
  if(recomputed !== bundleDigest) return fail('RECEIPT_INVALID','BUNDLE_DIGEST_MISMATCH',{recomputed});
  const expectedId = 'drb_' + bundleDigest.slice('sha256:'.length,'sha256:'.length+16);
  if(bundleId !== expectedId) return fail('RECEIPT_INVALID','BUNDLE_ID_MISMATCH',{expectedId});
  return { ok:true, bundleDigest };
}

function validatePolicy(policy){
  if(policy.policyId !== 'contract_snapshot_gate') return fail('POLICY_UNAVAILABLE','unsupported policyId');
  if(policy.policyVersion !== '1') return fail('UNSUPPORTED_SCHEMA','unsupported policyVersion');
  const { policyDigest, ...policyBody } = policy;
  const recomputed = digestObject(policyBody);
  if(recomputed !== policyDigest) return fail('POLICY_UNAVAILABLE','POLICY_DIGEST_MISMATCH',{recomputed});
  const r = policy.rules;
  if(!r || typeof r!=='object') return fail('POLICY_UNAVAILABLE','rules missing');
  if(r.requireBinding!==true || r.requireProvenance!==true || r.failClosed!==true) return fail('POLICY_UNAVAILABLE','rules incomplete');
  return { ok:true };
}

function validateIntentBinding(intent, auth){
  const errors=[];
  if(!intent || typeof intent!=='object') errors.push('INTENT_MISSING');
  if(!auth || typeof auth!=='object') errors.push('AUTH_MISSING');
  if(errors.length) return { ok:false, errors };
  for(const [k,src] of [['intentId',intent],['amount',intent],['asset',intent],['payee',intent]]) if(!isStr(src[k])) errors.push('INTENT_'+k.toUpperCase()+'_INVALID');
  for(const [k] of [['authorizationId'],['intentId'],['amount'],['asset'],['payee']]) if(!isStr(auth[k])) errors.push('AUTH_'+k.toUpperCase()+'_INVALID');
  if(!isInt(auth.validUntil)) errors.push('AUTH_VALIDUNTIL_INVALID');
  if(errors.length) return { ok:false, errors };
  if(intent.intentId !== auth.intentId) errors.push('BINDING_INTENT_MISMATCH');
  if(intent.amount !== auth.amount) errors.push('BINDING_AMOUNT_MISMATCH');
  if(intent.asset !== auth.asset) errors.push('BINDING_ASSET_MISMATCH');
  if(intent.payee !== auth.payee) errors.push('BINDING_PAYEE_MISMATCH');
  return { ok: errors.length===0, errors };
}

function validateMoneyEvidence(ev){
  if(!ev || typeof ev!=='object' || Array.isArray(ev)) return { ok:false, reason:'EVIDENCE_INCOMPLETE' };
  for(const k of ['evidenceId','kind','rail','outcome','source','intentId']) if(!isStr(ev[k])) return { ok:false, reason:'EVIDENCE_INCOMPLETE', field:k };
  if(!isInt(ev.observedAt)) return { ok:false, reason:'EVIDENCE_INCOMPLETE', field:'observedAt' };
  if(!['onchain_tx','stripe_object','attestation','synthetic'].includes(ev.kind)) return { ok:false, reason:'UNSUPPORTED_SCHEMA', field:'kind' };
  if(!['base','stripe','generic'].includes(ev.rail)) return { ok:false, reason:'UNSUPPORTED_SCHEMA', field:'rail' };
  if(!['LANDED','NOT_LANDED','UNKNOWN','CONFLICT','PENDING'].includes(ev.outcome)) return { ok:false, reason:'UNSUPPORTED_SCHEMA', field:'outcome' };
  if(ev.rail==='stripe' && !isStr(ev.objectId)) return { ok:false, reason:'EVIDENCE_INCOMPLETE', field:'objectId' };
  if(ev.rail==='base' && !isStr(ev.txHash)) return { ok:false, reason:'EVIDENCE_INCOMPLETE', field:'txHash' };
  return { ok:true };
}

function checkTemporal({ now, evaluationTime, evidenceObservedAt, authorizationValidUntil, maxClockSkewSeconds, maxEvidenceAgeSeconds }){
  if(!isInt(now) || !isInt(evaluationTime)) return { ok:false, reason:'TIME_UNTRUSTED', detail:'now/evaluationTime' };
  if(Math.abs(evaluationTime-now) > maxClockSkewSeconds) return { ok:false, reason:'TIME_UNTRUSTED', detail:'CLOCK_SKEW' };
  if(!isInt(evidenceObservedAt)) return { ok:false, reason:'TIME_UNTRUSTED', detail:'observedAt' };
  if(evidenceObservedAt > evaluationTime + maxClockSkewSeconds) return { ok:false, reason:'TIME_UNTRUSTED', detail:'EVIDENCE_FROM_FUTURE' };
  if(isInt(maxEvidenceAgeSeconds) && (evaluationTime - evidenceObservedAt) > maxEvidenceAgeSeconds) return { ok:false, reason:'HOLD', detail:'EVIDENCE_STALE' };
  if(!isInt(authorizationValidUntil)) return { ok:false, reason:'EVIDENCE_INCOMPLETE', detail:'authorizationValidUntil' };
  if(evaluationTime >= authorizationValidUntil) return { ok:false, reason:'HOLD', detail:'AUTHORIZATION_EXPIRED' };
  return { ok:true };
}

function digestEvidenceForReceipt(ev){
  // Receipt evidenceDigests in PoC are digestObject(evidence) for the evidence object passed.
  return digestObject(ev);
}

export function computeDecision(bundle){
  const inp = bundle.inputs || {};
  const pol = bundle.policy || {};
  const rules = pol.rules || {};
  const evTime = bundle.evaluation.evaluationTime;
  const now = bundle.evaluation.now !== undefined ? bundle.evaluation.now : evTime;
  const intent = inp.intent;
  const auth = inp.authorization;
  const moneyEvidence = inp.moneyEvidence;
  const prior = inp.priorState || { eventRecords:{}, deliveryRecords:{} };
  const eventId = inp.eventId || null;

  if(!moneyEvidence || typeof moneyEvidence!=='object') return { decision:'HOLD', reason:'HOLD_EVIDENCE_INCOMPLETE' };
  const shape = validateMoneyEvidence(moneyEvidence);
  if(!shape.ok) return { decision:'HOLD', reason:'HOLD_EVIDENCE_INVALID' };
  if(!isStr(inp.provenanceSource)) return { decision:'HOLD', reason:'HOLD_PROVENANCE_INVALID' };
  const temporal = checkTemporal({
    now, evaluationTime: evTime,
    evidenceObservedAt: moneyEvidence.observedAt,
    authorizationValidUntil: auth && auth.validUntil,
    maxClockSkewSeconds: rules.maxClockSkewSeconds ?? 60,
    maxEvidenceAgeSeconds: rules.maxEvidenceAgeSeconds ?? 300,
  });
  if(!temporal.ok) {
    if(temporal.detail==='AUTHORIZATION_EXPIRED') return { decision:'HOLD', reason:'HOLD_AUTHORIZATION_EXPIRED' };
    if(temporal.detail==='EVIDENCE_STALE') return { decision:'HOLD', reason:'HOLD_TEMPORAL_INVALID' };
    if(temporal.reason==='TIME_UNTRUSTED') return { decision:'HOLD', reason:'HOLD_TEMPORAL_INVALID' };
    return { decision:'HOLD', reason:'HOLD_EVIDENCE_INCOMPLETE' };
  }
  const bind = validateIntentBinding(intent, auth);
  if(!bind.ok) return { decision:'DENY', reason:'DENY_BINDING_MISMATCH' };
  // Intent/evidence cross binding
  if(isStr(moneyEvidence.intentId) && moneyEvidence.intentId !== intent.intentId) return { decision:'DENY', reason:'DENY_BINDING_MISMATCH' };
  if(isStr(moneyEvidence.amount) && moneyEvidence.amount !== intent.amount) return { decision:'DENY', reason:'DENY_BINDING_MISMATCH' };
  if(isStr(moneyEvidence.asset) && moneyEvidence.asset !== intent.asset) return { decision:'DENY', reason:'DENY_BINDING_MISMATCH' };
  if(isStr(moneyEvidence.payee) && moneyEvidence.payee !== intent.payee) return { decision:'DENY', reason:'DENY_BINDING_MISMATCH' };

  // event dedupe
  if(eventId){
    if(!isStr(eventId)) return { decision:'HOLD', reason:'HOLD_EVIDENCE_INVALID' };
    const eventKey = 'evt:' + eventId;
    const eventDigest = digestObject({ eventId, intentId:intent.intentId, outcome:moneyEvidence.outcome, objectId:moneyEvidence.objectId || null });
    const prev = (prior.eventRecords||{})[eventKey];
    if(prev){
      if(prev.decisionDigest !== eventDigest) return { decision:'HOLD', reason:'HOLD_WEBHOOK_EVENT_CONFLICT' };
      return { decision:'DENY', reason:'DENY_DUPLICATE_WEBHOOK_EVENT_NO_REDELIVERY' };
    }
    // new event: fall through (do not mutate prior; snapshot is input)
  }

  if(moneyEvidence.outcome !== 'LANDED' && moneyEvidence.outcome !== 'SETTLED') {
    return { decision:'HOLD', reason: moneyEvidence.outcome === 'NOT_LANDED' ? 'HOLD_NOT_LANDED' : 'HOLD_UNKNOWN_OR_CONFLICT' };
  }

  const deliveryKey = 'deliver:' + intent.intentId;
  const deliveryDigest = digestObject({ intentId:intent.intentId, action:'DELIVER_CONTRACT_SNAPSHOT', amount:intent.amount, payee:intent.payee });
  const prevDelivery = (prior.deliveryRecords||{})[deliveryKey];
  if(prevDelivery){
    if(prevDelivery.decisionDigest !== deliveryDigest) return { decision:'HOLD', reason:'HOLD_IDEMPOTENCY_CONFLICT' };
    return { decision:'DENY', reason:'DENY_DUPLICATE_DELIVERY' };
  }

  return { decision:'ALLOW', reason:'ALLOW_MATCHED_EVIDENCE_VERIFIED' };
}

export function verifyBundle(bundle, { trustRegistry, trustedRegistry, now, trustedRegistryDigest, minRegistryIssuedAt } = {}, _internal) {
  // Security: v2 authenticity verification requires raw-byte strict parsing.
  // Do not trust caller-supplied flags/objects as proof of strict parsing.
  if(bundle && typeof bundle === 'object' && bundle.schema === BUNDLE_SCHEMA_V2_NAME && _internal !== RAW_VERIFIED){
    return { code:'BUNDLE_AUTHENTICITY_INVALID', ok:false, receiptValid:false, signatureValid:false, attestationValid:false, authenticityValid:false, policyValid:false, inputsValid:false, match:false, errors:['RAW_BYTES_REQUIRED_FOR_V2_AUTHENTICITY'] };
  }
  const shape = validateBundleShape(bundle);
  if(!shape.ok) return { code: shape.code, ok:false, receiptValid:false, signatureValid:false, attestationValid:false, authenticityValid:false, policyValid:false, inputsValid:false, match:false, errors:[shape.detail] };
  const bd = verifyBundleDigest(bundle);
  if(!bd.ok) return { code: bd.code, ok:false, receiptValid:false, signatureValid:false, attestationValid:false, authenticityValid:false, policyValid:false, inputsValid:false, match:false, errors:[bd.detail] };

  const receipt = bundle.originalOutput.receipt;
  const rint = verifyReceiptIntegrity(receipt);
  if(!rint.ok) return { code: rint.reason || 'RECEIPT_INVALID', ok:false, receiptValid:false, signatureValid:false, attestationValid:false, authenticityValid:false, policyValid:false, inputsValid:false, match:false, errors:[rint.detail] };

  // bind receipt to bundle
  if(bundle.originalOutput.receiptDigest && bundle.originalOutput.receiptDigest !== receipt.receiptDigest) {
    return { code:'RECEIPT_INVALID', ok:false, receiptValid:false, signatureValid:false, attestationValid:false, authenticityValid:false, policyValid:false, inputsValid:false, match:false, errors:['BUNDLE_RECEIPT_DIGEST_MISMATCH'] };
  }
  // verify policy
  const pol = validatePolicy(bundle.policy);
  if(!pol.ok) return { code: pol.code, ok:false, receiptValid:true, signatureValid:false, attestationValid:false, authenticityValid:false, policyValid:false, inputsValid:false, match:false, errors:[pol.detail || pol.reason] };
  if(bundle.policy.manifestSha256 !== receipt.manifestSha256 && !(bundle.policy.manifestSha256===null && receipt.manifestSha256===null)) {
    return { code:'POLICY_UNAVAILABLE', ok:false, receiptValid:true, signatureValid:false, attestationValid:false, authenticityValid:false, policyValid:false, inputsValid:false, match:false, errors:['MANIFEST_MISMATCH'] };
  }
  if(isStr(receipt.policyVersion) && bundle.policy.policyVersionTag && receipt.policyVersion !== bundle.policy.policyVersionTag) {
    return { code:'POLICY_UNAVAILABLE', ok:false, receiptValid:true, signatureValid:false, attestationValid:false, authenticityValid:false, policyValid:false, inputsValid:false, match:false, errors:['POLICY_VERSION_TAG_MISMATCH'] };
  }
  // evaluation time binding (v2 hard requirement; also enforced for v1 integrity checks when present)
  if(bundle.evaluation.evaluationTime !== receipt.issuedAt) {
    return { code:'TIME_UNTRUSTED', ok:false, receiptValid:true, signatureValid:false, attestationValid:false, authenticityValid:false, policyValid:true, inputsValid:false, match:false, errors:['EVALUATION_TIME_MUST_EQUAL_RECEIPT_ISSUED_AT'] };
  }

  // signature/trust (receipt)
  const reg = trustedRegistry || trustRegistry || bundle.trust.trustRegistry;
  if(!reg) return { code:'TRUST_MATERIAL_UNAVAILABLE', ok:false, receiptValid:true, signatureValid:false, attestationValid:false, authenticityValid:false, policyValid:true, inputsValid:false, match:false, errors:['trust registry missing'] };
  const sig = verifyReceiptSignature(receipt, reg, bundle.evaluation.evaluationTime);
  if(!sig.ok) return { code: sig.reason, ok:false, receiptValid:true, signatureValid:false, attestationValid:false, authenticityValid:false, policyValid:true, inputsValid:false, match:false, errors:[sig.detail || sig.reason] };

  // attestation (required for v2 authenticity-verified result)
  let attestationValid = false;
  let authenticityValid = false;
  if(bundle.schema === BUNDLE_SCHEMA_V2_NAME){
    const priorStateDigest = digestObject(bundle.inputs.priorState);
    if(priorStateDigest !== bundle.priorStateDigest) {
      return { code:'EVIDENCE_CONFLICT', ok:false, receiptValid:true, signatureValid:true, attestationValid:false, authenticityValid:false, policyValid:true, inputsValid:false, match:false, errors:['PRIOR_STATE_DIGEST_MISMATCH'] };
    }
    const attReg = trustedRegistry || trustRegistry; // must be explicitly supplied for trust; do not accept self-asserted bundle trust as anchor
    if(!trustedRegistry && !trustRegistry) {
      return { code:'TRUST_MATERIAL_UNAVAILABLE', ok:false, receiptValid:true, signatureValid:true, attestationValid:false, authenticityValid:false, policyValid:true, inputsValid:false, match:false, errors:['trusted registry required for attestation'] };
    }
    const att = verifyBundleAttestation({ attestation: bundle.attestation, bundle, receipt, priorStateDigest, trustedRegistry: attReg, now: now ?? bundle.evaluation.evaluationTime, trustedRegistryDigest, minRegistryIssuedAt });
    if(!att.ok) return { code: att.reason, ok:false, receiptValid:true, signatureValid:true, attestationValid:false, authenticityValid:false, policyValid:true, inputsValid:false, match:false, errors:[att.detail || att.reason] };
    attestationValid = true;
    authenticityValid = true;
  }

  // input integrity
  const inp = bundle.inputs;
  if(!isStr(inp.provenanceSource)) return { code:'EVIDENCE_INCOMPLETE', ok:false, receiptValid:true, signatureValid:true, attestationValid, authenticityValid, policyValid:true, inputsValid:false, match:false, errors:['provenanceSource missing'] };
  const me = inp.moneyEvidence;
  const meShape = validateMoneyEvidence(me);
  if(!meShape.ok) return { code: meShape.reason, ok:false, receiptValid:true, signatureValid:true, attestationValid, authenticityValid, policyValid:true, inputsValid:false, match:false, errors:[meShape.field || meShape.reason] };
  // evidence digest binding if provided
  if(isStr(inp.moneyEvidenceDigest)){
    const recomputed = digestEvidenceForReceipt(me);
    if(recomputed !== inp.moneyEvidenceDigest) return { code:'EVIDENCE_CONFLICT', ok:false, receiptValid:true, signatureValid:true, attestationValid, authenticityValid, policyValid:true, inputsValid:false, match:false, errors:['MONEY_EVIDENCE_DIGEST_MISMATCH'] };
  }
  // receipt evidenceDigests binding
  if(Array.isArray(receipt.evidenceDigests) && receipt.evidenceDigests.length>0){
    const recomputed = digestEvidenceForReceipt(me);
    if(!receipt.evidenceDigests.includes(recomputed)) return { code:'EVIDENCE_CONFLICT', ok:false, receiptValid:true, signatureValid:true, attestationValid, authenticityValid, policyValid:true, inputsValid:false, match:false, errors:['RECEIPT_EVIDENCE_DIGEST_MISMATCH'] };
    // reject ambiguous duplicate/non-string evidence digest entries
    const seen = new Set();
    for (const d of receipt.evidenceDigests){
      if(typeof d !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(d)) return { code:'EVIDENCE_CONFLICT', ok:false, receiptValid:true, signatureValid:true, attestationValid, authenticityValid, policyValid:true, inputsValid:false, match:false, errors:['EVIDENCE_DIGEST_FORMAT_INVALID'] };
      if(seen.has(d)) return { code:'EVIDENCE_CONFLICT', ok:false, receiptValid:true, signatureValid:true, attestationValid, authenticityValid, policyValid:true, inputsValid:false, match:false, errors:['DUPLICATE_EVIDENCE_DIGEST'] };
      seen.add(d);
    }
  }
  if(bundle.schema === BUNDLE_SCHEMA_V2_NAME){
    const em = bundle.inputs.evidenceManifest;
    const items = Array.isArray(em?.items) ? em.items : [];
    const recomputed = digestEvidenceForReceipt(me);
    const found = items.find(it => it && it.evidenceDigest === recomputed);
    if(!found) return { code:'EVIDENCE_CONFLICT', ok:false, receiptValid:true, signatureValid:true, attestationValid, authenticityValid, policyValid:true, inputsValid:false, match:false, errors:['EVIDENCE_MANIFEST_MISSING_DECISION_EVIDENCE'] };
    // ensure manifest covers receipt evidence digests exactly (no extras/missing)
    const manifestDigests = items.map(it=>it.evidenceDigest).slice().sort();
    const receiptDigests = Array.isArray(receipt.evidenceDigests) ? receipt.evidenceDigests.slice().sort() : [];
    if(JSON.stringify(manifestDigests) !== JSON.stringify(receiptDigests)) return { code:'EVIDENCE_CONFLICT', ok:false, receiptValid:true, signatureValid:true, attestationValid, authenticityValid, policyValid:true, inputsValid:false, match:false, errors:['EVIDENCE_MANIFEST_RECEIPT_SET_MISMATCH'] };
  }
  // operation binding
  if(inp.inputForDigest && typeof inp.inputForDigest === 'object'){
    if(inp.inputForDigest.operationId !== bundle.operation.operationId) return { code:'EVIDENCE_CONFLICT', ok:false, receiptValid:true, signatureValid:true, attestationValid, authenticityValid, policyValid:true, inputsValid:false, match:false, errors:['OPERATION_ID_MISMATCH'] };
    if(inp.inputForDigest.intentId && inp.inputForDigest.intentId !== bundle.operation.intentId) return { code:'EVIDENCE_CONFLICT', ok:false, receiptValid:true, signatureValid:true, attestationValid, authenticityValid, policyValid:true, inputsValid:false, match:false, errors:['INTENT_ID_MISMATCH'] };
  }
  // inputDigest binding
  if(isStr(receipt.inputDigest)){
    const recomputed = digestObject(inp.inputForDigest || { intent: inp.intent, authorization: inp.authorization, moneyEvidence: inp.moneyEvidence, eventId: inp.eventId || null, operationId: bundle.operation.operationId });
    if(recomputed !== receipt.inputDigest) return { code:'EVIDENCE_CONFLICT', ok:false, receiptValid:true, signatureValid:true, attestationValid, authenticityValid, policyValid:true, inputsValid:false, match:false, errors:['INPUT_DIGEST_MISMATCH'] };
  }

  // recompute
  const reproduced = computeDecision(bundle);
  const match = reproduced.decision === receipt.decision && reproduced.reason === receipt.reason;
  const base = { receiptValid:true, signatureValid:true, attestationValid, authenticityValid, policyValid:true, inputsValid:true, originalDecision: receipt.decision, originalReason: receipt.reason, reproducedDecision: reproduced.decision, reproducedReason: reproduced.reason };
  if(match) {
    if(bundle.schema === BUNDLE_SCHEMA_V2_NAME && !authenticityValid) {
      return { code:'BUNDLE_AUTHENTICITY_INVALID', ok:false, ...base, match:true, errors:['ATTESTATION_NOT_VALID'] };
    }
    // v1 bundles: reproduction can match but authenticity is NOT verified by attestation
    if(bundle.schema === BUNDLE_SCHEMA_V1) {
      return { code:'REPRODUCED_MATCH', ok:true, ...base, authenticityStatus:'NOT_VERIFIED_V1_INTEGRITY_ONLY', match:true, errors:[] };
    }
    return { code:'REPRODUCED_MATCH', ok:true, ...base, match:true, errors:[] };
  }
  return { code:'REPRODUCED_MISMATCH', ok:false, ...base, match:false, errors:['DECISION_OR_REASON_MISMATCH'] };
}

export function verifyBundleFromJson(rawJson, options = {}){
  const text = typeof rawJson === 'string' ? rawJson : Buffer.from(rawJson).toString('utf8');
  const parsed = parseStrictJson(text);
  if(!parsed.ok) return { code: parsed.reason, ok:false, receiptValid:false, signatureValid:false, attestationValid:false, authenticityValid:false, policyValid:false, inputsValid:false, match:false, errors:[parsed.detail] };
  return verifyBundle(parsed.value, options, RAW_VERIFIED);
}

function main(){
  const args = process.argv.slice(2);
  const bundlePath = args[0];
  const regIdx = args.indexOf('--trust-registry');
  const regPath = regIdx>=0 ? args[regIdx+1] : null;
  if(!bundlePath){
    console.error('Usage: node verify.mjs <bundle.json> [--trust-registry <registry.json>]');
    process.exit(2);
  }
  const raw = fs.readFileSync(bundlePath,'utf8');
  const parsed = parseStrictJson(raw);
  if(!parsed.ok){ console.log(JSON.stringify({code:parsed.reason, ok:false, errors:[parsed.detail]})); process.exit(1); }
  const bundle = parsed.value;
  let trustRegistry;
  if(regPath){
    const regRaw = fs.readFileSync(regPath,'utf8');
    const regParsed = parseStrictJson(regRaw);
    if(!regParsed.ok){ console.log(JSON.stringify({code:'TRUST_MATERIAL_UNAVAILABLE', ok:false, errors:[regParsed.detail]})); process.exit(1); }
    trustRegistry = regParsed.value;
  }
  const result = verifyBundle(bundle, { trustRegistry, trustedRegistry: trustRegistry }, RAW_VERIFIED);
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
