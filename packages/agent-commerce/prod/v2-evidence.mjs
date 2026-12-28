import { createHash, verify as cryptoVerify, createPublicKey } from 'node:crypto';

export const CG_EVIDENCE_CONTRACT = 'CG-EVIDENCE/1';
export const CG_EVIDENCE_CANON = 'JCS-CG/1';
export const CG_EVIDENCE_DIGEST = 'sha256';
export const SUPPORTED_SIGNATURE_ALGORITHMS = Object.freeze(['ed25519']);
export const ALLOWED_CONFIRM_OUTCOMES = Object.freeze(['EXTERNAL_SUCCESS_CONFIRMED', 'EXTERNAL_FAILURE_CONFIRMED']);

const BRAND = Symbol('coreguard.cg-evidence.verified-result');

function result(status, detail = {}) {
  return Object.freeze({ [BRAND]: true, contract: CG_EVIDENCE_CONTRACT, status, ...detail });
}
export function isVerifiedEvidenceResult(v) {
  return !!v && typeof v === 'object' && v[BRAND] === true && v.contract === CG_EVIDENCE_CONTRACT;
}

function canonicalize(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalize).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalize(value[k])).join(',') + '}';
}
export function digestPayload(payload) {
  return 'sha256:' + createHash('sha256').update(canonicalize(payload), 'utf8').digest('hex');
}

const REQUIRED = ['contract','canonicalization_version','evidence_id','tenant_id','operation_id','attempt_id','outbox_id','provider_id','provider_event_id','outcome','observed_at','payload_digest','signature_algorithm','key_id','signature','payload'];

export function verifyEvidenceEnvelope(envelope, ctx = {}) {
  // ctx: { tenantId, operation, attempt, outbox, trustAnchors, nowIso, maxAgeMs, seenProviderEventIds:Set|array, revokedEventIds?:Set|array }
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) return result('MISSING_REQUIRED_FIELD', { reason: 'envelope must be object' });
  for (const f of REQUIRED) {
    if (envelope[f] === undefined || envelope[f] === null || envelope[f] === '') return result('MISSING_REQUIRED_FIELD', { reason: `missing ${f}` });
  }
  if (envelope.contract !== CG_EVIDENCE_CONTRACT) return result('UNSUPPORTED_CONTRACT', { reason: 'unsupported contract' });
  if (envelope.canonicalization_version !== CG_EVIDENCE_CANON) return result('UNSUPPORTED_CONTRACT', { reason: 'unsupported canonicalization_version' });
  if (envelope.signature_algorithm !== 'ed25519') return result('UNSUPPORTED_CONTRACT', { reason: 'unsupported signature_algorithm' });
  if (!ALLOWED_CONFIRM_OUTCOMES.includes(envelope.outcome)) return result('INVALID_OUTCOME', { reason: 'outcome not allowed' });

  // identity binding to expected records
  const expectedTenant = ctx.tenantId ?? ctx.operation?.tenantId ?? ctx.outbox?.tenantId;
  if (expectedTenant && envelope.tenant_id !== expectedTenant) return result('IDENTITY_MISMATCH', { reason: 'tenant_id mismatch' });
  if (ctx.operation && (envelope.operation_id !== ctx.operation.opId || envelope.tenant_id !== ctx.operation.tenantId)) return result('IDENTITY_MISMATCH', { reason: 'operation mismatch' });
  if (ctx.attempt && (envelope.attempt_id !== ctx.attempt.attemptId || envelope.operation_id !== ctx.attempt.opId || envelope.tenant_id !== ctx.attempt.tenantId)) return result('IDENTITY_MISMATCH', { reason: 'attempt mismatch' });
  if (ctx.outbox && (envelope.outbox_id !== ctx.outbox.outboxId || envelope.attempt_id !== ctx.outbox.attemptId || envelope.operation_id !== ctx.outbox.opId || envelope.tenant_id !== ctx.outbox.tenantId)) return result('IDENTITY_MISMATCH', { reason: 'outbox mismatch' });
  if (ctx.expectedProviderId && envelope.provider_id !== ctx.expectedProviderId) return result('IDENTITY_MISMATCH', { reason: 'provider_id mismatch' });

  // freshness / clock
  const observed = Date.parse(envelope.observed_at);
  if (!Number.isFinite(observed)) return result('MISSING_REQUIRED_FIELD', { reason: 'observed_at invalid' });
  if (ctx.nowIso) {
    const now = Date.parse(ctx.nowIso);
    if (!Number.isFinite(now)) return result('UNKNOWN', { reason: 'nowIso invalid' });
    const maxAgeMs = typeof ctx.maxAgeMs === 'number' ? ctx.maxAgeMs : 5 * 60 * 1000;
    if (Math.abs(now - observed) > maxAgeMs) return result('STALE_EVIDENCE', { reason: 'observed_at outside freshness window' });
    if (observed > now + 60_000) return result('STALE_EVIDENCE', { reason: 'observed_at in future beyond skew' });
  } else {
    return result('UNKNOWN', { reason: 'clock anchor missing (nowIso required)' });
  }

  // replay
  const seen = ctx.seenProviderEventIds;
  const seenHas = (id) => {
    if (!seen) return false;
    if (seen instanceof Set) return seen.has(id);
    if (Array.isArray(seen)) return seen.includes(id);
    return false;
  };
  if (seenHas(envelope.provider_event_id)) return result('REPLAYED_EVIDENCE', { reason: 'provider_event_id already seen' });

  // trust anchor
  const anchors = ctx.trustAnchors || {};
  const anchor = anchors[envelope.key_id];
  if (!anchor) return result('UNTRUSTED_KEY', { reason: 'key_id not in trust anchors' });
  if (anchor.status === 'revoked') return result('REVOKED_KEY', { reason: 'key revoked' });
  if (anchor.providerId && anchor.providerId !== envelope.provider_id) return result('UNTRUSTED_KEY', { reason: 'key not bound to provider' });
  if (anchor.tenantId && anchor.tenantId !== envelope.tenant_id) return result('UNTRUSTED_KEY', { reason: 'key not bound to tenant' });
  if (anchor.algorithm && anchor.algorithm !== envelope.signature_algorithm) return result('UNSUPPORTED_CONTRACT', { reason: 'anchor algorithm mismatch' });
  if (anchor.notAfter && Date.parse(envelope.observed_at) > Date.parse(anchor.notAfter)) return result('REVOKED_KEY', { reason: 'key expired' });
  if (anchor.notBefore && Date.parse(envelope.observed_at) < Date.parse(anchor.notBefore)) return result('UNTRUSTED_KEY', { reason: 'key not yet valid' });

  // integrity
  const expectedDigest = digestPayload(envelope.payload);
  if (envelope.payload_digest !== expectedDigest) return result('DIGEST_MISMATCH', { reason: 'payload digest mismatch' });
  // payload binding to envelope identity (minimal semantic binding)
  const p = envelope.payload;
  if (!p || typeof p !== 'object') return result('INVALID_OUTCOME', { reason: 'payload must be object' });
  if (p.tenant_id !== envelope.tenant_id || p.operation_id !== envelope.operation_id || p.attempt_id !== envelope.attempt_id || p.outbox_id !== envelope.outbox_id || p.provider_id !== envelope.provider_id || p.provider_event_id !== envelope.provider_event_id || p.outcome !== envelope.outcome) {
    return result('IDENTITY_MISMATCH', { reason: 'payload does not bind to envelope identity/outcome' });
  }

  // authenticity
  try {
    const pub = createPublicKey(anchor.publicKeyPem);
    const ok = cryptoVerify(null, Buffer.from(expectedDigest, 'utf8'), pub, Buffer.from(envelope.signature, 'base64'));
    if (!ok) return result('INVALID_SIGNATURE', { reason: 'signature verification failed' });
  } catch (e) {
    return result('INVALID_SIGNATURE', { reason: 'signature verification error' });
  }

  return result('VERIFIED', {
    evidenceId: envelope.evidence_id,
    providerEventId: envelope.provider_event_id,
    outcome: envelope.outcome,
    tenantId: envelope.tenant_id,
    operationId: envelope.operation_id,
    attemptId: envelope.attempt_id,
    outboxId: envelope.outbox_id,
    providerId: envelope.provider_id,
    keyId: envelope.key_id,
    observedAt: envelope.observed_at,
    payloadDigest: envelope.payload_digest,
  });
}
