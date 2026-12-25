import { map0xconScenarioToCase } from './adapter.mjs';
import { evaluateCase } from '../x402-payment-assurance/verify.mjs';
import { issueDecisionReceipt, verifyDecisionReceipt, digestObject } from '../../packages/payment-assurance/index.mjs';

const now = 1766188900;
const scenarios = [
  {
    id: '0xcon-demo-unknown-hold',
    now,
    authorization: { id:'AUTH-1', payer:'0.0.1001', payee:'0.0.9009', asset:'0.0.7208', amount:'4000', validUntil:1766188920, status:'ACTIVE' },
    retry: { authorizationId:'AUTH-1', payer:'0.0.1001', payee:'0.0.9009', asset:'0.0.7208', amount:'4000', kind:'fresh_signature', payloadHash:'sha256:new-1', freshAuthorization:{ authorizationId:'AUTH-2', payer:'0.0.1001', payee:'0.0.9009', asset:'0.0.7208', amount:'4000', validUntil:1766189800, status:'ACTIVE' } },
    priorAttempt: { samePayloadHash:'sha256:old-1' },
    newEvidence: { source:'synthetic-rail-ledger', digest:'sha256:'+'a'.repeat(64), observedAt:1766188895, boundToPurchaseId:'INV-1' },
    resignEvidence: { attempt:{ purchaseId:'INV-1', network:'hedera:testnet', asset:'0.0.7208', payer:'0.0.1001', amount:'4000', transactionId:'0.0.1001@1766188800.000000000', validStartTimestamp:'1766188800.000000000', validDurationSeconds:'120' }, result:{ status:'failed' }, proposedRetry:'fresh_signature' },
    expected: { decision:'HOLD', reason:'OUTCOME_UNKNOWN_HOLD' }
  },
  {
    id: '0xcon-demo-not-landed-fresh-auth-allow',
    now,
    authorization: { id:'AUTH-1', payer:'0.0.1001', payee:'0.0.9009', asset:'0.0.7208', amount:'4000', validUntil:1766188920, status:'ACTIVE' },
    retry: { authorizationId:'AUTH-1', payer:'0.0.1001', payee:'0.0.9009', asset:'0.0.7208', amount:'4000', kind:'fresh_signature', payloadHash:'sha256:new-2', freshAuthorization:{ authorizationId:'AUTH-2', payer:'0.0.1001', payee:'0.0.9009', asset:'0.0.7208', amount:'4000', validUntil:1766189800, status:'ACTIVE' } },
    priorAttempt: { samePayloadHash:'sha256:old-2' },
    newEvidence: { source:'synthetic-rail-ledger', digest:'sha256:'+'a'.repeat(64), observedAt:1766188895, boundToPurchaseId:'INV-1' },
    resignEvidence: { attempt:{ purchaseId:'INV-1', network:'hedera:testnet', asset:'0.0.7208', payer:'0.0.1001', amount:'4000', transactionId:'0.0.1001@1766188800.000000000', validStartTimestamp:'1766188800.000000000', validDurationSeconds:'120' }, proposedRetry:'fresh_signature', rail:{ transactions:[], lookup:{ coveredThroughConsensusTimestamp:'1766188920.000000001', finalized:true } } },
    expected: { decision:'ALLOW_RETRY_WITH_FRESH_AUTHORIZATION', reason:'NOT_LANDED_PROVEN_AFTER_COVERAGE' }
  },
  {
    id: '0xcon-demo-settled-deny',
    now,
    authorization: { id:'AUTH-1', payer:'0.0.1001', payee:'0.0.9009', asset:'0.0.7208', amount:'4000', validUntil:1766188920, status:'ACTIVE' },
    retry: { authorizationId:'AUTH-1', payer:'0.0.1001', payee:'0.0.9009', asset:'0.0.7208', amount:'4000', kind:'fresh_signature', payloadHash:'sha256:new-3', freshAuthorization:{ authorizationId:'AUTH-2', payer:'0.0.1001', payee:'0.0.9009', asset:'0.0.7208', amount:'4000', validUntil:1766189800, status:'ACTIVE' } },
    priorAttempt: { samePayloadHash:'sha256:old-3' },
    newEvidence: { source:'synthetic-rail-ledger', digest:'sha256:'+'a'.repeat(64), observedAt:1766188895, boundToPurchaseId:'INV-1' },
    resignEvidence: { attempt:{ purchaseId:'INV-1', network:'hedera:testnet', asset:'0.0.7208', payer:'0.0.1001', amount:'4000', transactionId:'0.0.1001@1766188800.000000000', validStartTimestamp:'1766188800.000000000', validDurationSeconds:'120' }, result:{ status:'failed' }, proposedRetry:'fresh_signature', balance:{ asset:'0.0.7208', payer:'0.0.1001', before:'10000', after:'6000' } },
    expected: { decision:'DENY', reason:'ALREADY_SETTLED_CONFIRMED' }
  }
];

let ok = true;
for (const s of scenarios) {
  const c = map0xconScenarioToCase(s);
  const d = evaluateCase(c);
  const receipt = issueDecisionReceipt({ evaluationTime: s.now, caseId: s.id, decision: d.decision, reason: d.reason, inputDigest: digestObject(c.inputs), engine: d.engine ?? null, notes: ['Synthetic 0XCON-compat demo. Not a production integration.'] });
  const vr = verifyDecisionReceipt(receipt);
  const pass = d.decision === s.expected.decision && d.reason === s.expected.reason && vr.ok;
  console.log(`${pass ? 'OK' : 'FAIL'} ${s.id} -> ${d.decision}/${d.reason}`);
  if (!pass) ok = false;
}
if (!ok) process.exit(1);
console.log('0XCON-COMPAT-DEMO: OK (synthetic adapter demo)');
