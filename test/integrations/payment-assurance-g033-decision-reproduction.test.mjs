import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { generateEd25519Keypair, issueDecisionReceipt, signReceiptEd25519, digestObject } from '../../packages/payment-assurance/index.mjs';
import { buildBundle, buildPolicySnapshot } from '../../packages/payment-assurance/reference-decision-reproduction/bundle.mjs';
import { verifyBundle } from '../../packages/payment-assurance/reference-decision-reproduction/verify.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1')), '../..');
const VERIFIER = path.join(ROOT, 'packages/payment-assurance/reference-decision-reproduction/verify.mjs');

function tmp(){ return fs.mkdtempSync(path.join(os.tmpdir(), 'g033-')); }

function makeBase(){
  const { publicKeyPem, privateKeyPem } = generateEd25519Keypair();
  const trustRegistry = { schema:'coreguard.trust-registry/1', keys:[{ keyId:'k1', purpose:'receipt', status:'ACTIVE', validFrom:0, validUntil:2000, publicKeyPem }] };
  const evaluationTime = 1000;
  const intent = { intentId:'inv_1', amount:'99.00', asset:'USD', payee:'merchant_1', rail:'stripe' };
  const authorization = { authorizationId:'auth_1', intentId:'inv_1', amount:'99.00', asset:'USD', payee:'merchant_1', validUntil: 1600 };
  const moneyEvidence = { evidenceId:'evt_1', kind:'stripe_object', rail:'stripe', outcome:'LANDED', observedAt: 990, source:'stripe-sandbox', intentId:'inv_1', amount:'99.00', asset:'USD', payee:'merchant_1', objectId:'pi_1', eventType:'payment_intent.succeeded' };
  const inputs = { intent, authorization, moneyEvidence, eventId:'evt_1', provenanceSource:'stripe-sandbox', inputForDigest:{ intent, authorization, moneyEvidence, eventId:'evt_1', operationId:'op_1' } };
  const policy = buildPolicySnapshot({ manifestSha256:null, policyVersionTag:'x402-payment-assurance/stripe-contract-snapshot-poc/2' });
  const operation = { operationId:'op_1', intentId:'inv_1' };
  const priorState = { eventRecords:{}, deliveryRecords:{} };
  const receipt = issueDecisionReceipt({
    evaluationTime,
    caseId: 'cs-01-confirmed-match-allow-once',
    decision: 'ALLOW',
    reason: 'ALLOW_MATCHED_EVIDENCE_VERIFIED',
    inputDigest: digestObject(inputs.inputForDigest),
    evidenceDigests: [digestObject(moneyEvidence)],
    policyVersion: policy.policyVersionTag,
    manifestSha256: policy.manifestSha256,
  });
  const signed = signReceiptEd25519(receipt, { privateKeyPem, keyId:'k1' }).signedReceipt;
  const bundle = buildBundle({
    operation,
    evaluation: { evaluationTime, now: evaluationTime, timeSource:'caller-supplied' },
    policy,
    trust: { trustRegistryRef:'inline', trustRegistry },
    inputs: { ...inputs, moneyEvidenceDigest: digestObject(moneyEvidence), priorState },
    originalOutput: { receipt: signed, receiptDigest: signed.receiptDigest }
  });
  return { bundle, trustRegistry, privateKeyPem, publicKeyPem, inputs, policy, intent, authorization, moneyEvidence, evaluationTime };
}

test('G033: valid bundle reproduces decision (REPRODUCED_MATCH)', () => {
  const { bundle, trustRegistry } = makeBase();
  const r = verifyBundle(bundle, { trustRegistry });
  assert.equal(r.code, 'REPRODUCED_MATCH');
  assert.equal(r.ok, true);
  assert.equal(r.match, true);
  assert.equal(r.signatureValid, true);
  assert.equal(r.inputsValid, true);
});

test('G033: identical bundle produces identical digest and decision', () => {
  const base = makeBase();
  const copy = JSON.parse(JSON.stringify(base.bundle));
  assert.equal(copy.bundleDigest, base.bundle.digest ?? base.bundle.bundleDigest);
  const r = verifyBundle(copy, { trustRegistry: base.trustRegistry });
  assert.equal(r.code, 'REPRODUCED_MATCH');
  assert.equal(r.reproducedDecision, r.originalDecision);
});

test('G033: modified amount => mismatch/conflict (no REPRODUCED_MATCH)', () => {
  const { bundle, trustRegistry } = makeBase();
  bundle.inputs.moneyEvidence.amount = '199.00';
  // digest binding should catch before recompute
  const r = verifyBundle(bundle, { trustRegistry });
  assert.notEqual(r.code, 'REPRODUCED_MATCH');
  assert.ok(['EVIDENCE_CONFLICT','REPRODUCED_MISMATCH','RECEIPT_INVALID'].includes(r.code));
});

test('G033: modified operation identity => mismatch/conflict', () => {
  const base = makeBase();
  base.bundle.operation.operationId = 'op_other';
  const rebuilt = buildBundle({ operation:base.bundle.operation, evaluation:base.bundle.evaluation, policy:base.bundle.policy, trust:base.bundle.trust, inputs:base.bundle.inputs, originalOutput:base.bundle.originalOutput });
  const r = verifyBundle(rebuilt, { trustRegistry: base.trustRegistry });
  assert.notEqual(r.code, 'REPRODUCED_MATCH');
  assert.equal(r.code, 'EVIDENCE_CONFLICT');
});

test('G033: modified prior-state snapshot changes replay outcome (duplicate delivery)', () => {
  const base = makeBase();
  const { bundle, trustRegistry, moneyEvidence, intent } = base;
  const deliveryDigest = digestObject({ intentId:intent.intentId, action:'DELIVER_CONTRACT_SNAPSHOT', amount:intent.amount, payee:intent.payee });
  bundle.inputs.priorState = { eventRecords:{ ['evt:'+bundle.inputs.eventId]: { decisionDigest: digestObject({ eventId:bundle.inputs.eventId, intentId:intent.intentId, outcome:moneyEvidence.outcome, objectId:moneyEvidence.objectId||null }) } }, deliveryRecords:{ ['deliver:'+intent.intentId]: { decisionDigest: deliveryDigest } } };
  const rebuilt = buildBundle({ operation:bundle.operation, evaluation:bundle.evaluation, policy:bundle.policy, trust:bundle.trust, inputs:bundle.inputs, originalOutput:bundle.originalOutput });
  const r = verifyBundle(rebuilt, { trustRegistry });
  assert.equal(r.code, 'REPRODUCED_MISMATCH');
  assert.equal(r.originalDecision, 'ALLOW');
  assert.equal(r.reproducedDecision, 'DENY');
});

test('G033: modified policy/manifest => POLICY_UNAVAILABLE', () => {
  const { bundle, trustRegistry } = makeBase();
  bundle.policy.manifestSha256 = 'sha256:' + '0'.repeat(64);
  const rebuilt = buildBundle({ operation:bundle.operation, evaluation:bundle.evaluation, policy:bundle.policy, trust:bundle.trust, inputs:bundle.inputs, originalOutput:bundle.originalOutput });
  const r = verifyBundle(rebuilt, { trustRegistry });
  assert.equal(r.code, 'POLICY_UNAVAILABLE');
});

test('G033: missing decision-relevant input fails closed', () => {
  const { bundle, trustRegistry } = makeBase();
  delete bundle.inputs.moneyEvidence;
  const rebuilt = buildBundle({ operation:bundle.operation, evaluation:bundle.evaluation, policy:bundle.policy, trust:bundle.trust, inputs:bundle.inputs, originalOutput:bundle.originalOutput });
  const r = verifyBundle(rebuilt, { trustRegistry });
  assert.notEqual(r.code, 'REPRODUCED_MATCH');
  assert.ok(['EVIDENCE_INCOMPLETE','EVIDENCE_CONFLICT','UNREPRODUCIBLE'].includes(r.code));
});

test('G033: conflicting evidence (amount mismatch in evidence vs intent) => DENY reproduced', () => {
  const { bundle, trustRegistry, privateKeyPem } = makeBase();
  // make consistent bundle where evidence amount mismatches intent; original receipt claims ALLOW (inconsistent)
  bundle.inputs.moneyEvidence.amount = '1.00';
  bundle.inputs.moneyEvidenceDigest = digestObject(bundle.inputs.moneyEvidence);
  bundle.inputs.inputForDigest.moneyEvidence = bundle.inputs.moneyEvidence;
  // update receipt to be internally signed but decision is lying ALLOW
  const badReceipt = issueDecisionReceipt({ evaluationTime:1000, caseId:'bad', decision:'ALLOW', reason:'ALLOW_MATCHED_EVIDENCE_VERIFIED', inputDigest:digestObject(bundle.inputs.inputForDigest), evidenceDigests:[digestObject(bundle.inputs.moneyEvidence)], policyVersion:bundle.policy.policyVersionTag, manifestSha256:bundle.policy.manifestSha256 });
  const signedBad = signReceiptEd25519(badReceipt, { privateKeyPem, keyId:'k1' }).signedReceipt;
  bundle.originalOutput = { receipt: signedBad, receiptDigest: signedBad.receiptDigest };
  const rebuilt = buildBundle({ operation:bundle.operation, evaluation:bundle.evaluation, policy:bundle.policy, trust:bundle.trust, inputs:bundle.inputs, originalOutput:bundle.originalOutput });
  const r = verifyBundle(rebuilt, { trustRegistry });
  assert.equal(r.code, 'REPRODUCED_MISMATCH');
  assert.equal(r.signatureValid, true);
  assert.equal(r.originalDecision, 'ALLOW');
  assert.equal(r.reproducedDecision, 'DENY');
});

test('G033: altered receipt fails integrity', () => {
  const { bundle, trustRegistry } = makeBase();
  bundle.originalOutput.receipt.reason = 'DENY_X';
  const rebuilt = buildBundle({ operation:bundle.operation, evaluation:bundle.evaluation, policy:bundle.policy, trust:bundle.trust, inputs:bundle.inputs, originalOutput:bundle.originalOutput });
  const r = verifyBundle(rebuilt, { trustRegistry });
  assert.equal(r.code, 'RECEIPT_INVALID');
});

test('G033: wrong / revoked / expired / unavailable key fail closed', () => {
  const { bundle, trustRegistry, privateKeyPem } = makeBase();
  const wrong = generateEd25519Keypair();
  const wrongReg = { schema:'coreguard.trust-registry/1', keys:[{ keyId:'k1', purpose:'receipt', status:'ACTIVE', validFrom:0, validUntil:2000, publicKeyPem: wrong.publicKeyPem }] };
  assert.equal(verifyBundle(bundle, { trustRegistry: wrongReg }).code, 'SIGNATURE_INVALID');

  const revoked = { schema:'coreguard.trust-registry/1', keys:[{ ...trustRegistry.keys[0], status:'REVOKED' }] };
  assert.equal(verifyBundle(bundle, { trustRegistry: revoked }).code, 'SIGNATURE_INVALID');

  const expired = { schema:'coreguard.trust-registry/1', keys:[{ ...trustRegistry.keys[0], validUntil: 100 }] };
  assert.equal(verifyBundle(bundle, { trustRegistry: expired }).code, 'SIGNATURE_INVALID');

  assert.equal(verifyBundle(bundle, { trustRegistry: { schema:'coreguard.trust-registry/1', keys:[] } }).code, 'TRUST_MATERIAL_UNAVAILABLE');
});

test('G033: stale / future-dated evidence fail closed', () => {
  const base = makeBase();
  base.bundle.inputs.moneyEvidence.observedAt = 1; // stale
  base.bundle.inputs.moneyEvidenceDigest = digestObject(base.bundle.inputs.moneyEvidence);
  base.bundle.inputs.inputForDigest.moneyEvidence = base.bundle.inputs.moneyEvidence;
  const receipt = issueDecisionReceipt({ evaluationTime:1000, caseId:'stale', decision:'HOLD', reason:'HOLD_TEMPORAL_INVALID', inputDigest:digestObject(base.bundle.inputs.inputForDigest), evidenceDigests:[digestObject(base.bundle.inputs.moneyEvidence)], policyVersion:base.policy.policyVersionTag, manifestSha256:base.policy.manifestSha256 });
  base.bundle.originalOutput.receipt = signReceiptEd25519(receipt, { privateKeyPem: base.privateKeyPem, keyId:'k1' }).signedReceipt;
  base.bundle.originalOutput.receiptDigest = base.bundle.originalOutput.receipt.receiptDigest;
  const rebuilt = buildBundle({ operation:base.bundle.operation, evaluation:base.bundle.evaluation, policy:base.bundle.policy, trust:base.bundle.trust, inputs:base.bundle.inputs, originalOutput:base.bundle.originalOutput });
  const r = verifyBundle(rebuilt, { trustRegistry: base.trustRegistry });
  assert.equal(r.code, 'REPRODUCED_MATCH'); // reproduced HOLD is a match

  const fut = makeBase();
  fut.bundle.inputs.moneyEvidence.observedAt = 9999;
  fut.bundle.inputs.moneyEvidenceDigest = digestObject(fut.bundle.inputs.moneyEvidence);
  fut.bundle.inputs.inputForDigest.moneyEvidence = fut.bundle.inputs.moneyEvidence;
  const receipt2 = issueDecisionReceipt({ evaluationTime:1000, caseId:'future', decision:'HOLD', reason:'HOLD_TEMPORAL_INVALID', inputDigest:digestObject(fut.bundle.inputs.inputForDigest), evidenceDigests:[digestObject(fut.bundle.inputs.moneyEvidence)], policyVersion:fut.policy.policyVersionTag, manifestSha256:fut.policy.manifestSha256 });
  fut.bundle.originalOutput.receipt = signReceiptEd25519(receipt2, { privateKeyPem: fut.privateKeyPem, keyId:'k1' }).signedReceipt;
  fut.bundle.originalOutput.receiptDigest = fut.bundle.originalOutput.receipt.receiptDigest;
  const rebuilt2 = buildBundle({ operation:fut.bundle.operation, evaluation:fut.bundle.evaluation, policy:fut.bundle.policy, trust:fut.bundle.trust, inputs:fut.bundle.inputs, originalOutput:fut.bundle.originalOutput });
  const r2 = verifyBundle(rebuilt2, { trustRegistry: fut.trustRegistry });
  assert.equal(r2.code, 'REPRODUCED_MATCH');
});

test('G033: unsupported schema version fails closed', () => {
  const { bundle, trustRegistry } = makeBase();
  bundle.schema = 'coreguard.decision-reproduction-bundle/999';
  const rebuilt = buildBundle({ operation:bundle.operation, evaluation:bundle.evaluation, policy:bundle.policy, trust:bundle.trust, inputs:bundle.inputs, originalOutput:bundle.originalOutput });
  rebuilt.schema = 'coreguard.decision-reproduction-bundle/999';
  // fix digest for the modified schema? easier: just mutate after build
  const r = verifyBundle(rebuilt, { trustRegistry });
  assert.ok(['UNSUPPORTED_SCHEMA','RECEIPT_INVALID'].includes(r.code));
});

test('G033: valid signature but original decision inconsistent => REPRODUCED_MISMATCH', () => {
  const { bundle, trustRegistry, privateKeyPem, inputs, policy } = makeBase();
  // signed receipt says DENY but inputs should ALLOW
  const lying = issueDecisionReceipt({ evaluationTime:1000, caseId:'lie', decision:'DENY', reason:'DENY_X', inputDigest:digestObject(inputs.inputForDigest), evidenceDigests:[digestObject(inputs.moneyEvidence)], policyVersion:policy.policyVersionTag, manifestSha256:policy.manifestSha256 });
  bundle.originalOutput.receipt = signReceiptEd25519(lying, { privateKeyPem, keyId:'k1' }).signedReceipt;
  bundle.originalOutput.receiptDigest = bundle.originalOutput.receipt.receiptDigest;
  const rebuilt = buildBundle({ operation:bundle.operation, evaluation:bundle.evaluation, policy:bundle.policy, trust:bundle.trust, inputs:bundle.inputs, originalOutput:bundle.originalOutput });
  const r = verifyBundle(rebuilt, { trustRegistry });
  assert.equal(r.code, 'REPRODUCED_MISMATCH');
  assert.equal(r.signatureValid, true);
  assert.equal(r.reproducedDecision, 'ALLOW');
});

test('G033: bundle digest without underlying required original input fails closed', () => {
  const { bundle, trustRegistry } = makeBase();
  // remove provenance source but keep hashes present
  bundle.inputs.provenanceSource = '';
  const rebuilt = buildBundle({ operation:bundle.operation, evaluation:bundle.evaluation, policy:bundle.policy, trust:bundle.trust, inputs:bundle.inputs, originalOutput:bundle.originalOutput });
  const r = verifyBundle(rebuilt, { trustRegistry });
  assert.notEqual(r.code, 'REPRODUCED_MATCH');
});

test('G033: independent verifier runs in separate process (no SDK decision import)', () => {
  const { bundle, trustRegistry } = makeBase();
  const dir = tmp();
  const bPath = path.join(dir,'bundle.json');
  const rPath = path.join(dir,'registry.json');
  fs.writeFileSync(bPath, JSON.stringify(bundle,null,2));
  fs.writeFileSync(rPath, JSON.stringify(trustRegistry,null,2));
  const p = spawnSync(process.execPath, [VERIFIER, bPath, '--trust-registry', rPath], { encoding:'utf8' });
  assert.equal(p.status, 0, p.stderr + p.stdout);
  const out = JSON.parse(p.stdout);
  assert.equal(out.code, 'REPRODUCED_MATCH');
  assert.equal(out.match, true);
});

test('G033: verifier source does not import SDK decision-making implementation', () => {
  const src = fs.readFileSync(VERIFIER,'utf8');
  assert.doesNotMatch(src, /from '\.\.\/index\.mjs'|from "\.\.\/index\.mjs"|evidence-contract|assurance-controls|replay-cas/);
  assert.match(src, /computeDecision/);
});
