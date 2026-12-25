import fs from 'node:fs';
import { evaluateCase } from '../../examples/x402-payment-assurance/verify.mjs';
import { issueDecisionReceipt, digestObject, verifyDecisionReceipt, createFileReplayGuard } from './index.mjs';

function arg(name) { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : null; }
const inputPath = arg('--input');
if (!inputPath) {
  console.error('Usage: node packages/payment-assurance/cli.mjs --input <case.json> [--replay-store <file>] [--idempotency-key <k>]');
  process.exit(2);
}
const input = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
const testCase = input.inputs ? input : { id: input.id || 'ad-hoc', inputs: input };
const computed = evaluateCase(testCase);
const receipt = issueDecisionReceipt({
  evaluationTime: testCase.inputs?.evaluationTime ?? null,
  caseId: testCase.id,
  decision: computed.decision,
  reason: computed.reason,
  inputDigest: digestObject(testCase.inputs ?? {}),
  evidenceDigests: testCase.inputs?.newEvidence ? [digestObject(testCase.inputs.newEvidence)] : [],
  engine: computed.engine ?? null,
  notes: ['Reference CLI decision. Synthetic/offline. VERIFIED != SAFE.']
});
const verify = verifyDecisionReceipt(receipt);
let replay = null;
const store = arg('--replay-store');
const key = arg('--idempotency-key');
if (store && key) replay = createFileReplayGuard(store).register({ idempotencyKey: key, decisionDigest: receipt.receiptDigest, now: testCase.inputs?.evaluationTime ?? Date.now() });
console.log(JSON.stringify({ computed, receipt, receiptVerified: verify, replay }, null, 2));
if (!verify.ok) process.exit(1);
