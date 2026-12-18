import test from "node:test";
import assert from "node:assert/strict";

import {
  OFFER_RACE_CASES,
  expectedFor,
  matchesExpectation,
  runOfferRace,
} from "../../packages/x402/offer-race.mjs";

test("x402 offer race A10a: one explicit key closes the identical twin — one signer, one row, twin PENDING", async () => {
  const r = await runOfferRace({ caseId: "A10a-explicit-expectation", withFence: true });
  assert.equal(r.signerCalls, 1);
  assert.equal(r.maxSignerInFlight, 1);
  assert.equal(r.commitments, 1);
  assert.equal(r.gateRows, 1);
  assert.deepEqual([...r.outcomes], ["PENDING", "SIGNED"]);
  assert.equal(r.replayCode, "REPLAY");
  assert.equal(r.replayArtifactId, "offer-A10a-0001");
  assert.equal(r.settled, "SETTLED");
  assert.equal(r.fenceAfterSettle, "RELEASED");
  assert.equal(r.offers[0].purchaseId, r.offers[1].purchaseId);
});

test("x402 offer race A10b: the fence holds the first-accepted twin before the gate and leaves the loser rowless", async () => {
  const r = await runOfferRace({ caseId: "A10b-first-accepted", withFence: true });
  assert.equal(r.signerCalls, 1);
  assert.equal(r.maxSignerInFlight, 1);
  assert.equal(r.commitments, 1);
  assert.equal(r.gateRows, 1);
  assert.equal(r.rowlessOffers, 1);
  assert.deepEqual([...r.outcomes], ["INTENT_FENCE_HELD", "SIGNED"]);
  const held = r.offers.find((o) => o.outcome === "INTENT_FENCE_HELD");
  assert.equal(held.purchaseId, "offer-A10b-0002");
  assert.equal(held.signed, false);
  assert.equal(held.reserve, "INTENT_FENCE_HELD");
  const signed = r.offers.find((o) => o.outcome === "SIGNED");
  assert.equal(signed.purchaseId, "offer-A10b-0001");
  assert.equal(r.settled, "SETTLED");
  assert.equal(r.fenceAfterSettle, "RELEASED");
});

test("x402 offer race controls: without the fence the A10b window is open (two signers in flight) and A10a stays closed by the key", async () => {
  const windowOpen = await runOfferRace({ caseId: "A10b-first-accepted", withFence: false });
  assert.equal(windowOpen.signerCalls, 2);
  assert.equal(windowOpen.maxSignerInFlight, 2);
  assert.equal(windowOpen.commitments, 2);
  assert.equal(windowOpen.gateRows, 2);
  assert.equal(windowOpen.rowlessOffers, 0);
  assert.deepEqual([...windowOpen.outcomes], ["SIGNED", "SIGNED"]);
  assert.equal(windowOpen.fenceAfterSettle, null);

  const closedByKey = await runOfferRace({ caseId: "A10a-explicit-expectation", withFence: false });
  assert.equal(closedByKey.signerCalls, 1);
  assert.equal(closedByKey.commitments, 1);
  assert.equal(closedByKey.gateRows, 1);
  assert.deepEqual([...closedByKey.outcomes], ["PENDING", "SIGNED"]);
});

test("x402 offer race: the battery is deterministic across repeated runs", async () => {
  for (const def of OFFER_RACE_CASES) {
    for (const withFence of [true, false]) {
      const first = JSON.stringify(await runOfferRace({ caseId: def.id, withFence }));
      const second = JSON.stringify(await runOfferRace({ caseId: def.id, withFence }));
      assert.equal(first, second, `${def.id} withFence=${withFence}`);
    }
  }
});

test("x402 offer race: frozen expectations match every run and a flipped expectation is rejected", async () => {
  const r = await runOfferRace({ caseId: "A10b-first-accepted", withFence: true });
  assert.equal(matchesExpectation(r, expectedFor("A10b-first-accepted", true)).ok, true);
  const flipped = { ...expectedFor("A10b-first-accepted", true), signerCalls: 2 };
  const mismatch = matchesExpectation(r, flipped);
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.mismatches.join("; "), /signerCalls: got 1, expected 2/);
});

test("x402 offer race: unknown case or non-boolean mode is rejected", () => {
  assert.throws(() => runOfferRace({ caseId: "A10c-unknown" }), /unknown case/);
  assert.throws(() => runOfferRace({ caseId: "A10a-explicit-expectation", withFence: "yes" }), /withFence must be a boolean/);
  assert.throws(() => expectedFor("A10c-unknown"), /unknown case/);
});
