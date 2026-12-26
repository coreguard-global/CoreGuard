"""Python harness for CG-X402-OFFER-RACE/1 (second-language harness).

This is a faithful port of packages/x402/offer-race.mjs plus the intent-fence
pieces it uses from packages/x402/intent-fence.mjs. It exists so the SAME
frozen packet (`spec/x402-identical-offer-v0.1.json`) executes on two
independent runtime stacks and any semantic drift becomes a visible byte
difference. It is stdlib-only and imports the sibling x402_idempotency port.

Boundary (unchanged): VERIFIED != SAFE — a deterministic in-process race
battery for the optional fenced gate wrapper; no network, no keys, no
settlement, no conformance claim. The store and the clock are injected; the
reference store is in-process only.
"""

import copy
import json
import math
import time
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    sys.stderr.reconfigure(encoding="utf-8", newline="\n")
except Exception:
    pass

from x402_idempotency import create_purchase_gate, intent_digest_of

OFFER_RACE_PACKET_ID = "x402-identical-offer-v0.1"
OFFER_RACE_SPEC = "CG-X402-OFFER-RACE/1"
OFFER_RACE_PACKET_DIGEST = "5101f82f6b1487223f5e53ec55246736d3582d2d41c8bb29d32be5d01ac4c232"
OFFER_RACE_BOUNDARY = (
    "VERIFIED != SAFE — a deterministic in-process race battery for the optional "
    "fenced gate wrapper; no network, no keys, no settlement, no conformance claim"
)
OFFER_RACE_CLAIM_BOUNDARY = (
    "Two pre-registered in-process cases (A10a explicit expectation, A10b "
    "first-accepted) and their gate-only controls only. No wall-clock network "
    "race, no interop run, no safety, conformance or production-readiness claim. "
    "VERIFIED != SAFE and PASS != SAFE."
)
OFFER_RACE_DISPATCH = (
    "two identical offers started back-to-back in one dispatch; both "
    "reservations execute before either signer call resolves"
)
OFFER_RACE_CLOCK = (
    "fixed logical clock at 1000; no wall-clock time, runtime version or "
    "network data in the report"
)

OFFER_RACE_OWNER = "buyer-A"
OFFER_RACE_INTENT = {
    "resource": "/v1/verify",
    "amountCents": 500,
    "currency": "USD",
    "offer": "identical",
}
OFFER_RACE_PARAMETERS = {
    "maxTimeoutSeconds": 60,
    "reservationTtlSeconds": 90,
    "artifactRetentionSeconds": 150,
    "fenceRetentionSeconds": 200,
}

OFFER_RACE_CASES = [
    {
        "id": "A10a-explicit-expectation",
        "title": "identical offers, one caller-supplied key",
        "description": (
            "Two identical concurrent offers carry the same caller-supplied "
            "idempotency key (explicit expectation). One reservation, one signer "
            "call, one commitment; the twin reads PENDING while the winner signs "
            "and REPLAY afterwards."
        ),
        "purchaseIds": ["offer-A10a-0001", "offer-A10a-0001"],
    },
    {
        "id": "A10b-first-accepted",
        "title": "identical offers, a fresh key per acceptance",
        "description": (
            "Two identical concurrent offers each carry their own fresh purchase "
            "id (first-accepted: the key is minted at acceptance, so the twin "
            "cannot be seen by key). The purchase gate alone reserves both; the "
            "fence wrapper holds the second with INTENT_FENCE_HELD before the "
            "gate creates any row."
        ),
        "purchaseIds": ["offer-A10b-0001", "offer-A10b-0002"],
    },
]

OFFER_RACE_EXPECTATIONS = {
    "A10a-explicit-expectation": {
        "withFence": {
            "signerCalls": 1,
            "maxSignerInFlight": 1,
            "commitments": 1,
            "gateRows": 1,
            "rowlessOffers": 0,
            "outcomes": ["PENDING", "SIGNED"],
            "replayCode": "REPLAY",
            "settled": "SETTLED",
            "fenceAfterSettle": "RELEASED",
        },
        "gateOnly": {
            "signerCalls": 1,
            "maxSignerInFlight": 1,
            "commitments": 1,
            "gateRows": 1,
            "rowlessOffers": 0,
            "outcomes": ["PENDING", "SIGNED"],
            "replayCode": "REPLAY",
            "settled": "SETTLED",
            "fenceAfterSettle": None,
        },
    },
    "A10b-first-accepted": {
        "withFence": {
            "signerCalls": 1,
            "maxSignerInFlight": 1,
            "commitments": 1,
            "gateRows": 1,
            "rowlessOffers": 1,
            "outcomes": ["INTENT_FENCE_HELD", "SIGNED"],
            "replayCode": "REPLAY",
            "settled": "SETTLED",
            "fenceAfterSettle": "RELEASED",
        },
        "gateOnly": {
            "signerCalls": 2,
            "maxSignerInFlight": 2,
            "commitments": 2,
            "gateRows": 2,
            "rowlessOffers": 0,
            "outcomes": ["SIGNED", "SIGNED"],
            "replayCode": "REPLAY",
            "settled": "SETTLED",
            "fenceAfterSettle": None,
        },
    },
}

INTENT_DIGEST_RE_TEXT = "sha256:"


def canonical_json(value):
    """Compact JSON with the same key order and UTF-8 output as JSON.stringify."""
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def pretty_json(value):
    """JSON.stringify(value, null, 2) + "\\n" for the packet/record shapes."""
    return json.dumps(value, ensure_ascii=False, indent=2) + "\n"


def _is_digest(value):
    if not isinstance(value, str) or not value.startswith(INTENT_DIGEST_RE_TEXT):
        return False
    rest = value[len(INTENT_DIGEST_RE_TEXT):]
    return len(rest) == 64 and all(ch in "0123456789abcdef" for ch in rest)


def _is_positive_int(value):
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def _valid_key_part(value):
    return isinstance(value, str) and len(value) > 0


def _valid_purchase_id(value):
    return isinstance(value, str) and 8 <= len(value) <= 256


def _finite_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def create_fence_memory_store():
    """In-process fence store. It is not cross-process coordination."""
    rows = {}

    def get(key):
        return rows.get(key)

    def set_row(key, row):
        rows[key] = row
        return row

    def size():
        return len(rows)

    return {"get": get, "set": set_row, "size": size}


def create_intent_fence(clock=None, max_timeout_seconds=None, reservation_ttl_seconds=None,
                        artifact_retention_seconds=None, fence_retention_seconds=None,
                        store=None):
    """Port of createIntentFence from packages/x402/intent-fence.mjs."""
    if clock is None:
        clock = lambda: int(time.time())
    if not _is_positive_int(max_timeout_seconds) or not _is_positive_int(reservation_ttl_seconds):
        raise TypeError(
            "createIntentFence: maxTimeoutSeconds and reservationTtlSeconds must be positive integers"
        )
    if reservation_ttl_seconds < max_timeout_seconds:
        raise ValueError("createIntentFence: reservationTtlSeconds must be >= maxTimeoutSeconds")
    retain_for = (reservation_ttl_seconds + max_timeout_seconds
                  if artifact_retention_seconds is None else artifact_retention_seconds)
    if not _is_positive_int(retain_for) or retain_for < reservation_ttl_seconds:
        raise ValueError("createIntentFence: artifactRetentionSeconds must be >= reservationTtlSeconds")
    floor = max(reservation_ttl_seconds + max_timeout_seconds, retain_for)
    fence_retain_for = floor if fence_retention_seconds is None else fence_retention_seconds
    if not _is_positive_int(fence_retain_for) or fence_retain_for < floor:
        raise ValueError(
            f"createIntentFence: fenceRetentionSeconds must be a positive integer >= {floor} (own retention rule)"
        )
    if store is None:
        store = create_fence_memory_store()
    if not callable(store.get("get")) or not callable(store.get("set")):
        raise TypeError("createIntentFence: store must provide get(key) and set(key, row)")

    def key_for(owner, intent_digest):
        return owner + "\u0000" + intent_digest

    def claim(owner=None, intent_digest=None, purchase_id=None):
        if not _valid_key_part(owner):
            return {"code": "INVALID_OWNER"}
        if not _is_digest(intent_digest):
            return {"code": "INVALID_INTENT_DIGEST"}
        if not _valid_purchase_id(purchase_id):
            return {"code": "INVALID_PURCHASE_ID"}
        now = clock()
        if not _finite_number(now):
            return {"code": "INVALID_CLOCK"}
        key = key_for(owner, intent_digest)
        row = store["get"](key)
        if row and row.get("state") == "OPEN" and now < row["retainedUntil"]:
            if row["purchaseId"] == purchase_id:
                return {
                    "code": "FENCE_SAME_PURCHASE",
                    "heldByPurchaseId": row["purchaseId"],
                    "retainedUntil": row["retainedUntil"],
                }
            return {
                "code": "FENCE_HELD",
                "heldByPurchaseId": row["purchaseId"],
                "retainedUntil": row["retainedUntil"],
            }
        next_row = {
            "owner": owner,
            "intentDigest": intent_digest,
            "purchaseId": purchase_id,
            "state": "OPEN",
            "openedAt": now,
            "retainedUntil": now + fence_retain_for,
        }
        store["set"](key, next_row)
        opened = {
            "code": "FENCE_OPENED",
            "purchaseId": purchase_id,
            "retainedUntil": next_row["retainedUntil"],
        }
        if row and row.get("state") == "OPEN" and now >= row["retainedUntil"]:
            opened["replacedExpiredPurchaseId"] = row["purchaseId"]
        elif row and row.get("state") == "RELEASED":
            opened["replacedReleasedPurchaseId"] = row["purchaseId"]
        return opened

    def release(owner=None, intent_digest=None, purchase_id=None, reason="settled"):
        if not _valid_key_part(owner):
            return {"code": "INVALID_OWNER"}
        if not _is_digest(intent_digest):
            return {"code": "INVALID_INTENT_DIGEST"}
        if not _valid_purchase_id(purchase_id):
            return {"code": "INVALID_PURCHASE_ID"}
        now = clock()
        if not _finite_number(now):
            return {"code": "INVALID_CLOCK"}
        key = key_for(owner, intent_digest)
        row = store["get"](key)
        if not row:
            return {"code": "FENCE_NOT_HELD"}
        if row["purchaseId"] != purchase_id:
            return {"code": "FENCE_NOT_HOLDER"}
        if row["state"] != "OPEN":
            return {"code": "FENCE_ALREADY_RELEASED"}
        next_row = dict(row)
        next_row["state"] = "RELEASED"
        next_row["releasedAt"] = now
        next_row["releaseReason"] = reason
        store["set"](key, next_row)
        return {"code": "FENCE_RELEASED", "purchaseId": purchase_id, "releasedAt": now}

    def status(owner=None, intent_digest=None):
        if not _valid_key_part(owner):
            return {"code": "INVALID_OWNER"}
        if not _is_digest(intent_digest):
            return {"code": "INVALID_INTENT_DIGEST"}
        now = clock()
        if not _finite_number(now):
            return {"code": "INVALID_CLOCK"}
        row = store["get"](key_for(owner, intent_digest))
        if not row:
            return {"code": "FENCE_STATUS", "state": None, "expired": False}
        expired = row["state"] == "OPEN" and now >= row["retainedUntil"]
        return {
            "code": "FENCE_STATUS",
            "state": row["state"],
            "purchaseId": row["purchaseId"],
            "openedAt": row["openedAt"],
            "retainedUntil": row["retainedUntil"],
            "expired": expired,
        }

    return {
        "version": "CG-X402-INTENT-FENCE/1",
        "boundary": "VERIFIED != SAFE — separate opt-in fence; purchaseId remains the identity",
        "claim": claim,
        "release": release,
        "status": status,
        "store": store,
        "fenceRetentionSeconds": fence_retain_for,
        "floorSeconds": floor,
    }


def create_fenced_purchase_gate(gate=None, fence=None, authenticate=None):
    """Port of createFencedPurchaseGate from packages/x402/intent-fence.mjs."""
    if (gate is None or not callable(gate.get("reserve"))
            or not callable(gate.get("attachArtifact"))
            or not callable(gate.get("markSettled"))):
        raise TypeError(
            "createFencedPurchaseGate: gate must provide reserve, attachArtifact and markSettled"
        )
    if fence is None or not callable(fence.get("claim")) or not callable(fence.get("release")):
        raise TypeError("createFencedPurchaseGate: fence must provide claim and release")
    if not callable(authenticate):
        raise TypeError(
            "createFencedPurchaseGate: authenticate(ctx) is required — owner identity cannot be asserted"
        )

    def owner_from(ctx):
        auth = authenticate(ctx)
        if not isinstance(auth, dict) or not isinstance(auth.get("owner"), str) or not auth["owner"]:
            return None
        return auth["owner"]

    def held(claim_result):
        return {
            "code": "INTENT_FENCE_HELD",
            "state": None,
            "purchaseId": None,
            "expiresAt": None,
            "retainedUntil": claim_result.get("retainedUntil"),
            "replay": False,
            "artifact": None,
            "receipt": None,
            "heldByPurchaseId": claim_result.get("heldByPurchaseId"),
            "fenceRetention": "separate_contract",
        }

    def reserve(ctx=None, purchase_id=None, intent_digest=None):
        owner = owner_from(ctx)
        if owner is None:
            return gate["reserve"](ctx=ctx, purchase_id=purchase_id, intent_digest=intent_digest)
        claim_result = fence["claim"](owner=owner, intent_digest=intent_digest,
                                      purchase_id=purchase_id)
        if claim_result["code"] == "FENCE_HELD":
            return held(claim_result)
        if claim_result["code"].startswith("INVALID_"):
            return {"code": claim_result["code"], "state": None, "artifact": None}
        result = gate["reserve"](ctx=ctx, purchase_id=purchase_id, intent_digest=intent_digest)
        if claim_result["code"] == "FENCE_OPENED" and result["code"] != "RESERVED":
            fence["release"](owner=owner, intent_digest=intent_digest, purchase_id=purchase_id,
                             reason="gate_" + result["code"].lower())
        return result

    def attach_artifact(ctx=None, purchase_id=None, intent_digest=None, artifact=None):
        return gate["attachArtifact"](ctx=ctx, purchase_id=purchase_id,
                                      intent_digest=intent_digest, artifact=artifact)

    def mark_settled(ctx=None, purchase_id=None, intent_digest=None, receipt=None):
        owner = owner_from(ctx)
        if owner is None:
            return gate["markSettled"](ctx=ctx, purchase_id=purchase_id,
                                       intent_digest=intent_digest, receipt=receipt)
        result = gate["markSettled"](ctx=ctx, purchase_id=purchase_id,
                                     intent_digest=intent_digest, receipt=receipt)
        if result["code"] == "SETTLED":
            fence["release"](owner=owner, intent_digest=intent_digest,
                             purchase_id=purchase_id, reason="settled")
        return result

    return {
        "version": f"{gate.get('version', 'CG-X402-IDEM/1')}+{fence.get('version', 'CG-X402-INTENT-FENCE/1')}",
        "boundary": "VERIFIED != SAFE — fence is opt-in and never changes the purchase outcome",
        "reserve": reserve,
        "attachArtifact": attach_artifact,
        "markSettled": mark_settled,
        "fence": fence,
        "gate": gate,
    }


def run_offer_race(case_id=None, with_fence=True):
    """Run one pre-registered case and return its frozen deterministic result."""
    case = next((c for c in OFFER_RACE_CASES if c["id"] == case_id), None)
    if case is None:
        raise ValueError(f"runOfferRace: unknown case {json.dumps(case_id)}")
    if not isinstance(with_fence, bool):
        raise TypeError("runOfferRace: withFence must be a boolean")

    now = [1000]

    def clock():
        return now[0]

    ctx = {"token": "ok"}

    def authenticate(candidate):
        if isinstance(candidate, dict) and candidate.get("token") == "ok":
            return {"owner": OFFER_RACE_OWNER}
        return None

    intent_digest = intent_digest_of(OFFER_RACE_INTENT)
    gate = create_purchase_gate(
        authenticate=authenticate,
        clock=clock,
        max_timeout_seconds=OFFER_RACE_PARAMETERS["maxTimeoutSeconds"],
        reservation_ttl_seconds=OFFER_RACE_PARAMETERS["reservationTtlSeconds"],
        artifact_retention_seconds=OFFER_RACE_PARAMETERS["artifactRetentionSeconds"],
    )
    fence = create_intent_fence(
        clock=clock,
        max_timeout_seconds=OFFER_RACE_PARAMETERS["maxTimeoutSeconds"],
        reservation_ttl_seconds=OFFER_RACE_PARAMETERS["reservationTtlSeconds"],
        artifact_retention_seconds=OFFER_RACE_PARAMETERS["artifactRetentionSeconds"],
        fence_retention_seconds=OFFER_RACE_PARAMETERS["fenceRetentionSeconds"],
        store=create_fence_memory_store(),
    )
    gate_to_use = (
        create_fenced_purchase_gate(gate=gate, fence=fence, authenticate=authenticate)
        if with_fence else gate
    )

    signer_calls = 0
    signer_in_flight = 0
    max_signer_in_flight = 0
    commitments = 0

    # Back-to-back dispatch: every reservation runs before any signer resolves.
    results = []
    reserved = []
    for purchase_id in case["purchaseIds"]:
        reservation = gate_to_use["reserve"](ctx=ctx, purchase_id=purchase_id,
                                             intent_digest=intent_digest)
        if reservation["code"] != "RESERVED":
            results.append({
                "purchaseId": purchase_id,
                "reserve": reservation["code"],
                "outcome": reservation["code"],
                "signed": False,
                "artifactId": None,
            })
            continue
        signer_calls += 1
        signer_in_flight += 1
        if signer_in_flight > max_signer_in_flight:
            max_signer_in_flight = signer_in_flight
        reserved.append((len(results), purchase_id))
        results.append(None)

    for index, purchase_id in reserved:
        signer_in_flight -= 1
        artifact = {"kind": "signed-payment", "purchaseId": purchase_id}
        attach = gate_to_use["attachArtifact"](ctx=ctx, purchase_id=purchase_id,
                                               intent_digest=intent_digest, artifact=artifact)
        if attach["code"] == "SIGNED":
            commitments += 1
        results[index] = {
            "purchaseId": purchase_id,
            "reserve": "RESERVED",
            "outcome": attach["code"],
            "signed": attach["code"] == "SIGNED",
            "artifactId": artifact["purchaseId"] if attach["code"] == "SIGNED" else None,
        }

    outcomes = sorted(r["outcome"] for r in results)
    rowless_offers = sum(
        1 for r in results
        if gate["store"]["get"](OFFER_RACE_OWNER + "\u0000" + r["purchaseId"]) is None
    )
    gate_rows = gate["store"]["size"]()
    replay = gate_to_use["reserve"](ctx=ctx, purchase_id=case["purchaseIds"][0],
                                    intent_digest=intent_digest)
    holder_id = next((r["purchaseId"] for r in results if r["signed"]),
                     case["purchaseIds"][0])
    settle = gate_to_use["markSettled"](
        ctx=ctx,
        purchase_id=holder_id,
        intent_digest=intent_digest,
        receipt={"id": "receipt:" + holder_id},
    )
    fence_after_settle = (
        fence["status"](owner=OFFER_RACE_OWNER, intent_digest=intent_digest)["state"]
        if with_fence else None
    )
    replay_artifact = replay.get("artifact")
    return {
        "caseId": case["id"],
        "withFence": with_fence,
        "purchaseIds": list(case["purchaseIds"]),
        "outcomes": outcomes,
        "signerCalls": signer_calls,
        "maxSignerInFlight": max_signer_in_flight,
        "commitments": commitments,
        "gateRows": gate_rows,
        "rowlessOffers": rowless_offers,
        "replayCode": replay["code"],
        "replayArtifactId": (replay_artifact.get("purchaseId")
                             if isinstance(replay_artifact, dict) else None),
        "settled": settle["code"],
        "fenceAfterSettle": fence_after_settle,
        "offers": results,
    }


def expected_for(case_id, with_fence=True):
    exp = OFFER_RACE_EXPECTATIONS.get(case_id)
    if exp is None:
        raise ValueError(f"expectedFor: unknown case {json.dumps(case_id)}")
    return copy.deepcopy(exp["withFence"] if with_fence else exp["gateOnly"])


def matches_expectation(result, expected):
    mismatches = []
    for key in expected:
        got = canonical_json(result.get(key))
        want = canonical_json(expected[key])
        if got != want:
            mismatches.append(f"{key}: got {got}, expected {want}")
    return {"ok": len(mismatches) == 0, "mismatches": mismatches}
