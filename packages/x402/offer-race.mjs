/**
 * offer-race.mjs — CG-X402-OFFER-RACE/1, the pre-registered identical-offer
 * race battery (A10a explicit expectation, A10b first-accepted) for the
 * optional fenced purchase gate wrapper from CG-X402-INTENT-FENCE/1.
 *
 * What this is: a deterministic in-process harness for the shape named in the
 * x402 #4198 thread — two IDENTICAL offers dispatched back-to-back so both
 * are in flight before either signer call returns an artifact. Each case runs
 * twice: once through the fenced wrapper, and once through the bare purchase
 * gate as its control, so the battery shows both the window and the fence
 * closing it.
 *
 * What this is NOT, and never becomes from inside this file:
 *   - it is NOT a wall-clock network race, a load test, or an interop run;
 *   - it is NOT a facilitator, signer, settlement, or receipt of value;
 *   - it does NOT promise safety, finality, conformance or endorsement.
 *
 * The observation that makes the battery bite: without the fence, A10b
 * (first-accepted: each offer mints its own purchase id) reserves two rows and
 * calls the signer twice; with the fence wrapper the second offer gets
 * INTENT_FENCE_HELD before the gate and the signer is called once. A10a
 * (explicit expectation: both offers carry one caller-supplied key) is closed
 * by the key itself — one row, one signer — with or without the fence.
 *
 * VERIFIED != SAFE and PASS != SAFE.
 */
import { createPurchaseGate, intentDigestOf } from "./idempotency.mjs";
import {
  createFenceMemoryStore,
  createFencedPurchaseGate,
  createIntentFence,
} from "./intent-fence.mjs";

export const OFFER_RACE_PACKET_ID = "x402-identical-offer-v0.1";
export const OFFER_RACE_SPEC = "CG-X402-OFFER-RACE/1";
/** sha256 of the normalized frozen packet; a packet edit must move this on purpose. */
export const OFFER_RACE_PACKET_DIGEST =
  "5101f82f6b1487223f5e53ec55246736d3582d2d41c8bb29d32be5d01ac4c232";
export const OFFER_RACE_BOUNDARY =
  "VERIFIED != SAFE — a deterministic in-process race battery for the optional fenced gate wrapper; no network, no keys, no settlement, no conformance claim";
export const OFFER_RACE_CLAIM_BOUNDARY =
  "Two pre-registered in-process cases (A10a explicit expectation, A10b first-accepted) and their gate-only controls only. No wall-clock network race, no interop run, no safety, conformance or production-readiness claim. VERIFIED != SAFE and PASS != SAFE.";
export const OFFER_RACE_DISPATCH =
  "two identical offers started back-to-back in one dispatch; both reservations execute before either signer call resolves";
export const OFFER_RACE_CLOCK =
  "fixed logical clock at 1000; no wall-clock time, runtime version or network data in the report";

export const OFFER_RACE_OWNER = "buyer-A";
export const OFFER_RACE_INTENT = Object.freeze({
  resource: "/v1/verify",
  amountCents: 500,
  currency: "USD",
  offer: "identical",
});
export const OFFER_RACE_PARAMETERS = Object.freeze({
  maxTimeoutSeconds: 60,
  reservationTtlSeconds: 90,
  artifactRetentionSeconds: 150,
  fenceRetentionSeconds: 200,
});

export const OFFER_RACE_CASES = Object.freeze([
  Object.freeze({
    id: "A10a-explicit-expectation",
    title: "identical offers, one caller-supplied key",
    description:
      "Two identical concurrent offers carry the same caller-supplied idempotency key (explicit expectation). One reservation, one signer call, one commitment; the twin reads PENDING while the winner signs and REPLAY afterwards.",
    purchaseIds: Object.freeze(["offer-A10a-0001", "offer-A10a-0001"]),
  }),
  Object.freeze({
    id: "A10b-first-accepted",
    title: "identical offers, a fresh key per acceptance",
    description:
      "Two identical concurrent offers each carry their own fresh purchase id (first-accepted: the key is minted at acceptance, so the twin cannot be seen by key). The purchase gate alone reserves both; the fence wrapper holds the second with INTENT_FENCE_HELD before the gate creates any row.",
    purchaseIds: Object.freeze(["offer-A10b-0001", "offer-A10b-0002"]),
  }),
]);

export const OFFER_RACE_EXPECTATIONS = Object.freeze({
  "A10a-explicit-expectation": Object.freeze({
    withFence: Object.freeze({
      signerCalls: 1,
      maxSignerInFlight: 1,
      commitments: 1,
      gateRows: 1,
      rowlessOffers: 0,
      outcomes: Object.freeze(["PENDING", "SIGNED"]),
      replayCode: "REPLAY",
      settled: "SETTLED",
      fenceAfterSettle: "RELEASED",
    }),
    gateOnly: Object.freeze({
      signerCalls: 1,
      maxSignerInFlight: 1,
      commitments: 1,
      gateRows: 1,
      rowlessOffers: 0,
      outcomes: Object.freeze(["PENDING", "SIGNED"]),
      replayCode: "REPLAY",
      settled: "SETTLED",
      fenceAfterSettle: null,
    }),
  }),
  "A10b-first-accepted": Object.freeze({
    withFence: Object.freeze({
      signerCalls: 1,
      maxSignerInFlight: 1,
      commitments: 1,
      gateRows: 1,
      rowlessOffers: 1,
      outcomes: Object.freeze(["INTENT_FENCE_HELD", "SIGNED"]),
      replayCode: "REPLAY",
      settled: "SETTLED",
      fenceAfterSettle: "RELEASED",
    }),
    gateOnly: Object.freeze({
      signerCalls: 2,
      maxSignerInFlight: 2,
      commitments: 2,
      gateRows: 2,
      rowlessOffers: 0,
      outcomes: Object.freeze(["SIGNED", "SIGNED"]),
      replayCode: "REPLAY",
      settled: "SETTLED",
      fenceAfterSettle: null,
    }),
  }),
});

/**
 * runOfferRace — run one pre-registered case.
 *
 * @param {object} opts
 * @param {string} opts.caseId     "A10a-explicit-expectation" | "A10b-first-accepted"
 * @param {boolean} [opts.withFence=true]  true = fenced wrapper, false = bare gate control
 * @returns {Promise<object>} frozen deterministic result; no clock, runtime or network data
 */
export function runOfferRace({ caseId, withFence = true } = {}) {
  const def = OFFER_RACE_CASES.find((c) => c.id === caseId);
  if (!def) throw new TypeError(`runOfferRace: unknown case ${JSON.stringify(caseId)}`);
  if (typeof withFence !== "boolean") throw new TypeError("runOfferRace: withFence must be a boolean");

  let now = 1000;
  const ctx = { token: "ok" };
  const authenticate = (c) => (c && c.token === "ok" ? { owner: OFFER_RACE_OWNER } : null);
  const intentDigest = intentDigestOf(OFFER_RACE_INTENT);
  const gate = createPurchaseGate({
    authenticate,
    clock: () => now,
    maxTimeoutSeconds: OFFER_RACE_PARAMETERS.maxTimeoutSeconds,
    reservationTtlSeconds: OFFER_RACE_PARAMETERS.reservationTtlSeconds,
    artifactRetentionSeconds: OFFER_RACE_PARAMETERS.artifactRetentionSeconds,
  });
  const fence = createIntentFence({
    clock: () => now,
    maxTimeoutSeconds: OFFER_RACE_PARAMETERS.maxTimeoutSeconds,
    reservationTtlSeconds: OFFER_RACE_PARAMETERS.reservationTtlSeconds,
    artifactRetentionSeconds: OFFER_RACE_PARAMETERS.artifactRetentionSeconds,
    fenceRetentionSeconds: OFFER_RACE_PARAMETERS.fenceRetentionSeconds,
    store: createFenceMemoryStore(),
  });
  const gateToUse = withFence ? createFencedPurchaseGate({ gate, fence, authenticate }) : gate;

  let signerCalls = 0;
  let signerInFlight = 0;
  let maxSignerInFlight = 0;
  let commitments = 0;

  async function offer(purchaseId) {
    const reservation = gateToUse.reserve({ ctx, purchaseId, intentDigest });
    if (reservation.code !== "RESERVED") {
      return Object.freeze({
        purchaseId,
        reserve: reservation.code,
        outcome: reservation.code,
        signed: false,
        artifactId: null,
      });
    }
    signerCalls += 1;
    signerInFlight += 1;
    if (signerInFlight > maxSignerInFlight) maxSignerInFlight = signerInFlight;
    // Both offers start before either settles: yielding once lets the second
    // offer reserve while this signer call is still in flight.
    await Promise.resolve();
    signerInFlight -= 1;
    const artifact = { kind: "signed-payment", purchaseId };
    const attach = gateToUse.attachArtifact({ ctx, purchaseId, intentDigest, artifact });
    if (attach.code === "SIGNED") commitments += 1;
    return Object.freeze({
      purchaseId,
      reserve: "RESERVED",
      outcome: attach.code,
      signed: attach.code === "SIGNED",
      artifactId: attach.code === "SIGNED" ? artifact.purchaseId : null,
    });
  }

  // Back-to-back dispatch: every reservation runs before any signer resolves.
  const running = def.purchaseIds.map((id) => offer(id));
  return Promise.all(running).then((results) => {
    const outcomes = results.map((r) => r.outcome).sort();
    const rowlessOffers = results.filter(
      (r) => gate.store.get(`${OFFER_RACE_OWNER}\u0000${r.purchaseId}`) === null,
    ).length;
    const gateRows = gate.store.size();
    const replay = gateToUse.reserve({ ctx, purchaseId: def.purchaseIds[0], intentDigest });
    const holderId = results.find((r) => r.signed)?.purchaseId ?? def.purchaseIds[0];
    const settle = gateToUse.markSettled({
      ctx,
      purchaseId: holderId,
      intentDigest,
      receipt: { id: `receipt:${holderId}` },
    });
    const fenceAfterSettle = withFence
      ? fence.status({ owner: OFFER_RACE_OWNER, intentDigest }).state
      : null;
    return Object.freeze({
      caseId: def.id,
      withFence,
      purchaseIds: Object.freeze([...def.purchaseIds]),
      outcomes: Object.freeze(outcomes),
      signerCalls,
      maxSignerInFlight,
      commitments,
      gateRows,
      rowlessOffers,
      replayCode: replay.code,
      replayArtifactId: replay.artifact?.purchaseId ?? null,
      settled: settle.code,
      fenceAfterSettle,
      offers: Object.freeze(results),
    });
  });
}

export function expectedFor(caseId, withFence = true) {
  const exp = OFFER_RACE_EXPECTATIONS[caseId];
  if (!exp) throw new TypeError(`expectedFor: unknown case ${JSON.stringify(caseId)}`);
  return withFence ? exp.withFence : exp.gateOnly;
}

/** Compare a run result with a frozen expectation. */
export function matchesExpectation(result, expected) {
  const mismatches = [];
  for (const key of Object.keys(expected)) {
    const got = JSON.stringify(result[key]);
    const want = JSON.stringify(expected[key]);
    if (got !== want) mismatches.push(`${key}: got ${got}, expected ${want}`);
  }
  return Object.freeze({ ok: mismatches.length === 0, mismatches: Object.freeze(mismatches) });
}
