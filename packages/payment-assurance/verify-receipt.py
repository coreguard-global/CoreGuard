import json, hashlib, sys

def canonical_json(value):
    if value is None or isinstance(value, (bool, int, float, str)):
        return json.dumps(value, separators=(',', ':'), ensure_ascii=False)
    if isinstance(value, list):
        return '[' + ','.join(canonical_json(v) for v in value) + ']'
    if isinstance(value, dict):
        keys = sorted(value.keys())
        return '{' + ','.join(json.dumps(k, ensure_ascii=False) + ':' + canonical_json(value[k]) for k in keys) + '}'
    raise TypeError(type(value))

def digest_object(obj):
    raw = canonical_json(obj).encode('utf-8')
    return 'sha256:' + hashlib.sha256(raw).hexdigest()

if len(sys.argv) < 2:
    print('Usage: python verify-receipt.py <receipt.json>', file=sys.stderr); sys.exit(2)
try:
    with open(sys.argv[1], 'r', encoding='utf-8') as f:
        signed = json.load(f)
except Exception:
    print('RECEIPT: FAIL')
    print('- RECEIPT_INVALID')
    sys.exit(1)
if not isinstance(signed, dict):
    print('RECEIPT: FAIL')
    print('- RECEIPT_INVALID')
    sys.exit(1)
signature_present = 'signature' in signed
signature = signed.pop('signature', None)
receipt_digest = signed.pop('receiptDigest', None)
receipt_id = signed.pop('receiptId', None)
body = signed
recomputed = digest_object(body)
errors = []
if receipt_digest != recomputed:
    errors.append('RECEIPT_DIGEST_MISMATCH')
expected_id = 'pa_' + str(receipt_digest or '')[len('sha256:'):len('sha256:')+16]
if receipt_id != expected_id:
    errors.append('RECEIPT_ID_MISMATCH')
# Fail closed: this stdlib-only verifier cannot verify Ed25519 signatures.
# A signed receipt is never reported OK without signature verification.
if signature_present:
    errors.append('RECEIPT_SIGNATURE_UNVERIFIED')
if errors:
    print('RECEIPT: FAIL')
    for e in errors:
        if e == 'RECEIPT_SIGNATURE_UNVERIFIED':
            print('- ' + e + ': stdlib Python cannot verify Ed25519; use verify-receipt.mjs with --trust-registry')
        else:
            print('- ' + e)
    sys.exit(1)
print('RECEIPT: OK (unsigned receipt: digest/id verified; no signature present)')
print('receiptDigest=' + str(receipt_digest))
