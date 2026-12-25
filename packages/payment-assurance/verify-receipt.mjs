import fs from 'node:fs';
import { createHash, verify as cryptoVerify } from 'node:crypto';

function sha256(buf) { return createHash('sha256').update(buf).digest('hex'); }
function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}
function digestObject(obj) { return 'sha256:' + sha256(Buffer.from(canonicalJson(obj), 'utf8')); }

const receiptPath = process.argv[2];
const registryPath = process.argv.indexOf('--trust-registry') >= 0 ? process.argv[process.argv.indexOf('--trust-registry') + 1] : null;
const nowArg = process.argv.indexOf('--now') >= 0 ? Number(process.argv[process.argv.indexOf('--now') + 1]) : null;
if (!receiptPath) { console.error('Usage: node verify-receipt.mjs <receipt.json> [--trust-registry <registry.json> --now <epoch>]'); process.exit(2); }
const signed = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
const { signature, receiptDigest, receiptId, ...body } = signed;
const recomputed = digestObject(body);
const errors = [];
if (receiptDigest !== recomputed) errors.push('RECEIPT_DIGEST_MISMATCH');
const expectedId = 'pa_' + String(receiptDigest || '').slice('sha256:'.length, 'sha256:'.length + 16);
if (receiptId !== expectedId) errors.push('RECEIPT_ID_MISMATCH');
if (signature) {
  if (signature.alg !== 'ed25519') errors.push('RECEIPT_SIGNATURE_INVALID');
  else if (!registryPath) errors.push('TRUST_REGISTRY_REQUIRED');
  else {
    const reg = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
    const key = (reg.keys || []).find(k => k.keyId === signature.keyId);
    if (!key) errors.push('TRUST_KEY_NOT_FOUND');
    else if (key.status !== 'ACTIVE') errors.push('TRUST_KEY_NOT_ACTIVE');
    else if (key.purpose && key.purpose !== 'receipt' && key.purpose !== 'any') errors.push('TRUST_KEY_PURPOSE_MISMATCH');
    else if (Number.isInteger(key.validFrom) && Number.isInteger(nowArg) && nowArg < key.validFrom) errors.push('TRUST_KEY_NOT_YET_VALID');
    else if (Number.isInteger(key.validUntil) && Number.isInteger(nowArg) && nowArg >= key.validUntil) errors.push('TRUST_KEY_EXPIRED');
    else {
      try {
        const payload = Buffer.from(canonicalJson({ receiptDigest, receiptId }), 'utf8');
        const ok = cryptoVerify(null, payload, key.publicKeyPem, Buffer.from(String(signature.value || ''), 'base64'));
        if (!ok) errors.push('RECEIPT_SIGNATURE_INVALID');
      } catch { errors.push('RECEIPT_SIGNATURE_INVALID'); }
    }
  }
}
if (errors.length) { console.error('RECEIPT: FAIL'); for (const e of errors) console.error('- ' + e); process.exit(1); }
console.log('RECEIPT: OK');
console.log('receiptDigest=' + receiptDigest);
