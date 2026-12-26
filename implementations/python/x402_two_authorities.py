#!/usr/bin/env python3
"""x402_two_authorities.py — stdlib-only Python leg for CG-X402-TWO-AUTHORITIES/1.

Same frozen packet, same derivation, same canonical JSON report as
packages/x402/two-authorities.mjs. No dependencies, no network, no keys.

Usage:
    python3 implementations/python/x402_two_authorities.py [--packet <path>]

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
DEFAULT_PACKET = os.path.join(HERE, "..", "..", "spec", "x402-two-authorities-v0.1.json")
VALID_STATES = {"RESERVED", "SIGNED", "SETTLED"}
VALID_RESULTS = {"SUCCESS", "FAILED"}
MAX_SAFE_INTEGER = 9007199254740991


def is_object(value):
    return isinstance(value, dict)


def non_empty(value):
    return isinstance(value, str) and len(value) > 0


def rail_info(rail):
    if not is_object(rail):
        return {"tx": None, "result": None, "fee": None}
    tx = rail.get("transactionId") if non_empty(rail.get("transactionId")) else None
    result_value = rail.get("result")
    result = result_value if isinstance(result_value, str) and result_value in VALID_RESULTS else None
    fee_value = rail.get("feeCharged")
    fee = None
    if not isinstance(fee_value, bool):
        if isinstance(fee_value, int):
            candidate = fee_value
        elif isinstance(fee_value, float) and math.isfinite(fee_value) and fee_value.is_integer():
            candidate = int(fee_value)
        else:
            candidate = None
        if candidate is not None and 0 <= candidate <= MAX_SAFE_INTEGER:
            fee = candidate
    return {"tx": tx, "result": result, "fee": fee}


def rail_well_formed(rail, info):
    return (
        is_object(rail)
        and rail.get("consumed") is True
        and non_empty(rail.get("consensusTimestamp"))
        and non_empty(rail.get("owner"))
        and non_empty(rail.get("intentDigest"))
        and non_empty(rail.get("purchaseId"))
        and info["tx"] is not None
        and info["result"] is not None
        and info["fee"] is not None
    )


def make_view(verdict, reason, store_state, store_tx, info):
    return {
        "verdict": verdict,
        "reason": reason,
        "storeState": store_state,
        "storeTransactionId": store_tx,
        "railTransactionId": info["tx"],
        "railResult": info["result"],
        "railFeeCharged": info["fee"],
    }


def derive_settlement_view(store=None, rail=None):
    info = rail_info(rail)
    state = store.get("state") if is_object(store) else None
    if not (isinstance(state, str) and state in VALID_STATES):
        return make_view("no_purchase", "no_store", None, None, info)
    store_state = state
    receipt = store.get("receipt")
    store_tx = (
        receipt["transactionId"]
        if store_state == "SETTLED" and is_object(receipt) and non_empty(receipt.get("transactionId"))
        else None
    )
    if rail is None:
        return make_view(
            "settlement_pending", "rail_absent", store_state, store_tx, {"tx": None, "result": None, "fee": None}
        )
    if not rail_well_formed(rail, info):
        return make_view("settlement_pending", "rail_malformed", store_state, store_tx, info)
    if (
        rail["owner"] != store.get("owner")
        or rail["intentDigest"] != store.get("intentDigest")
        or rail["purchaseId"] != store.get("purchaseId")
    ):
        return make_view("settlement_conflict", "rail_unbound", store_state, store_tx, info)
    if store_state == "SETTLED":
        if store_tx is None:
            return make_view("settlement_pending", "store_receipt_missing", store_state, store_tx, info)
        if store_tx != info["tx"]:
            return make_view("settlement_conflict", "rail_transaction_mismatch", store_state, store_tx, info)
    else:
        if info["result"] == "SUCCESS":
            return make_view("settlement_conflict", "store_not_settled", store_state, store_tx, info)
        return make_view("settlement_pending", "rail_failed", store_state, store_tx, info)
    if info["result"] != "SUCCESS":
        return make_view("settlement_conflict", "rail_failed", store_state, store_tx, info)
    return make_view("settlement_observed", "records_agree", store_state, store_tx, info)


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def evaluate_packet(packet):
    vectors = packet.get("vectors") if is_object(packet) else None
    cases = vectors if isinstance(vectors, list) else []
    results = []
    for case in cases:
        view = derive_settlement_view(store=case.get("store"), rail=case.get("rail"))
        ok = canonical(view) == canonical(case.get("expected") or {})
        results.append({"id": case.get("id"), "ok": ok, "view": view})
    failed = sum(1 for r in results if not r["ok"])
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
                sys.stderr.write("two-authorities: --packet needs a path\n")
                return 2
            packet_path = argv[i + 1]
            i += 2
        else:
            sys.stderr.write("two-authorities: unknown argument %s\n" % argv[i])
            return 2
    try:
        with open(packet_path, "r", encoding="utf-8") as handle:
            packet = json.load(handle)
    except (OSError, ValueError) as error:
        sys.stderr.write("two-authorities: cannot read packet: %s\n" % error)
        return 2
    report = evaluate_packet(packet)
    sys.stdout.write(canonical(report) + "\n")
    return 0 if report["failed"] == 0 else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
