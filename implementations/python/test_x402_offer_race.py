"""Python-side unit tests for the CG-X402-OFFER-RACE/1 second harness.

Run: python3 -m unittest discover -s implementations/python -p "test_x402_offer_race.py"
"""

import hashlib
import json
import unittest
from pathlib import Path

import x402_offer_race as race

ROOT = Path(__file__).resolve().parents[2]
PACKET = ROOT / "spec" / "x402-identical-offer-v0.1.json"


class X402OfferRacePythonTest(unittest.TestCase):
    def test_a10a_key_closes_the_twin_with_and_without_fence(self):
        for with_fence in (True, False):
            result = race.run_offer_race(case_id="A10a-explicit-expectation",
                                         with_fence=with_fence)
            self.assertEqual(result["signerCalls"], 1)
            self.assertEqual(result["commitments"], 1)
            self.assertEqual(result["gateRows"], 1)
            self.assertEqual(result["outcomes"], ["PENDING", "SIGNED"])
            self.assertEqual(result["replayCode"], "REPLAY")
            self.assertEqual(result["settled"], "SETTLED")

    def test_a10b_fence_holds_the_twin_and_leaves_the_loser_rowless(self):
        result = race.run_offer_race(case_id="A10b-first-accepted", with_fence=True)
        self.assertEqual(result["signerCalls"], 1)
        self.assertEqual(result["maxSignerInFlight"], 1)
        self.assertEqual(result["commitments"], 1)
        self.assertEqual(result["gateRows"], 1)
        self.assertEqual(result["rowlessOffers"], 1)
        self.assertEqual(result["outcomes"], ["INTENT_FENCE_HELD", "SIGNED"])
        self.assertEqual(result["fenceAfterSettle"], "RELEASED")
        held = next(o for o in result["offers"] if o["outcome"] == "INTENT_FENCE_HELD")
        self.assertEqual(held["purchaseId"], "offer-A10b-0002")
        self.assertFalse(held["signed"])

    def test_gate_only_control_opens_the_a10b_window(self):
        result = race.run_offer_race(case_id="A10b-first-accepted", with_fence=False)
        self.assertEqual(result["signerCalls"], 2)
        self.assertEqual(result["maxSignerInFlight"], 2)
        self.assertEqual(result["commitments"], 2)
        self.assertEqual(result["gateRows"], 2)
        self.assertEqual(result["rowlessOffers"], 0)
        self.assertEqual(result["outcomes"], ["SIGNED", "SIGNED"])
        self.assertIsNone(result["fenceAfterSettle"])

    def test_runs_are_deterministic_and_match_frozen_expectations(self):
        for definition in race.OFFER_RACE_CASES:
            for with_fence in (True, False):
                first = race.run_offer_race(case_id=definition["id"], with_fence=with_fence)
                second = race.run_offer_race(case_id=definition["id"], with_fence=with_fence)
                self.assertEqual(race.canonical_json(first), race.canonical_json(second))
                expected = race.expected_for(definition["id"], with_fence)
                self.assertEqual(race.matches_expectation(first, expected)["ok"], True)

    def test_flipped_expectation_is_reported(self):
        result = race.run_offer_race(case_id="A10b-first-accepted", with_fence=True)
        flipped = race.expected_for("A10b-first-accepted", True)
        flipped["signerCalls"] = 2
        mismatch = race.matches_expectation(result, flipped)
        self.assertFalse(mismatch["ok"])
        self.assertIn("signerCalls: got 1, expected 2", mismatch["mismatches"])

    def test_packet_digest_matches_the_node_serialization(self):
        packet = json.loads(PACKET.read_text(encoding="utf-8"))
        normalized = race.pretty_json(packet)
        self.assertEqual(len(normalized.encode("utf-8")), 4673)
        self.assertEqual(
            hashlib.sha256(normalized.encode("utf-8")).hexdigest(),
            race.OFFER_RACE_PACKET_DIGEST,
        )


if __name__ == "__main__":
    unittest.main()
