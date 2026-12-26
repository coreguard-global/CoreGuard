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

const argv = process.argv.slice(2);
const receiptPath = argv[0];
const registryFlag = argv.indexOf('--trust-registry');
const nowFlag = argv.indexOf('--now');
const registryPath = registryFlag >= 0 ? argv[registryFlag + 1] : null;
const nowProvided = nowFlag >= 0;
const rawNow = nowFlag >= 0 ? argv[nowFlag + 1] : null;
const nowArg = nowProvided ? Number(rawNow) : null;
if (!receiptPath) { console.error('Usage: node verify-receipt.mjs <receipt.json> [--trust-registry <registry.json> --now <epoch>]'); process.exit(2); }
if (registryFlag >= 0 && (!registryPath || registryPath.startsWith('--'))) { console.error('--trust-registry requires a path'); process.exit(2); }
if (nowFlag >= 0 && (!rawNow || rawNow.startsWith('--'))) { console.error('--now requires an epoch value'); process.exit(2); }

let signed;
try { signed = JSON.parse(fs.readFileSync(receiptPath, 'utf8')); } catch { console.error('RECEIPT: FAIL'); console.error('- RECEIPT_INVALID'); process.exit(1); }
if (!signed || typeof signed !== 'object' || Array.isArray(signed)) { console.error('RECEIPT: FAIL'); console.error('- RECEIPT_INVALID'); process.exit(1); }
const { signature, receiptDigest, receiptId, ...body } = signed;
const recomputed = digestObject(body);
const errors = [];
if (nowProvided && (!Number.isInteger(nowArg) || nowArg < 0)) errors.push('INVALID_NOW_ARGUMENT');
if (receiptDigest !== recomputed) errors.push('RECEIPT_DIGEST_MISMATCH');
const expectedId = 'pa_' + String(receiptDigest || '').slice('sha256:'.length, 'sha256:'.length + 16);
if (receiptId !== expectedId) errors.push('RECEIPT_ID_MISMATCH');
if (signature) {
  if (typeof signature !== 'object' || Array.isArray(signature) || signature.alg !== 'ed25519') errors.push('RECEIPT_SIGNATURE_INVALID');
  else if (!registryPath) errors.push('TRUST_REGISTRY_REQUIRED');
  else {
    let reg;
    try { reg = JSON.parse(fs.readFileSync(registryPath, 'utf8')); } catch { reg = null; }
    if (!reg || typeof reg !== 'object' || !Array.isArray(reg.keys)) errors.push('TRUST_REGISTRY_INVALID');
    else {
      const key = reg.keys.find(k => k && k.keyId === signature.keyId);
      if (!key) errors.push('TRUST_KEY_NOT_FOUND');
      else if (key.status !== 'ACTIVE') errors.push('TRUST_KEY_NOT_ACTIVE');
      else if (key.purpose && key.purpose !== 'receipt' && key.purpose !== 'any') errors.push('TRUST_KEY_PURPOSE_MISMATCH');
      else if ((key.validFrom !== undefined && !Number.isInteger(key.validFrom)) || (key.validUntil !== undefined && !Number.isInteger(key.validUntil))) errors.push('TRUST_KEY_INVALID');
      else if ((key.validFrom !== undefined || key.validUntil !== undefined) && !Number.isInteger(nowArg)) errors.push('TRUST_EVALUATION_TIME_REQUIRED');
      else if (Number.isInteger(key.validFrom) && nowArg < key.validFrom) errors.push('TRUST_KEY_NOT_YET_VALID');
      else if (Number.isInteger(key.validUntil) && nowArg >= key.validUntil) errors.push('TRUST_KEY_EXPIRED');
      else {
        try {
          const payload = Buffer.from(canonicalJson({ receiptDigest, receiptId }), 'utf8');
          const ok = cryptoVerify(null, payload, key.publicKeyPem, Buffer.from(String(signature.value || ''), 'base64'));
          if (!ok) errors.push('RECEIPT_SIGNATURE_INVALID');
        } catch { errors.push('RECEIPT_SIGNATURE_INVALID'); }
      }
    }
  }
}
if (errors.length) { console.error('RECEIPT: FAIL'); for (const e of errors) console.error('- ' + e); process.exit(1); }
console.log('RECEIPT: OK');
console.log('receiptDigest=' + receiptDigest);
