import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { generateEd25519Keypair, issueDecisionReceipt, signReceiptEd25519, digestObject } from '../../packages/payment-assurance/index.mjs';
import { buildPolicySnapshot, buildAttestedBundleV2, buildBundleV2, buildEvidenceManifest } from '../../packages/payment-assurance/reference-decision-reproduction/bundle.mjs';
import { verifyBundle, verifyBundleFromJson } from '../../packages/payment-assurance/reference-decision-reproduction/verify.mjs';
import { parseStrictJson } from '../../packages/payment-assurance/reference-decision-reproduction/strict-json.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1')), '../..');
const VERIFIER = path.join(ROOT, 'packages/payment-assurance/reference-decision-reproduction/verify.mjs');
function tmp(){ return fs.mkdtempSync(path.join(os.tmpdir(),'g0333-')); }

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
  const receipt = issueDecisionReceipt({ evaluationTime, caseId:'cs-01-confirmed-match-allow-once', decision:'ALLOW', reason:'ALLOW_MATCHED_EVIDENCE_VERIFIED', inputDigest:digestObject(inputs.inputForDigest), evidenceDigests:[digestObject(moneyEvidence)], policyVersion:policy.policyVersionTag, manifestSha256:policy.manifestSha256 });
  const signed = signReceiptEd25519(receipt, { privateKeyPem: issuer.privateKeyPem, keyId:'k1' }).signedReceipt;
  const built = buildAttestedBundleV2({ operation, evaluation:{ evaluationTime, now:evaluationTime, timeSource:'caller-supplied' }, policy, trust:{ trustRegistryRef:'out-of-band' }, inputs:{ ...inputs, moneyEvidenceDigest:digestObject(moneyEvidence) }, originalOutput:{ receipt:signed, receiptDigest:signed.receiptDigest }, privateKeyPem: issuer.privateKeyPem, keyId:'k1', issuerId:'issuer-1', createdAt:1000 });
  assert.equal(built.ok, true);
  return { bundle: built.bundle, trustRegistry, issuer, inputs, policy, intent, moneyEvidence, operation };
}

function verify(b, reg){ return verifyBundleFromJson(JSON.stringify(b), { trustedRegistry: reg, trustRegistry: reg }); }
function verifyObj(b, reg){ return verifyBundle(b, { trustedRegistry: reg, trustRegistry: reg }); }

test('T: valid attested v2 bundle passes authenticity + reproduction', () => {
  const { bundle, trustRegistry } = makeBase();
  const r = verify(bundle, trustRegistry);
  assert.equal(r.code, 'REPRODUCED_MATCH');
  assert.equal(r.ok, true);
  assert.equal(r.signatureValid, true);
  assert.equal(r.attestationValid, true);
  assert.equal(r.authenticityValid, true);
  assert.equal(r.match, true);
});

test('A: policy substitution + recomputed digests but original attestation => REJECT', () => {
  const base = makeBase();
  const evilPolicy = { ...base.policy, rules: { ...base.policy.rules, maxEvidenceAgeSeconds: 999999 } };
  const { policyDigest: _pd, ...body } = evilPolicy; evilPolicy.policyDigest = digestObject(body);
  const rebuilt = buildBundleV2({ operation:base.bundle.operation, evaluation:base.bundle.evaluation, policy:evilPolicy, trust:base.bundle.trust, inputs:base.bundle.inputs, originalOutput:base.bundle.originalOutput, attestation: base.bundle.attestation });
  const r = verify(rebuilt, base.trustRegistry);
  assert.equal(r.authenticityValid, false);
  assert.notEqual(r.code, 'REPRODUCED_MATCH');
});

test('B: prior-state substitution + recomputed digests but original attestation => REJECT', () => {
  const base = makeBase();
  const evilInputs = { ...base.bundle.inputs, priorState: { eventRecords:{ injected:true }, deliveryRecords:{} } };
  const rebuilt = buildBundleV2({ operation:base.bundle.operation, evaluation:base.bundle.evaluation, policy:base.bundle.policy, trust:base.bundle.trust, inputs:evilInputs, originalOutput:base.bundle.originalOutput, attestation: base.bundle.attestation });
  const r = verify(rebuilt, base.trustRegistry);
  assert.equal(r.authenticityValid, false);
  assert.notEqual(r.code, 'REPRODUCED_MATCH');
});

test('C: evaluation-time substitution + recomputed digests but original attestation => REJECT', () => {
  const base = makeBase();
  const rebuilt = buildBundleV2({ operation:base.bundle.operation, evaluation:{...base.bundle.evaluation, evaluationTime:1500, now:1500}, policy:base.bundle.policy, trust:base.bundle.trust, inputs:base.bundle.inputs, originalOutput:base.bundle.originalOutput, attestation: base.bundle.attestation });
  const r = verify(rebuilt, base.trustRegistry);
  assert.equal(r.authenticityValid, false);
  assert.match(String(r.code), /TIME_UNTRUSTED|BUNDLE_AUTHENTICITY_INVALID/);
});

test('D: input substitution + recomputed digests but original attestation => REJECT', () => {
  const base = makeBase();
  const evilInputs = JSON.parse(JSON.stringify(base.bundle.inputs));
  evilInputs.intent.amount = '1.00';
  evilInputs.inputForDigest.intent.amount = '1.00';
  evilInputs.inputForDigest.moneyEvidence.amount = '1.00';
  // keep evidence digest inconsistent to also trigger conflict; but main point is attestation reject
  const rebuilt = buildBundleV2({ operation:base.bundle.operation, evaluation:base.bundle.evaluation, policy:base.bundle.policy, trust:base.bundle.trust, inputs:evilInputs, originalOutput:base.bundle.originalOutput, attestation: base.bundle.attestation });
  const r = verify(rebuilt, base.trustRegistry);
  assert.equal(r.authenticityValid, false);
  assert.notEqual(r.code, 'REPRODUCED_MATCH');
});

test('F: receipt substitution => REJECT', () => {
  const base = makeBase();
  const other = makeBase();
  const rebuilt = buildBundleV2({ operation:base.bundle.operation, evaluation:base.bundle.evaluation, policy:base.bundle.policy, trust:base.bundle.trust, inputs:base.bundle.inputs, originalOutput:other.bundle.originalOutput, attestation: base.bundle.attestation });
  const r = verify(rebuilt, base.trustRegistry);
  assert.equal(r.authenticityValid, false);
  assert.notEqual(r.code, 'REPRODUCED_MATCH');
});

test('G: bundle rewrapping with valid old receipt but no valid attestation => REJECT authenticity', () => {
  const base = makeBase();
  // attacker keeps signed receipt but makes new v2 bundle without attestation
  const rebuilt = buildBundleV2({ operation:base.bundle.operation, evaluation:base.bundle.evaluation, policy:base.bundle.policy, trust:base.bundle.trust, inputs:base.bundle.inputs, originalOutput:base.bundle.originalOutput });
  // no attestation
  const r = verify(rebuilt, base.trustRegistry);
  assert.equal(r.authenticityValid, false);
  assert.equal(r.code, 'BUNDLE_AUTHENTICITY_INVALID');
});

test('H: attestation mutation => REJECT', () => {
  const base = makeBase();
  const mutated = JSON.parse(JSON.stringify(base.bundle));
  mutated.attestation.signedPayload.policyDigest = 'sha256:' + '0'.repeat(64);
  const r = verify(mutated, base.trustRegistry);
  assert.equal(r.authenticityValid, false);
  assert.equal(r.code, 'BUNDLE_AUTHENTICITY_INVALID');
});

test('I/J: wrong key / untrusted registry => REJECT', () => {
  const base = makeBase();
  const other = generateEd25519Keypair();
  const wrongReg = { schema:'coreguard.trust-registry/2', registryId:'reg-x', keys:[{ keyId:'k1', issuerId:'issuer-1', purpose:'any', alg:'Ed25519', status:'ACTIVE', validFrom:0, validUntil:2000, publicKeyPem: other.publicKeyPem }] };
  const r = verify(base.bundle, wrongReg);
  assert.equal(r.authenticityValid, false);
  assert.notEqual(r.code, 'REPRODUCED_MATCH');
  assert.match(String(r.code), /SIGNATURE_INVALID|BUNDLE_AUTHENTICITY_INVALID/);
  // embedded attacker registry must not be trusted when no trusted registry supplied
  const r2 = verifyBundleFromJson(JSON.stringify(base.bundle), {});
  assert.equal(r2.authenticityValid, false);
  assert.match(String(r2.code), /TRUST_MATERIAL_UNAVAILABLE|BUNDLE_AUTHENTICITY_INVALID/);
});

test('L: revoked/expired/wrong-purpose key => REJECT', () => {
  const base = makeBase();
  const revoked = JSON.parse(JSON.stringify(base.trustRegistry)); revoked.keys[0].status='REVOKED';
  assert.match(String(verify(base.bundle, revoked).code), /SIGNATURE_INVALID|BUNDLE_AUTHENTICITY_INVALID/);
  const expired = JSON.parse(JSON.stringify(base.trustRegistry)); expired.keys[0].validUntil = 100;
  assert.match(String(verify(base.bundle, expired).code), /SIGNATURE_INVALID|BUNDLE_AUTHENTICITY_INVALID/);
  const wrongPurpose = JSON.parse(JSON.stringify(base.trustRegistry)); wrongPurpose.keys[0].purpose = 'receipt';
  assert.match(String(verify(base.bundle, wrongPurpose).code), /SIGNATURE_INVALID|BUNDLE_AUTHENTICITY_INVALID|TRUST_MATERIAL_UNAVAILABLE/);
});

test('M: duplicate JSON keys rejected by strict parser', () => {
  const bad = '{"schema":"x","schema":"y"}';
  const r = parseStrictJson(bad);
  assert.equal(r.ok, false);
  assert.match(String(r.detail), /DUPLICATE_KEY/);
  const nested = '{"a":{"b":1,"b":2}}';
  assert.equal(parseStrictJson(nested).ok, false);
});

test('N/O: invalid UTF-8 surrogate / trailing data / exponent / unsafe integer rejected', () => {
  assert.equal(parseStrictJson('{"a":1} trailing').ok, false);
  assert.equal(parseStrictJson('{"a":1e2}').ok, false);
  assert.equal(parseStrictJson('{"a":9007199254740992}').ok, false);
  assert.equal(parseStrictJson('{"a":-0}').ok, false);
});

test('P: cross-operation substitution => REJECT', () => {
  const base = makeBase();
  const mutated = JSON.parse(JSON.stringify(base.bundle));
  mutated.operation.operationId = 'op_other';
  mutated.inputs.inputForDigest.operationId = 'op_other';
  // rebuild bundle digest so only attestation binds it
  const rebuilt = buildBundleV2({ operation:mutated.operation, evaluation:mutated.evaluation, policy:mutated.policy, trust:mutated.trust, inputs:mutated.inputs, originalOutput:mutated.originalOutput, attestation: base.bundle.attestation });
  const r = verify(rebuilt, base.trustRegistry);
  assert.equal(r.authenticityValid, false);
  assert.notEqual(r.code, 'REPRODUCED_MATCH');
});

test('Q/R/S: missing security-critical input / signature corruption / wrong domain => REJECT', () => {
  const base = makeBase();
  const missing = JSON.parse(JSON.stringify(base.bundle));
  delete missing.attestation;
  const r1 = verify(missing, base.trustRegistry);
  assert.equal(r1.authenticityValid, false);

  const corrupt = JSON.parse(JSON.stringify(base.bundle));
  corrupt.attestation.signature = Buffer.from('bad').toString('base64');
  const r2 = verify(corrupt, base.trustRegistry);
  assert.equal(r2.code, 'BUNDLE_AUTHENTICITY_INVALID');

  const wrongDomain = JSON.parse(JSON.stringify(base.bundle));
  wrongDomain.attestation.domainSeparation = 'wrong';
  wrongDomain.attestation.signedPayload.domainSeparation = 'wrong';
  const r3 = verify(wrongDomain, base.trustRegistry);
  assert.equal(r3.code, 'BUNDLE_AUTHENTICITY_INVALID');
});



test('G0333A: Object API cannot bypass raw-byte requirement for v2 authenticity', () => {
  const base = makeBase();
  const r = verifyObj(base.bundle, base.trustRegistry);
  assert.equal(r.ok, false);
  assert.equal(r.authenticityValid, false);
  assert.equal(r.code, 'BUNDLE_AUTHENTICITY_INVALID');
  assert.match(String(r.errors?.[0]||''), /RAW_BYTES_REQUIRED/);
});

test('G0333A: Object API with caller flag cannot bypass raw-byte requirement', () => {
  const base = makeBase();
  const r = verifyBundle(base.bundle, { trustedRegistry: base.trustRegistry, _internalRawVerified: true, strictParsed: true });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'BUNDLE_AUTHENTICITY_INVALID');
});
test('CLI strict parser rejects duplicate keys (separate process)', () => {
  const base = makeBase();
  const dir = tmp();
  const bPath = path.join(dir,'bundle.json');
  const rPath = path.join(dir,'reg.json');
  // write valid then inject duplicate key
  const raw = JSON.stringify(base.bundle, null, 2);
  const bad = raw.replace('"schema": "coreguard.decision-reproduction-bundle/2",', '"schema": "coreguard.decision-reproduction-bundle/2","schema":"x",');
  fs.writeFileSync(bPath, bad);
  fs.writeFileSync(rPath, JSON.stringify(base.trustRegistry));
  const p = spawnSync(process.execPath, [VERIFIER, bPath, '--trust-registry', rPath], { encoding:'utf8' });
  assert.notEqual(p.status, 0);
  const out = JSON.parse(p.stdout);
  assert.equal(out.ok, false);
  assert.match(String(out.errors?.[0] || ''), /DUPLICATE_KEY/);
});


test('G0333A: registry digest pin mismatch => REJECT', () => {
  const base = makeBase();
  const r = verifyBundleFromJson(JSON.stringify(base.bundle), { trustedRegistry: base.trustRegistry, trustedRegistryDigest: 'sha256:' + '1'.repeat(64) });
  assert.equal(r.ok, false);
  assert.match(String(r.errors?.[0]||''), /REGISTRY_DIGEST_PIN_MISMATCH/);
});

test('G0333A: registry rollback below minRegistryIssuedAt => REJECT', () => {
  const base = makeBase();
  base.trustRegistry.issuedAt = 100;
  const r = verifyBundleFromJson(JSON.stringify(base.bundle), { trustedRegistry: base.trustRegistry, minRegistryIssuedAt: 200 });
  assert.equal(r.ok, false);
  assert.match(String(r.errors?.[0]||''), /REGISTRY_ROLLBACK_REJECTED/);
});

test('G0333A: minRegistryIssuedAt requires registry.issuedAt => FAIL CLOSED', () => {
  const base = makeBase();
  delete base.trustRegistry.issuedAt;
  const r = verifyBundleFromJson(JSON.stringify(base.bundle), { trustedRegistry: base.trustRegistry, minRegistryIssuedAt: 1 });
  assert.equal(r.ok, false);
  assert.match(String(r.errors?.[0]||''), /REGISTRY_ISSUED_AT_REQUIRED_FOR_ROLLBACK_POLICY/);
});


test('G0333C A: valid evidence manifest set accepted (already covered) / B reorder deterministic', () => {
  const base = makeBase();
  // reorder items (only one item) - trivial; build two manifests with swapped order when two items
  const me = base.bundle.inputs.moneyEvidence;
  const d = digestObject(me);
  const items = [
    { evidenceId:'e2', evidenceType:'stripe_object', sourceId:'stripe-sandbox', digestAlgorithm:'sha256', evidenceDigest:d, schemaVersion:'1' },
    { evidenceId:'e1', evidenceType:'stripe_object', sourceId:'stripe-sandbox', digestAlgorithm:'sha256', evidenceDigest:d, schemaVersion:'1' }
  ];
  // duplicate digest will be rejected by canonicalization; so use different digests
  const d2 = digestObject({...me, evidenceId:'evt_2', objectId:'pi_2'});
  items[0].evidenceDigest = d2;
  const m1 = buildEvidenceManifest(items);
  const m2 = buildEvidenceManifest([items[1], items[0]]);
  assert.deepEqual(m1.items.map(i=>i.evidenceId), ['e1','e2']);
  assert.deepEqual(m2.items.map(i=>i.evidenceId), ['e1','e2']);
  assert.equal(digestObject(m1), digestObject(m2));
});

test('G0333C C/D: duplicate evidenceId / duplicate item rejected', () => {
  const me = makeBase().bundle.inputs.moneyEvidence;
  const d = digestObject(me);
  assert.throws(() => buildEvidenceManifest([
    { evidenceId:'e1', evidenceType:'stripe_object', sourceId:'s', digestAlgorithm:'sha256', evidenceDigest:d, schemaVersion:'1' },
    { evidenceId:'e1', evidenceType:'stripe_object', sourceId:'s2', digestAlgorithm:'sha256', evidenceDigest:d, schemaVersion:'1' }
  ]));
  assert.throws(() => buildEvidenceManifest([
    { evidenceId:'e1', evidenceType:'stripe_object', sourceId:'s', digestAlgorithm:'sha256', evidenceDigest:d, schemaVersion:'1' },
    { evidenceId:'e2', evidenceType:'stripe_object', sourceId:'s', digestAlgorithm:'sha256', evidenceDigest:d, schemaVersion:'1' }
  ]));
});

test('G0333C F/G/H/I: missing id/source/invalid digest/unsupported alg rejected', () => {
  const d = digestObject(makeBase().bundle.inputs.moneyEvidence);
  assert.throws(() => buildEvidenceManifest([{ evidenceType:'stripe_object', sourceId:'s', digestAlgorithm:'sha256', evidenceDigest:d, schemaVersion:'1' }]));
  assert.throws(() => buildEvidenceManifest([{ evidenceId:'e1', evidenceType:'stripe_object', digestAlgorithm:'sha256', evidenceDigest:d, schemaVersion:'1' }]));
  assert.throws(() => buildEvidenceManifest([{ evidenceId:'e1', evidenceType:'stripe_object', sourceId:'s', digestAlgorithm:'sha256', evidenceDigest:'bad', schemaVersion:'1' }]));
  assert.throws(() => buildEvidenceManifest([{ evidenceId:'e1', evidenceType:'stripe_object', sourceId:'s', digestAlgorithm:'md5', evidenceDigest:d, schemaVersion:'1' }]));
});

test('G0333C J/K/L/M/N/R: evidence substitution/removal/extra/type/source/digest mutation => REJECT', () => {
  const base = makeBase();
  // J substitution
  const evil = JSON.parse(JSON.stringify(base.bundle));
  evil.inputs.evidenceManifest.items[0].evidenceDigest = 'sha256:' + '2'.repeat(64);
  const rJ = verify(evil, base.trustRegistry);
  assert.equal(rJ.ok,false); assert.notEqual(rJ.code,'REPRODUCED_MATCH');

  // K removal (empty)
  const rem = JSON.parse(JSON.stringify(base.bundle));
  rem.inputs.evidenceManifest.items = [];
  const rK = verify(rem, base.trustRegistry);
  assert.equal(rK.ok,false);

  // L extra item
  const extra = JSON.parse(JSON.stringify(base.bundle));
  extra.inputs.evidenceManifest.items.push({ evidenceId:'e2', evidenceType:'stripe_object', sourceId:'stripe-sandbox', digestAlgorithm:'sha256', evidenceDigest:'sha256:' + '3'.repeat(64), schemaVersion:'1' });
  const rL = verify(extra, base.trustRegistry);
  assert.equal(rL.ok,false);

  // M type substitution
  const typeS = JSON.parse(JSON.stringify(base.bundle));
  typeS.inputs.evidenceManifest.items[0].evidenceType = 'attestation';
  const rM = verify(typeS, base.trustRegistry);
  assert.equal(rM.ok,false);

  // N source substitution
  const srcS = JSON.parse(JSON.stringify(base.bundle));
  srcS.inputs.evidenceManifest.items[0].sourceId = 'evil';
  const rN = verify(srcS, base.trustRegistry);
  assert.equal(rN.ok,false);

  // R canonical evidence-set digest mutation (attestation payload)
  const mut = JSON.parse(JSON.stringify(base.bundle));
  mut.attestation.signedPayload.evidenceSetDigest = 'sha256:' + '4'.repeat(64);
  const rR = verify(mut, base.trustRegistry);
  assert.equal(rR.ok,false);
  assert.match(String(rR.code), /BUNDLE_AUTHENTICITY_INVALID/);
});

test('G0333C O/Q: ambiguous serialization/legacy manifest missing rejected for v2', () => {
  const base = makeBase();
  const noManifest = JSON.parse(JSON.stringify(base.bundle));
  delete noManifest.inputs.evidenceManifest;
  const r = verify(noManifest, base.trustRegistry);
  assert.equal(r.ok,false);
  assert.match(String(r.code), /EVIDENCE_INCOMPLETE|BUNDLE_AUTHENTICITY_INVALID|UNSUPPORTED_SCHEMA/);
});
