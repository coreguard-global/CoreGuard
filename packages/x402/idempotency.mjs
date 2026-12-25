/**
 * idempotency.mjs — CG-X402-IDEM/1, a caller-owned pre-sign reservation gate.
 *
 * What this is: a deterministic state machine for the "same purchase, two
 * concurrent signer calls" window. It answers exactly two questions — may this
 * caller enter the signer, and what does the duplicate get back? — from a
 * caller-supplied purchase id, an AUTHENTICATED owner, and a digest of the
 * canonical intent.
 *
 * What this is NOT, and never becomes from inside this file:
 *   - it is NOT a signer, a network client, or a durable store of its own;
 *   - it is NOT a facilitator, a settlement, or a receipt of value;
 *   - it makes NO safety, finality, compatibility or endorsement claim.
 *
 * VERIFIED ≠ SAFE: this module verifies the shape of a caller-supplied claim
 * and the identity of the caller that made it. It does not make the purchase
 * safe, and it cannot observe anything that happens after a signature exists.
 *
 * The store is injected. The reference store below is in-memory and atomic
 * only within one process. A cross-process deployment MUST inject a store
 * whose insert-if-absent is atomic (BEGIN IMMEDIATE + UNIQUE, or a
 * single-writer actor). That boundary is stated, not implied.
 */

import { createHash, createHmac } from "node:crypto";
import { canonicalize } from "../canonical/index.js";

export const IDEMPOTENCY_SPEC = "CG-X402-IDEM/1";
export const IDEMPOTENCY_BOUNDARY =
  "VERIFIED ≠ SAFE — no network, no signing, no settlement; caller-supplied evidence only";

export const RESERVATION_STATES = Object.freeze(["RESERVED", "SIGNED", "SETTLED"]);
export const INTENT_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
export const IDEMPOTENCY_KEY_RE = /^[a-zA-Z0-9_-]{16,128}$/;

/**
 * classifyIdempotencyKey — close the malformed-identifier fork.
 *
 * `absent` means the header was not there: no dedupe was attempted and the
 * request proceeds normally. `malformed_identifier` is its own named answer
 * for a header that is present but fails the pattern; it is never folded into
 * `absent`. `ok` carries the honored key.
 */
export function classifyIdempotencyKey(value) {
  if (value === undefined || value === null) {
    return Object.freeze({ present: false, code: "absent", key: null });
  }
  if (typeof value !== "string" || !IDEMPOTENCY_KEY_RE.test(value)) {
    return Object.freeze({ present: true, code: "malformed_identifier", key: null });
  }
  return Object.freeze({ present: true, code: "ok", key: value });
}

/**
 * The executable block behind the normative paragraph: every CG-X402-IDEM/1
 * code maps to its HTTP answer. Replay and accepted first attempts are 200;
 * named conflicts are 409; an in-flight duplicate is 503 `settlement_pending`;
 * an ambiguous settle is 503 `settlement_unknown`; a malformed key is its own
 * 400 `malformed_identifier`. No mapped code returns 402: after a settle
 * attempt a fresh 402 would invite a second payment.
 */
export const HTTP_STATUS_MAP = Object.freeze({
  RESERVED: Object.freeze({ status: 200, code: "reserved" }),
  SIGNED: Object.freeze({ status: 200, code: "signed" }),
  SETTLED: Object.freeze({ status: 200, code: "settled" }),
  ACCEPTED: Object.freeze({ status: 200, code: "accepted" }),
  REPLAY: Object.freeze({ status: 200, code: "replay" }),
  RECEIPT_REPLAY: Object.freeze({ status: 200, code: "replay" }),
  INTENT_MISMATCH: Object.freeze({ status: 409, code: "intent_mismatch" }),
  OWNER_CONFLICT: Object.freeze({ status: 409, code: "conflict" }),
  PAYER_CONFLICT: Object.freeze({ status: 409, code: "conflict" }),
  RESERVATION_LAPSED: Object.freeze({ status: 409, code: "reservation_lapsed" }),
  RESERVATION_EXPIRED: Object.freeze({ status: 409, code: "reservation_expired" }),
  ARTIFACT_ALREADY_ATTACHED: Object.freeze({ status: 409, code: "artifact_already_attached" }),
  RECEIPT_CONFLICT: Object.freeze({ status: 409, code: "receipt_conflict" }),
  NOT_SIGNED: Object.freeze({ status: 409, code: "not_signed" }),
  PENDING: Object.freeze({ status: 503, code: "settlement_pending", retryAfterSeconds: 1 }),
  UNKNOWN_RECONCILE_REQUIRED: Object.freeze({ status: 503, code: "settlement_unknown" }),
  MALFORMED_IDENTIFIER: Object.freeze({ status: 400, code: "malformed_identifier" }),
  INVALID_PURCHASE_ID: Object.freeze({ status: 400, code: "invalid_purchase_id" }),
  INVALID_INTENT_DIGEST: Object.freeze({ status: 400, code: "invalid_intent_digest" }),
  INVALID_PAYLOAD_DIGEST: Object.freeze({ status: 400, code: "invalid_payload_digest" }),
  NO_ARTIFACT: Object.freeze({ status: 400, code: "no_artifact" }),
  NO_RECEIPT: Object.freeze({ status: 400, code: "no_receipt" }),
  INVALID_CLOCK: Object.freeze({ status: 500, code: "invalid_clock" }),
  PAYER_NOT_VERIFIED: Object.freeze({ status: 401, code: "payer_not_verified" }),
  UNAUTHENTICATED: Object.freeze({ status: 401, code: "unauthenticated" }),
  NOT_RESERVED: Object.freeze({ status: 404, code: "not_reserved" }),
  EXPIRED: Object.freeze({ status: 410, code: "expired" }),
});

export function httpStatusFor(code) {
  const hit = HTTP_STATUS_MAP[code];
  if (!hit) throw new TypeError(`httpStatusFor: unknown CG-X402-IDEM/1 code ${JSON.stringify(code)}`);
  return hit;
}

/** Digest of a caller-supplied canonical intent. No terms are invented here. */
export function intentDigestOf(intent) {
  if (intent === null || typeof intent !== "object" || Array.isArray(intent)) {
    throw new TypeError("intentDigestOf: intent must be an object of caller-supplied terms");
  }
  return "sha256:" + createHash("sha256").update(canonicalize(intent), "utf8").digest("hex");
}

export const NONCE_DERIVATION_SPEC = "CG-X402-NONCE/1";
export const NONCE_DERIVATION_BOUNDARY =
  "Client-held secret HMAC-SHA256; no network, no signing; the nonce is not a payment proof";

/** Digest of the full payment requirements a held authorization was signed against. */
export function paymentRequirementsDigestOf(requirements) {
  if (requirements === null || typeof requirements !== "object" || Array.isArray(requirements)) {
    throw new TypeError("paymentRequirementsDigestOf: requirements must be an object");
  }
  return "sha256:" + createHash("sha256").update(canonicalize(requirements), "utf8").digest("hex");
}

/**
 * Derive a deterministic purchase nonce under a client-held secret.
 * Same purchase + same full requirements = same nonce. A changed term changes
 * the requirements digest and the nonce; the ledger must refuse that as a
 * conflict for the purchase, not treat it as a fresh signing opportunity.
 */
export function derivePurchaseNonce({ clientSecret, purchaseId, intentDigest, requirementsDigest } = {}) {
  if (typeof clientSecret !== "string" || clientSecret.length < 32) {
    throw new TypeError("derivePurchaseNonce: clientSecret must be a client-held string of at least 32 characters");
  }
  if (typeof purchaseId !== "string" || purchaseId.length < 8) {
    throw new TypeError("derivePurchaseNonce: purchaseId must be at least 8 characters");
  }
  if (typeof intentDigest !== "string" || !INTENT_DIGEST_RE.test(intentDigest)) {
    throw new TypeError("derivePurchaseNonce: intentDigest must be sha256:<64hex>");
  }
  if (typeof requirementsDigest !== "string" || !INTENT_DIGEST_RE.test(requirementsDigest)) {
    throw new TypeError("derivePurchaseNonce: requirementsDigest must be sha256:<64hex>");
  }
  const body = canonicalize({ spec: NONCE_DERIVATION_SPEC, purchaseId, intentDigest, requirementsDigest });
  return "0x" + createHmac("sha256", Buffer.from(clientSecret, "utf8")).update(body, "utf8").digest("hex");
}

/**
 * Exit conditions for the unknown state. Expiry alone is not proof that nothing
 * settled. Re-present only inside the validity window; after expiry, only
 * "window passed, nonce status known, nonce unconsumed" may read as unpaid.
 */
export function classifyUnknownExit({ nowSeconds, validUntilSeconds, nonceConsumed, nonceStatusKnown, settlementEvidence } = {}) {
  if (!Number.isInteger(nowSeconds) || !Number.isInteger(validUntilSeconds)) {
    return Object.freeze({ code: "INVALID_INPUT", resignPermitted: false });
  }
  if (settlementEvidence === "settled" && nonceConsumed === false) {
    return Object.freeze({ code: "EVIDENCE_CONFLICT", resignPermitted: false });
  }
  if (settlementEvidence === "not_settled" && nonceConsumed === true) {
    return Object.freeze({ code: "EVIDENCE_CONFLICT", resignPermitted: false });
  }
  if (settlementEvidence === "settled" || nonceConsumed === true) {
    return Object.freeze({ code: "SETTLED_CONFIRMED", resignPermitted: false });
  }
  if (nowSeconds < validUntilSeconds) {
    return Object.freeze({ code: "HOLD_UNKNOWN", resignPermitted: false, reason: "inside_validity_window" });
  }
  if (nonceStatusKnown !== true || nonceConsumed !== false) {
    return Object.freeze({ code: "HOLD_UNKNOWN", resignPermitted: false, reason: "nonce_status_unknown" });
  }
  return Object.freeze({ code: "NOT_PAID_PROVEN", resignPermitted: true, reason: "window_passed_nonce_unconsumed" });
}

/**
 * Reference in-memory store. Atomic within one event loop only; never
 * presented as cross-process coordination. `insertIfAbsent` is the single
 * primitive every caller relies on — no read-then-write anywhere else.
 */
export function createMemoryStore() {
  const rows = new Map();
  return Object.freeze({
    insertIfAbsent(key, makeRow) {
      if (rows.has(key)) return { inserted: false, row: rows.get(key) };
      const row = makeRow();
      rows.set(key, row);
      return { inserted: true, row };
    },
    get(key) {
      return rows.has(key) ? rows.get(key) : null;
    },
    compareAndSet(key, expectedState, nextRow) {
      const current = rows.get(key);
      if (!current || current.state !== expectedState) return { ok: false, row: current ?? null };
      rows.set(key, nextRow);
      return { ok: true, row: nextRow };
    },
    size() {
      return rows.size;
    },
  });
}

function awaitImportSqlite() {
  // node:sqlite is synchronous in Node 22+.
  const mod = process.getBuiltinModule?.("node:sqlite");
  if (mod?.DatabaseSync) return { DatabaseSync: mod.DatabaseSync };
  return { DatabaseSync: Function('return require("node:sqlite")')().DatabaseSync };
}

const SQLITE_BUSY = 5;
const isSqliteBusy = (e) =>
  e?.errcode === SQLITE_BUSY || /database is locked|SQLITE_BUSY/i.test(`${e?.errstr ?? ""} ${e?.message ?? ""}`);
const sleepSync = (ms) => {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* Atomics.wait unavailable: retry immediately */ }
};

/**
 * Run one PRAGMA/DDL statement, retrying a bounded number of times on
 * SQLITE_BUSY. `busy_timeout` covers ordinary statement contention, but
 * switching the journal mode to WAL takes an exclusive lock and SQLite reports
 * SQLITE_BUSY instead of waiting on the busy handler while another process
 * holds one — so two processes opening the same fresh DB file at once raced
 * here and one died with "database is locked".
 */
function execBusyRetry(db, sql, { attempts = 100, delayMs = 50 } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      db.exec(sql);
      return;
    } catch (e) {
      if (!isSqliteBusy(e) || attempt >= attempts - 1) throw e;
      sleepSync(delayMs);
    }
  }
}

/**
 * Durable SQLite store for the purchase gate (Node >=22 node:sqlite,
 * experimental). Atomic across processes that share the same DB file through
 * SQLite locking and the PRIMARY KEY constraint. This is durability/atomicity
 * evidence for the store boundary, not settlement finality and not a safety
 * claim. The gate persists every state transition through `save`.
 */
export function createSqliteIdemStore({ dbPath = ":memory:" } = {}) {
  let DatabaseSync;
  try { ({ DatabaseSync } = awaitImportSqlite()); } catch (e) { throw new Error(`createSqliteIdemStore: node:sqlite unavailable: ${e.message}`); }
  const db = new DatabaseSync(dbPath);
  db.exec(`PRAGMA busy_timeout=5000;`);
  execBusyRetry(db, `PRAGMA journal_mode=WAL;`);
  execBusyRetry(db, `PRAGMA synchronous=FULL;`);
  execBusyRetry(db, `CREATE TABLE IF NOT EXISTS idem_rows (
    row_key TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    purchase_id TEXT NOT NULL,
    intent_digest TEXT NOT NULL,
    state TEXT NOT NULL,
    row_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`);
  const getStmt = db.prepare(`SELECT row_json FROM idem_rows WHERE row_key=?`);
  const insStmt = db.prepare(`INSERT INTO idem_rows(row_key,owner,purchase_id,intent_digest,state,row_json,updated_at) VALUES(?,?,?,?,?,?,?)`);
  const updStmt = db.prepare(`UPDATE idem_rows SET state=?, row_json=?, updated_at=? WHERE row_key=?`);
  const casStmt = db.prepare(`UPDATE idem_rows SET state=?, row_json=?, updated_at=? WHERE row_key=? AND state=?`);
  const countStmt = db.prepare(`SELECT COUNT(*) AS n FROM idem_rows`);
  const parse = (r) => (r ? JSON.parse(r.row_json) : null);
  return Object.freeze({
    kind: "sqlite",
    durable: dbPath !== ":memory:",
    dbPath,
    insertIfAbsent(key, makeRow) {
      const existing = parse(getStmt.get(key));
      if (existing) return { inserted: false, row: existing };
      const row = makeRow();
      try {
        insStmt.run(key, row.owner, row.purchaseId, row.intentDigest, row.state, JSON.stringify(row), Number(row.reservedAt ?? 0));
        return { inserted: true, row: structuredClone(row) };
      } catch (e) {
        // PRIMARY KEY race: another process won.
        const after = parse(getStmt.get(key));
        if (after) return { inserted: false, row: after };
        throw e;
      }
    },
    get(key) { return parse(getStmt.get(key)); },
    save(key, row) { updStmt.run(row.state, JSON.stringify(row), Number(row.reservedAt ?? 0), key); return { ok: true }; },
    compareAndSet(key, expectedState, nextRow) {
      const res = casStmt.run(nextRow.state, JSON.stringify(nextRow), Number(nextRow.reservedAt ?? 0), key, expectedState);
      if (Number(res.changes) === 1) return { ok: true, row: structuredClone(nextRow) };
      return { ok: false, row: parse(getStmt.get(key)) };
    },
    size() { return Number(countStmt.get().n); },
    close() { db.close(); },
  });
}

function isPositiveInt(value) {
  return Number.isInteger(value) && value > 0;
}

function keyFor(owner, purchaseId) {
  return `${owner}\u0000${purchaseId}`;
}

/**
 * createPurchaseGate — the caller-side reservation boundary.
 *
 * @param {object} opts
 * @param {object} [opts.store]              injected store with insertIfAbsent/get
 * @param {function} opts.authenticate        (ctx) => ({ owner })|null. THE ONLY
 *                                            source of owner identity. A value
 *                                            asserted in ctx is never trusted.
 * @param {function} [opts.clock]             () => epoch seconds (injected)
 * @param {number} opts.maxTimeoutSeconds     scheme timeout the intent may use
 * @param {number} opts.reservationTtlSeconds MUST be >= maxTimeoutSeconds; a
 *                                            shorter TTL reopens the window
 *                                            while a valid authorization is live.
 * @param {number} [opts.artifactRetentionSeconds] MUST be >= reservationTtlSeconds.
 *                                            The artifact stays replayable until
 *                                            the authorization can no longer settle.
 */
export function createPurchaseGate({
  store = createMemoryStore(),
  authenticate,
  clock = () => Math.floor(Date.now() / 1000),
  maxTimeoutSeconds,
  reservationTtlSeconds,
  artifactRetentionSeconds,
} = {}) {
  if (typeof authenticate !== "function") {
    throw new TypeError("createPurchaseGate: authenticate(ctx) is required — owner identity cannot be asserted");
  }
  if (!store || typeof store.insertIfAbsent !== "function" || typeof store.get !== "function") {
    throw new TypeError("createPurchaseGate: store must provide insertIfAbsent(key, makeRow) and get(key)");
  }
  if (!isPositiveInt(maxTimeoutSeconds) || !isPositiveInt(reservationTtlSeconds)) {
    throw new TypeError("createPurchaseGate: maxTimeoutSeconds and reservationTtlSeconds must be positive integers");
  }
  if (reservationTtlSeconds < maxTimeoutSeconds) {
    throw new RangeError("createPurchaseGate: reservationTtlSeconds must be >= maxTimeoutSeconds — a slow but valid authorization must not fall out of the table");
  }
  const retainFor = artifactRetentionSeconds === undefined ? reservationTtlSeconds + maxTimeoutSeconds : artifactRetentionSeconds;
  if (!isPositiveInt(retainFor) || retainFor < reservationTtlSeconds) {
    throw new RangeError("createPurchaseGate: artifactRetentionSeconds must be >= reservationTtlSeconds");
  }

  function ownerFrom(ctx) {
    const auth = authenticate(ctx);
    if (!auth || typeof auth.owner !== "string" || auth.owner.length === 0) return null;
    return auth.owner;
  }

  function validPurchaseId(purchaseId) {
    return typeof purchaseId === "string" && purchaseId.length >= 8 && purchaseId.length <= 256;
  }

  /**
   * Commit one state transition. A store with compareAndSet gives a real
   * compare-and-swap across connections/processes; a store without it falls
   * back to the old read-check-write path and is in-process only. The gate
   * never mutates the row it read before the CAS succeeds.
   */
  function commitTransition(key, expectedState, nextRow) {
    if (typeof store.compareAndSet === "function") {
      return store.compareAndSet(key, expectedState, nextRow);
    }
    const current = store.get(key);
    if (!current || current.state !== expectedState) return { ok: false, row: current ?? null };
    if (typeof store.save === "function") {
      store.save(key, nextRow);
      return { ok: true, row: nextRow };
    }
    Object.assign(current, nextRow);
    return { ok: true, row: current };
  }

  function settledResult(row, receipt) {
    if (canonicalize(row.receipt) === canonicalize(receipt)) {
      return Object.freeze({ code: "SETTLED", receipt: row.receipt });
    }
    return Object.freeze({ code: "RECEIPT_CONFLICT", receipt: null, storedReceipt: row.receipt });
  }

  /** Public view. Never leaks another owner's row: callers only ever pass ctx. */
  function view(row, code, extra = {}) {
    const base = {
      code,
      state: row ? row.state : null,
      purchaseId: row ? row.purchaseId : null,
      expiresAt: row ? row.expiresAt : null,
      retainedUntil: row ? row.retainedUntil : null,
      replay: code === "PENDING" || code === "REPLAY" || code === "RECEIPT_REPLAY",
      artifact: null,
      receipt: null,
    };
    return Object.freeze({ ...base, ...extra });
  }

  /**
   * reserve — the single entry point for a caller about to sign.
   *
   * RESERVED    first caller; no artifact exists yet. Enter the signer.
   * PENDING     same authenticated owner + same digest, winner still signing.
   *             Wait on the row, do not error and do not sign.
   * RESERVATION_LAPSED same owner + digest, but the winner's signing window
   *             closed with no artifact. attachArtifact can no longer succeed;
   *             waiting would be a lie. Start a new purchase id.
   * REPLAY      same owner + same digest; original artifact returned.
   * RECEIPT_REPLAY same owner + same digest; original receipt returned.
   * INTENT_MISMATCH same owner, different digest; both digests returned.
   * PENDING and RESERVATION_LAPSED are READ VIEWS of one RESERVED row, before
   *             and after expiresAt. The store holds RESERVED, SIGNED and
   *             SETTLED only; no sweeper writes the derived answers.
   * OWNER_CONFLICT  asserted owner is not the row's owner — opaque. No digest,
   *             no state, no artifact. The response has the same shape as the
   *             detailed path and is produced after the same lookups; constant
   *             time is a deployment property, not something this gate claims.
   *             Note this case can only arise if
   *             an integrator looks up by purchase id without the authenticated
   *             owner; the primary key here is (owner, purchaseId), so a
   *             different owner is ordinarily a DIFFERENT purchase and
   *             reserves independently.
   */
  function reserve({ ctx, purchaseId, intentDigest } = {}) {
    const owner = ownerFrom(ctx);
    if (owner === null) return Object.freeze({ code: "UNAUTHENTICATED", state: null, artifact: null });
    if (!validPurchaseId(purchaseId)) return Object.freeze({ code: "INVALID_PURCHASE_ID", state: null, artifact: null });
    if (typeof intentDigest !== "string" || !INTENT_DIGEST_RE.test(intentDigest)) {
      return Object.freeze({ code: "INVALID_INTENT_DIGEST", state: null, artifact: null });
    }

    const now = Number(clock());
    if (!Number.isFinite(now)) return Object.freeze({ code: "INVALID_CLOCK", state: null, artifact: null });
    const key = keyFor(owner, purchaseId);

    // Mutable by the gate only; every object handed to a caller is frozen.
    // Freezing the row here would make the RESERVED → SIGNED → SETTLED
    // transitions silently impossible in strict mode.
    const claim = store.insertIfAbsent(key, () => ({
      owner,
      purchaseId,
      intentDigest,
      state: "RESERVED",
      artifact: null,
      receipt: null,
      reservedAt: now,
      expiresAt: now + reservationTtlSeconds,
      retainedUntil: now + retainFor,
    }));

    if (claim.inserted) {
      return view(claim.row, "RESERVED", { expiresAt: claim.row.expiresAt });
    }

    const row = claim.row;
    // Structural owner gate: the row is only ever visible through ctx. An
    // asserted owner cannot read it, and a mismatch reveals nothing.
    if (row.owner !== owner) {
      return Object.freeze({
        code: "OWNER_CONFLICT", state: null, purchaseId: null,
        expiresAt: null, retainedUntil: null, replay: false,
        artifact: null, receipt: null,
      });
    }
    if (row.intentDigest !== intentDigest) {
      return view(row, "INTENT_MISMATCH", {
        storedIntentDigest: row.intentDigest,
        incomingIntentDigest: intentDigest,
      });
    }
    if (now >= row.retainedUntil) {
      return view(row, "EXPIRED", { detail: "artifact retention ended; choose a new purchase id" });
    }
    if (row.state === "RESERVED" && now >= row.expiresAt) {
      // The write side refuses attachArtifact at exactly this point. Telling
      // the duplicate to wait here would describe an artifact that can never
      // arrive, so the two paths must agree on one boundary.
      return view(row, "RESERVATION_LAPSED", {
        detail: "winner's signing window closed without an artifact; choose a new purchase id",
      });
    }
    if (row.state === "RESERVED") {
      return view(row, "PENDING", { detail: "winner has not produced the artifact yet" });
    }
    if (row.state === "SETTLED") {
      return view(row, "RECEIPT_REPLAY", { artifact: row.artifact, receipt: row.receipt });
    }
    return view(row, "REPLAY", { artifact: row.artifact });
  }

  /** Attach the artifact at the producer, once. This is the SIGNED transition. */
  function attachArtifact({ ctx, purchaseId, intentDigest, artifact } = {}) {
    const owner = ownerFrom(ctx);
    if (owner === null) return Object.freeze({ code: "UNAUTHENTICATED" });
    const key = keyFor(owner, purchaseId);
    const row = store.get(key);
    if (!row || row.owner !== owner) return Object.freeze({ code: "NOT_RESERVED" });
    if (row.intentDigest !== intentDigest) return Object.freeze({ code: "INTENT_MISMATCH" });
    const attachedAt = Number(clock());
    if (!Number.isFinite(attachedAt) || attachedAt >= row.expiresAt) {
      return Object.freeze({ code: "RESERVATION_EXPIRED" });
    }
    if (row.state !== "RESERVED") return Object.freeze({ code: "ARTIFACT_ALREADY_ATTACHED" });
    if (artifact === null || typeof artifact !== "object") {
      return Object.freeze({ code: "NO_ARTIFACT" });
    }
    const next = { ...row, artifact: Object.freeze({ ...artifact }), state: "SIGNED" };
    const committed = commitTransition(key, "RESERVED", next);
    if (!committed.ok) {
      const current = committed.row ?? store.get(key);
      if (!current || current.owner !== owner) return Object.freeze({ code: "NOT_RESERVED" });
      if (current.intentDigest !== intentDigest) return Object.freeze({ code: "INTENT_MISMATCH" });
      return Object.freeze({ code: "ARTIFACT_ALREADY_ATTACHED" });
    }
    return Object.freeze({ code: "SIGNED", artifact: next.artifact });
  }

  /** Record the observed outcome. Caller supplies it; this module observes nothing. */
  function markSettled({ ctx, purchaseId, intentDigest, receipt } = {}) {
    const owner = ownerFrom(ctx);
    if (owner === null) return Object.freeze({ code: "UNAUTHENTICATED" });
    const key = keyFor(owner, purchaseId);
    const row = store.get(key);
    if (!row || row.owner !== owner) return Object.freeze({ code: "NOT_RESERVED" });
    if (row.intentDigest !== intentDigest) return Object.freeze({ code: "INTENT_MISMATCH" });
    if (row.state === "SETTLED") {
      if (receipt === null || typeof receipt !== "object") return Object.freeze({ code: "NO_RECEIPT" });
      return settledResult(row, receipt);
    }
    if (row.state !== "SIGNED") return Object.freeze({ code: "NOT_SIGNED" });
    if (receipt === null || typeof receipt !== "object") return Object.freeze({ code: "NO_RECEIPT" });
    const next = { ...row, receipt: Object.freeze({ ...receipt }), state: "SETTLED" };
    const committed = commitTransition(key, "SIGNED", next);
    if (!committed.ok) {
      const current = committed.row ?? store.get(key);
      if (!current || current.owner !== owner) return Object.freeze({ code: "NOT_RESERVED" });
      if (current.intentDigest !== intentDigest) return Object.freeze({ code: "INTENT_MISMATCH" });
      if (current.state === "SETTLED") return settledResult(current, receipt);
      return Object.freeze({ code: "NOT_SIGNED" });
    }
    return Object.freeze({ code: "SETTLED", receipt: next.receipt });
  }

  return Object.freeze({
    version: IDEMPOTENCY_SPEC,
    boundary: IDEMPOTENCY_BOUNDARY,
    reserve,
    attachArtifact,
    markSettled,
    store,
  });
}

/**
 * createFacilitatorDedup — the second, complementary boundary.
 *
 * The facilitator never sees purchase_id; it sees a signed payload. Dedup on
 * the payload digest only, and gate the replay on the signature-VERIFIED payer
 * supplied by the integrator. A different payer gets an opaque conflict, so
 * the dedup surface cannot be used to read another account's result.
 */
export function createFacilitatorDedup({ store = createMemoryStore(), clock = () => Math.floor(Date.now() / 1000), ttlSeconds = 300 } = {}) {
  if (!isPositiveInt(ttlSeconds)) throw new TypeError("createFacilitatorDedup: ttlSeconds must be a positive integer");
  function claim({ payloadDigest, payerVerified, result = null } = {}) {
    if (typeof payloadDigest !== "string" || !INTENT_DIGEST_RE.test(payloadDigest)) {
      return Object.freeze({ code: "INVALID_PAYLOAD_DIGEST" });
    }
    if (typeof payerVerified !== "string" || payerVerified.length === 0) {
      return Object.freeze({ code: "PAYER_NOT_VERIFIED" });
    }
    const now = Number(clock());
    const hit = store.insertIfAbsent(payloadDigest, () => Object.freeze({
      payerVerified, result, expiresAt: now + ttlSeconds,
    }));
    if (hit.inserted) return Object.freeze({ code: "ACCEPTED", replay: false, result });
    if (hit.row.payerVerified !== payerVerified) {
      return Object.freeze({ code: "PAYER_CONFLICT", replay: false, result: null });
    }
    if (now >= hit.row.expiresAt) return Object.freeze({ code: "EXPIRED", replay: false, result: null });
    return Object.freeze({ code: "REPLAY", replay: true, result: hit.row.result });
  }
  return Object.freeze({ version: IDEMPOTENCY_SPEC, claim, store });
}

export function selfCheck() {
  const cases = [];
  const gate = createPurchaseGate({
    authenticate: (ctx) => (ctx && ctx.token === "ok" ? { owner: "buyer-A" } : null),
    maxTimeoutSeconds: 60,
    reservationTtlSeconds: 90,
  });
  const digest = intentDigestOf({ resource: "/v1/verify", amount: 500 });
  const ctx = { token: "ok" };
  const first = gate.reserve({ ctx, purchaseId: "purchase-0001", intentDigest: digest });
  cases.push(["first caller reserves without an artifact", first.code === "RESERVED" && first.artifact === null]);
  const second = gate.reserve({ ctx, purchaseId: "purchase-0001", intentDigest: digest });
  cases.push(["duplicate is pending, not denied", second.code === "PENDING" && second.replay === true]);
  const anon = gate.reserve({ ctx: { token: "bad" }, purchaseId: "purchase-0001", intentDigest: digest });
  cases.push(["an asserted/unauthenticated caller cannot enter", anon.code === "UNAUTHENTICATED"]);
  gate.attachArtifact({ ctx, purchaseId: "purchase-0001", intentDigest: digest, artifact: { id: "artifact-1" } });
  const replay = gate.reserve({ ctx, purchaseId: "purchase-0001", intentDigest: digest });
  cases.push(["after signing, the duplicate returns the original", replay.code === "REPLAY" && replay.artifact.id === "artifact-1"]);
  const mismatch = gate.reserve({ ctx, purchaseId: "purchase-0001", intentDigest: intentDigestOf({ resource: "/v1/verify", amount: 501 }) });
  cases.push(["changed intent is an explicit mismatch with both digests", mismatch.code === "INTENT_MISMATCH" && typeof mismatch.storedIntentDigest === "string" && typeof mismatch.incomingIntentDigest === "string"]);
  const dedup = createFacilitatorDedup();
  const d = intentDigestOf({ payload: "signed" });
  const a1 = dedup.claim({ payloadDigest: d, payerVerified: "payer-A", result: { settlement: "r1" } });
  const a2 = dedup.claim({ payloadDigest: d, payerVerified: "payer-A" });
  const a3 = dedup.claim({ payloadDigest: d, payerVerified: "payer-B" });
  cases.push(["facilitator replays by payload digest for the verified payer", a1.code === "ACCEPTED" && a2.code === "REPLAY" && a2.result.settlement === "r1"]);
  cases.push(["facilitator conflict is opaque across payers", a3.code === "PAYER_CONFLICT" && a3.result === null]);
  let lateClock = 1000;
  const lateGate = createPurchaseGate({
    authenticate: () => ({ owner: "buyer-L" }),
    clock: () => lateClock,
    maxTimeoutSeconds: 10,
    reservationTtlSeconds: 10,
    artifactRetentionSeconds: 30,
  });
  const lateDigest = intentDigestOf({ resource: "/v1/lapse", amount: 1 });
  const lateCtx = {};
  const lateFirst = lateGate.reserve({ ctx: lateCtx, purchaseId: "purchase-lapse", intentDigest: lateDigest });
  lateClock += 11;
  const lateDup = lateGate.reserve({ ctx: lateCtx, purchaseId: "purchase-lapse", intentDigest: lateDigest });
  const lateAttach = lateGate.attachArtifact({ ctx: lateCtx, purchaseId: "purchase-lapse", intentDigest: lateDigest, artifact: { id: "late" } });
  cases.push(["a lapsed read is not PENDING and agrees with the closed write window", lateFirst.code === "RESERVED" && lateDup.code === "RESERVATION_LAPSED" && lateDup.replay === false && lateAttach.code === "RESERVATION_EXPIRED"]);

  const failed = cases.filter(([, ok]) => !ok).map(([name]) => name);
  if (failed.length) {
    console.error(IDEMPOTENCY_SPEC + " SELF-CHECK FAIL\n" + failed.map((f) => "  - " + f).join("\n"));
    process.exitCode = 1;
  } else {
    console.log(IDEMPOTENCY_SPEC + " SELF-CHECK OK " + cases.length + "/" + cases.length + " — " + IDEMPOTENCY_BOUNDARY);
  }
  return failed.length === 0;
}

if (process.argv[1] && process.argv[1].endsWith("idempotency.mjs") && process.argv.includes("--self-check")) {
  selfCheck();
}
