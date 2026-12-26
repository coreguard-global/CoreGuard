#!/usr/bin/env python3
"""
x402_resign_evidence_v01.py — CG-X402-RESIGN-EVIDENCE/1 Python leg.

Mirror of packages/x402/resign-evidence.mjs. Deterministic, offline,
caller-supplied money-side evidence only. No network, no signer, no facilitator,
no settlement, no finality claim. A result message is never evidence.
VERIFIED != SAFE; PASS != SAFE.

Usage:
    python3 implementations/python/x402_resign_evidence_v01.py --packet spec/x402-resign-evidence-v0.2.json
"""

import calendar
import datetime
import json
import re
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    sys.stderr.reconfigure(encoding="utf-8", newline="\n")
except Exception:
    pass

SPEC = "CG-X402-RESIGN-EVIDENCE/1"
BOUNDARY = (
    "Caller-supplied money-side evidence only. No network, no signer, no "
    "facilitator, no mirror-node call, no settlement and no finality claim. A "
    "result message is never evidence. VERIFIED != SAFE; PASS != SAFE."
)

NS_PER_SECOND = 1000000000
INT_RE = re.compile(r"^-?\d+$")
POS_INT_RE = re.compile(r"^[1-9]\d*$")
TS_RE = re.compile(r"^(\d{1,19})(?:\.(\d{1,9}))?$")
ISO_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$")


def canonical_json(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def is_object(v):
    return isinstance(v, dict)


def non_empty(v):
    return isinstance(v, str) and len(v) > 0


def parse_ts(text):
    if not isinstance(text, str):
        return None
    m = TS_RE.match(text)
    if not m:
        return None
    seconds = int(m.group(1))
    frac = (m.group(2) or "").ljust(9, "0")
    return seconds * NS_PER_SECOND + int(frac)


def format_ns(ns):
    negative = ns < 0
    abs_ns = -ns if negative else ns
    return ("-" if negative else "") + str(abs_ns // NS_PER_SECOND) + "." + str(abs_ns % NS_PER_SECOND).zfill(9)


def parse_iso_seconds(text):
    if not isinstance(text, str):
        return None
    m = ISO_RE.match(text)
    if not m:
        return None
    try:
        dt = datetime.datetime(
            int(m.group(1)), int(m.group(2)), int(m.group(3)),
            int(m.group(4)), int(m.group(5)), int(m.group(6)),
            tzinfo=datetime.timezone.utc,
        )
    except ValueError:
        return None
    return calendar.timegm(dt.utctimetuple())


def empty_result(case_id):
    return {
        "caseId": case_id,
        "verdict": "invalid_attempt",
        "action": "reject_input",
        "reason": "invalid_attempt",
        "settlementOutcome": "unknown",
        "resignPermitted": False,
        "newAuthorizationRequired": False,
        "recommendedNextStep": "fix_input_no_retry",
        "proposedRetry": None,
        "resultTextIgnored": False,
        "balanceStatus": "not_supplied",
        "balanceDelta": None,
        "balanceMatchesAmount": None,
        "railStatus": "not_supplied",
        "railMatchedEntries": 0,
        "railTransactionId": None,
        "railResultCode": None,
        "validUntil": None,
        "coveredThrough": None,
        "coverageMinusValidUntilSeconds": None,
        "conflicts": [],
        "waitCount": 0,
        "waitStatusCounts": {},
        "waitFirstAt": None,
        "waitLastAt": None,
        "waitSpanSeconds": None,
        "waitMaxRetryAfterSeconds": None,
        "waitPolicy": None,
    }


def summarize_wait(inp, out):
    if "waitObservations" not in inp:
        return
    items = inp["waitObservations"]
    if not isinstance(items, list):
        return
    parsed = []
    for item in items:
        if not is_object(item):
            return
        at = parse_iso_seconds(item.get("at"))
        status = item.get("status")
        if at is None or isinstance(status, bool) or not isinstance(status, int):
            return
        retry = None
        if "retryAfterSeconds" in item:
            r = item["retryAfterSeconds"]
            if isinstance(r, bool) or not isinstance(r, int) or r < 0:
                return
            retry = r
        parsed.append({"status": status, "at": at, "atText": item["at"], "retry": retry})
    status_counts = {}
    for row in parsed:
        key = str(row["status"])
        status_counts[key] = status_counts.get(key, 0) + 1
    ordered = sorted(parsed, key=lambda r: r["at"])
    first = ordered[0]
    last = ordered[-1]
    retries = [r["retry"] for r in parsed if r["retry"] is not None]
    out["waitCount"] = len(parsed)
    out["waitStatusCounts"] = status_counts
    out["waitFirstAt"] = first["atText"]
    out["waitLastAt"] = last["atText"]
    out["waitSpanSeconds"] = last["at"] - first["at"]
    out["waitMaxRetryAfterSeconds"] = max(retries) if retries else None


def summarize_policy(inp, out):
    if "waitPolicy" not in inp:
        return
    p = inp["waitPolicy"]
    if (
        is_object(p)
        and isinstance(p.get("pollIntervalSeconds"), int)
        and not isinstance(p.get("pollIntervalSeconds"), bool)
        and p["pollIntervalSeconds"] > 0
        and isinstance(p.get("holdMaxSeconds"), int)
        and not isinstance(p.get("holdMaxSeconds"), bool)
        and p["holdMaxSeconds"] >= 0
        and non_empty(p.get("source"))
    ):
        out["waitPolicy"] = {
            "pollIntervalSeconds": p["pollIntervalSeconds"],
            "holdMaxSeconds": p["holdMaxSeconds"],
            "source": p["source"],
        }


def evaluate_resign_evidence(inp, case_id=None):
    out = empty_result(case_id)
    if not is_object(inp):
        return out

    if isinstance(inp.get("resultText"), str):
        out["resultTextIgnored"] = True
    if inp.get("proposedRetry") in ("same_payload", "fresh_signature"):
        out["proposedRetry"] = inp["proposedRetry"]
    summarize_wait(inp, out)
    summarize_policy(inp, out)

    attempt = inp.get("attempt")
    if (
        not is_object(attempt)
        or not non_empty(attempt.get("purchaseId"))
        or not non_empty(attempt.get("network"))
        or not non_empty(attempt.get("asset"))
        or not non_empty(attempt.get("payer"))
        or not POS_INT_RE.match(attempt.get("amount") or "")
        or not non_empty(attempt.get("transactionId"))
    ):
        return out
    duration = attempt.get("validDurationSeconds")
    if not isinstance(duration, str) or not POS_INT_RE.match(duration) or int(duration) > 180:
        out["reason"] = "invalid_attempt"
        return out
    valid_start = parse_ts(attempt.get("validStartTimestamp"))
    if valid_start is None:
        return out
    valid_until_ns = valid_start + int(duration) * NS_PER_SECOND
    amount = int(attempt["amount"])
    out["validUntil"] = format_ns(valid_until_ns)

    # ---- balance evidence ---------------------------------------------------
    balance_status = "not_supplied"
    balance_delta = None
    balance_matches = None
    if "balance" in inp:
        balance = inp["balance"]
        balance_status = "malformed"
        if is_object(balance):
            before = balance.get("before")
            after = balance.get("after")
            before_ok = isinstance(before, str) and INT_RE.match(before) is not None
            after_ok = isinstance(after, str) and INT_RE.match(after) is not None
            bound = balance.get("asset") == attempt["asset"] and balance.get("payer") == attempt["payer"]
            if before_ok and after_ok and bound and int(before) >= 0 and int(after) >= 0:
                delta = int(before) - int(after)
                balance_delta = str(delta)
                balance_matches = delta == amount
                balance_status = "settled" if balance_matches else "not_observed"
    out["balanceStatus"] = balance_status
    out["balanceDelta"] = balance_delta
    out["balanceMatchesAmount"] = balance_matches

    # ---- rail evidence ------------------------------------------------------
    rail_status = "not_supplied"
    matched_entries = 0
    rail_result_code = None
    covered_through = None
    coverage_minus = None
    if "rail" in inp:
        rail = inp["rail"]
        rail_status = "malformed"
        if is_object(rail) and isinstance(rail.get("transactions"), list):
            matched = [
                tx for tx in rail["transactions"]
                if is_object(tx) and tx.get("transactionId") == attempt["transactionId"]
            ]
            matched_entries = len(matched)
            if matched_entries > 1:
                rail_status = "ambiguous"
            elif matched_entries == 1:
                tx = matched[0]
                consensus = parse_ts(tx.get("consensusTimestamp"))
                result_code = tx.get("result")
                if consensus is not None and non_empty(result_code):
                    rail_result_code = result_code
                    out["railTransactionId"] = tx.get("transactionId")
                    rail_status = "settled" if result_code == "SUCCESS" else "landed_failed"
            else:
                if "lookup" not in rail:
                    rail_status = "coverage_absent"
                else:
                    lookup = rail["lookup"]
                    if not is_object(lookup):
                        rail_status = "lookup_malformed"
                    else:
                        covered_ns = parse_ts(lookup.get("coveredThroughConsensusTimestamp"))
                        if covered_ns is None:
                            rail_status = "lookup_malformed"
                        else:
                            covered_through = format_ns(covered_ns)
                            coverage_minus = format_ns(covered_ns - valid_until_ns)
                            # Safe default: absent finality is not finality.
                            # Only an explicit finalized: true unlocks absence.
                            if lookup.get("finalized") is not True:
                                rail_status = "lookup_unfinalized"
                            else:
                                rail_status = "absent_after_coverage" if covered_ns >= valid_until_ns else "absent_within_coverage"
    out["railStatus"] = rail_status
    out["railMatchedEntries"] = matched_entries
    out["railResultCode"] = rail_result_code
    out["coveredThrough"] = covered_through
    out["coverageMinusValidUntilSeconds"] = coverage_minus

    # ---- conflict and decision ---------------------------------------------
    conflicts = []
    if balance_status == "malformed":
        conflicts.append("balance_malformed")
    if rail_status == "malformed":
        conflicts.append("rail_malformed")
    if balance_status == "settled" and rail_status == "absent_after_coverage":
        conflicts.append("balance_settled_vs_rail_absent_after_coverage")
    if balance_status == "settled" and rail_status == "landed_failed":
        conflicts.append("balance_settled_vs_rail_landed_failed")
    if balance_status == "settled" and rail_status == "ambiguous":
        conflicts.append("balance_settled_vs_rail_ambiguous")
    out["conflicts"] = conflicts

    if conflicts:
        out["verdict"] = "evidence_conflict"
        out["action"] = "hold_conflict"
        out["reason"] = conflicts[0]
        out["settlementOutcome"] = "unknown"
        out["resignPermitted"] = False
        out["newAuthorizationRequired"] = False
        out["recommendedNextStep"] = "manual_reconcile_no_retry"
        return out

    if rail_status == "settled" or balance_status == "settled":
        out["verdict"] = "settled_confirmed"
        out["action"] = "stop_settled"
        out["reason"] = "rail_success_bound" if rail_status == "settled" else "balance_delta_match"
        out["settlementOutcome"] = "settled"
        out["resignPermitted"] = False
        out["newAuthorizationRequired"] = False
        out["recommendedNextStep"] = "treat_as_paid_reconcile_delivery"
        return out

    if rail_status == "landed_failed":
        out["verdict"] = "landed_failed"
        out["action"] = "new_authorization_required"
        out["reason"] = "rail_result_failed"
        out["settlementOutcome"] = "landed_failed"
        out["resignPermitted"] = True
        out["newAuthorizationRequired"] = True
        out["recommendedNextStep"] = "fresh_authorization_after_recording_failed_tx"
        return out

    if rail_status == "absent_after_coverage" and balance_status != "settled":
        out["verdict"] = "not_landed_proven"
        out["action"] = "retry_never_landed"
        out["reason"] = "rail_absent_after_coverage"
        out["settlementOutcome"] = "not_landed"
        out["resignPermitted"] = True
        out["newAuthorizationRequired"] = True
        out["recommendedNextStep"] = "fresh_authorization_with_new_validity_window"
        return out

    out["verdict"] = "pending_unknown"
    out["action"] = "hold_unknown"
    out["settlementOutcome"] = "unknown"
    out["resignPermitted"] = False
    out["newAuthorizationRequired"] = False
    out["recommendedNextStep"] = "hold_reservation_and_reconcile"
    if rail_status == "absent_within_coverage":
        out["reason"] = "rail_absent_within_coverage"
    elif rail_status == "coverage_absent":
        out["reason"] = "rail_coverage_absent"
    elif rail_status == "lookup_unfinalized":
        out["reason"] = "rail_lookup_unfinalized"
    elif rail_status == "lookup_malformed":
        out["reason"] = "rail_lookup_malformed"
    elif rail_status == "ambiguous":
        out["reason"] = "rail_ambiguous"
    elif rail_status == "malformed":
        out["reason"] = "rail_malformed"
    elif balance_status == "malformed":
        out["reason"] = "balance_malformed"
    elif balance_status == "not_observed" and rail_status == "not_supplied":
        out["reason"] = "balance_not_observed_no_rail_coverage"
    elif out["resultTextIgnored"]:
        out["reason"] = "result_text_not_evidence"
    else:
        out["reason"] = "no_money_evidence"
    return out


def run_packet(packet):
    vectors = packet.get("vectors") if isinstance(packet, dict) and isinstance(packet.get("vectors"), list) else []
    cases = []
    passed = 0
    for vector in vectors:
        actual = evaluate_resign_evidence(vector.get("input"), vector.get("id"))
        ok = canonical_json(actual) == canonical_json(vector.get("expected"))
        if ok:
            passed += 1
        cases.append({"caseId": vector.get("id"), "ok": ok, "result": actual})
    return {
        "spec": SPEC,
        "packet": packet.get("packetId") if isinstance(packet, dict) else None,
        "cases": cases,
        "passed": passed,
        "failed": len(cases) - passed,
    }


def main(argv):
    if "--packet" not in argv:
        print("usage: x402_resign_evidence_v01.py --packet <path>", file=sys.stderr)
        return 2
    idx = argv.index("--packet")
    if idx + 1 >= len(argv):
        print("usage: x402_resign_evidence_v01.py --packet <path>", file=sys.stderr)
        return 2
    try:
        with open(argv[idx + 1], "r", encoding="utf-8") as handle:
            packet = json.load(handle)
    except Exception as exc:
        print("x402-resign-evidence: cannot read packet: " + str(exc), file=sys.stderr)
        return 2
    report = run_packet(packet)
    print(canonical_json(report))
    return 0 if report["failed"] == 0 else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
