#!/usr/bin/env python3
"""Python leg of x402-offer-race-prereg — same report and seal as the Node link.

The pre-registered run of CG-X402-OFFER-RACE/1: the two identical-offer cases
(A10a explicit expectation, A10b first-accepted) against the optional fenced
purchase gate wrapper, with the bare purchase gate as each case's control.

The scenario is frozen in `spec/x402-identical-offer-v0.1.json`; this script
re-derives the packet digest and refuses to run if it disagrees with the pin.

Sealed: the report carries no clock, runtime version or network data, so two
runs on the same commit print the same bytes and digest. `--seal <file>` writes
the sealed envelope; `--verify <file>` recomputes the digest offline and never
reruns the battery.

Usage:
  python3 implementations/python/x402_offer_race_prereg.py [--json] [--seal <file>]
  python3 implementations/python/x402_offer_race_prereg.py --verify <sealed-file>

Exit: 0 the two cases and their controls agree (or the seal verifies),
      1 a case disagreed (or the seal mismatched), 2 usage/read/error.
VERIFIED != SAFE and PASS != SAFE.
"""
import hashlib
import json
import os
import subprocess
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    sys.stderr.reconfigure(encoding="utf-8", newline="\n")
except Exception:
    pass

from x402_offer_race import (
    OFFER_RACE_CASES,
    OFFER_RACE_CLAIM_BOUNDARY,
    OFFER_RACE_PACKET_DIGEST,
    OFFER_RACE_PACKET_ID,
    OFFER_RACE_SPEC,
    expected_for,
    matches_expectation,
    pretty_json,
    run_offer_race,
)

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
PACKET_PATH = os.path.join(REPO, "spec", "x402-identical-offer-v0.1.json")


def sha256(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


argv = sys.argv[1:]
as_json = "--json" in argv
si = argv.index("--seal") if "--seal" in argv else -1
seal_path = os.path.abspath(os.path.join(os.getcwd(), argv[si + 1])) if (
    si >= 0 and si + 1 < len(argv) and argv[si + 1]
) else None
vi = argv.index("--verify") if "--verify" in argv else -1
verify_path = os.path.abspath(os.path.join(os.getcwd(), argv[vi + 1])) if (
    vi >= 0 and vi + 1 < len(argv) and argv[vi + 1]
) else None
if si >= 0 and (si + 1 >= len(argv) or not argv[si + 1]):
    print("x402-offer-race-prereg: --seal needs a path", file=sys.stderr)
    sys.exit(2)
if vi >= 0 and (vi + 1 >= len(argv) or not argv[vi + 1]):
    print("x402-offer-race-prereg: --verify needs a path", file=sys.stderr)
    sys.exit(2)

# ---- --verify: offline seal check, no battery run ---------------------------
if verify_path:
    try:
        with open(verify_path, encoding="utf-8") as handle:
            seal = json.load(handle)
    except Exception as error:  # noqa: BLE001 - usage/read error path
        print(f"x402-offer-race-prereg: cannot read sealed file: {error}", file=sys.stderr)
        sys.exit(2)
    recomputed = sha256(pretty_json(seal["report"])) if (
        isinstance(seal, dict) and seal.get("report")
    ) else None
    report = seal.get("report") if isinstance(seal, dict) else None
    report_ok = bool(
        isinstance(seal, dict)
        and seal.get("spec") == OFFER_RACE_SPEC
        and isinstance(report, dict)
        and isinstance(report.get("passed"), int)
        and not isinstance(report.get("passed"), bool)
        and isinstance(report.get("cases"), list)
        and report.get("passed") == len(report.get("cases"))
        and report.get("failed") == 0
        and all(isinstance(c, dict) and c.get("ok") is True for c in report.get("cases"))
    )
    digest_ok = recomputed is not None and recomputed == seal.get("reportSha256")
    ok = bool(report_ok and digest_ok)
    if ok:
        print(f"SEAL OK — {report['passed']}/{len(report['cases'])} sealed under report sha256 {recomputed}")
        print("VERIFIED != SAFE · PASS != SAFE — a matching seal proves the report bytes did not change.")
    else:
        sealed_digest = seal.get("reportSha256") if isinstance(seal, dict) else None
        print(
            "SEAL MISMATCH — "
            + (
                "digest matches"
                if digest_ok
                else f"digest {recomputed if recomputed is not None else 'missing'} "
                     f"!= sealed {sealed_digest if sealed_digest is not None else 'missing'}"
            )
            + ("" if report_ok else " · report is not a green two-case run"),
            file=sys.stderr,
        )
        sys.exit(1)
    sys.exit(0)

# ---- pre-registration pin ---------------------------------------------------
try:
    with open(PACKET_PATH, encoding="utf-8") as handle:
        packet = json.load(handle)
except Exception as error:  # noqa: BLE001 - usage/read error path
    print(f"x402-offer-race-prereg: cannot read frozen packet: {error}", file=sys.stderr)
    sys.exit(2)
packet_digest = sha256(pretty_json(packet))
if packet_digest != OFFER_RACE_PACKET_DIGEST:
    print(
        f"x402-offer-race-prereg: frozen packet digest {packet_digest} != pin "
        f"{OFFER_RACE_PACKET_DIGEST}; the pre-registered shape moved",
        file=sys.stderr,
    )
    sys.exit(2)


def git(args, fallback):
    try:
        result = subprocess.run(
            ["git", *args], cwd=REPO, capture_output=True, text=True, check=True
        )
        return result.stdout.strip()
    except Exception:  # noqa: BLE001 - fallback mirrors the Node helper
        return fallback


commit = git(["rev-parse", "HEAD"], "unknown")
dirty = git(["status", "--porcelain"], "") != ""

cases = []
for definition in OFFER_RACE_CASES:
    run = run_offer_race(case_id=definition["id"], with_fence=True)
    control = run_offer_race(case_id=definition["id"], with_fence=False)
    exp = expected_for(definition["id"], True)
    cexp = expected_for(definition["id"], False)
    match = matches_expectation(run, exp)
    cmatch = matches_expectation(control, cexp)
    ok = match["ok"] and cmatch["ok"]
    mismatches = list(match["mismatches"]) + [f"control {x}" for x in cmatch["mismatches"]]
    cases.append({
        "id": definition["id"],
        "ok": ok,
        "detail": (
            f"signer={run['signerCalls']}/{exp['signerCalls']} "
            f"commitments={run['commitments']}/{exp['commitments']} "
            f"gateRows={run['gateRows']}/{exp['gateRows']} "
            f"outcomes={','.join(run['outcomes'])} · "
            f"control gate-only signer={control['signerCalls']}/{cexp['signerCalls']} "
            f"commitments={control['commitments']}/{cexp['commitments']} "
            f"outcomes={','.join(control['outcomes'])}"
        ),
        "observation": {
            "fenced": {
                "signerCalls": run["signerCalls"],
                "maxSignerInFlight": run["maxSignerInFlight"],
                "commitments": run["commitments"],
                "gateRows": run["gateRows"],
                "rowlessOffers": run["rowlessOffers"],
                "outcomes": run["outcomes"],
                "replayCode": run["replayCode"],
                "settled": run["settled"],
                "fenceAfterSettle": run["fenceAfterSettle"],
            },
            "gateOnly": {
                "signerCalls": control["signerCalls"],
                "maxSignerInFlight": control["maxSignerInFlight"],
                "commitments": control["commitments"],
                "gateRows": control["gateRows"],
                "rowlessOffers": control["rowlessOffers"],
                "outcomes": control["outcomes"],
                "replayCode": control["replayCode"],
                "settled": control["settled"],
            },
        },
        "mismatches": mismatches,
    })

failed = [c for c in cases if not c["ok"]]
report = {
    "packet": "x402-identical-offer-prereg-v0.1",
    "spec": OFFER_RACE_SPEC,
    "packetDigest": OFFER_RACE_PACKET_DIGEST,
    "commit": commit,
    "dirty": dirty,
    "cases": cases,
    "passed": len(cases) - len(failed),
    "failed": len(failed),
    "claimBoundary": OFFER_RACE_CLAIM_BOUNDARY,
}
encoded = pretty_json(report)
report_digest = sha256(encoded)

sealed_sha = None
if seal_path:
    seal = {
        "seal": "x402-identical-offer-seal-v0.1",
        "spec": OFFER_RACE_SPEC,
        "packetId": OFFER_RACE_PACKET_ID,
        "packetDigest": OFFER_RACE_PACKET_DIGEST,
        "commit": commit,
        "report": report,
        "reportSha256": report_digest,
    }
    seal_encoded = pretty_json(seal)
    with open(seal_path, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(seal_encoded)
    sealed_sha = sha256(seal_encoded)

if as_json:
    sys.stdout.write(encoded)
else:
    print(
        f"X402-OFFER-RACE-PREREG {report['passed']}/{len(cases)} — commit {commit}"
        + (" (dirty working tree)" if dirty else "")
    )
    for case in cases:
        print(f"{'ok  ' if case['ok'] else 'FAIL'} {case['id'].ljust(32)} {case['detail']}")
    print(f"report sha256 {report_digest}")
    if seal_path:
        print(f"seal written: {seal_path} · envelope sha256 {sealed_sha}")
    print(
        "VERIFIED != SAFE · PASS != SAFE — the two pre-registered cases above and their gate-only controls, nothing more."
    )
if failed:
    sys.exit(1)
