#!/usr/bin/env python3
"""x402_two_authorities_v02.py — stdlib-only Python leg for CG-X402-TWO-AUTHORITIES/2.

Same frozen packet, same derivation, same canonical JSON report as
packages/x402/two-authorities-v0.2.mjs. No dependencies, no network, no keys.

Usage:
    python3 implementations/python/x402_two_authorities_v02.py [--packet <path>]

Exit: 0 all vectors agree, 1 a vector disagreed, 2 usage/read error.
"""
import json
import math
import os
import re
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    sys.stderr.reconfigure(encoding="utf-8", newline="\n")
except Exception:
    pass

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_PACKET = os.path.join(HERE, "..", "..", "spec", "x402-two-authorities-v0.2.json")
VALID_STATES = {"RESERVED", "SIGNED", "SETTLED"}
BINDING = "caller_asserted_not_observed"
DEC_RE = re.compile(r"(?:0|[1-9]\d*)")
SIGNED_DEC_RE = re.compile(r"(?:0|-?[1-9]\d*)")
TS_RE = re.compile(r"(\d+)\.(\d{1,9})")
NS_PER_SECOND = 1_000_000_000


def is_object(value):
    return isinstance(value, dict)


def non_empty(value):
    return isinstance(value, str) and len(value) > 0


def is_int(value):
    return isinstance(value, int) and not isinstance(value, bool)


def is_integer_number(value):
    if isinstance(value, bool):
        return False
    if isinstance(value, int):
        return True
    return isinstance(value, float) and math.isfinite(value) and value.is_integer()


def as_int(value):
    return int(value)


def parse_decimal(value, signed=False):
    if not isinstance(value, str):
        return None
    pattern = SIGNED_DEC_RE if signed else DEC_RE
    if pattern.fullmatch(value) is None:
        return None
    return int(value)


def parse_timestamp(value):
    if not isinstance(value, str):
        return None
    match = TS_RE.fullmatch(value)
    if match is None:
        return None
    return int(match.group(1)) * NS_PER_SECOND + int(match.group(2).ljust(9, "0"))


def format_timestamp(ns):
    if not is_int(ns) or ns < 0:
        return None
    seconds = ns // NS_PER_SECOND
    fraction = str(ns % NS_PER_SECOND).zfill(9)
    return "%d.%s" % (seconds, fraction)


def validate_entry(entry):
    result = entry.get("result") if non_empty(entry.get("result")) else None
    fee = parse_decimal(entry.get("charged_tx_fee"))
    consensus_ns = parse_timestamp(entry.get("consensus_timestamp"))
    valid_start_ns = parse_timestamp(entry.get("valid_start_timestamp"))
    duration = parse_decimal(entry.get("valid_duration_seconds"))
    transfers = None
    raw_transfers = entry.get("transfers")
    if isinstance(raw_transfers, list):
        items = []
        ok = True
        for transfer in raw_transfers:
            if not is_object(transfer) or not non_empty(transfer.get("account")):
                ok = False
                break
            amount = parse_decimal(transfer.get("amount"), signed=True)
            if amount is None:
                ok = False
                break
            items.append({"account": transfer["account"], "amount": amount})
        if ok:
            transfers = items
    ok = (
        result is not None
        and fee is not None
        and consensus_ns is not None
        and valid_start_ns is not None
        and duration is not None
        and transfers is not None
    )
    return {
        "ok": ok,
        "result": result,
        "fee": fee,
        "consensusNs": consensus_ns,
        "validStartNs": valid_start_ns,
        "duration": duration,
        "transfers": transfers,
    }


def inspect_rail(rail):
    info = {
        "tx": None,
        "result": None,
        "fee": None,
        "nonce": None,
        "scheduled": None,
        "entryCount": None,
        "matched": None,
    }
    if rail is None:
        return {"kind": "absent", "info": info, "asserted": None, "entry": None, "absent": None}
    if not is_object(rail):
        return {"kind": "malformed", "info": info, "asserted": None, "entry": None, "absent": None}
    response = rail.get("response")
    if not is_object(response) or not isinstance(response.get("transactions"), list):
        return {"kind": "malformed", "info": info, "asserted": None, "entry": None, "absent": None}
    transactions = response["transactions"]
    info["entryCount"] = len(transactions)

    if len(transactions) == 0:
        absent = {"passed": None, "validUntil": None, "coveredThrough": None}
        lookup = rail.get("lookup")
        if is_object(lookup):
            start_ns = parse_timestamp(lookup.get("validStartTimestamp"))
            duration = parse_decimal(lookup.get("validDurationSeconds"))
            covered_ns = parse_timestamp(lookup.get("coveredThroughConsensusTimestamp"))
            if (
                start_ns is not None
                and duration is not None
                and duration > 0
                and duration <= 180
                and covered_ns is not None
            ):
                valid_until_ns = start_ns + duration * NS_PER_SECOND
                absent = {
                    "passed": covered_ns >= valid_until_ns,
                    "validUntil": format_timestamp(valid_until_ns),
                    "coveredThrough": format_timestamp(covered_ns),
                }
        return {"kind": "absent", "info": info, "asserted": None, "entry": None, "absent": absent}

    asserted = rail.get("asserted")
    grade = asserted.get("grade") if is_object(asserted) else None
    asserted_ok = (
        is_object(asserted)
        and non_empty(asserted.get("owner"))
        and non_empty(asserted.get("intentDigest"))
        and non_empty(asserted.get("purchaseId"))
    )
    grade_ok = (
        is_object(grade)
        and is_integer_number(grade.get("nonce"))
        and grade["nonce"] >= 0
        and isinstance(grade.get("scheduled"), bool)
    )
    if not asserted_ok or not grade_ok:
        return {"kind": "malformed", "info": info, "asserted": None, "entry": None, "absent": None}
    grade_nonce = as_int(grade["nonce"])
    asserted_clean = {
        "owner": asserted["owner"],
        "intentDigest": asserted["intentDigest"],
        "purchaseId": asserted["purchaseId"],
        "grade": {"nonce": grade_nonce, "scheduled": grade["scheduled"]},
    }

    for entry in transactions:
        if (
            not is_object(entry)
            or not non_empty(entry.get("transaction_id"))
            or not is_integer_number(entry.get("nonce"))
            or entry["nonce"] < 0
            or not isinstance(entry.get("scheduled"), bool)
        ):
            return {"kind": "malformed", "info": info, "asserted": None, "entry": None, "absent": None}
    matched = [
        entry
        for entry in transactions
        if as_int(entry["nonce"]) == grade_nonce and entry["scheduled"] == grade["scheduled"]
    ]
    info["matched"] = len(matched)
    if len(matched) != 1:
        return {
            "kind": "missing" if len(matched) == 0 else "ambiguous",
            "info": info,
            "asserted": asserted_clean,
            "entry": None,
            "absent": None,
        }

    entry = matched[0]
    info["tx"] = entry["transaction_id"]
    info["nonce"] = as_int(entry["nonce"])
    info["scheduled"] = entry["scheduled"]
    info["result"] = entry.get("result") if non_empty(entry.get("result")) else None
    fee = parse_decimal(entry.get("charged_tx_fee"))
    info["fee"] = None if fee is None else str(fee)
    parsed = validate_entry(entry)
    if not parsed["ok"]:
        return {"kind": "malformed", "info": info, "asserted": asserted_clean, "entry": None, "absent": None}
    return {"kind": "selected", "info": info, "asserted": asserted_clean, "entry": parsed, "absent": None}


def parse_expected_split(store):
    expected = store.get("expectedSplit")
    if expected is None:
        return {"status": "not_supplied"}
    if not is_object(expected):
        return {"status": "malformed"}
    total = parse_decimal(expected.get("totalTinybars"))
    seller_bps = expected.get("sellerShareBps")
    platform_bps = expected.get("platformShareBps")
    bps_ok = (
        is_integer_number(seller_bps)
        and 0 <= seller_bps <= 10000
        and is_integer_number(platform_bps)
        and 0 <= platform_bps <= 10000
        and seller_bps + platform_bps == 10000
    )
    ok = (
        total is not None
        and total > 0
        and non_empty(expected.get("sellerAccount"))
        and non_empty(expected.get("platformAccount"))
        and expected["sellerAccount"] != expected["platformAccount"]
        and bps_ok
    )
    if not ok:
        return {"status": "malformed"}
    return {
        "status": "ok",
        "total": total,
        "sellerAccount": expected["sellerAccount"],
        "platformAccount": expected["platformAccount"],
        "sellerBps": as_int(seller_bps),
        "platformBps": as_int(platform_bps),
    }


def derive_settlement_view(store=None, rail=None):
    inspected = inspect_rail(rail)
    state = store.get("state") if is_object(store) else None
    store_valid = isinstance(state, str) and state in VALID_STATES
    store_state = state if store_valid else None
    receipt = store.get("receipt") if store_valid else None
    store_tx = (
        receipt["transactionId"]
        if store_valid
        and store_state == "SETTLED"
        and is_object(receipt)
        and non_empty(receipt.get("transactionId"))
        else None
    )
    info = inspected["info"]
    absent = inspected["absent"]
    base = {
        "storeState": store_state,
        "storeTransactionId": store_tx,
        "railTransactionId": info["tx"],
        "railResult": info["result"],
        "railFeeCharged": info["fee"],
        "railEntryNonce": info["nonce"],
        "railEntryScheduled": info["scheduled"],
        "railEntryCount": info["entryCount"],
        "railMatchedEntries": info["matched"],
        "railSplitCheck": None,
        "railSellerTinybars": None,
        "railPlatformTinybars": None,
        "railAbsentCoveragePassed": absent["passed"] if absent else None,
        "railAbsentValidUntil": absent["validUntil"] if absent else None,
        "railAbsentCoveredThrough": absent["coveredThrough"] if absent else None,
        "railBinding": BINDING,
    }

    def view(verdict, reason, extra=None):
        result = dict(base)
        if extra:
            result.update(extra)
        result["verdict"] = verdict
        result["reason"] = reason
        return result

    if not store_valid:
        return view("no_purchase", "no_store")

    split = parse_expected_split(store)
    if split["status"] == "malformed":
        return view("settlement_pending", "expected_split_malformed")

    if inspected["kind"] == "absent":
        proven = absent is not None and absent["passed"] is True
        return view(
            "settlement_conflict" if proven and store_state == "SETTLED" else "settlement_pending",
            "rail_absent_after_coverage" if proven else "rail_absent",
        )
    if inspected["kind"] == "malformed":
        return view("settlement_pending", "rail_malformed")

    asserted = inspected["asserted"]
    if (
        asserted["owner"] != store.get("owner")
        or asserted["intentDigest"] != store.get("intentDigest")
        or asserted["purchaseId"] != store.get("purchaseId")
    ):
        return view("settlement_conflict", "rail_unbound")
    if inspected["kind"] == "ambiguous":
        return view("settlement_pending", "rail_ambiguous")
    if inspected["kind"] == "missing":
        return view("settlement_pending", "rail_entry_missing")

    entry = inspected["entry"]
    if store_state == "SETTLED":
        if store_tx is None:
            return view("settlement_pending", "store_receipt_missing")
        if store_tx != info["tx"]:
            return view("settlement_conflict", "rail_transaction_mismatch")
        if entry["result"] != "SUCCESS":
            return view("settlement_conflict", "rail_failed")
        if split["status"] == "not_supplied":
            return view("settlement_observed", "records_agree", {"railSplitCheck": "not_supplied"})
        seller_expected = (split["total"] * split["sellerBps"]) // 10000
        platform_expected = split["total"] - seller_expected
        seller_seen = 0
        platform_seen = 0
        for transfer in entry["transfers"]:
            if transfer["account"] == split["sellerAccount"]:
                seller_seen += transfer["amount"]
            if transfer["account"] == split["platformAccount"]:
                platform_seen += transfer["amount"]
        observed = {
            "railSellerTinybars": str(seller_seen),
            "railPlatformTinybars": str(platform_seen),
        }
        if seller_seen == seller_expected and platform_seen == platform_expected:
            return view("settlement_observed", "records_agree", {**observed, "railSplitCheck": "matched"})
        return view("settlement_conflict", "rail_payee_mismatch", {**observed, "railSplitCheck": "mismatch"})
    if entry["result"] == "SUCCESS":
        return view("settlement_conflict", "store_not_settled")
    return view("settlement_pending", "rail_failed")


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
                sys.stderr.write("two-authorities-v0.2: --packet needs a path\n")
                return 2
            packet_path = argv[i + 1]
            i += 2
        else:
            sys.stderr.write("two-authorities-v0.2: unknown argument %s\n" % argv[i])
            return 2
    try:
        with open(packet_path, "r", encoding="utf-8") as handle:
            packet = json.load(handle)
    except (OSError, ValueError) as error:
        sys.stderr.write("two-authorities-v0.2: cannot read packet: %s\n" % error)
        return 2
    report = evaluate_packet(packet)
    sys.stdout.write(canonical(report) + "\n")
    return 0 if report["failed"] == 0 else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
