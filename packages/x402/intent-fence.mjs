/**
 * intent-fence.mjs — CG-X402-INTENT-FENCE/1, a separate opt-in contract for
 * the cross-purchase intent boundary named in the x402 #4198 thread.
 *
 * What this is: a fence keyed by (owner, intentDigest) that answers one
 * question the purchase gate deliberately does not answer — may a DIFFERENT
 * purchase id over the same owner and intent enter the signer while an
 * earlier purchase is unresolved?
 *
 * What this is NOT, and never becomes from inside this file:
 *   - it does NOT change CG-X402-IDEM/1: purchase id remains the purchase
 *     identity, replay/receipt/artifact semantics stay unchanged, and the
 *     fence key is never accepted as a purchase id;
 *   - it does NOT merge two purchases; when the fence is held the new
 *     purchase is not reserved at all;
 *   - it does NOT promise safety, finality, conformance or endorsement.
 *
 * Retention is its own rule: a fence opened at `openedAt` expires at
 * `openedAt + fenceRetentionSeconds`, never silently inherited from artifact
 * retention and never extended by a check. The floor is
 * max(reservationTtlSeconds + maxTimeoutSeconds, artifactRetentionSeconds).
 *
 * VERIFIED != SAFE and PASS != SAFE.
 */

export const INTENT_FENCE_PACKET_ID = "x402-intent-fence-v0.1";
export const INTENT_FENCE_SPEC = "CG-X402-INTENT-FENCE/1";

export const FENCE_KEY_RULE = "owner + intentDigest; never a purchaseId";

export const PURCHASE_IDENTITY_RULE =
  "purchaseId remains the purchase identity in CG-X402-IDEM/1; the fence key is never accepted as a purchaseId, never merges two purchases, and never changes replay, receipt or artifact semantics";

export const FENCE_DECISIONS = [
  {
    name: "FENCE_OPENED",
    meaning: "no active fence for this owner and intent, or a released or expired fence is replaced; the new purchase may reserve and the fence points at it",
  },
  {
    name: "FENCE_SAME_PURCHASE",
    meaning: "the active fence points at the same purchaseId; the purchase gate decides pending, replay or mismatch as before",
  },
  {
    name: "FENCE_HELD",
    meaning: "a different purchaseId holds the fence while unresolved and inside fenceRetentionSeconds; the new purchase does not reserve and is not merged",
  },
  {
    name: "FENCE_RELEASED",
    meaning: "the holding purchase reached a terminal outcome; a later purchaseId over the same intent may reserve as a separate purchase",
  },
];

export const FENCE_RETENTION = {
  rule: "openedAt + fenceRetentionSeconds; fenceRetentionSeconds must be a positive integer >= max(reservationTtlSeconds + maxTimeoutSeconds, artifactRetentionSeconds)",
  field: "fenceRetentionSeconds",
  floor: "max(reservationTtlSeconds + maxTimeoutSeconds, artifactRetentionSeconds)",
  expiryDecision: "FENCE_OPENED with replacedExpiredPurchaseId; an expired fence never blocks forever and never merges the old purchase",
  never: [
    "inherit silently from artifact retention",
    "extend a fence on every check",
    "turn fence expiry into refused or no_record",
  ],
};

export const FENCE_RULES = [
  "the fence is opt-in and separate; without it the purchase gate keeps its purchase-id-only boundary",
  "the fence is keyed by owner + intentDigest and stores the holding purchaseId; it is never a purchaseId",
  "a held fence does not call the purchase gate and creates no row for the blocked purchaseId",
  "a different purchaseId is held only while the holding purchase is unresolved and now < retainedUntil",
  "a released or expired fence may be replaced by a new purchaseId, which reserves as a separate purchase",
  "releasing the fence requires the holding purchaseId and the same owner and intent",
  "the fence never changes a purchase outcome: it only says whether a new purchase may enter the gate",
];

export const FENCE_VECTOR_ID = "cross-purchase-intent-fence";
export const FENCE_VECTOR = {
  id: FENCE_VECTOR_ID,
  description: "Two different purchase ids, same owner and intent, with the first unresolved: the second is held while the fence is active, stays held at retainedUntil - 1, and reserves as a separate purchase when the fence expires at retainedUntil. The purchase id remains the identity and the fence key is never a purchase id.",
  cases: [
    {
      name: "held-while-unresolved",
      at: 1000,
      purchaseId: "fence-A-0001",
      expected: { code: "FENCE_OPENED", retainedUntil: 1200 },
    },
    {
      name: "second-purchase-held",
      at: 1000,
      purchaseId: "fence-B-0002",
      expected: { code: "FENCE_HELD", heldByPurchaseId: "fence-A-0001", retainedUntil: 1200 },
    },
    {
      name: "still-held-before-retention-end",
      at: 1199,
      purchaseId: "fence-B-0002",
      expected: { code: "FENCE_HELD", heldByPurchaseId: "fence-A-0001", retainedUntil: 1200 },
    },
    {
      name: "expired-fence-allows-separate-purchase",
      at: 1200,
      purchaseId: "fence-B-0002",
      expected: { code: "FENCE_OPENED", retainedUntil: 1400, replacedExpiredPurchaseId: "fence-A-0001" },
    },
  ],
};

export const VECTORS = [FENCE_VECTOR];

const INTENT_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const isPositiveInt = (v) => Number.isInteger(v) && v > 0;

function validKeyPart(value) {
  return typeof value === "string" && value.length > 0;
}

function validPurchaseId(value) {
  return typeof value === "string" && value.length >= 8 && value.length <= 256;
}

/** In-process fence store. It is not cross-process coordination. */
export function createFenceMemoryStore() {
  const rows = new Map();
  return Object.freeze({
    get(key) {
      return rows.has(key) ? rows.get(key) : null;
    },
    set(key, row) {
      rows.set(key, row);
      return row;
    },
    size() {
      return rows.size;
    },
  });
}

/**
 * createIntentFence — the separate cross-purchase fence.
 *
 * @param {object} opts
 * @param {function} [opts.clock]                () => epoch seconds
 * @param {number} opts.maxTimeoutSeconds         same scheme timeout as the gate
 * @param {number} opts.reservationTtlSeconds     same reservation TTL as the gate
 * @param {number} [opts.artifactRetentionSeconds] same artifact retention as the gate
 * @param {number} [opts.fenceRetentionSeconds]   own retention; defaults to the floor
 * @param {object} [opts.store]                   injected store (get/set)
 */
export function createIntentFence({
  clock = () => Math.floor(Date.now() / 1000),
  maxTimeoutSeconds,
  reservationTtlSeconds,
  artifactRetentionSeconds,
  fenceRetentionSeconds,
  store = createFenceMemoryStore(),
} = {}) {
  if (!isPositiveInt(maxTimeoutSeconds) || !isPositiveInt(reservationTtlSeconds)) {
    throw new TypeError("createIntentFence: maxTimeoutSeconds and reservationTtlSeconds must be positive integers");
  }
  if (reservationTtlSeconds < maxTimeoutSeconds) {
    throw new RangeError("createIntentFence: reservationTtlSeconds must be >= maxTimeoutSeconds");
  }
  const retainFor =
    artifactRetentionSeconds === undefined ? reservationTtlSeconds + maxTimeoutSeconds : artifactRetentionSeconds;
  if (!isPositiveInt(retainFor) || retainFor < reservationTtlSeconds) {
    throw new RangeError("createIntentFence: artifactRetentionSeconds must be >= reservationTtlSeconds");
  }
  const floor = Math.max(reservationTtlSeconds + maxTimeoutSeconds, retainFor);
  const fenceRetainFor = fenceRetentionSeconds === undefined ? floor : fenceRetentionSeconds;
  if (!isPositiveInt(fenceRetainFor) || fenceRetainFor < floor) {
    throw new RangeError(
      `createIntentFence: fenceRetentionSeconds must be a positive integer >= ${floor} (own retention rule)`,
    );
  }
  if (!store || typeof store.get !== "function" || typeof store.set !== "function") {
    throw new TypeError("createIntentFence: store must provide get(key) and set(key, row)");
  }

  const keyFor = (owner, intentDigest) => `${owner}\u0000${intentDigest}`;

  function claim({ owner, intentDigest, purchaseId } = {}) {
    if (!validKeyPart(owner)) return Object.freeze({ code: "INVALID_OWNER" });
    if (typeof intentDigest !== "string" || !INTENT_DIGEST_RE.test(intentDigest)) {
      return Object.freeze({ code: "INVALID_INTENT_DIGEST" });
    }
    if (!validPurchaseId(purchaseId)) return Object.freeze({ code: "INVALID_PURCHASE_ID" });
    const now = Number(clock());
    if (!Number.isFinite(now)) return Object.freeze({ code: "INVALID_CLOCK" });
    const key = keyFor(owner, intentDigest);
    const row = store.get(key);

    if (row && row.state === "OPEN" && now < row.retainedUntil) {
      if (row.purchaseId === purchaseId) {
        return Object.freeze({
          code: "FENCE_SAME_PURCHASE",
          heldByPurchaseId: row.purchaseId,
          retainedUntil: row.retainedUntil,
        });
      }
      return Object.freeze({
        code: "FENCE_HELD",
        heldByPurchaseId: row.purchaseId,
        retainedUntil: row.retainedUntil,
      });
    }

    const next = {
      owner,
      intentDigest,
      purchaseId,
      state: "OPEN",
      openedAt: now,
      retainedUntil: now + fenceRetainFor,
    };
    store.set(key, next);
    const opened = { code: "FENCE_OPENED", purchaseId, retainedUntil: next.retainedUntil };
    if (row && row.state === "OPEN" && now >= row.retainedUntil) {
      opened.replacedExpiredPurchaseId = row.purchaseId;
    } else if (row && row.state === "RELEASED") {
      opened.replacedReleasedPurchaseId = row.purchaseId;
    }
    return Object.freeze(opened);
  }

  function release({ owner, intentDigest, purchaseId, reason = "settled" } = {}) {
    if (!validKeyPart(owner)) return Object.freeze({ code: "INVALID_OWNER" });
    if (typeof intentDigest !== "string" || !INTENT_DIGEST_RE.test(intentDigest)) {
      return Object.freeze({ code: "INVALID_INTENT_DIGEST" });
    }
    if (!validPurchaseId(purchaseId)) return Object.freeze({ code: "INVALID_PURCHASE_ID" });
    const now = Number(clock());
    if (!Number.isFinite(now)) return Object.freeze({ code: "INVALID_CLOCK" });
    const key = keyFor(owner, intentDigest);
    const row = store.get(key);
    if (!row) return Object.freeze({ code: "FENCE_NOT_HELD" });
    if (row.purchaseId !== purchaseId) return Object.freeze({ code: "FENCE_NOT_HOLDER" });
    if (row.state !== "OPEN") return Object.freeze({ code: "FENCE_ALREADY_RELEASED" });
    const next = { ...row, state: "RELEASED", releasedAt: now, releaseReason: reason };
    store.set(key, next);
    return Object.freeze({ code: "FENCE_RELEASED", purchaseId, releasedAt: now });
  }

  function status({ owner, intentDigest } = {}) {
    if (!validKeyPart(owner)) return Object.freeze({ code: "INVALID_OWNER" });
    if (typeof intentDigest !== "string" || !INTENT_DIGEST_RE.test(intentDigest)) {
      return Object.freeze({ code: "INVALID_INTENT_DIGEST" });
    }
    const now = Number(clock());
    if (!Number.isFinite(now)) return Object.freeze({ code: "INVALID_CLOCK" });
    const row = store.get(keyFor(owner, intentDigest));
    if (!row) return Object.freeze({ code: "FENCE_STATUS", state: null, expired: false });
    const expired = row.state === "OPEN" && now >= row.retainedUntil;
    return Object.freeze({
      code: "FENCE_STATUS",
      state: row.state,
      purchaseId: row.purchaseId,
      openedAt: row.openedAt,
      retainedUntil: row.retainedUntil,
      expired,
    });
  }

  return Object.freeze({
    version: INTENT_FENCE_SPEC,
    boundary: "VERIFIED != SAFE — separate opt-in fence; purchaseId remains the identity",
    claim,
    release,
    status,
    store,
    fenceRetentionSeconds: fenceRetainFor,
    floorSeconds: floor,
  });
}

/**
 * createFencedPurchaseGate — compose the opt-in fence with an existing
 * CG-X402-IDEM/1 gate. The wrapper never changes gate outcomes; it only
 * returns INTENT_FENCE_HELD before calling the gate when another purchase
 * holds the fence, and releases the fence when the holder settles.
 */
export function createFencedPurchaseGate({ gate, fence, authenticate } = {}) {
  if (!gate || typeof gate.reserve !== "function" || typeof gate.attachArtifact !== "function" || typeof gate.markSettled !== "function") {
    throw new TypeError("createFencedPurchaseGate: gate must provide reserve, attachArtifact and markSettled");
  }
  if (!fence || typeof fence.claim !== "function" || typeof fence.release !== "function") {
    throw new TypeError("createFencedPurchaseGate: fence must provide claim and release");
  }
  if (typeof authenticate !== "function") {
    throw new TypeError("createFencedPurchaseGate: authenticate(ctx) is required — owner identity cannot be asserted");
  }

  function ownerFrom(ctx) {
    const auth = authenticate(ctx);
    if (!auth || typeof auth.owner !== "string" || auth.owner.length === 0) return null;
    return auth.owner;
  }

  function held(claim) {
    return Object.freeze({
      code: "INTENT_FENCE_HELD",
      state: null,
      purchaseId: null,
      expiresAt: null,
      retainedUntil: claim.retainedUntil,
      replay: false,
      artifact: null,
      receipt: null,
      heldByPurchaseId: claim.heldByPurchaseId,
      fenceRetention: "separate_contract",
    });
  }

  function reserve({ ctx, purchaseId, intentDigest } = {}) {
    const owner = ownerFrom(ctx);
    if (owner === null) return gate.reserve({ ctx, purchaseId, intentDigest });
    const claim = fence.claim({ owner, intentDigest, purchaseId });
    if (claim.code === "FENCE_HELD") return held(claim);
    if (claim.code.startsWith("INVALID_")) return Object.freeze({ code: claim.code, state: null, artifact: null });
    const result = gate.reserve({ ctx, purchaseId, intentDigest });
    if (claim.code === "FENCE_OPENED" && result.code !== "RESERVED") {
      fence.release({ owner, intentDigest, purchaseId, reason: `gate_${result.code.toLowerCase()}` });
    }
    return result;
  }

  function attachArtifact(args = {}) {
    return gate.attachArtifact(args);
  }

  function markSettled({ ctx, purchaseId, intentDigest, receipt } = {}) {
    const owner = ownerFrom(ctx);
    if (owner === null) return gate.markSettled({ ctx, purchaseId, intentDigest, receipt });
    const result = gate.markSettled({ ctx, purchaseId, intentDigest, receipt });
    if (result.code === "SETTLED") {
      fence.release({ owner, intentDigest, purchaseId, reason: "settled" });
    }
    return result;
  }

  return Object.freeze({
    version: `${gate.version ?? "CG-X402-IDEM/1"}+${fence.version ?? INTENT_FENCE_SPEC}`,
    boundary: "VERIFIED != SAFE — fence is opt-in and never changes the purchase outcome",
    reserve,
    attachArtifact,
    markSettled,
    fence,
    gate,
  });
}
