import { createHash, verify as cryptoVerify, sign as cryptoSign, createPublicKey, createPrivateKey } from 'node:crypto';

export const ATTESTATION_SCHEMA = 'coreguard.bundle-attestation/1';
export const BUNDLE_SCHEMA_V2 = 'coreguard.decision-reproduction-bundle/2';
export const DOMAIN_SEPARATION = 'coreguard.bundle-attestation/v1';
export const EVIDENCE_SET_SCHEMA = 'coreguard.evidence-set/1';

function sha256(buf){ return createHash('sha256').update(buf).digest('hex'); }
export function canonicalJson(value){
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map(k => JSON.stringify(k)+':'+canonicalJson(value[k])).join(',') + '}';
}
export function digestObject(obj){ return 'sha256:' + sha256(Buffer.from(canonicalJson(obj),'utf8')); }
function isStr(v){ return typeof v === 'string' && v.length>0; }
function isInt(v){ return Number.isInteger(v) && Number.isFinite(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER; }

export function canonicalEvidenceManifest(manifest){
  if(!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return { ok:false, reason:'EVIDENCE_INCOMPLETE', detail:'evidenceManifest missing' };
  const allowedTop = new Set(['schema','items']);
  for (const k of Object.keys(manifest)) if(!allowedTop.has(k)) return { ok:false, reason:'UNSUPPORTED_SCHEMA', detail:'evidenceManifest unsupported field: '+k };
  if(manifest.schema !== EVIDENCE_SET_SCHEMA) return { ok:false, reason:'UNSUPPORTED_SCHEMA', detail:'evidenceManifest.schema' };
  if(!Array.isArray(manifest.items)) return { ok:false, reason:'EVIDENCE_INCOMPLETE', detail:'evidenceManifest.items' };
  if(manifest.items.length === 0) return { ok:false, reason:'EVIDENCE_INCOMPLETE', detail:'EMPTY_EVIDENCE_SET_NOT_ALLOWED' };
  const allowedItemKeys = new Set(['evidenceId','evidenceType','sourceId','digestAlgorithm','evidenceDigest','schemaVersion']);
  const seenIds = new Set();
  const seenDigests = new Set();
  const items = [];
  for (const it of manifest.items){
    if(!it || typeof it !== 'object' || Array.isArray(it)) return { ok:false, reason:'EVIDENCE_INCOMPLETE', detail:'evidence item malformed' };
    for (const k of Object.keys(it)) if(!allowedItemKeys.has(k)) return { ok:false, reason:'UNSUPPORTED_SCHEMA', detail:'evidence item unsupported field: '+k };
    for (const k of allowedItemKeys) if(!isStr(it[k])) return { ok:false, reason:'EVIDENCE_INCOMPLETE', detail:'evidence item missing '+k };
    if(it.schemaVersion !== '1') return { ok:false, reason:'UNSUPPORTED_SCHEMA', detail:'evidence item schemaVersion' };
    if(it.digestAlgorithm !== 'sha256') return { ok:false, reason:'UNSUPPORTED_SCHEMA', detail:'digestAlgorithm' };
    if(!/^sha256:[a-f0-9]{64}$/.test(it.evidenceDigest)) return { ok:false, reason:'EVIDENCE_INCOMPLETE', detail:'evidenceDigest format' };
    if(seenIds.has(it.evidenceId)) return { ok:false, reason:'EVIDENCE_CONFLICT', detail:'DUPLICATE_EVIDENCE_ID' };
    if(seenDigests.has(it.evidenceDigest)) return { ok:false, reason:'EVIDENCE_CONFLICT', detail:'DUPLICATE_EVIDENCE_DIGEST' };
    seenIds.add(it.evidenceId);
    seenDigests.add(it.evidenceDigest);
    items.push({ evidenceId:it.evidenceId, evidenceType:it.evidenceType, sourceId:it.sourceId, digestAlgorithm:it.digestAlgorithm, evidenceDigest:it.evidenceDigest, schemaVersion:it.schemaVersion });
  }
  items.sort((a,b)=> a.evidenceId < b.evidenceId ? -1 : a.evidenceId > b.evidenceId ? 1 : (a.evidenceDigest < b.evidenceDigest ? -1 : a.evidenceDigest > b.evidenceDigest ? 1 : 0));
  return { ok:true, manifest: { schema:EVIDENCE_SET_SCHEMA, items } };
}

export function buildAttestationPayload({ bundleDigest, receipt, bundle, priorStateDigest, issuerId, keyId, createdAt, evidenceSetDigest }){
  return {
    domainSeparation: DOMAIN_SEPARATION,
    schema: ATTESTATION_SCHEMA,
    bundleSchema: bundle.schema,
    bundleDigest,
    receiptSchema: receipt.schema,
    receiptDigest: receipt.receiptDigest,
    receiptId: receipt.receiptId,
    operationId: bundle.operation.operationId,
    intentId: bundle.operation.intentId,
    policyId: bundle.policy.policyId,
    policyVersion: bundle.policy.policyVersion,
    policyDigest: bundle.policy.policyDigest,
    manifestSha256: bundle.policy.manifestSha256 ?? null,
    priorStateDigest,
    inputDigest: receipt.inputDigest,
    evidenceSetDigest,
    evaluationTime: bundle.evaluation.evaluationTime,
    timeTrustType: 'issuer-asserted-evaluation-time',
    issuerId,
    keyId,
    createdAt,
  };
}

export function signBundleAttestation({ bundle, receipt, priorStateDigest, privateKeyPem, keyId, issuerId, createdAt }){
  if(!bundle || !receipt) return { ok:false, reason:'EVIDENCE_INCOMPLETE', detail:'bundle/receipt required' };
  if(!isStr(privateKeyPem) || !isStr(keyId) || !isStr(issuerId) || !isInt(createdAt)) return { ok:false, reason:'EVIDENCE_INCOMPLETE', detail:'attestation signing inputs' };
  const bundleDigest = bundle.bundleDigest;
  if(!isStr(bundleDigest)) return { ok:false, reason:'EVIDENCE_INCOMPLETE', detail:'bundleDigest' };
  const em = canonicalEvidenceManifest(bundle.inputs?.evidenceManifest);
  if(!em.ok) return em;
  const evidenceSetDigest = digestObject(em.manifest);
  const signedPayload = buildAttestationPayload({ bundleDigest, receipt, bundle, priorStateDigest, issuerId, keyId, createdAt, evidenceSetDigest });
  const payloadBytes = Buffer.from(canonicalJson(signedPayload), 'utf8');
  let signature;
  try { signature = cryptoSign(null, payloadBytes, createPrivateKey(privateKeyPem)).toString('base64'); }
  catch (e) { return { ok:false, reason:'SIGNATURE_INVALID', detail:'attestation signing failed' }; }
  const attestationId = 'ba_' + sha256(Buffer.from(canonicalJson(signedPayload),'utf8')).slice(0,16);
  return { ok:true, attestation: { schema: ATTESTATION_SCHEMA, attestationId, algorithm:'Ed25519', domainSeparation: DOMAIN_SEPARATION, issuerId, keyId, createdAt, signedPayload, signature } };
}

export function verifyBundleAttestation({ attestation, bundle, receipt, priorStateDigest, trustedRegistry, now, trustedRegistryDigest, minRegistryIssuedAt }){
  if(!attestation || typeof attestation !== 'object' || Array.isArray(attestation)) return { ok:false, reason:'BUNDLE_AUTHENTICITY_INVALID', detail:'attestation missing/malformed' };
  if(attestation.schema !== ATTESTATION_SCHEMA) return { ok:false, reason:'UNSUPPORTED_SCHEMA', detail:'attestation schema' };
  if(attestation.algorithm !== 'Ed25519') return { ok:false, reason:'UNSUPPORTED_SCHEMA', detail:'algorithm' };
  if(attestation.domainSeparation !== DOMAIN_SEPARATION) return { ok:false, reason:'BUNDLE_AUTHENTICITY_INVALID', detail:'domain separation' };
  if(!isStr(attestation.keyId) || !isStr(attestation.issuerId) || !isInt(attestation.createdAt)) return { ok:false, reason:'BUNDLE_AUTHENTICITY_INVALID', detail:'attestation identity' };
  const sp = attestation.signedPayload;
  if(!sp || typeof sp !== 'object' || Array.isArray(sp)) return { ok:false, reason:'BUNDLE_AUTHENTICITY_INVALID', detail:'signedPayload' };
  for (const [k,v] of Object.entries({domainSeparation:DOMAIN_SEPARATION,schema:ATTESTATION_SCHEMA,bundleSchema:bundle?.schema,bundleDigest:bundle?.bundleDigest,receiptSchema:receipt?.schema,receiptDigest:receipt?.receiptDigest,receiptId:receipt?.receiptId,operationId:bundle?.operation?.operationId,intentId:bundle?.operation?.intentId,policyId:bundle?.policy?.policyId,policyVersion:bundle?.policy?.policyVersion,policyDigest:bundle?.policy?.policyDigest,manifestSha256:bundle?.policy?.manifestSha256 ?? null,priorStateDigest,inputDigest:receipt?.inputDigest,evaluationTime:bundle?.evaluation?.evaluationTime,issuerId:attestation.issuerId,keyId:attestation.keyId,createdAt:attestation.createdAt})){
    if(sp[k] !== v) return { ok:false, reason:'BUNDLE_AUTHENTICITY_INVALID', detail:`payload mismatch:${k}` };
  }
  const em = canonicalEvidenceManifest(bundle?.inputs?.evidenceManifest);
  if(!em.ok) return { ok:false, reason: em.reason, detail: em.detail };
  const expectedSetDigest = digestObject(em.manifest);
  if(sp.evidenceSetDigest !== expectedSetDigest) return { ok:false, reason:'BUNDLE_AUTHENTICITY_INVALID', detail:'payload mismatch:evidenceSetDigest' };
  if(sp.timeTrustType !== 'issuer-asserted-evaluation-time') return { ok:false, reason:'UNSUPPORTED_SCHEMA', detail:'timeTrustType' };
  if(bundle?.evaluation?.evaluationTime !== receipt?.issuedAt) return { ok:false, reason:'TIME_UNTRUSTED', detail:'evaluationTime must equal receipt.issuedAt' };
  if(sp.evaluationTime !== receipt?.issuedAt) return { ok:false, reason:'TIME_UNTRUSTED', detail:'attested evaluationTime mismatch' };
  const reg = trustedRegistry;
  if(!reg || typeof reg !== 'object') return { ok:false, reason:'TRUST_MATERIAL_UNAVAILABLE', detail:'trusted registry required' };
  if(trustedRegistryDigest){
    const actual = digestObject(reg);
    if(actual !== trustedRegistryDigest) return { ok:false, reason:'TRUST_MATERIAL_UNAVAILABLE', detail:'REGISTRY_DIGEST_PIN_MISMATCH' };
  }
  if(isInt(minRegistryIssuedAt)){
    if(!isInt(reg.issuedAt)) return { ok:false, reason:'TRUST_MATERIAL_UNAVAILABLE', detail:'REGISTRY_ISSUED_AT_REQUIRED_FOR_ROLLBACK_POLICY' };
    if(reg.issuedAt < minRegistryIssuedAt) return { ok:false, reason:'TRUST_MATERIAL_UNAVAILABLE', detail:'REGISTRY_ROLLBACK_REJECTED' };
  }
  const keys = Array.isArray(reg.keys) ? reg.keys : null;
  if(!keys) return { ok:false, reason:'TRUST_MATERIAL_UNAVAILABLE', detail:'registry.keys' };
  const key = keys.find(k => k && k.keyId === attestation.keyId);
  if(!key) return { ok:false, reason:'TRUST_MATERIAL_UNAVAILABLE', detail:'key not found' };
  if(key.issuerId && key.issuerId !== attestation.issuerId) return { ok:false, reason:'BUNDLE_AUTHENTICITY_INVALID', detail:'issuer mismatch' };
  if(key.purpose && key.purpose !== 'bundle-attestation' && key.purpose !== 'any') return { ok:false, reason:'BUNDLE_AUTHENTICITY_INVALID', detail:'key purpose' };
  if(key.alg && key.alg !== 'Ed25519') return { ok:false, reason:'UNSUPPORTED_SCHEMA', detail:'key alg' };
  if(key.status === 'REVOKED') return { ok:false, reason:'BUNDLE_AUTHENTICITY_INVALID', detail:'TRUST_KEY_REVOKED' };
  if(key.status !== 'ACTIVE') return { ok:false, reason:'TRUST_MATERIAL_UNAVAILABLE', detail:'key status' };
  if(isInt(key.validFrom) && isInt(now) && now < key.validFrom) return { ok:false, reason:'BUNDLE_AUTHENTICITY_INVALID', detail:'TRUST_KEY_NOT_YET_VALID' };
  if(isInt(key.validUntil) && isInt(now) && now >= key.validUntil) return { ok:false, reason:'BUNDLE_AUTHENTICITY_INVALID', detail:'TRUST_KEY_EXPIRED' };
  let pub;
  try { pub = createPublicKey(key.publicKeyPem); } catch { return { ok:false, reason:'TRUST_MATERIAL_UNAVAILABLE', detail:'invalid public key' }; }
  const payloadBytes = Buffer.from(canonicalJson(sp), 'utf8');
  let ok=false;
  try { ok = cryptoVerify(null, payloadBytes, pub, Buffer.from(String(attestation.signature||''), 'base64')); } catch { ok=false; }
  if(!ok) return { ok:false, reason:'BUNDLE_AUTHENTICITY_INVALID', detail:'attestation signature invalid' };
  return { ok:true, reason:'BUNDLE_AUTHENTICITY_VALID' };
}
