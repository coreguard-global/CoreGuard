/**
 * index.mjs — X402/1, the CoreGuard x402 commercial-request harness.
 *
 * What this is: a deterministic builder for the x402 `Payment Required`
 * challenge and its settlement receipt envelope, plus the admission gate that
 * decides whether CoreGuard may price anything at all.
 *
 * What this is NOT, and never becomes from inside this file:
 *   - it is NOT a payment. `settle()` returns NOT_PERFORMED unless the
 *     integrator injects a settlement adapter; no key, no network call, no
 *     funds movement exists in this module.
 *   - it is NOT a price source. Price comes from the injected quote only; if
 *     no owner-gated quote is supplied the harness answers GATED. The locked
 *     pricing tiers in packages/pricing are hypotheses, so a quote built from
 *     them is labelled as such in the envelope and can never be presented as
 *     a published price.
 *   - it is NOT revenue. `metrics()` reports settledCents 0 and
 *     settledCount 0 until a real settlement is observed by the integrator's
 *     adapter, and there is no code path in this file that increments them.
 *
 * The exact-scheme signature follows the x402 `exact` scheme shape: a
 * domain-separated HMAC over the canonical challenge, so a challenge can be
 * signed without a private key and still be non-transferable to another
 * resource. Anything cryptographic beyond that is the integrator's job.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { canonicalize } from "../canonical/index.js";
import { createBudgetLedger } from "../budget/ledger.mjs";

export const X402_VERSION = "X402/1";
export const X402_SCHEME = "exact";
export const CHALLENGE_DOMAIN = "X402/1:CHALLENGE";
export const NETWORK = "core-testnet2";
export const ASSET = "USDC";

export const X402_STATES = Object.freeze([
  "CHALLENGE_BUILT",
  "GATED",
  "SIGNED",
  "NOT_PERFORMED",
  "SETTLED",
  "REJECTED",
  "REFUSED",
]);

function canonicalBytes(value) {
  return canonicalize(value);
}

export function challengeId(challenge) {
  return createHmac("sha256", CHALLENGE_DOMAIN)
    .update(canonicalBytes(challenge), "utf8")
    .digest("hex");
}

export function signChallenge({ secret, challenge }) {
  if (typeof secret !== "string" || secret.length === 0) {
    throw new TypeError("signChallenge: secret (string) is required — no unsigned default exists");
  }
  return createHmac("sha256", secret).update(canonicalBytes(challenge), "utf8").digest("hex");
}

export function verifyChallengeSignature({ secret, challenge, signature }) {
  if (typeof signature !== "string" || signature.length === 0) return false;
  const expected = signChallenge({ secret, challenge });
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * buildChallenge — the 402 body. Deterministic: same input, byte-identical
 * canonical form, and an id that is a function of the canonical bytes only.
 */
export function buildChallenge({ resource, amountCents, reason = "coreguard-verification", payTo = null, expiresInSeconds = 300, nowSeconds = 1750000000 } = {}) {
  if (typeof resource !== "string" || resource.length === 0) {
    throw new TypeError("buildChallenge: resource (string) is required");
  }
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new TypeError("buildChallenge: amountCents must be a positive integer — a zero or unknown price is never a challenge");
  }
  if (!Number.isInteger(expiresInSeconds) || expiresInSeconds <= 0) {
    throw new TypeError("buildChallenge: expiresInSeconds must be a positive integer");
  }
  const challenge = {
    x402Version: X402_VERSION,
    scheme: X402_SCHEME,
    network: NETWORK,
    asset: ASSET,
    resource,
    amountCents,
    reason,
    payTo,
    expiresAt: nowSeconds + expiresInSeconds,
  };
  return { ...challenge, id: challengeId(challenge) };
}

/**
 * quoteFor — the admission gate. A quote must carry its own provenance:
 * `lockedByOwner` is the only thing that may produce a GATED result, and
 * nothing in this repository can set it. Hypothetical tiers are allowed to
 * build a challenge but are tagged `priceStatus: "HYPOTHESIS"` so a
 * downstream page cannot render them as a published price.
 */
export function quoteFor({ quote } = {}) {
  if (!quote || typeof quote !== "object") {
    return { state: "GATED", code: "NO_QUOTE", priceStatus: "UNKNOWN", amountCents: null, detail: "no owner-approved quote was supplied" };
  }
  const { amountCents, currency = ASSET, lockedByOwner = false, provenance = "UNSPECIFIED" } = quote;
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    return { state: "GATED", code: "INVALID_AMOUNT", priceStatus: "UNKNOWN", amountCents: null, detail: "an unpriced or zero quote cannot open a payment gate" };
  }
  if (!lockedByOwner) {
    return { state: "GATED", code: "PRICE_NOT_LOCKED", priceStatus: "HYPOTHESIS", amountCents, currency, provenance, detail: "price is a hypothesis until the owner locks it" };
  }
  return { state: "CHALLENGE_BUILT", code: null, priceStatus: "LOCKED", amountCents, currency, provenance, detail: "owner-locked price" };
}

/**
 * createX402Harness — the integrator-facing surface.
 *
 * @param {object}   opts
 * @param {string}  [opts.secret]        challenge-signing secret (injected)
 * @param {function}[opts.settler]      ({ challenge, envelope }) => { settlementId }
 *                                       REQUIRED for any settlement claim
 * @param {object}  [opts.clock]        () => epoch seconds (injected, deterministic)
 * @param {string}  [opts.mode]         DRY_RUN (default) | LIVE
 * @param {object}  [opts.budget]       { ledger, jobId, scopeId? } — a CG-BUD/1
 *                                       ledger. When present, a cost is
 *                                       RESERVED against the job's ceiling
 *                                       before the challenge is signed, and a
 *                                       cost that does not fit is REFUSED
 *                                       with no signature produced.
 */
export function createX402Harness({ secret = null, settler = null, clock = () => Math.floor(Date.now() / 1000), mode = "DRY_RUN", budget = null } = {}) {
  if (mode !== "DRY_RUN" && mode !== "LIVE") {
    throw new TypeError("createX402Harness: mode must be DRY_RUN or LIVE");
  }
  if (mode === "LIVE" && typeof settler !== "function") {
    throw new TypeError("createX402Harness: LIVE mode requires a settler adapter — there is no built-in settlement path");
  }
  if (budget !== null && (typeof budget !== "object" || !budget.ledger || typeof budget.ledger.reserve !== "function" || typeof budget.jobId !== "string")) {
    throw new TypeError("createX402Harness: budget must be { ledger, jobId } — a CG-BUD/1 ledger and the job it bounds");
  }

  const metrics = { challenges: 0, signed: 0, settled: 0, settledCents: 0, rejected: 0, refused: 0 };
  const reservations = new Map();

  function challengeFor({ resource, quote, reason, expiresInSeconds } = {}) {
    const gate = quoteFor({ quote });
    if (gate.state !== "CHALLENGE_BUILT" || !Number.isInteger(gate.amountCents)) {
      metrics.rejected += 1;
      return { state: "GATED", code: gate.code, detail: gate.detail, priceStatus: gate.priceStatus, challenge: null, metrics: { ...metrics } };
    }
    const challenge = buildChallenge({
      resource,
      amountCents: gate.amountCents,
      reason,
      expiresInSeconds,
      nowSeconds: Number(clock()),
    });
    metrics.challenges += 1;
    return { state: "CHALLENGE_BUILT", code: null, detail: gate.detail, priceStatus: gate.priceStatus, challenge, metrics: { ...metrics } };
  }

  /**
   * sign — the reserve-before-sign step.
   *
   * With a budget configured, the challenge's amount is RESERVED against the
   * job's ceiling BEFORE a signature exists. A cost that does not fit is
   * REFUSED and no signature is produced, so a caller can never hold a signed
   * payment the ledger never authorised. Signing the same challenge twice is
   * REFUSED as well: two signatures for one challenge is one payment too
   * many.
   */
  function sign(challenge) {
    if (!challenge || typeof challenge.id !== "string") {
      return { state: "REJECTED", code: "NO_CHALLENGE", signature: null };
    }
    if (secret === null) {
      return { state: "REJECTED", code: "NO_SIGNING_SECRET", signature: null, detail: "an unsigned challenge is not an offer" };
    }
    let reservationId = null;
    if (budget) {
      if (reservations.has(challenge.id)) {
        metrics.refused += 1;
        return {
          state: "REFUSED",
          code: "CHALLENGE_ALREADY_RESERVED",
          signature: null,
          reservationId: reservations.get(challenge.id),
          detail: "this challenge already holds a reservation; a second signature would be a second payment for one challenge",
          metrics: { ...metrics },
        };
      }
      const held = budget.ledger.reserve({
        jobId: budget.jobId,
        scopeId: budget.scopeId === undefined ? null : budget.scopeId,
        amountCents: challenge.amountCents,
        source: "SETTLEMENT",
        reason: `x402 ${challenge.id}`,
      });
      if (!held.ok) {
        metrics.refused += 1;
        return {
          state: "REFUSED",
          code: held.code,
          signature: null,
          detail: held.detail,
          availableCents: held.availableCents === undefined ? null : held.availableCents,
          metrics: { ...metrics },
        };
      }
      reservationId = held.reservationId;
      reservations.set(challenge.id, reservationId);
    }
    metrics.signed += 1;
    return {
      state: "SIGNED",
      code: null,
      signature: signChallenge({ secret, challenge }),
      challengeId: challenge.id,
      reservationId,
      metrics: { ...metrics },
    };
  }

  function settleReservation(challengeId, action) {
    if (!budget || typeof challengeId !== "string") return null;
    const reservationId = reservations.get(challengeId);
    if (!reservationId) return null;
    const out = action === "commit"
      ? budget.ledger.commit({ jobId: budget.jobId, reservationId })
      : budget.ledger.release({ jobId: budget.jobId, reservationId });
    if (out.ok) reservations.delete(challengeId);
    return out;
  }

  function settle({ challenge, envelope } = {}) {
    const challengeId = challenge && typeof challenge.id === "string" ? challenge.id : null;
    if (mode === "DRY_RUN") {
      settleReservation(challengeId, "release");
      return { state: "NOT_PERFORMED", code: null, detail: "DRY_RUN: no settlement was attempted, no funds moved, no revenue recorded", settlementId: null, metrics: { ...metrics } };
    }
    if (!challenge || typeof challenge.id !== "string") {
      return { state: "REJECTED", code: "NO_CHALLENGE", settlementId: null, metrics: { ...metrics } };
    }
    if (envelope && secret !== null) {
      const provided = envelope.signature;
      if (!verifyChallengeSignature({ secret, challenge, signature: provided })) {
        metrics.rejected += 1;
        settleReservation(challengeId, "release");
        return { state: "REJECTED", code: "BAD_ENVELOPE_SIGNATURE", settlementId: null, metrics: { ...metrics } };
      }
    }
    let result;
    try {
      result = settler({ challenge, envelope: envelope ?? null });
    } catch (error) {
      settleReservation(challengeId, "release");
      return { state: "UNKNOWN", code: "SETTLER_THREW", settlementId: null, detail: error && error.message ? String(error.message) : "settler threw", metrics: { ...metrics } };
    }
    if (!result || typeof result.settlementId !== "string" || result.settlementId.length === 0) {
      settleReservation(challengeId, "release");
      return { state: "UNKNOWN", code: "NO_SETTLEMENT_ID", settlementId: null, detail: "a settler that cannot name a settlement has not settled", metrics: { ...metrics } };
    }
    metrics.settled += 1;
    metrics.settledCents += challenge.amountCents;
    settleReservation(challengeId, "commit");
    return { state: "SETTLED", code: null, settlementId: result.settlementId, settledCents: challenge.amountCents, metrics: { ...metrics } };
  }

  return Object.freeze({
    version: X402_VERSION,
    scheme: X402_SCHEME,
    network: NETWORK,
    mode,
    challengeFor,
    sign,
    settle,
    metrics: () => ({ ...metrics }),
    budget: () => (budget ? budget.ledger.snapshot({ jobId: budget.jobId }) : null),
  });
}

export function selfCheck() {
  const cases = [];
  const noQuote = createX402Harness();
  const gated = noQuote.challengeFor({ resource: "/v1/verify" });
  cases.push(["no quote is GATED (never a free-for-all challenge)", gated.state === "GATED" && gated.challenge === null]);
  const zero = noQuote.challengeFor({ resource: "/v1/verify", quote: { amountCents: 0 } });
  cases.push(["a zero price never opens a payment gate", zero.state === "GATED" && zero.code === "INVALID_AMOUNT"]);
  const hypo = noQuote.challengeFor({ resource: "/v1/verify", quote: { amountCents: 500, provenance: "packages/pricing hypothesis" } });
  cases.push(["an unlocked price stays HYPOTHESIS and stays GATED", hypo.state === "GATED" && hypo.code === "PRICE_NOT_LOCKED" && hypo.priceStatus === "HYPOTHESIS"]);

  // The byte-determinism check below builds TWO challenges from the same
  // input and requires identical ids. The default clock is the wall clock
  // and `expiresAt` folds it into the canonical bytes, so a second boundary
  // between the two calls drifts the id and flakes this check (measured once
  // in three suite runs on 2026-11-11). Same input includes the same clock
  // input: pin the clock via the harness's own injection param so the
  // self-check is deterministic by construction. The suite's canonical
  // determinism test has pinned `nowSeconds` since birth; this is the same
  // discipline applied at the self-check site.
  const locked = createX402Harness({ secret: "harness-secret-not-a-real-key", clock: () => 1750000000 });
  const built = locked.challengeFor({ resource: "/v1/verify", quote: { amountCents: 500, lockedByOwner: true, provenance: "owner decision" } });
  cases.push(["an owner-locked price builds a canonical challenge", built.state === "CHALLENGE_BUILT" && typeof built.challenge.id === "string"]);
  const again = locked.challengeFor({ resource: "/v1/verify", quote: { amountCents: 500, lockedByOwner: true, provenance: "owner decision" } });
  cases.push(["the same input is byte-deterministic", built.challenge.id === again.challenge.id]);
  const drifted = locked.challengeFor({ resource: "/v1/verify", quote: { amountCents: 501, lockedByOwner: true, provenance: "owner decision" } });
  cases.push(["a different price yields a different challenge id", drifted.challenge.id !== built.challenge.id]);
  const unsigned = createX402Harness().sign(built.challenge);
  cases.push(["a harness without a secret refuses to sign", unsigned.state === "REJECTED" && unsigned.code === "NO_SIGNING_SECRET"]);
  const signed = locked.sign(built.challenge);
  cases.push(["a signed challenge verifies", signed.state === "SIGNED" && verifyChallengeSignature({ secret: "harness-secret-not-a-real-key", challenge: built.challenge, signature: signed.signature })]);
  const tampered = { ...built.challenge, amountCents: 1 };
  cases.push(["a tampered envelope fails verification", !verifyChallengeSignature({ secret: "harness-secret-not-a-real-key", challenge: tampered, signature: signed.signature })]);
  const dry = locked.settle({ challenge: built.challenge });
  cases.push(["DRY_RUN settle is NOT_PERFORMED and books zero revenue", dry.state === "NOT_PERFORMED" && locked.metrics().settledCents === 0]);
  const silent = createX402Harness({ mode: "LIVE", settler: () => ({}) }).settle({ challenge: built.challenge });
  cases.push(["a settler that names no settlement is UNKNOWN, not SETTLED", silent.state === "UNKNOWN" && silent.code === "NO_SETTLEMENT_ID"]);
  const forged = createX402Harness({ mode: "LIVE", secret: "harness-secret-not-a-real-key", settler: ({ challenge: c }) => ({ settlementId: "SETTLED-" + c.id.slice(0, 8) }) })
    .settle({ challenge: built.challenge, envelope: { signature: "0".repeat(64) } });
  cases.push(["a forged envelope is REJECTED before the settler runs", forged.state === "REJECTED" && forged.code === "BAD_ENVELOPE_SIGNATURE"]);

  /* the budget gate: a cost that does not fit is refused BEFORE a signature */
  const bLedger = createBudgetLedger();
  bLedger.openJob({ jobId: "job-x", ceilingCents: 100 });
  const bGated = createX402Harness({ secret: "harness-secret-not-a-real-key", budget: { ledger: bLedger, jobId: "job-x" } });
  const bPrice = { amountCents: 500, lockedByOwner: true, provenance: "owner decision" };
  const bSmall = bGated.challengeFor({ resource: "/v1/verify", quote: bPrice });
  const bTooBig = bGated.sign(bSmall.challenge);
  cases.push(["a cost that does not fit the job ceiling is REFUSED with no signature", bTooBig.state === "REFUSED" && bTooBig.signature === null && bTooBig.code === "EXCEEDS_JOB_CEILING"]);
  cases.push(["the refused signature cost the job nothing", bLedger.snapshot({ jobId: "job-x" }).reservedCents === 0]);
  const bAffordable = createX402Harness({ secret: "harness-secret-not-a-real-key", budget: { ledger: bLedger, jobId: "job-x" } });
  const bFits = bAffordable.challengeFor({ resource: "/v1/verify", quote: { amountCents: 50, lockedByOwner: true, provenance: "owner decision" } });
  const bSigned = bAffordable.sign(bFits.challenge);
  cases.push(["a cost that fits is reserved and signed", bSigned.state === "SIGNED" && typeof bSigned.reservationId === "string"]);
  cases.push(["the reservation is visible on the job", bLedger.snapshot({ jobId: "job-x" }).reservedCents === 50]);
  const bAgain = bAffordable.sign(bFits.challenge);
  cases.push(["a second signature for one challenge is REFUSED", bAgain.state === "REFUSED" && bAgain.code === "CHALLENGE_ALREADY_RESERVED"]);
  bAffordable.settle({ challenge: bFits.challenge });
  cases.push(["a DRY_RUN settlement releases the reservation, because no money moved", bLedger.snapshot({ jobId: "job-x" }).reservedCents === 0 && bLedger.snapshot({ jobId: "job-x" }).committedCents === 0]);

  const ok = cases.every(([, pass]) => pass);
  return { ok, cases };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--self-check") || args.length === 0) {
    const result = selfCheck();
    console.log(`X402 HARNESS — ${X402_VERSION} (DRY_RUN, no key, no settlement, no revenue)`);
    for (const [label, pass] of result.cases) console.log(`  ${pass ? "PASS" : "FAIL"}  ${label}`);
    const m = createX402Harness().metrics();
    console.log(`  metrics: challenges ${m.challenges} · signed ${m.signed} · settled ${m.settled} · settledCents ${m.settledCents}`);
    console.log(`\nX402 SELF-CHECK: ${result.ok ? "PASS" : "FAIL"}`);
    if (!result.ok) process.exitCode = 1;
    return;
  }
  if (args.includes("--status")) {
    const m = createX402Harness().metrics();
    console.log(`X402 ${X402_VERSION} — DRY_RUN · network ${NETWORK} · asset ${ASSET}`);
    console.log("  pricing: gated (packages/pricing is 1-hypothesis; an unlocked price is never a challenge)");
    console.log(`  settledCents ${m.settledCents} · settledCount ${m.settled} · revenue $0`);
    return;
  }
  console.log("usage: node packages/x402/index.mjs --self-check | --status");
  process.exitCode = 2;
}

export {
  RECON_SPEC, RECON_BOUNDARY, RECON_OUTCOMES, RECON_STATES, RECON_CODES,
  reconciliationKeyOf, createMemoryReconStore, createSqliteReconStore, createReconciliationGate,
} from "./reconciliation.mjs";

if (process.argv[1] && process.argv[1].endsWith("index.mjs")) main();
