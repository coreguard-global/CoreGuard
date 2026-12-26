#!/usr/bin/env python3
"""Python leg of the pre-registered run for x402-fence-release-edges-v0.1.

This is the second-language leg over the same frozen packet and the same four
cases as `scripts/x402-fence-release-edges-prereg.mjs`. Its canonical report
must be byte-identical to the Node report. It imports the existing stdlib
Python port of the purchase gate and intent fence.

No network, no keys, no settlement, no safety or conformance claim. This packet
is separate coverage and does not edit any existing packet. VERIFIED != SAFE
and PASS != SAFE.

Usage:
  python3 implementations/python/x402_fence_release_edges_prereg.py [--json] [--packet <path>]

Exit: 0 the four cases agree with the frozen packet, 1 a case disagreed,
2 usage, read error or packet digest/identity refusal.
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

from x402_idempotency import create_purchase_gate, intent_digest_of
from x402_offer_race import (
    create_fence_memory_store,
    create_fenced_purchase_gate,
    create_intent_fence,
)

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
DEFAULT_PACKET = os.path.join(REPO, "spec", "x402-fence-release-edges-v0.1.json")

PACKET_ID = "x402-fence-release-edges-v0.1"
SPEC = "CG-X402-FENCE-RELEASE/1"
FROZEN_PACKET_SHA256 = "a03824e87569965491e3a3a874dd5c239252e319250183be4f390b599b0b4185"
FROZEN_PACKET_BYTES = 9074
CASE_IDS = [
    "foreign-or-wrong-holder-release",
    "late-settle-after-expiry",
    "new-opened-fence-reserve-fails",
    "independent-fences-other-owner-or-intent",
]


def sha256(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def pretty_json(value):
    return json.dumps(value, ensure_ascii=False, indent=2) + "\n"


def canon(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def parse_args(argv):
    opts = {"as_json": False, "packet_path": DEFAULT_PACKET}
    index = 0
    while index < len(argv):
        arg = argv[index]
        if arg == "--json":
            opts["as_json"] = True
        elif arg == "--packet":
            if index + 1 >= len(argv):
                raise ValueError("--packet needs a path")
            opts["packet_path"] = os.path.abspath(os.path.join(os.getcwd(), argv[index + 1]))
            index += 1
        else:
            raise ValueError("unknown argument " + arg)
        index += 1
    return opts


def git(args, fallback):
    try:
        result = subprocess.run(
            ["git", *args], cwd=REPO, capture_output=True, text=True, check=True
        )
        return result.stdout.strip()
    except Exception:  # noqa: BLE001 - fallback mirrors the Node helper
        return fallback


def run():
    try:
        opts = parse_args(sys.argv[1:])
    except ValueError as error:
        print(f"x402-fence-release-edges-prereg: {error}", file=sys.stderr)
        return 2
    try:
        with open(opts["packet_path"], encoding="utf-8") as handle:
            packet = json.load(handle)
    except Exception as error:  # noqa: BLE001 - usage/read error path
        print(f"x402-fence-release-edges-prereg: cannot read packet: {error}", file=sys.stderr)
        return 2
    normalized = pretty_json(packet)
    packet_sha = sha256(normalized)
    packet_bytes = len(normalized.encode("utf-8"))
    if packet_sha != FROZEN_PACKET_SHA256 or packet_bytes != FROZEN_PACKET_BYTES:
        print(
            f"x402-fence-release-edges-prereg: packet digest mismatch: expected "
            f"{FROZEN_PACKET_SHA256} ({FROZEN_PACKET_BYTES} bytes), got {packet_sha} "
            f"({packet_bytes} bytes)",
            file=sys.stderr,
        )
        return 2
    if (
        packet.get("packetId") != PACKET_ID
        or packet.get("spec") != SPEC
        or packet.get("separateCoverage") is not True
    ):
        print("x402-fence-release-edges-prereg: packet identity mismatch", file=sys.stderr)
        return 2
    cases = packet.get("cases") if isinstance(packet.get("cases"), list) else []
    ids = [c.get("id") for c in cases]
    if ids != CASE_IDS:
        print(
            "x402-fence-release-edges-prereg: case list mismatch: " + ", ".join(str(x) for x in ids),
            file=sys.stderr,
        )
        return 2

    p = packet["parameters"]
    digest = intent_digest_of(p["intent"])
    digest2 = intent_digest_of(p["secondIntent"])
    ctx = {"token": "ok"}
    ctx_b = {"token": "ok-B"}

    def authenticate(candidate):
        if isinstance(candidate, dict) and candidate.get("token") == "ok":
            return {"owner": p["owner"]}
        if isinstance(candidate, dict) and candidate.get("token") == "ok-B":
            return {"owner": p["secondOwner"]}
        return None

    def row_key(owner, purchase_id):
        return owner + "\u0000" + purchase_id

    def stack():
        clock = {"now": p["clockStart"]}

        def now():
            return clock["now"]

        gate = create_purchase_gate(
            authenticate=authenticate,
            clock=now,
            max_timeout_seconds=p["maxTimeoutSeconds"],
            reservation_ttl_seconds=p["reservationTtlSeconds"],
            artifact_retention_seconds=p["artifactRetentionSeconds"],
        )
        fence = create_intent_fence(
            clock=now,
            max_timeout_seconds=p["maxTimeoutSeconds"],
            reservation_ttl_seconds=p["reservationTtlSeconds"],
            artifact_retention_seconds=p["artifactRetentionSeconds"],
            fence_retention_seconds=p["fenceRetentionSeconds"],
            store=create_fence_memory_store(),
        )
        fenced = create_fenced_purchase_gate(gate=gate, fence=fence, authenticate=authenticate)
        return {"clock": clock, "gate": gate, "fence": fence, "fenced": fenced}

    def full_status(s):
        return {
            "state": s.get("state"),
            "purchaseId": s.get("purchaseId"),
            "retainedUntil": s.get("retainedUntil"),
            "expired": s.get("expired"),
        }

    def short_status(s):
        return {
            "state": s.get("state"),
            "purchaseId": s.get("purchaseId"),
            "expired": s.get("expired"),
        }

    checks = []

    def record(index, observed):
        c = cases[index]
        ok = canon(observed) == canon(c["expect"])
        checks.append({
            "id": c["id"],
            "ok": ok,
            "detail": (
                f"agrees with the frozen packet · gate rows {observed['gateRows']}"
                if ok
                else f"observed {canon(observed)} · expected {canon(c['expect'])}"
            ),
            "observation": observed,
        })

    # ---- 1. foreign or wrong-holder release ------------------------------
    if True:
        c = cases[0]
        s = stack()
        earlier = c["purchaseIds"]["earlier"]
        fresh = c["purchaseIds"]["fresh"]
        reserve_a = s["fenced"]["reserve"](ctx=ctx, purchase_id=earlier, intent_digest=digest)
        release_wrong_purchase = s["fence"]["release"](
            owner=p["owner"], intent_digest=digest, purchase_id=fresh
        )
        release_wrong_owner = s["fence"]["release"](
            owner=p["secondOwner"], intent_digest=digest, purchase_id=earlier
        )
        release_wrong_intent = s["fence"]["release"](
            owner=p["owner"], intent_digest=digest2, purchase_id=earlier
        )
        status = s["fence"]["status"](owner=p["owner"], intent_digest=digest)
        a_row = s["gate"]["store"]["get"](row_key(p["owner"], earlier))
        fresh_result = s["fenced"]["reserve"](ctx=ctx, purchase_id=fresh, intent_digest=digest)
        record(0, {
            "reserveA": reserve_a["code"],
            "releaseWrongPurchaseId": release_wrong_purchase["code"],
            "releaseWrongOwner": release_wrong_owner["code"],
            "releaseWrongIntent": release_wrong_intent["code"],
            "fenceAfterAttempts": full_status(status),
            "gateRows": s["gate"]["store"]["size"](),
            "aRowState": a_row.get("state") if a_row else None,
            "aRowReceiptId": (
                a_row.get("receipt", {}).get("id")
                if a_row and isinstance(a_row.get("receipt"), dict)
                else None
            ),
            "freshReserve": fresh_result["code"],
            "freshHeldByPurchaseId": fresh_result.get("heldByPurchaseId"),
        })

    # ---- 2. late settle after fence expiry --------------------------------
    if True:
        c = cases[1]
        s = stack()
        earlier = c["purchaseIds"]["earlier"]
        fresh = c["purchaseIds"]["fresh"]
        third = c["purchaseIds"]["third"]
        reserve_a = s["fenced"]["reserve"](ctx=ctx, purchase_id=earlier, intent_digest=digest)
        attach_a = s["fenced"]["attachArtifact"](
            ctx=ctx,
            purchase_id=earlier,
            intent_digest=digest,
            artifact={"id": "artifact-edges-A"},
        )
        s["clock"]["now"] = p["clockStart"] + p["fenceRetentionSeconds"]
        fresh_result = s["fenced"]["reserve"](ctx=ctx, purchase_id=fresh, intent_digest=digest)
        s["clock"]["now"] = p["clockStart"] + p["fenceRetentionSeconds"] + 1
        late_settle_a = s["fenced"]["markSettled"](
            ctx=ctx,
            purchase_id=earlier,
            intent_digest=digest,
            receipt={"id": "receipt-edges-A", "transaction": "0xedges-A"},
        )
        fence_after_late_settle = s["fence"]["status"](owner=p["owner"], intent_digest=digest)
        third_reserve = s["fenced"]["reserve"](ctx=ctx, purchase_id=third, intent_digest=digest)
        late_release_a = s["fence"]["release"](
            owner=p["owner"], intent_digest=digest, purchase_id=earlier, reason="late"
        )
        fence_after_late_release = s["fence"]["status"](owner=p["owner"], intent_digest=digest)
        a_row = s["gate"]["store"]["get"](row_key(p["owner"], earlier))
        b_row = s["gate"]["store"]["get"](row_key(p["owner"], fresh))
        c_row = s["gate"]["store"]["get"](row_key(p["owner"], third))
        record(1, {
            "reserveA": reserve_a["code"],
            "attachA": attach_a["code"],
            "freshAt1200": fresh_result["code"],
            "lateSettleA": late_settle_a["code"],
            "fenceAfterLateSettle": full_status(fence_after_late_settle),
            "thirdReserve": third_reserve["code"],
            "thirdHeldByPurchaseId": third_reserve.get("heldByPurchaseId"),
            "lateReleaseA": late_release_a["code"],
            "fenceAfterLateRelease": full_status(fence_after_late_release),
            "gateRows": s["gate"]["store"]["size"](),
            "aRowState": a_row.get("state") if a_row else None,
            "aReceiptId": (
                a_row.get("receipt", {}).get("id")
                if a_row and isinstance(a_row.get("receipt"), dict)
                else None
            ),
            "bRowState": b_row.get("state") if b_row else None,
            "cRowPresent": c_row is not None,
        })

    # ---- 3. new opened fence, gate reserve fails --------------------------
    if True:
        c = cases[2]
        s = stack()
        earlier = c["purchaseIds"]["earlier"]
        failed = c["purchaseIds"]["failed"]
        nxt = c["purchaseIds"]["next"]
        reserve_a = s["fenced"]["reserve"](ctx=ctx, purchase_id=earlier, intent_digest=digest)
        attach_a = s["fenced"]["attachArtifact"](
            ctx=ctx,
            purchase_id=earlier,
            intent_digest=digest,
            artifact={"id": "artifact-edges-A"},
        )
        settle_a = s["fenced"]["markSettled"](
            ctx=ctx,
            purchase_id=earlier,
            intent_digest=digest,
            receipt={"id": "receipt-edges-A", "transaction": "0xedges-A"},
        )
        seed_b = s["gate"]["reserve"](ctx=ctx, purchase_id=failed, intent_digest=digest)
        s["clock"]["now"] = p["clockStart"] + 1
        reserve_b = s["fenced"]["reserve"](ctx=ctx, purchase_id=failed, intent_digest=digest)
        fence_after_failed_open = s["fence"]["status"](owner=p["owner"], intent_digest=digest)
        gate_rows_after_failed_open = s["gate"]["store"]["size"]()
        fresh_result = s["fenced"]["reserve"](ctx=ctx, purchase_id=nxt, intent_digest=digest)
        fence_after_fresh = s["fence"]["status"](owner=p["owner"], intent_digest=digest)
        a_row = s["gate"]["store"]["get"](row_key(p["owner"], earlier))
        b_row = s["gate"]["store"]["get"](row_key(p["owner"], failed))
        fresh_row = s["gate"]["store"]["get"](row_key(p["owner"], nxt))
        record(2, {
            "reserveA": reserve_a["code"],
            "attachA": attach_a["code"],
            "settleA": settle_a["code"],
            "seedB": seed_b["code"],
            "reserveB": reserve_b["code"],
            "fenceAfterFailedOpen": full_status(fence_after_failed_open),
            "gateRowsAfterFailedOpen": gate_rows_after_failed_open,
            "aRowState": a_row.get("state") if a_row else None,
            "aReceiptId": (
                a_row.get("receipt", {}).get("id")
                if a_row and isinstance(a_row.get("receipt"), dict)
                else None
            ),
            "bRowState": b_row.get("state") if b_row else None,
            "freshReserve": fresh_result["code"],
            "fenceAfterFresh": {
                "state": fence_after_fresh.get("state"),
                "purchaseId": fence_after_fresh.get("purchaseId"),
                "retainedUntil": fence_after_fresh.get("retainedUntil"),
            },
            "gateRows": s["gate"]["store"]["size"](),
            "freshRowState": fresh_row.get("state") if fresh_row else None,
        })

    # ---- 4. independent fences by owner or intent -------------------------
    if True:
        c = cases[3]
        s = stack()
        first = c["purchaseIds"]["first"]
        other_owner = c["purchaseIds"]["otherOwner"]
        other_intent = c["purchaseIds"]["otherIntent"]
        reserve_a = s["fenced"]["reserve"](ctx=ctx, purchase_id=first, intent_digest=digest)
        reserve_other_owner = s["fenced"]["reserve"](
            ctx=ctx_b, purchase_id=other_owner, intent_digest=digest
        )
        reserve_other_intent = s["fenced"]["reserve"](
            ctx=ctx, purchase_id=other_intent, intent_digest=digest2
        )
        attach_a = s["fenced"]["attachArtifact"](
            ctx=ctx,
            purchase_id=first,
            intent_digest=digest,
            artifact={"id": "artifact-edges-A"},
        )
        fence_a = s["fence"]["status"](owner=p["owner"], intent_digest=digest)
        fence_other_owner = s["fence"]["status"](owner=p["secondOwner"], intent_digest=digest)
        fence_other_intent = s["fence"]["status"](owner=p["owner"], intent_digest=digest2)
        fence_store_size = s["fence"]["store"]["size"]()
        settle_a = s["fenced"]["markSettled"](
            ctx=ctx,
            purchase_id=first,
            intent_digest=digest,
            receipt={"id": "receipt-edges-A", "transaction": "0xedges-A"},
        )
        fence_a_after_settle = s["fence"]["status"](owner=p["owner"], intent_digest=digest)
        fence_other_owner_after_settle = s["fence"]["status"](
            owner=p["secondOwner"], intent_digest=digest
        )
        fence_other_intent_after_settle = s["fence"]["status"](
            owner=p["owner"], intent_digest=digest2
        )
        a_row = s["gate"]["store"]["get"](row_key(p["owner"], first))
        other_owner_row = s["gate"]["store"]["get"](row_key(p["secondOwner"], other_owner))
        other_intent_row = s["gate"]["store"]["get"](row_key(p["owner"], other_intent))
        record(3, {
            "reserveA": reserve_a["code"],
            "reserveOtherOwner": reserve_other_owner["code"],
            "reserveOtherIntent": reserve_other_intent["code"],
            "attachA": attach_a["code"],
            "fenceA": full_status(fence_a),
            "fenceOtherOwner": full_status(fence_other_owner),
            "fenceOtherIntent": full_status(fence_other_intent),
            "fenceStoreSize": fence_store_size,
            "settleA": settle_a["code"],
            "fenceAAfterSettle": short_status(fence_a_after_settle),
            "fenceOtherOwnerAfterSettle": short_status(fence_other_owner_after_settle),
            "fenceOtherIntentAfterSettle": short_status(fence_other_intent_after_settle),
            "gateRows": s["gate"]["store"]["size"](),
            "aRowState": a_row.get("state") if a_row else None,
            "aReceiptId": (
                a_row.get("receipt", {}).get("id")
                if a_row and isinstance(a_row.get("receipt"), dict)
                else None
            ),
            "otherOwnerRowState": other_owner_row.get("state") if other_owner_row else None,
            "otherIntentRowState": other_intent_row.get("state") if other_intent_row else None,
        })

    failed = [c for c in checks if not c["ok"]]
    commit = git(["rev-parse", "HEAD"], "unknown")
    dirty = git(["status", "--porcelain"], "") != ""
    report = {
        "packet": PACKET_ID,
        "spec": SPEC,
        "packetSha256": FROZEN_PACKET_SHA256,
        "commit": commit,
        "dirty": dirty,
        "checks": checks,
        "passed": len(checks) - len(failed),
        "failed": len(failed),
    }
    encoded = pretty_json(report)
    report_digest = sha256(encoded)

    if opts["as_json"]:
        sys.stdout.write(encoded)
    else:
        print(
            f"X402-FENCE-RELEASE-EDGES-PREREG {report['passed']}/{len(checks)} — commit {commit}"
            + (" (dirty working tree)" if dirty else "")
        )
        for check in checks:
            print(
                f"{'ok  ' if check['ok'] else 'FAIL'} "
                f"{check['id'].ljust(40)} {check['detail']}"
            )
        print(f"packet sha256 {FROZEN_PACKET_SHA256}")
        print(f"report sha256 {report_digest}")
        print("VERIFIED != SAFE · PASS != SAFE — the four frozen edge cases above, nothing more.")
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(run())
