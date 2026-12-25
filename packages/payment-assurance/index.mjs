import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function sha256(buf) { return createHash('sha256').update(buf).digest('hex'); }
function isInt(n) { return Number.isInteger(n) && Number.isFinite(n); }
function nonEmpty(v) { return typeof v === 'string' && v.length > 0; }

export function hashBytes(buf) { return 'sha256:' + sha256(buf); }
export function hashFile(filePath) { return hashBytes(fs.readFileSync(filePath)); }
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}
export function digestObject(obj) { return 'sha256:' + sha256(Buffer.from(canonicalJson(obj), 'utf8')); }

export function verifyPinnedManifest({ dir, expectedManifestSha256, requirePin = false }) {
  const manifestPath = path.join(dir, 'manifest.json');
  let raw;
  try { raw = fs.readFileSync(manifestPath); } catch { return { ok: false, reason: 'MANIFEST_UNREADABLE', manifestSha256: null, errors: ['manifest unreadable'] }; }
  const manifestSha256 = hashBytes(raw);
  // External pin: caller/repo pins expected manifest hash. If provided, it must match.
  if (requirePin && !nonEmpty(expectedManifestSha256)) {
    return { ok: false, reason: 'MANIFEST_PIN_REQUIRED', manifestSha256, errors: ['expected manifest sha256 pin is required'] };
  }
  if (nonEmpty(expectedManifestSha256) && manifestSha256 !== expectedManifestSha256) {
    return { ok: false, reason: 'MANIFEST_PIN_MISMATCH', manifestSha256, errors: ['manifest hash does not match expected pin'] };
  }
  let manifest;
  try { manifest = JSON.parse(raw.toString('utf8')); } catch { return { ok: false, reason: 'MANIFEST_INVALID', manifestSha256, errors: ['manifest invalid json'] }; }
  const files = manifest?.files;
  if (!files || typeof files !== 'object') return { ok: false, reason: 'MANIFEST_INVALID', manifestSha256, errors: ['manifest.files missing'] };
  const errors = [];
  for (const [name, expected] of Object.entries(files)) {
    if (!nonEmpty(name) || name.includes('..') || path.isAbsolute(name) || name.includes('/') || name.includes('\\')) { errors.push(`invalid entry: ${name}`); continue; }
    let actual;
    try { actual = hashFile(path.join(dir, name)); } catch { errors.push(`missing:${name}`); continue; }
    if (actual !== expected) errors.push(`hash_mismatch:${name}`);
  }
  return { ok: errors.length === 0, reason: errors.length ? 'MANIFEST_FILE_MISMATCH' : 'OK', manifestSha256, manifest, errors };
}

// Deterministic local replay/idempotency guard (in-memory). Fail-closed on conflict.
export function createReplayGuard() {
  const seen = new Map();
  return {
    register({ idempotencyKey, decisionDigest, now }) {
      if (!nonEmpty(idempotencyKey)) return { ok: false, reason: 'INVALID_IDEMPOTENCY_KEY' };
      const prev = seen.get(idempotencyKey);
      if (!prev) {
        const rec = { idempotencyKey, decisionDigest, firstSeenAt: now, count: 1 };
        seen.set(idempotencyKey, rec);
        return { ok: true, kind: 'FIRST_SEEN', record: rec };
      }
      if (prev.decisionDigest !== decisionDigest) {
        return { ok: false, kind: 'CONFLICT', reason: 'IDEMPOTENCY_CONFLICT', record: { ...prev, count: prev.count + 1 } };
      }
      prev.count += 1;
      return { ok: true, kind: 'REPLAY', reason: 'DUPLICATE_SAME_DECISION', record: { ...prev } };
    },
    snapshot() { return Array.from(seen.values()).map(v => ({ ...v })); }
  };
}

export function issueDecisionReceipt({
  schema = 'coreguard.payment-assurance.receipt/1',
  evaluationTime,
  caseId,
  decision,
  reason,
  inputDigest,
  evidenceDigests = [],
  policyVersion = 'payment-assurance-v0.2',
  engine = null,
  manifestSha256 = null,
  previousReceiptHash = null,
  notes = []
}) {
  const body = {
    schema,
    issuedAt: evaluationTime,
    caseId: caseId ?? null,
    decision,
    reason,
    inputDigest,
    evidenceDigests,
    policyVersion,
    engine,
    manifestSha256,
    previousReceiptHash,
    boundaries: {
      syntheticOnly: true,
      verifiedNotSafe: true,
      noSettlementClaim: true,
      note: 'Decision receipt is a policy/evidence artifact only. VERIFIED != SAFE.'
    },
    notes
  };
  const receiptDigest = digestObject(body); // deterministic (no random id inside body)
  const receiptId = 'pa_' + receiptDigest.slice('sha256:'.length, 'sha256:'.length + 16);
  return { ...body, receiptId, receiptDigest };
}


export function createFileReplayGuard(filePath) {
  function load() {
    try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch { return { records: {} }; }
  }
  function save(state) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = filePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, filePath);
  }
  return {
    register({ idempotencyKey, decisionDigest, now }) {
      if (!nonEmpty(idempotencyKey)) return { ok: false, reason: 'INVALID_IDEMPOTENCY_KEY' };
      const state = load();
      const prev = state.records[idempotencyKey];
      if (!prev) {
        const rec = { idempotencyKey, decisionDigest, firstSeenAt: now, count: 1 };
        state.records[idempotencyKey] = rec; save(state);
        return { ok: true, kind: 'FIRST_SEEN', record: rec };
      }
      if (prev.decisionDigest !== decisionDigest) {
        prev.count += 1; state.records[idempotencyKey] = prev; save(state);
        return { ok: false, kind: 'CONFLICT', reason: 'IDEMPOTENCY_CONFLICT', record: { ...prev } };
      }
      prev.count += 1; state.records[idempotencyKey] = prev; save(state);
      return { ok: true, kind: 'REPLAY', reason: 'DUPLICATE_SAME_DECISION', record: { ...prev } };
    },
    snapshot() { const state = load(); return Object.values(state.records); }
  };
}
