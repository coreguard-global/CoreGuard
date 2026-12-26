// Independent verifier for the 0XCON Contract Snapshot PoC result.
// Reads only the produced result.json (which embeds the trust registry public keys)
// and re-verifies every decision receipt: digest, id, and Ed25519 signature.
// Deliberately does NOT import any CoreGuard package module.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verify as cryptoVerify, createHash } from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

function digestObject(obj) {
  return 'sha256:' + createHash('sha256').update(Buffer.from(canonicalJson(obj), 'utf8')).digest('hex');
}

function fail(message) {
  console.error('POCV_INDEPENDENT: FAIL - ' + message);
  process.exit(1);
}

const resultPath = process.argv[2] || path.join(__dirname, 'result.json');
let result;
try {
  result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
} catch (e) {
  fail('result.json unreadable: ' + e.message);
}

if (!result || typeof result !== 'object') fail('result.json is not an object');
if (!Array.isArray(result.results)) fail('result.results missing');
if (!result.trust || !Array.isArray(result.trust.keys)) fail('result.trust.keys missing');

const now = result.evaluationTime;

for (const row of result.results) {
  const receipt = row && row.receipt;
  if (!receipt) continue;
  if (!receipt.receiptDigest || !/^sha256:[a-f0-9]{64}$/i.test(receipt.receiptDigest)) fail('bad receiptDigest in ' + row.caseId);
  const { signature, receiptDigest, receiptId, ...body } = receipt;
  const recomputed = digestObject(body);
  if (recomputed !== receiptDigest) fail('receiptDigest mismatch in ' + row.caseId);
  const expectedId = 'pa_' + String(receiptDigest).slice('sha256:'.length, 'sha256:'.length + 16);
  if (receiptId !== expectedId) fail('receiptId mismatch in ' + row.caseId);
  if (!receipt.signature || receipt.signature.alg !== 'ed25519') fail('signature invalid in ' + row.caseId);
  const key = (result.trust.keys || []).find(k => k.keyId === receipt.signature.keyId);
  if (!key) fail('trust key not found: ' + receipt.signature.keyId);
  if (key.status !== 'ACTIVE') fail('trust key not ACTIVE: ' + key.keyId);
  if (key.purpose && key.purpose !== 'receipt' && key.purpose !== 'any') fail('trust key purpose mismatch: ' + key.keyId);
  if (Number.isInteger(key.validFrom) && now < key.validFrom) fail('trust key not yet valid: ' + key.keyId);
  if (Number.isInteger(key.validUntil) && now >= key.validUntil) fail('trust key expired: ' + key.keyId);
  const payload = Buffer.from(canonicalJson({ receiptDigest, receiptId }), 'utf8');
  let ok = false;
  try { ok = cryptoVerify(null, payload, key.publicKeyPem, Buffer.from(String(receipt.signature.value || ''), 'base64')); } catch { ok = false; }
  if (!ok) fail('signature verification failed in ' + row.caseId);
}

console.log('POCV_INDEPENDENT_OK');
