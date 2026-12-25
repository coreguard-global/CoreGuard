import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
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
      if (!nonEmpty(idempotencyKey)) return { ok: false, reason: 'INVALID_IDEMPOTENCY_KEY', executionAllowed: false };
      const prev = seen.get(idempotencyKey);
      if (!prev) {
        const rec = { idempotencyKey, decisionDigest, firstSeenAt: now, count: 1 };
        seen.set(idempotencyKey, rec);
        return { ok: true, kind: 'FIRST_SEEN', executionAllowed: true, record: rec };
      }
      if (prev.decisionDigest !== decisionDigest) {
        return { ok: false, kind: 'CONFLICT', reason: 'IDEMPOTENCY_CONFLICT', executionAllowed: false, record: { ...prev, count: prev.count + 1 } };
      }
      prev.count += 1;
      return { ok: true, kind: 'REPLAY', reason: 'DUPLICATE_SAME_DECISION', executionAllowed: false, record: { ...prev } };
    },
    snapshot() { return Array.from(seen.values()).map(v => ({ ...v })); }
  };
}

function sleepMs(ms) { const end = Date.now() + ms; while (Date.now() < end) { /* busy-wait small */ } }

function withFileLock(lockPath, fn, { timeoutMs = 2000, staleMs = 10000 } = {}) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const start = Date.now();
  while (true) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try { fs.writeFileSync(fd, String(process.pid)); } finally { fs.closeSync(fd); }
      try { return fn(); } finally { try { fs.unlinkSync(lockPath); } catch {} }
    } catch (e) {
      if (e && e.code === 'EEXIST') {
        try {
          const st = fs.statSync(lockPath);
          if (Date.now() - st.mtimeMs > staleMs) { try { fs.unlinkSync(lockPath); } catch {} continue; }
        } catch {}
        if (Date.now() - start > timeoutMs) return { ok: false, reason: 'REPLAY_STORE_LOCK_TIMEOUT' };
        sleepMs(10);
        continue;
      }
      return { ok: false, reason: 'REPLAY_STORE_LOCK_ERROR' };
    }
  }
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

export function verifyDecisionReceipt(receipt) {
  if (!receipt || typeof receipt !== 'object') return { ok: false, reason: 'RECEIPT_INVALID' };
  const { receiptDigest, receiptId, ...body } = receipt;
  if (!nonEmpty(receiptDigest) || !/^sha256:[a-f0-9]{64}$/i.test(receiptDigest)) return { ok: false, reason: 'RECEIPT_DIGEST_INVALID' };
  const recomputed = digestObject(body);
  if (recomputed !== receiptDigest) return { ok: false, reason: 'RECEIPT_DIGEST_MISMATCH', recomputed };
  const expectedId = 'pa_' + receiptDigest.slice('sha256:'.length, 'sha256:'.length + 16);
  if (receiptId !== expectedId) return { ok: false, reason: 'RECEIPT_ID_MISMATCH', expectedId };
  return { ok: true, reason: 'OK', receiptDigest };
}

export function verifyEvidenceAuthenticity(ev, { now, purchaseId = null, hmacKey = null, requireSignature = false } = {}) {
  if (ev === false || ev === null || ev === undefined) return { ok: false, reason: 'NEW_EVIDENCE_REQUIRED' };
  if (ev === true || typeof ev !== 'object' || Array.isArray(ev)) return { ok: false, reason: 'INVALID_NEW_EVIDENCE' };
  if (!nonEmpty(ev.source) || !nonEmpty(ev.digest) || !isInt(ev.observedAt)) return { ok: false, reason: 'INVALID_NEW_EVIDENCE' };
  if (!/^sha256:[a-f0-9]{64}$/i.test(ev.digest)) return { ok: false, reason: 'INVALID_NEW_EVIDENCE' };
  if (isInt(now) && ev.observedAt > now) return { ok: false, reason: 'INVALID_NEW_EVIDENCE' };
  if (ev.boundToPurchaseId !== undefined && !nonEmpty(ev.boundToPurchaseId)) return { ok: false, reason: 'INVALID_NEW_EVIDENCE' };
  if (purchaseId && nonEmpty(ev.boundToPurchaseId) && ev.boundToPurchaseId !== purchaseId) return { ok: false, reason: 'INVALID_NEW_EVIDENCE' };

  // Optional payload-digest binding: if payload provided, digest must match canonical payload.
  if (ev.payload !== undefined) {
    const expected = digestObject(ev.payload);
    if (expected !== ev.digest) return { ok: false, reason: 'EVIDENCE_DIGEST_MISMATCH' };
  }

  // Optional HMAC authenticity (reference). Fail closed when signature present but unverifiable/invalid.
  const sig = ev.hmac;
  if (sig !== undefined || requireSignature) {
    if (!sig || typeof sig !== 'object') return { ok: false, reason: 'EVIDENCE_SIGNATURE_INVALID' };
    if (sig.alg !== 'hmac-sha256' || !nonEmpty(sig.value)) return { ok: false, reason: 'EVIDENCE_SIGNATURE_INVALID' };
    if (!nonEmpty(hmacKey)) return { ok: false, reason: 'EVIDENCE_SIGNATURE_KEY_MISSING' };
    const mac = 'sha256:' + createHmac('sha256', hmacKey).update(Buffer.from(canonicalJson({ source: ev.source, digest: ev.digest, observedAt: ev.observedAt, boundToPurchaseId: ev.boundToPurchaseId ?? null, payload: ev.payload ?? null }), 'utf8')).digest('hex');
    const a = Buffer.from(mac);
    const b = Buffer.from(String(sig.value));
    if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: 'EVIDENCE_SIGNATURE_INVALID' };
  }
  return { ok: true, reason: 'OK' };
}

export function createFileReplayGuard(filePath, opts = {}) {
  function load() {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const state = JSON.parse(raw);
      if (!state || typeof state !== 'object' || Array.isArray(state) || !state.records || typeof state.records !== 'object' || Array.isArray(state.records)) {
        return { error: { ok: false, reason: 'REPLAY_STORE_CORRUPT', executionAllowed: false } };
      }
      return { state };
    } catch (e) {
      if (e && e.code === 'ENOENT') return { state: { records: {} } };
      // fail-closed: unreadable/corrupt store must not become an empty store
      return { error: { ok: false, reason: 'REPLAY_STORE_UNREADABLE', executionAllowed: false } };
    }
  }
  function save(state) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = filePath + '.tmp';
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeFileSync(fd, JSON.stringify(state, null, 2) + '\n', 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, filePath);
    // best-effort dir fsync (not supported everywhere)
    try { const dfd = fs.openSync(path.dirname(filePath), 'r'); try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); } } catch {}
  }
  const lockPath = filePath + '.lock';
  return {
    register({ idempotencyKey, decisionDigest, now }) {
      if (!nonEmpty(idempotencyKey)) return { ok: false, reason: 'INVALID_IDEMPOTENCY_KEY', executionAllowed: false };
      return withFileLock(lockPath, () => {
        const loaded = load();
        if (loaded.error) return loaded.error;
        const state = loaded.state;
        const prev = state.records[idempotencyKey];
        if (!prev) {
          const rec = { idempotencyKey, decisionDigest, firstSeenAt: now, count: 1 };
          state.records[idempotencyKey] = rec; save(state);
          return { ok: true, kind: 'FIRST_SEEN', executionAllowed: true, record: rec };
        }
        if (prev.decisionDigest !== decisionDigest) {
          prev.count += 1; state.records[idempotencyKey] = prev; save(state);
          return { ok: false, kind: 'CONFLICT', reason: 'IDEMPOTENCY_CONFLICT', executionAllowed: false, record: { ...prev } };
        }
        prev.count += 1; state.records[idempotencyKey] = prev; save(state);
        return { ok: true, kind: 'REPLAY', reason: 'DUPLICATE_SAME_DECISION', executionAllowed: false, record: { ...prev } };
      }, opts);
    },
    snapshot() {
      return withFileLock(lockPath, () => {
        const loaded = load();
        if (loaded.error) return loaded.error;
        return { ok: true, records: Object.values(loaded.state.records) };
      }, opts);
    }
  };
}
