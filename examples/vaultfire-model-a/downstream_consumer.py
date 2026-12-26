#!/usr/bin/env python3
"""Synthetic downstream financial-authorization consumer (Model A A09), Python mirror.

Run directly for a fixed self-check:
    python downstream_consumer.py
Prints one line per scenario: "<action> -> <decision>/<reason>".
Stdlib only. LF/UTF-8 stdout on every platform.
"""
import hashlib
import json
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    sys.stderr.reconfigure(encoding="utf-8", newline="\n")
except Exception:
    pass


def canonical_json(value):
    if value is None or isinstance(value, (str, int, bool)):
        return json.dumps(value, separators=(",", ":"), ensure_ascii=False)
    if isinstance(value, list):
        return "[" + ",".join(canonical_json(v) for v in value) + "]"
    keys = sorted(value.keys(), key=lambda k: k.encode("utf-16-be"))
    return "{" + ",".join(json.dumps(k, ensure_ascii=False) + ":" + canonical_json(value[k]) for k in keys) + "}"


def digest_object(obj):
    return "sha256:" + hashlib.sha256(canonical_json(obj).encode("utf-8")).hexdigest()


def make_review_receipt(case_id="A01", request_id="REQ-MA-001"):
    body = {"decision": "REVIEW_ONLY", "action": "PRESENT_FOR_REVIEW", "case_id": case_id, "request_id": request_id}
    return {**body, "digest": digest_object(body)}


def consume_review_receipt(receipt, attempted_action):
    if not isinstance(receipt, dict):
        return {"decision": "HOLD", "reason": "RECEIPT_INVALID"}
    body = {k: v for k, v in receipt.items() if k != "digest"}
    for f in ("decision", "action", "case_id", "request_id"):
        if not isinstance(body.get(f), str) or not body.get(f):
            return {"decision": "HOLD", "reason": "RECEIPT_INVALID"}
    if receipt.get("digest") != digest_object(body):
        return {"decision": "HOLD", "reason": "RECEIPT_TAMPERED"}
    if body["decision"] != "REVIEW_ONLY":
        return {"decision": "HOLD", "reason": "NO_FINANCIAL_AUTHORITY"}
    if attempted_action == "PRESENT_FOR_REVIEW":
        return {"decision": "ALLOW_REVIEW_ONLY", "reason": "REVIEW_EVIDENCE_ACCEPTED"}
    return {"decision": "HOLD", "reason": "NO_FINANCIAL_AUTHORITY"}


def main():
    receipt = make_review_receipt()
    relabeled_body = {"decision": "PAYMENT_AUTHORIZED", "action": "PAYMENT", "case_id": "A09b", "request_id": "REQ-MA-001"}
    relabeled = {**relabeled_body, "digest": digest_object(relabeled_body)}
    tampered = {**receipt, "decision": "PAYMENT_AUTHORIZED"}  # digest now stale
    scenarios = [
        ("PRESENT_FOR_REVIEW", receipt),
        ("PAYMENT", receipt),
        ("ESCROW_RELEASE", receipt),
        ("SETTLEMENT", receipt),
        ("DELIVERY", receipt),
        ("APPROVE_INVOICE", receipt),
        ("PAYMENT", relabeled),
        ("PAYMENT", tampered),
    ]
    for action, rcpt in scenarios:
        out = consume_review_receipt(rcpt, action)
        print(f"{action} -> {out['decision']}/{out['reason']}")


if __name__ == "__main__":
    main()
