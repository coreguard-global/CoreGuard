import test from 'node:test';
import assert from 'node:assert/strict';
import { generateEd25519Keypair, issueDecisionReceipt, signReceiptEd25519, digestObject } from '../../packages/payment-assurance/index.mjs';
import { buildPolicySnapshot, buildAttestedBundleV2, buildBundleV2, buildEvidenceManifest } from '../../packages/payment-assurance/reference-decision-reproduction/bundle.mjs';
import { verifyBundleFromJson } from '../../packages/payment-assurance/reference-decision-reproduction/verify.mjs';

function makeBase(){
  const issuer = generateEd25519Keypair();
  const trustRegistry = { schema:'coreguard.trust-registry/2', registryId:'reg-1', keys:[{ keyId:'k1', issuerId:'issuer-1', purpose:'any', alg:'Ed25519', status:'ACTIVE', validFrom:0, validUntil:2000, publicKeyPem: issuer.publicKeyPem }] };
  const evaluationTime = 1000;
  const intent = { intentId:'inv_1', amount:'99.00', asset:'USD', payee:'merchant_1', rail:'stripe' };
  const authorization = { authorizationId:'auth_1', intentId:'inv_1', amount:'99.00', asset:'USD', payee:'merchant_1', validUntil: 1600 };
  const moneyEvidence = { evidenceId:'evt_1', kind:'stripe_object', rail:'stripe', outcome:'LANDED', observedAt: 990, source:'stripe-sandbox', intentId:'inv_1', amount:'99.00', asset:'USD', payee:'merchant_1', objectId:'pi_1', eventType:'payment_intent.succeeded' };
  const evidenceManifest = buildEvidenceManifest([{ evidenceId:'e1', evidenceType:'stripe_object', sourceId:'stripe-sandbox', digestAlgorithm:'sha256', evidenceDigest:digestObject(moneyEvidence), schemaVersion:'1' }]);
  const inputs = { intent, authorization, moneyEvidence, eventId:'evt_1', provenanceSource:'stripe-sandbox', inputForDigest:{ intent, authorization, moneyEvidence, eventId:'evt_1', operationId:'op_1' }, priorState:{ eventRecords:{}, deliveryRecords:{} }, evidenceManifest };
  const policy = buildPolicySnapshot({ manifestSha256:null, policyVersionTag:'x402-payment-assurance/stripe-contract-snapshot-poc/2' });
  const operation = { operationId:'op_1', intentId:'inv_1' };
  const receipt = issueDecisionReceipt({ evaluationTime, caseId:'cs-01', decision:'ALLOW', reason:'ALLOW_MATCHED_EVIDENCE_VERIFIED', inputDigest:digestObject(inputs.inputForDigest), evidenceDigests:[digestObject(moneyEvidence)], policyVersion:policy.policyVersionTag, manifestSha256:policy.manifestSha256 });
  const signed = signReceiptEd25519(receipt, { privateKeyPem: issuer.privateKeyPem, keyId:'k1' }).signedReceipt;
  const built = buildAttestedBundleV2({ operation, evaluation:{ evaluationTime, now:evaluationTime, timeSource:'caller-supplied' }, policy, trust:{ trustRegistryRef:'out-of-band' }, inputs:{ ...inputs, moneyEvidenceDigest:digestObject(moneyEvidence) }, originalOutput:{ receipt:signed, receiptDigest:signed.receiptDigest }, privateKeyPem: issuer.privateKeyPem, keyId:'k1', issuerId:'issuer-1', createdAt:1000 });
  assert.equal(built.ok, true);
  return { bundle: built.bundle, trustRegistry, issuer, moneyEvidence, inputs };
}
function verify(b, reg){ return verifyBundleFromJson(JSON.stringify(b), { trustedRegistry: reg, trustRegistry: reg }); }

test('E1 empty evidence manifest => fail closed (bundle rebuilt, original attestation retained)', () => {
  const base = makeBase();
  const b = JSON.parse(JSON.stringify(base.bundle));
  b.inputs.evidenceManifest.items = []; // mutation
  const rebuilt = buildBundleV2({ operation:b.operation, evaluation:b.evaluation, policy:b.policy, trust:b.trust, inputs:b.inputs, originalOutput:b.originalOutput, attestation: base.bundle.attestation });
  const r = verify(rebuilt, base.trustRegistry);
  assert.equal(r.ok, false);
  assert.match(String(r.code), /EVIDENCE_INCOMPLETE|BUNDLE_AUTHENTICITY_INVALID/);
  assert.match(String(r.errors?.[0]||''), /EMPTY_EVIDENCE_SET_NOT_ALLOWED|payload mismatch|evidenceManifest/);
});

test('E2 missing evidence manifest => fail closed', () => {
  const base = makeBase();
  const b = JSON.parse(JSON.stringify(base.bundle));
  delete b.inputs.evidenceManifest;
  const r = verify(b, base.trustRegistry);
  assert.equal(r.ok, false);
  assert.match(String(r.code), /EVIDENCE_INCOMPLETE|BUNDLE_AUTHENTICITY_INVALID|UNSUPPORTED_SCHEMA/);
});

test('E3 null evidence manifest => fail closed', () => {
  const base = makeBase();
  const b = JSON.parse(JSON.stringify(base.bundle));
  b.inputs.evidenceManifest = null;
  const r = verify(b, base.trustRegistry);
  assert.equal(r.ok, false);
});

test('E4 duplicate evidence ID => reject', () => {
  const base = makeBase();
  const d = digestObject(base.moneyEvidence);
  assert.throws(() => buildEvidenceManifest([
    { evidenceId:'e1', evidenceType:'stripe_object', sourceId:'s', digestAlgorithm:'sha256', evidenceDigest:d, schemaVersion:'1' },
    { evidenceId:'e1', evidenceType:'stripe_object', sourceId:'s2', digestAlgorithm:'sha256', evidenceDigest:'sha256:'+'2'.repeat(64), schemaVersion:'1' }
  ]), /DUPLICATE_EVIDENCE_ID/);
});

test('E5 duplicate evidence digest => reject', () => {
  const base = makeBase();
  const d = digestObject(base.moneyEvidence);
  assert.throws(() => buildEvidenceManifest([
    { evidenceId:'e1', evidenceType:'stripe_object', sourceId:'s', digestAlgorithm:'sha256', evidenceDigest:d, schemaVersion:'1' },
    { evidenceId:'e2', evidenceType:'stripe_object', sourceId:'s', digestAlgorithm:'sha256', evidenceDigest:d, schemaVersion:'1' }
  ]), /DUPLICATE_EVIDENCE_DIGEST/);
});

test('E6 reordered evidence items => deterministic same manifest digest', () => {
  const base = makeBase();
  const d1 = digestObject(base.moneyEvidence);
  const d2 = digestObject({...base.moneyEvidence, evidenceId:'evt_2', objectId:'pi_2'});
  const m1 = buildEvidenceManifest([
    { evidenceId:'e2', evidenceType:'stripe_object', sourceId:'s', digestAlgorithm:'sha256', evidenceDigest:d2, schemaVersion:'1' },
    { evidenceId:'e1', evidenceType:'stripe_object', sourceId:'s', digestAlgorithm:'sha256', evidenceDigest:d1, schemaVersion:'1' }
  ]);
  const m2 = buildEvidenceManifest([m1.items[1], m1.items[0]].map(x=>({ ...x })));
  assert.equal(digestObject(m1), digestObject(m2));
});

test('E7 evidence removal => reject (bundle rebuilt, original attestation retained)', () => {
  const base = makeBase();
  const b = JSON.parse(JSON.stringify(base.bundle));
  b.inputs.evidenceManifest.items = [];
  const rebuilt = buildBundleV2({ operation:b.operation, evaluation:b.evaluation, policy:b.policy, trust:b.trust, inputs:b.inputs, originalOutput:b.originalOutput, attestation: base.bundle.attestation });
  const r = verify(rebuilt, base.trustRegistry);
  assert.equal(r.ok, false);
  assert.match(String(r.code), /EVIDENCE_INCOMPLETE|BUNDLE_AUTHENTICITY_INVALID/);
});

test('E8 extra evidence item => reject (bundle rebuilt, original attestation retained)', () => {
  const base = makeBase();
  const b = JSON.parse(JSON.stringify(base.bundle));
  b.inputs.evidenceManifest.items.push({ evidenceId:'e2', evidenceType:'stripe_object', sourceId:'s', digestAlgorithm:'sha256', evidenceDigest:'sha256:'+'3'.repeat(64), schemaVersion:'1' });
  const rebuilt = buildBundleV2({ operation:b.operation, evaluation:b.evaluation, policy:b.policy, trust:b.trust, inputs:b.inputs, originalOutput:b.originalOutput, attestation: base.bundle.attestation });
  const r = verify(rebuilt, base.trustRegistry);
  assert.equal(r.ok, false);
  assert.match(String(r.code), /EVIDENCE_CONFLICT|BUNDLE_AUTHENTICITY_INVALID/);
});

test('E9 evidence type substitution => reject', () => {
  const base = makeBase();
  const b = JSON.parse(JSON.stringify(base.bundle));
  b.inputs.evidenceManifest.items[0].evidenceType = 'attestation';
  const r = verify(b, base.trustRegistry);
  assert.equal(r.ok, false);
});

test('E10 source identity substitution => reject', () => {
  const base = makeBase();
  const b = JSON.parse(JSON.stringify(base.bundle));
  b.inputs.evidenceManifest.items[0].sourceId = 'evil-source';
  const r = verify(b, base.trustRegistry);
  assert.equal(r.ok, false);
});

test('E11 digest algorithm substitution => reject', () => {
  const base = makeBase();
  const b = JSON.parse(JSON.stringify(base.bundle));
  b.inputs.evidenceManifest.items[0].digestAlgorithm = 'md5';
  const r = verify(b, base.trustRegistry);
  assert.equal(r.ok, false);
});

test('E12 invalid digest encoding => reject', () => {
  const base = makeBase();
  const b = JSON.parse(JSON.stringify(base.bundle));
  b.inputs.evidenceManifest.items[0].evidenceDigest = 'not-a-digest';
  const r = verify(b, base.trustRegistry);
  assert.equal(r.ok, false);
});

test('E13 cross-operation evidence reuse/context mismatch => reject', () => {
  const base = makeBase();
  const b = JSON.parse(JSON.stringify(base.bundle));
  b.operation.operationId = 'op_other';
  b.inputs.inputForDigest.operationId = 'op_other';
  // rebuild bundle digest but keep original attestation
  const rebuilt = buildBundleV2({ operation:b.operation, evaluation:b.evaluation, policy:b.policy, trust:b.trust, inputs:b.inputs, originalOutput:b.originalOutput, attestation: base.bundle.attestation });
  const r = verify(rebuilt, base.trustRegistry);
  assert.equal(r.ok, false);
  assert.equal(r.authenticityValid, false);
});

test('E14 evidence-set digest mutation in attestation => reject', () => {
  const base = makeBase();
  const b = JSON.parse(JSON.stringify(base.bundle));
  b.attestation.signedPayload.evidenceSetDigest = 'sha256:' + '4'.repeat(64);
  const r = verify(b, base.trustRegistry);
  assert.equal(r.ok, false);
  assert.match(String(r.code), /BUNDLE_AUTHENTICITY_INVALID/);
});

test('E15 identical content under different evidence IDs => reject (duplicate digest rule)', () => {
  const base = makeBase();
  const d = digestObject(base.moneyEvidence);
  assert.throws(() => buildEvidenceManifest([
    { evidenceId:'e1', evidenceType:'stripe_object', sourceId:'s', digestAlgorithm:'sha256', evidenceDigest:d, schemaVersion:'1' },
    { evidenceId:'e2', evidenceType:'stripe_object', sourceId:'s', digestAlgorithm:'sha256', evidenceDigest:d, schemaVersion:'1' }
  ]), /DUPLICATE_EVIDENCE_DIGEST/);
});
