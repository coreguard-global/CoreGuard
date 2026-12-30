#!/usr/bin/env python3
"""Compare an actual evaluation report against the separately held expected-outcome table.

Never read by the evaluator. Preserves every MISMATCH and NOT_EVALUATED row.
Exit 0 only when all mapped cases MATCH.
"""
import json
import sys


def compare_reports(report, expected):
    problems = []
    if not isinstance(report, dict) or report.get("schema") != "coreguard.vf-model-a.evaluation-report/1":
        problems.append("REPORT_SCHEMA_INVALID")
    if not isinstance(expected, dict) or expected.get("schema") != "coreguard.vf-model-a.expected-outcomes/1":
        problems.append("EXPECTED_SCHEMA_INVALID")
    report_receiver = (report.get("inputs") or {}).get("receiver_sha256") if isinstance(report, dict) else None
    expected_receiver = expected.get("receiver_fixture_sha256") if isinstance(expected, dict) else None
    binding_match = bool(report_receiver and expected_receiver and report_receiver == expected_receiver)
    empty_summary = {"match": 0, "mismatch": 0, "not_evaluated": 0, "missing_expected": 0, "missing_actual": 0, "total": 0, "binding_mismatch": 0}
    if problems or not isinstance(report.get("cases"), list) or not isinstance(expected.get("cases"), list):
        return 2, {
            "schema": "coreguard.vf-model-a.comparison-report/1",
            "synthetic": True,
            "report_schema_valid": not any(p.startswith("REPORT") for p in problems),
            "expected_schema_valid": not any(p.startswith("EXPECTED") for p in problems),
            "binding_match": binding_match,
            "error": problems[0] if problems else "CASES_INVALID",
            "summary": empty_summary,
            "cases": [],
        }
    expected_by_id = {}
    valid_expected = True
    for e in expected["cases"]:
        if (not isinstance(e, dict) or not isinstance(e.get("case_id"), str) or
                e.get("expected_decision") not in ("REVIEW_ONLY", "HOLD") or
                not isinstance(e.get("expected_reason"), str) or len(e["expected_reason"]) == 0):
            valid_expected = False
            break
        expected_by_id[e["case_id"]] = e
    if not valid_expected:
        return 2, {
            "schema": "coreguard.vf-model-a.comparison-report/1",
            "synthetic": True,
            "report_schema_valid": True,
            "expected_schema_valid": False,
            "binding_match": binding_match,
            "error": "EXPECTED_CASE_INVALID",
            "summary": empty_summary,
            "cases": [],
        }
    report_by_id = {r.get("case_id"): r for r in report["cases"] if isinstance(r, dict)}
    ids = sorted(set(report_by_id) | set(expected_by_id))
    rows = []
    summary = {"match": 0, "mismatch": 0, "not_evaluated": 0, "missing_expected": 0, "missing_actual": 0, "total": len(ids), "binding_mismatch": 0 if binding_match else len(ids)}
    for cid in ids:
        r = report_by_id.get(cid)
        e = expected_by_id.get(cid)
        if not binding_match:
            status = "BINDING_MISMATCH"
        elif r is None:
            status = "MISSING_ACTUAL"
        elif r.get("execution_status") == "NOT_EVALUATED":
            status = "NOT_EVALUATED"
        elif e is None:
            status = "MISSING_EXPECTED"
        elif r.get("decision") == e["expected_decision"] and r.get("reason_code") == e["expected_reason"]:
            status = "MATCH"
        else:
            status = "MISMATCH"
        key = status.lower()
        if key != "binding_mismatch" and key in summary:
            summary[key] += 1
        rows.append({
            "case_id": cid,
            "status": status,
            "execution_status": r.get("execution_status") if r else None,
            "actual_decision": r.get("decision") if r else None,
            "actual_reason": r.get("reason_code") if r else None,
            "expected_decision": e["expected_decision"] if e else None,
            "expected_reason": e["expected_reason"] if e else None,
        })
    all_match = (binding_match and len(rows) > 0 and summary["match"] == len(rows)
                 and summary["mismatch"] == 0 and summary["not_evaluated"] == 0
                 and summary["missing_expected"] == 0 and summary["missing_actual"] == 0)
    return (0 if all_match else (1 if binding_match else 2)), {
        "schema": "coreguard.vf-model-a.comparison-report/1",
        "synthetic": True,
        "report_schema_valid": True,
        "expected_schema_valid": True,
        "binding_match": binding_match,
        "receiver_fixture_sha256": report_receiver,
        "expected_receiver_fixture_sha256": expected_receiver,
        "summary": summary,
        "cases": rows,
    }


def main():
    argv = sys.argv[1:]
    args = {"report": None, "expected": None, "out": None}
    i = 0
    try:
        while i < len(argv):
            if argv[i] == "--report":
                args["report"] = argv[i + 1]; i += 2
            elif argv[i] == "--expected-outcomes":
                args["expected"] = argv[i + 1]; i += 2
            elif argv[i] == "--out":
                args["out"] = argv[i + 1]; i += 2
            else:
                raise ValueError("unknown argument " + argv[i])
    except Exception as exc:
        print(f"COMPARISON: ERROR ({exc})")
        sys.exit(2)
    if not args["report"] or not args["expected"]:
        print("COMPARISON: ERROR (--report and --expected-outcomes are required)")
        sys.exit(2)
    try:
        report = json.load(open(args["report"], encoding="utf-8"))
        expected = json.load(open(args["expected"], encoding="utf-8"))
    except Exception as exc:
        print(f"COMPARISON: ERROR (UNREADABLE: {exc})")
        sys.exit(2)
    exit_code, comparison = compare_reports(report, expected)
    if args["out"]:
        with open(args["out"], "wb") as fh:
            fh.write((json.dumps(comparison, sort_keys=True, separators=(",", ":"), ensure_ascii=False) + "\n").encode("utf-8"))
    s = comparison["summary"]
    label = "ALL_MATCH" if exit_code == 0 else "NOT_ALL_MATCH"
    print(f"COMPARISON: {label} (match={s['match']} mismatch={s['mismatch']} not_evaluated={s['not_evaluated']} missing_expected={s['missing_expected']} missing_actual={s['missing_actual']} binding_mismatch={s['binding_mismatch']} total={s['total']})")
    sys.exit(exit_code)


if __name__ == "__main__":
    main()
