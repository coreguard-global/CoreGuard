#!/usr/bin/env python3
"""x402_two_authorities_observations.py — stdlib-only Python leg for
CG-X402-TWO-AUTHORITIES-OBSERVATIONS/1.

Same frozen packet, same derivation, same canonical JSON report as
packages/x402/two-authorities-observations.mjs. No dependencies, no network,
no keys.

Usage:
    python3 implementations/python/x402_two_authorities_observations.py [--packet <path>]

Exit: 0 all vectors agree, 1 a vector disagreed, 2 usage/read error.
"""
import json
import math
import os
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    sys.stderr.reconfigure(encoding="utf-8", newline="\n")
except Exception:
    pass

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_PACKET = os.path.join(
    HERE, "..", "..", "spec", "x402-two-authorities-observations-v0.1.json"
)
VALID_STATES = {"RESERVED", "SIGNED", "SETTLED"}
VALID_RESULTS = {"SUCCESS", "FAILED"}
BINDING = "caller_asserted_not_observed"
MAX_SAFE_INTEGER = 9007199254740991


def is_object(value):
    return isinstance(value, dict)


def non_empty(value):
    return isinstance(value, str) and len(value) > 0


def safe_fee(value):
    # JSON 100.0 is the same JS Number as 100; normalize integer-valued floats
    # before the range check so both legs grade the same bytes identically.
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        number = value
    elif isinstance(value, float):
        if not math.isfinite(value) or not value.is_integer():
            return None
        number = int(value)
    else:
        return None
    if number < 0 or number > MAX_SAFE_INTEGER:
        return None
    return number


def extract_info(obs):
    if not is_object(obs):
        return {"tx": None, "result": None, "fee": None}
    tx = obs.get("transactionId") if non_empty(obs.get("transactionId")) else None
    raw_result = obs.get("result")
    result = raw_result if isinstance(raw_result, str) and raw_result in VALID_RESULTS else None
    fee = safe_fee(obs.get("feeCharged"))
    return {"tx": tx, "result": result, "fee": fee}


def observation_well_formed(obs, info):
    return (
        is_object(obs)
        and obs.get("consumed") is True
        and non_empty(obs.get("consensusTimestamp"))
        and non_empty(obs.get("owner"))
        and non_empty(obs.get("intentDigest"))
        and non_empty(obs.get("purchaseId"))
        and info["tx"] is not None
        and info["result"] is not None
        and info["fee"] is not None
    )


def observation_signature(obs):
    payload = [
        obs.get("transactionId"),
        obs.get("consumed"),
        obs.get("result"),
        obs.get("feeCharged"),
        obs.get("consensusTimestamp"),
        obs.get("owner"),
        obs.get("intentDigest"),
        obs.get("purchaseId"),
    ]
    return json.dumps(payload, separators=(",", ":"), ensure_ascii=False)


def inspect_observations(raw):
    info = {
        "kind": "malformed",
        "count": None,
        "distinct": None,
        "ids": [],
        "results": [],
        "fees": [],
        "items": [],
        "infos": [],
    }
    if raw is None:
        info["kind"] = "absent"
        info["count"] = 0
        return info
    if not isinstance(raw, list):
        return info
    info["count"] = len(raw)
    if len(raw) == 0:
        info["kind"] = "absent"
        return info
    info["items"] = raw
    info["infos"] = [extract_info(obs) for obs in raw]
    info["ids"] = sorted({i["tx"] for i in info["infos"] if i["tx"] is not None})
    info["results"] = sorted({i["result"] for i in info["infos"] if i["result"] is not None})
    info["fees"] = sorted({i["fee"] for i in info["infos"] if i["fee"] is not None})
    all_well_formed = all(
        observation_well_formed(obs, info["infos"][i]) for i, obs in enumerate(raw)
    )
    if all_well_formed:
        info["kind"] = "present"
        info["distinct"] = len({observation_signature(obs) for obs in raw})
    return info


def common_observation_value(infos, key):
    if len(infos) == 0:
        return None
    values = [i[key] for i in infos]
    if any(value is None for value in values):
        return None
    first = values[0]
    if all(value == first for value in values):
        return first
    return None


def compute_claimants(rows):
    keys = []
    for row in rows:
        store = row.get("store") if is_object(row) else None
        key = None
        if (
            is_object(store)
            and isinstance(store.get("state"), str)
            and store.get("state") in VALID_STATES
            and store.get("state") == "SETTLED"
            and is_object(store.get("receipt"))
            and non_empty(store.get("receipt", {}).get("transactionId"))
            and non_empty(store.get("owner"))
            and non_empty(store.get("intentDigest"))
            and non_empty(store.get("purchaseId"))
        ):
            key = json.dumps(
                [store["owner"], store["intentDigest"], store["receipt"]["transactionId"]],
                separators=(",", ":"),
                ensure_ascii=False,
            )
        keys.append(key)
    groups = {}
    for row, key in zip(rows, keys):
        if key is None:
            continue
        groups.setdefault(key, set()).add(row["store"]["purchaseId"])
    return [sorted(groups[key]) if key is not None else [] for key in keys]


def derive_row_view(row, claimants):
    store = row.get("store") if is_object(row) else None
    if is_object(row):
        observations = row.get("railObservations")
    else:
        observations = None
    store_valid = (
        is_object(store)
        and isinstance(store.get("state"), str)
        and store.get("state") in VALID_STATES
    )
    store_state = store.get("state") if store_valid else None
    store_purchase_id = (
        store.get("purchaseId")
        if store_valid and non_empty(store.get("purchaseId"))
        else None
    )
    receipt = store.get("receipt") if store_valid else None
    store_tx = (
        receipt["transactionId"]
        if store_valid
        and store_state == "SETTLED"
        and is_object(receipt)
        and non_empty(receipt.get("transactionId"))
        else None
    )
    info = inspect_observations(observations)
    base = {
        "storeState": store_state,
        "storePurchaseId": store_purchase_id,
        "storeTransactionId": store_tx,
        "railObservationCount": info["count"],
        "railDistinctObservations": info["distinct"],
        "railTransactionId": common_observation_value(info["infos"], "tx"),
        "railResult": common_observation_value(info["infos"], "result"),
        "railFeeCharged": common_observation_value(info["infos"], "fee"),
        "railTransactionIds": info["ids"],
        "railResults": info["results"],
        "railFeesCharged": info["fees"],
        "railTransactionClaimants": claimants,
        "railBinding": BINDING,
    }

    def view(verdict, reason):
        result = dict(base)
        result["verdict"] = verdict
        result["reason"] = reason
        return result

    if not store_valid:
        return view("no_purchase", "no_store")
    if info["kind"] == "absent":
        return view("settlement_pending", "rail_absent")
    if info["kind"] == "malformed":
        return view("settlement_pending", "rail_malformed")

    for obs in info["items"]:
        if (
            obs.get("owner") != store.get("owner")
            or obs.get("intentDigest") != store.get("intentDigest")
            or obs.get("purchaseId") != store.get("purchaseId")
        ):
            return view("settlement_conflict", "rail_unbound")

    if store_state == "SETTLED":
        if store_tx is None:
            return view("settlement_pending", "store_receipt_missing")
        if any(tx != store_tx for tx in info["ids"]):
            return view("settlement_conflict", "rail_transaction_mismatch")

    if info["distinct"] != 1:
        return view("settlement_conflict", "rail_observations_disagree")

    if store_state == "SETTLED" and len(claimants) > 1:
        return view("settlement_conflict", "rail_transaction_claimed_by_multiple_purchases")

    if store_state != "SETTLED":
        if base["railResult"] == "SUCCESS":
            return view("settlement_conflict", "store_not_settled")
        return view("settlement_pending", "rail_failed")
    if base["railResult"] != "SUCCESS":
        return view("settlement_conflict", "rail_failed")
    return view("settlement_observed", "records_agree")


def derive_observation_views(rows=None):
    input_rows = rows if isinstance(rows, list) else []
    claimants = compute_claimants(input_rows)
    return [
        derive_row_view(row, claimants[i]) for i, row in enumerate(input_rows)
    ]


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def evaluate_packet(packet):
    vectors = packet.get("vectors") if is_object(packet) else None
    cases = vectors if isinstance(vectors, list) else []
    results = []
    for case in cases:
        rows = derive_observation_views(case.get("rows"))
        expected = case.get("expected")
        expected = expected if expected is not None else []
        ok = canonical(rows) == canonical(expected)
        results.append({"id": case.get("id"), "ok": ok, "rows": rows})
    failed = sum(1 for result in results if not result["ok"])
    return {
        "packet": packet.get("packetId") if is_object(packet) else None,
        "spec": packet.get("spec") if is_object(packet) else None,
        "cases": results,
        "passed": len(results) - failed,
        "failed": failed,
    }


def main(argv):
    packet_path = DEFAULT_PACKET
    i = 0
    while i < len(argv):
        if argv[i] == "--packet":
            if i + 1 >= len(argv):
                sys.stderr.write("two-authorities-observations: --packet needs a path\n")
                return 2
            packet_path = argv[i + 1]
            i += 2
        else:
            sys.stderr.write("two-authorities-observations: unknown argument %s\n" % argv[i])
            return 2
    try:
        with open(packet_path, "r", encoding="utf-8") as handle:
            packet = json.load(handle)
    except (OSError, ValueError) as error:
        sys.stderr.write("two-authorities-observations: cannot read packet: %s\n" % error)
        return 2
    report = evaluate_packet(packet)
    sys.stdout.write(canonical(report) + "\n")
    return 0 if report["failed"] == 0 else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
