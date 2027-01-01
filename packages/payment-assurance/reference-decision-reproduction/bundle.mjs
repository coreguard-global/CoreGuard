import { canonicalJson, digestObject, BUNDLE_SCHEMA, POLICY_SCHEMA } from './verify.mjs';
import { BUNDLE_SCHEMA_V2, signBundleAttestation, digestObject as digestObject2, canonicalEvidenceManifest } from './attestation.mjs';

export function buildEvidenceManifest(items){
  const manifest = { schema:'coreguard.evidence-set/1', items };
  const c = canonicalEvidenceManifest(manifest);
  if(!c.ok) throw new Error(c.detail || c.reason);
  return c.manifest;
}

export function buildPolicySnapshot({ policyId='contract_snapshot_gate', policyVersion='1', manifestSha256=null, policyVersionTag='x402-payment-assurance/stripe-contract-snapshot-poc/2', rules={} } = {}){
  const body = {
    schema: POLICY_SCHEMA,
    policyId,
    policyVersion,
    manifestSha256,
    policyVersionTag,
    rules: {
      requireBinding: true,
      requireProvenance: true,
      failClosed: true,
      maxClockSkewSeconds: 60,
      maxEvidenceAgeSeconds: 300,
      ...rules,
    }
  };
  const policyDigest = digestObject(body);
  return { ...body, policyDigest };
}

export function buildBundle({ operation, evaluation, policy, trust, inputs, originalOutput }){
  const body = { schema: BUNDLE_SCHEMA, operation, evaluation, policy, trust, inputs, originalOutput };
  const bundleDigest = digestObject(body);
  const bundleId = 'drb_' + bundleDigest.slice('sha256:'.length, 'sha256:'.length + 16);
  return { ...body, bundleDigest, bundleId };
}

export function buildBundleV2({ operation, evaluation, policy, trust, inputs, originalOutput, attestation }){
  const priorStateDigest = digestObject2(inputs.priorState);
  const body = { schema: BUNDLE_SCHEMA_V2, operation, evaluation, policy, trust, inputs, originalOutput, priorStateDigest };
  const bundleDigest = digestObject2(body);
  const bundleId = 'drb_' + bundleDigest.slice('sha256:'.length, 'sha256:'.length + 16);
  const bundle = { ...body, bundleDigest, bundleId };
  if (attestation) bundle.attestation = attestation;
  return bundle;
}

export function buildAttestedBundleV2({ operation, evaluation, policy, trust, inputs, originalOutput, privateKeyPem, keyId, issuerId, createdAt }){
  const priorStateDigest = digestObject2(inputs.priorState);
  const base = buildBundleV2({ operation, evaluation, policy, trust, inputs, originalOutput });
  const receipt = originalOutput.receipt;
  const signed = signBundleAttestation({ bundle: base, receipt, priorStateDigest, privateKeyPem, keyId, issuerId, createdAt });
  if(!signed.ok) return signed;
  return { ok:true, bundle: { ...base, attestation: signed.attestation } };
}
