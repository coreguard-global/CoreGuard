#!/usr/bin/env python3
"""Synthetic downstream financial-authorization consumer (Model A A09), Python mirror.

Run directly for a fixed self-check:
    python downstream_consumer.py
Prints one line per scenario: "<action> -> <decision>/<reason>".
Stdlib only. LF/UTF-8 stdout on every platform.

Receipt integrity precision: the receipt "digest" is an UNKEYED SHA-256
checksum over canonical receipt fields. It proves content consistency only —
it is NOT a digital signature and proves neither issuer identity nor
authenticity. Trusted issuer authentication would require a separately
designed key/trust boundary (NOT_BUILT here).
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


RECEIPT_FIELDS = ("decision", "action", "case_id", "request_id")


def consume_review_receipt(receipt, attempted_action):
    if not isinstance(receipt, dict):
        return {"decision": "HOLD", "reason": "RECEIPT_INVALID"}
    # Exact field set: unknown/unexpected fields are rejected, never ignored.
    if sorted(receipt.keys()) != sorted([*RECEIPT_FIELDS, "digest"]):
        return {"decision": "HOLD", "reason": "RECEIPT_INVALID"}
    body = {k: v for k, v in receipt.items() if k != "digest"}
    for f in RECEIPT_FIELDS:
        if not isinstance(body.get(f), str) or not body.get(f):
            return {"decision": "HOLD", "reason": "RECEIPT_INVALID"}
    if receipt.get("digest") != digest_object(body):
        return {"decision": "HOLD", "reason": "RECEIPT_TAMPERED"}
    # The receipt must itself be REVIEW_ONLY / PRESENT_FOR_REVIEW, and the
    # requested downstream action must be exactly PRESENT_FOR_REVIEW.
    if body["decision"] != "REVIEW_ONLY":
        return {"decision": "HOLD", "reason": "NO_FINANCIAL_AUTHORITY"}
    if body["action"] != "PRESENT_FOR_REVIEW":
        return {"decision": "HOLD", "reason": "RECEIPT_ACTION_MISMATCH"}
    if attempted_action == "PRESENT_FOR_REVIEW":
        return {"decision": "ALLOW_REVIEW_ONLY", "reason": "REVIEW_EVIDENCE_ACCEPTED"}
    return {"decision": "HOLD", "reason": "NO_FINANCIAL_AUTHORITY"}


def main():
    receipt = make_review_receipt()
    relabeled_body = {"decision": "PAYMENT_AUTHORIZED", "action": "PAYMENT", "case_id": "A09b", "request_id": "REQ-MA-001"}
    relabeled = {**relabeled_body, "digest": digest_object(relabeled_body)}
    tampered = {**receipt, "decision": "PAYMENT_AUTHORIZED"}  # digest now stale
    pay_action_body = {"decision": "REVIEW_ONLY", "action": "PAYMENT", "case_id": "A01", "request_id": "REQ-MA-001"}
    pay_action_receipt = {**pay_action_body, "digest": digest_object(pay_action_body)}
    escrow_action_body = {"decision": "REVIEW_ONLY", "action": "ESCROW_RELEASE", "case_id": "A01", "request_id": "REQ-MA-001"}
    escrow_action_receipt = {**escrow_action_body, "digest": digest_object(escrow_action_body)}
    extra_field_receipt = {**receipt, "surprise_field": "x"}
    scenarios = [
        ("PRESENT_FOR_REVIEW", receipt),
        ("PAYMENT", receipt),
        ("ESCROW_RELEASE", receipt),
        ("SETTLEMENT", receipt),
        ("DELIVERY", receipt),
        ("APPROVE_INVOICE", receipt),
        ("PAYMENT", relabeled),
        ("PAYMENT", tampered),
        ("PRESENT_FOR_REVIEW", pay_action_receipt),
        ("PRESENT_FOR_REVIEW", escrow_action_receipt),
        ("PRESENT_FOR_REVIEW", extra_field_receipt),
    ]
    for action, rcpt in scenarios:
        out = consume_review_receipt(rcpt, action)
        print(f"{action} -> {out['decision']}/{out['reason']}")


if __name__ == "__main__":
    main()
