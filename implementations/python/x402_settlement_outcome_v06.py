#!/usr/bin/env python3
"""x402_settlement_outcome_v06.py — stdlib-only Python leg of the
x402-settlement-outcome-v0.6 rules and the comparability matrix.

What this is: a second implementation of the v0.6 rules (outcome names,
indexer-lag metadata, earned bound provenance, the five printed downgrade
reasons and their fixed precedence, lookup resolution and the retention
floor). It reads the same frozen packet as
`scripts/x402-outcome-v0.6-matrix.mjs` plus the additive precedence ladder
fixture and must print the same bytes as the Node leg.

Why it exists: the v0.6 thread asks that two verifiers given the same bad
packet print the same reason, not whichever check ran first. This port pins
that on the frozen bytes. It is a port, not an audit, not a gateway and not
a settlement implementation. VERIFIED != SAFE and PASS != SAFE.

Usage:
    python3 implementations/python/x402_settlement_outcome_v06.py [--packet PATH]
        [--precedence PATH] [--json]

Exit: 0 every case, invariant and the pinned packet digest agree; 1 any
disagreement; 2 usage/read/error.
"""
import hashlib
import json
import math
import re
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    sys.stderr.reconfigure(encoding="utf-8", newline="\n")
except Exception:
    pass
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
DEFAULT_PACKET = REPO / "spec" / "x402-settlement-outcome-v0.6.json"
DEFAULT_PRECEDENCE = REPO / "test" / "fixtures" / "x402" / "outcome-v0.6-precedence.json"
PACKET_DIGEST_PIN = "4949685664439df79c5311104010bb34353e86fd711dba6124465aab71581b0e"
OUTCOME_PACKET_ID = "x402-settlement-outcome-v0.6"
SCHEMA = "x402-outcome-v0.6-matrix/1"

HINT_OBSERVED_LAG_BOUND = "recheck_after_lag_bound"
HINT_LAG_SECONDS = "recheck_after_observed_lag"
HINT_UNKNOWN = "recheck_after_next_consensus_observation"
DOWNGRADES = (
    "positions_missing",
    "position_malformed",
    "position_unit_mismatch",
    "rail_missing",
    "rail_mismatch",
)

# Canonical non-negative decimal integer with an optional single space and a
# lowercase unit token. fullmatch is stricter than JavaScript's `$`, which also
# accepts a trailing newline; the Node module anchors the end explicitly so
# both runtimes call "123456\n" malformed.
POSITION_PATTERN = re.compile(r"(0|[1-9][0-9]*)( [a-z][a-z0-9-]*)?")


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def stable(value):
    """Sorted-key compact JSON, matching the Node leg's stable serializer."""
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def non_negative_number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if not math.isfinite(value) or value < 0:
        return None
    return value


def non_empty_string(value):
    if isinstance(value, str) and len(value) > 0:
        return value
    return None


def position_form(value):
    if value is None:
        return {"state": "missing"}
    if not isinstance(value, str) or len(value) == 0:
        return {"state": "malformed"}
    match = POSITION_PATTERN.fullmatch(value)
    if not match:
        return {"state": "malformed"}
    return {"state": "ok", "unit": match.group(2)[1:] if match.group(2) else ""}


def position_downgrade_reason(consensus_position, indexed_position, consensus_rail, indexed_rail):
    if consensus_position is None or indexed_position is None:
        return "positions_missing"
    a = position_form(consensus_position)
    b = position_form(indexed_position)
    if a["state"] == "missing" or b["state"] == "missing":
        return "positions_missing"
    if a["state"] != "ok" or b["state"] != "ok":
        return "position_malformed"
    if a["unit"] != b["unit"]:
        return "position_unit_mismatch"
    if consensus_rail is None or indexed_rail is None:
        return "rail_missing"
    if consensus_rail != indexed_rail:
        return "rail_mismatch"
    return None


def normalize_lag_metadata(evidence=None):
    evidence = evidence if isinstance(evidence, dict) else {}
    lag_seconds = non_negative_number(evidence.get("lagSeconds"))
    lag_bound_seconds = non_negative_number(evidence.get("lagBoundSeconds"))
    consensus_position = non_empty_string(evidence.get("consensusPosition"))
    indexed_position = non_empty_string(evidence.get("indexedPosition"))
    consensus_rail = non_empty_string(evidence.get("consensusRail"))
    indexed_rail = non_empty_string(evidence.get("indexedRail"))
    has_positions = consensus_position is not None and indexed_position is not None
    downgrade_reason = position_downgrade_reason(
        consensus_position if has_positions else None,
        indexed_position if has_positions else None,
        consensus_rail,
        indexed_rail,
    )
    positions_comparable = downgrade_reason is None
    has_measurement = lag_seconds is not None or lag_bound_seconds is not None or has_positions
    known = evidence.get("lagKnown") is True and has_measurement
    if not known:
        return {"known": False}
    lag = {"known": True}
    if has_positions:
        lag["consensusPosition"] = consensus_position
        lag["indexedPosition"] = indexed_position
        if consensus_rail is not None:
            lag["consensusRail"] = consensus_rail
        if indexed_rail is not None:
            lag["indexedRail"] = indexed_rail
    if lag_seconds is not None:
        lag["lagSeconds"] = lag_seconds
    if lag_bound_seconds is not None:
        requested_observed = evidence.get("lagBoundProvenance") == "observed_by_client"
        lag["lagBoundSeconds"] = lag_bound_seconds
        if requested_observed and positions_comparable:
            lag["lagBoundProvenance"] = "observed_by_client"
        else:
            lag["lagBoundProvenance"] = "claimed_by_indexer"
            if requested_observed:
                lag["lagBoundProvenanceDowngrade"] = downgrade_reason or "positions_missing"
    return lag


def next_check_hint_for_lag(lag):
    if not isinstance(lag, dict) or not lag.get("known"):
        return HINT_UNKNOWN
    if lag.get("lagBoundSeconds") is not None and lag.get("lagBoundProvenance") == "observed_by_client":
        return HINT_OBSERVED_LAG_BOUND
    if lag.get("lagSeconds") is not None:
        return HINT_LAG_SECONDS
    return HINT_UNKNOWN


def indexer_lag_result(evidence=None):
    lag = normalize_lag_metadata(evidence)
    return {
        "outcome": "settlement_pending",
        "lag": lag,
        "nextCheckHint": next_check_hint_for_lag(lag),
    }


def classify_lookup(intent_digest, terms_digest, stored=None, lookup_failed=False, indexer_lag=False):
    if lookup_failed:
        return {"outcome": "settlement_pending", "reason": "lookup_failed"}
    if indexer_lag:
        evidence = indexer_lag if isinstance(indexer_lag, dict) else {}
        result = indexer_lag_result(evidence)
        result["reason"] = "indexer_lag"
        return result
    if stored is None:
        return {"outcome": "no_record"}
    if stored.get("intentDigest") != intent_digest:
        return {"outcome": "refused", "reason": "intent_mismatch"}
    if stored.get("termsDigest") != terms_digest:
        return {"outcome": "refused", "reason": "terms_mismatch"}
    state = stored.get("state")
    if state == "pending":
        return {"outcome": "settlement_pending", "reason": "pending"}
    if state == "settled":
        return {
            "outcome": "settled",
            "replay": True,
            "transactionRef": stored.get("transactionRef", None),
        }
    if state == "refused":
        return {"outcome": "refused", "replay": True, "reason": stored.get("reason", None)}
    return {"outcome": "settlement_pending", "reason": "unrecognized_state"}


def resolve_pending(evidence=None):
    evidence = evidence if isinstance(evidence, dict) else {}
    kind = evidence.get("kind")
    matches_original = evidence.get("matchesOriginal") is True
    if kind == "inclusion_confirmed" and matches_original:
        return {"outcome": "settled"}
    if kind == "authoritative_negative":
        if matches_original and evidence.get("authoritativeForOperation") is True:
            return {"outcome": "refused"}
        return {"outcome": "settlement_pending"}
    if kind == "seller_restarted":
        if matches_original and evidence.get("chainStateReceiptMatches") is True:
            return {"outcome": "settled", "replay": "original_receipt", "rerun": False}
        return {"outcome": "settlement_pending"}
    if kind == "indexer_lag":
        return indexer_lag_result(evidence)
    if kind == "retention_expired":
        return {"outcome": "no_record", "forbiddenInference": "never_executed"}
    if kind == "reservation_lapsed":
        return {"outcome": "expired"}
    return {"outcome": "settlement_pending"}


def retention_floor_seconds(dispute_window_seconds=None, refund_window_seconds=None):
    for name, value in (
        ("disputeWindowSeconds", dispute_window_seconds),
        ("refundWindowSeconds", refund_window_seconds),
    ):
        if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
            raise TypeError(f"retentionFloorSeconds: {name} must be a positive integer")
    return max(dispute_window_seconds, refund_window_seconds)


def position_unit(value):
    if not isinstance(value, str) or len(value) == 0:
        return {"ok": False, "unit": None}
    match = POSITION_PATTERN.fullmatch(value)
    if not match:
        return {"ok": False, "unit": None}
    return {"ok": True, "unit": match.group(2)[1:] if match.group(2) else ""}


def comparable_evidence(evidence):
    cp = evidence.get("consensusPosition")
    ip = evidence.get("indexedPosition")
    cr = evidence.get("consensusRail")
    ir = evidence.get("indexedRail")
    if not all(isinstance(v, str) for v in (cp, ip, cr, ir)):
        return False
    if len(cr) == 0 or len(ir) == 0 or cr != ir:
        return False
    a = position_unit(cp)
    b = position_unit(ip)
    return a["ok"] and b["ok"] and a["unit"] == b["unit"]


def run_matrix(packet, precedence_fixture, packet_raw, precedence_raw):
    normalized_packet = json.dumps(packet, indent=2, ensure_ascii=False) + "\n"
    normalized_bytes = normalized_packet.encode("utf-8")
    packet_digest = sha256_bytes(normalized_bytes)
    packet_digest_ok = packet_digest == PACKET_DIGEST_PIN

    vector_cases = []
    for vector in packet.get("vectors") or []:
        for index, case in enumerate(vector.get("cases") or []):
            observed = resolve_pending(evidence=case.get("evidence"))
            expected = case.get("expected") or {}
            match = len(expected) > 0 and all(
                stable(observed.get(key)) == stable(value) for key, value in expected.items()
            )
            vector_cases.append(
                {
                    "id": f"{vector.get('id')}#{index}",
                    "vector": vector.get("id"),
                    "case": index,
                    "evidence": case.get("evidence"),
                    "observed": observed,
                    "expected": expected,
                    "match": match,
                }
            )
    vector_mismatches = [c["id"] for c in vector_cases if not c["match"]]

    precedence_cases = []
    for case in precedence_fixture.get("cases") or []:
        observed = resolve_pending(evidence=case.get("evidence"))
        precedence_cases.append(
            {
                "id": case.get("id"),
                "evidence": case.get("evidence"),
                "observed": observed,
                "expected": case.get("expected"),
                "match": stable(observed) == stable(case.get("expected")),
            }
        )
    precedence_mismatches = [c["id"] for c in precedence_cases if not c["match"]]

    all_cases = vector_cases + precedence_cases
    lag_cases = [c for c in all_cases if (c.get("evidence") or {}).get("kind") == "indexer_lag"]
    downgraded = [
        c
        for c in lag_cases
        if isinstance((c.get("observed") or {}).get("lag"), dict)
        and "lagBoundProvenanceDowngrade" in c["observed"]["lag"]
    ]
    claimed_bound = [
        c
        for c in lag_cases
        if (c.get("observed") or {}).get("lag", {}).get("lagBoundProvenance") == "claimed_by_indexer"
        and c["observed"]["lag"].get("lagBoundSeconds") is not None
    ]
    unknown_distance = [
        c for c in lag_cases if (c.get("observed") or {}).get("lag", {}).get("known") is False
    ]
    earned_observed = [
        c
        for c in lag_cases
        if (c.get("observed") or {}).get("lag", {}).get("lagBoundProvenance") == "observed_by_client"
    ]
    never_asserted = [
        c for c in lag_cases if (c.get("evidence") or {}).get("lagBoundProvenance") != "observed_by_client"
    ]

    invariant_checks = [
        {
            "id": "indexer-lag-cases-stay-settlement_pending",
            "checked": len(lag_cases),
            "ok": len(lag_cases) > 0
            and all(c["observed"].get("outcome") == "settlement_pending" for c in lag_cases),
        },
        {
            "id": "downgraded-bound-never-earns-the-bound-hint",
            "checked": len(downgraded),
            "ok": len(downgraded) > 0
            and all(
                c["observed"]["lag"].get("lagBoundProvenance") == "claimed_by_indexer"
                and c["observed"]["lag"].get("lagBoundProvenanceDowngrade") in DOWNGRADES
                and c["observed"].get("nextCheckHint") != HINT_OBSERVED_LAG_BOUND
                for c in downgraded
            ),
        },
        {
            "id": "downgrade-is-never-a-rejection-or-error",
            "checked": len(downgraded),
            "ok": len(downgraded) > 0
            and all(
                c["observed"].get("outcome") == "settlement_pending"
                and stable(sorted(c["observed"].keys())) == stable(["lag", "nextCheckHint", "outcome"])
                for c in downgraded
            ),
        },
        {
            "id": "claimed-bound-never-earns-the-observed-hint",
            "checked": len(claimed_bound),
            "ok": len(claimed_bound) > 0
            and all(
                c["observed"].get("nextCheckHint") != HINT_OBSERVED_LAG_BOUND
                and (
                    (c.get("evidence") or {}).get("lagBoundProvenance") == "observed_by_client"
                    or "lagBoundProvenanceDowngrade" not in c["observed"]["lag"]
                )
                for c in claimed_bound
            ),
        },
        {
            "id": "unknown-distance-is-never-zero",
            "checked": len(unknown_distance),
            "ok": len(unknown_distance) > 0
            and all(
                stable(c["observed"]["lag"]) == stable({"known": False})
                and c["observed"].get("nextCheckHint") == HINT_UNKNOWN
                for c in unknown_distance
            ),
        },
        {
            "id": "observed-is-earned-only-by-comparable-positions-and-equal-rails",
            "checked": len(earned_observed),
            "ok": len(earned_observed) > 0
            and all(
                comparable_evidence(c.get("evidence") or {})
                and c["observed"].get("nextCheckHint") == HINT_OBSERVED_LAG_BOUND
                for c in earned_observed
            ),
        },
        {
            "id": "never-asserted-observed-carries-no-downgrade-field",
            "checked": len(never_asserted),
            "ok": len(never_asserted) > 0
            and all(
                "lagBoundProvenanceDowngrade" not in ((c["observed"] or {}).get("lag") or {})
                for c in never_asserted
            ),
        },
    ]
    failed_invariants = [c["id"] for c in invariant_checks if not c["ok"]]

    passed = (
        packet_digest_ok
        and len(vector_mismatches) == 0
        and len(precedence_mismatches) == 0
        and len(failed_invariants) == 0
    )
    return {
        "schema": SCHEMA,
        "packet": OUTCOME_PACKET_ID,
        "packetBytes": len(normalized_bytes),
        "packetDigest": packet_digest,
        "packetDigestOk": packet_digest_ok,
        "precedenceFixture": precedence_fixture.get("id"),
        "precedenceFixtureDigest": sha256_bytes(precedence_raw),
        "vectorCases": vector_cases,
        "vectorSummary": {
            "cases": len(vector_cases),
            "match": len(vector_cases) - len(vector_mismatches),
            "mismatch": len(vector_mismatches),
            "mismatches": vector_mismatches,
        },
        "precedenceCases": precedence_cases,
        "precedenceSummary": {
            "cases": len(precedence_cases),
            "match": len(precedence_cases) - len(precedence_mismatches),
            "mismatch": len(precedence_mismatches),
            "mismatches": precedence_mismatches,
        },
        "invariantChecks": invariant_checks,
        "invariantSummary": {
            "checks": len(invariant_checks),
            "ok": len(invariant_checks) - len(failed_invariants),
            "failed": failed_invariants,
        },
        "passed": passed,
    }


def parse_args(argv):
    out = {"packet": str(DEFAULT_PACKET), "precedence": str(DEFAULT_PRECEDENCE), "json": False}
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg == "--json":
            out["json"] = True
        elif arg in ("--packet", "--precedence"):
            if i + 1 >= len(argv):
                return None, f"{arg} needs a path"
            out["packet" if arg == "--packet" else "precedence"] = str(Path(argv[i + 1]).resolve())
            i += 1
        else:
            return None, f"unknown argument {arg}"
        i += 1
    return out, None


def main(argv=None):
    args, error = parse_args(sys.argv[1:] if argv is None else argv)
    if error:
        print(f"x402_settlement_outcome_v06: {error}", file=sys.stderr)
        return 2
    try:
        packet_raw = Path(args["packet"]).read_bytes()
        packet = json.loads(packet_raw.decode("utf-8"))
        precedence_raw = Path(args["precedence"]).read_bytes()
        precedence_fixture = json.loads(precedence_raw.decode("utf-8"))
    except Exception as exc:  # noqa: BLE001
        print(f"x402_settlement_outcome_v06: cannot read input: {exc}", file=sys.stderr)
        return 2

    report = run_matrix(packet, precedence_fixture, packet_raw, precedence_raw)

    if args["json"]:
        sys.stdout.write(stable(report) + "\n")
    else:
        limit = "\u00b7"
        print(
            f"X402-OUTCOME-V0.6-MATRIX {report['vectorSummary']['match']}/{report['vectorSummary']['cases']} vector cases {limit} "
            f"{report['precedenceSummary']['match']}/{report['precedenceSummary']['cases']} precedence cases {limit} "
            f"{report['invariantSummary']['ok']}/{report['invariantSummary']['checks']} invariants {limit} packet sha256 {report['packetDigest']}"
        )
        if not report["packetDigestOk"]:
            print(f"FAIL packet_digest observed {report['packetDigest']} expected {PACKET_DIGEST_PIN}")
        for case_id in report["vectorSummary"]["mismatches"]:
            print(f"FAIL vector {case_id}")
        for case_id in report["precedenceSummary"]["mismatches"]:
            print(f"FAIL precedence {case_id}")
        for case_id in report["invariantSummary"]["failed"]:
            print(f"FAIL invariant {case_id}")
        print(
            "OUTCOME-V0.6-MATRIX OK \u2014 two runtimes, one frozen packet, same bytes. Agreement with the packet is not a safety claim."
            if report["passed"]
            else "OUTCOME-V0.6-MATRIX DRIFT \u2014 the packet, the precedence ladder, an invariant or the pinned digest disagreed."
        )
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
