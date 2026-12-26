#!/usr/bin/env python3
"""Python leg of x402-offer-race-sync — same checks and bytes as the Node link.

Proves that the frozen identical-offer race packet
(`spec/x402-identical-offer-v0.1.json`) and the Python battery agree, and that
the battery observes both the open window and the fence closing it.

Usage:
  python3 implementations/python/x402_offer_race_sync.py [--packet <path>] [--json]

Exit: 0 all checks agree, 1 a check disagreed, 2 usage/read/error.
"""
import hashlib
import json
import os
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    sys.stderr.reconfigure(encoding="utf-8", newline="\n")
except Exception:
    pass

from x402_offer_race import (
    OFFER_RACE_BOUNDARY,
    OFFER_RACE_CASES,
    OFFER_RACE_CLAIM_BOUNDARY,
    OFFER_RACE_CLOCK,
    OFFER_RACE_DISPATCH,
    OFFER_RACE_EXPECTATIONS,
    OFFER_RACE_INTENT,
    OFFER_RACE_OWNER,
    OFFER_RACE_PACKET_DIGEST,
    OFFER_RACE_PACKET_ID,
    OFFER_RACE_PARAMETERS,
    OFFER_RACE_SPEC,
    canonical_json,
    expected_for,
    matches_expectation,
    pretty_json,
    run_offer_race,
)

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
DEFAULT_PACKET = os.path.join(REPO, "spec", "x402-identical-offer-v0.1.json")


def sha256(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def same(a, b):
    return canonical_json(a) == canonical_json(b)


args = sys.argv[1:]
pi = args.index("--packet") if "--packet" in args else -1
as_json = "--json" in args
if pi >= 0:
    if pi + 1 >= len(args) or not args[pi + 1]:
        print("x402-offer-race-sync: --packet needs a path", file=sys.stderr)
        sys.exit(2)
    packet_path = os.path.abspath(os.path.join(os.getcwd(), args[pi + 1]))
else:
    packet_path = DEFAULT_PACKET

try:
    with open(packet_path, encoding="utf-8") as handle:
        packet = json.load(handle)
except Exception as error:  # noqa: BLE001 - usage/read error path
    print(f"x402-offer-race-sync: cannot read packet: {error}", file=sys.stderr)
    sys.exit(2)

observed = {}
for definition in OFFER_RACE_CASES:
    observed[f"{definition['id']}:withFence"] = run_offer_race(
        case_id=definition["id"], with_fence=True
    )
    observed[f"{definition['id']}:gateOnly"] = run_offer_race(
        case_id=definition["id"], with_fence=False
    )

checks = []


def record(check_id, ok, detail):
    checks.append({"id": check_id, "ok": ok, "detail": detail})


# ---- packet_digest ---------------------------------------------------------
normalized = pretty_json(packet)
digest = sha256(normalized)
pinned = digest == OFFER_RACE_PACKET_DIGEST
record(
    "packet_digest",
    pinned,
    f"{len(normalized.encode('utf-8'))} bytes · sha256 {digest[:16]}"
    + ("" if pinned else f" (pinned {OFFER_RACE_PACKET_DIGEST[:16]})"),
)

# ---- contract_identity -----------------------------------------------------
packet_identity = {
    "packetId": packet.get("packetId"),
    "spec": packet.get("spec"),
    "preRegistered": packet.get("preRegistered"),
    "boundary": packet.get("boundary"),
    "claimBoundary": packet.get("claimBoundary"),
    "dispatch": packet.get("dispatch"),
    "clock": packet.get("clock"),
    "owner": packet.get("owner"),
    "intent": packet.get("intent"),
    "parameters": packet.get("parameters"),
}
module_identity = {
    "packetId": OFFER_RACE_PACKET_ID,
    "spec": OFFER_RACE_SPEC,
    "preRegistered": True,
    "boundary": OFFER_RACE_BOUNDARY,
    "claimBoundary": OFFER_RACE_CLAIM_BOUNDARY,
    "dispatch": OFFER_RACE_DISPATCH,
    "clock": OFFER_RACE_CLOCK,
    "owner": OFFER_RACE_OWNER,
    "intent": OFFER_RACE_INTENT,
    "parameters": OFFER_RACE_PARAMETERS,
}
identity_ok = same(packet_identity, module_identity)
cases_len = len(packet.get("cases") or [])
record(
    "contract_identity",
    identity_ok,
    (
        f"{OFFER_RACE_SPEC} · pre-registered · {cases_len} cases · owner {OFFER_RACE_OWNER}"
        if identity_ok
        else "identity mismatch · packetId="
        + canonical_json(packet.get("packetId"))
        + " spec="
        + canonical_json(packet.get("spec"))
        + " claimBoundary="
        + canonical_json(packet.get("claimBoundary"))
    ),
)

# ---- cases -----------------------------------------------------------------
cases_ok = same(packet.get("cases"), OFFER_RACE_CASES)
record(
    "cases",
    cases_ok,
    (
        f"{len(OFFER_RACE_CASES)} case definitions agree with the module "
        f"({', '.join(c['id'] for c in OFFER_RACE_CASES)})"
        if cases_ok
        else "packet cases differ from the module"
    ),
)

# ---- expectations ----------------------------------------------------------
declared = same(packet.get("expectations"), OFFER_RACE_EXPECTATIONS)
mismatched = []
for key, result in observed.items():
    case_id, mode = key.split(":", 1)
    exp = expected_for(case_id, mode == "withFence")
    match = matches_expectation(result, exp)
    if not match["ok"]:
        mismatched.append(f"{key}: {'; '.join(match['mismatches'])}")
total = len(observed)
expectations_ok = declared and len(mismatched) == 0
record(
    "expectations",
    expectations_ok,
    (
        f"{total}/{total} observed runs match the frozen expectations · "
        "packet expectations equal the module"
        if expectations_ok
        else ("" if declared else "packet expectations differ from the module · ")
        + " | ".join(mismatched)
    ),
)

# ---- controls --------------------------------------------------------------
a10a_fence = observed["A10a-explicit-expectation:withFence"]
a10a_gate = observed["A10a-explicit-expectation:gateOnly"]
a10b_fence = observed["A10b-first-accepted:withFence"]
a10b_gate = observed["A10b-first-accepted:gateOnly"]
controls = [
    (
        "A10b gate-only control calls the signer twice with both offers in flight (window open)",
        a10b_gate["signerCalls"] == 2
        and a10b_gate["maxSignerInFlight"] == 2
        and a10b_gate["commitments"] == 2
        and a10b_gate["gateRows"] == 2,
    ),
    (
        "A10b with the fence calls the signer once and leaves the loser rowless",
        a10b_fence["signerCalls"] == 1
        and a10b_fence["commitments"] == 1
        and a10b_fence["gateRows"] == 1
        and a10b_fence["rowlessOffers"] == 1
        and "INTENT_FENCE_HELD" in a10b_fence["outcomes"],
    ),
    (
        "A10a stays at one signer call in both modes because the explicit key closes the twin",
        a10a_fence["signerCalls"] == 1
        and "PENDING" in a10a_fence["outcomes"]
        and a10a_gate["signerCalls"] == 1
        and "PENDING" in a10a_gate["outcomes"],
    ),
]
failed_controls = [name for name, cok in controls if not cok]
record(
    "controls",
    len(failed_controls) == 0,
    (
        "control shows the open window (A10b gate-only signer 2, in flight 2) "
        "and the fence closing it (A10b wrapper signer 1, loser rowless); "
        "A10a is closed by the key in both modes (signer 1)"
        if len(failed_controls) == 0
        else "; ".join(failed_controls)
    ),
)

# ---- determinism -----------------------------------------------------------
unstable = []
pairs = 0
for definition in OFFER_RACE_CASES:
    for with_fence in (True, False):
        pairs += 1
        key = f"{definition['id']}:{'withFence' if with_fence else 'gateOnly'}"
        first = canonical_json(observed[key])
        second = canonical_json(run_offer_race(case_id=definition["id"],
                                               with_fence=with_fence))
        if first != second:
            unstable.append(key)
record(
    "determinism",
    len(unstable) == 0,
    (
        f"{pairs}/{pairs} case-mode pairs reproduced identically on a second run"
        if len(unstable) == 0
        else f"unstable: {', '.join(unstable)}"
    ),
)

# ---- report ----------------------------------------------------------------
failed = [c for c in checks if not c["ok"]]
if packet_path.startswith(REPO):
    report_packet_path = packet_path[len(REPO) + 1:].replace("\\", "/")
else:
    report_packet_path = packet_path
report = {
    "packet": OFFER_RACE_PACKET_ID,
    "packetPath": report_packet_path,
    "checks": checks,
    "passed": len(checks) - len(failed),
    "failed": len(failed),
}
encoded = pretty_json(report)
digest = sha256(encoded)

if as_json:
    sys.stdout.write(encoded)
else:
    for check in checks:
        print(f"{'ok  ' if check['ok'] else 'FAIL'} {check['id'].ljust(20)} {check['detail']}")
    print(f"\n{report['passed']}/{len(checks)} checks agreed · report sha256 {digest}")
    print(
        "OFFER-RACE-SYNC: DRIFT — the frozen identical-offer packet and the battery no longer agree."
        if failed
        else "OFFER-RACE-SYNC OK — the pre-registered identical-offer battery and its frozen packet agree. Agreement is not a safety or conformance claim."
    )
if failed:
    sys.stderr.write(pretty_json(failed))
    sys.exit(1)
