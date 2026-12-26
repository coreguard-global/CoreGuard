"""nachweis/v1 profile resolver — Python port of packages/agent-commerce/profiles/nachweis-v1.mjs.

A receipt pointer carries {receipt_id, profile}. For profile "nachweis/v1" the
id names the execution record, `refId` leads to the decision it follows, and the
id is recomputable from the record. This module implements docs/nachweis-format.md
§8: locate and recompute the named record, walk and recompute every record
reached by refId, derive the intent hash from decision.intent, and name drift.
It does not verify signatures, the mandate credential, revocation, the gate or
any server key, and it contacts nothing. VERIFIED != SAFE.

Canonical encoding matches @coreguard/canonical (not full RFC 8785): keys sort
by UTF-16 code units, integers only, strings starting with "0x" are lowercased,
other strings use JSON escaping with non-ASCII kept as-is.

§8 readings confirmed on prokura-verify #17 (PR #26 and #28): a null own
`intent` on the execution is §2's absence form and is not hashed; and a refId
that names a record that is not a decision (`check` or `pay`) reports
`UNEXPECTED_REF_KIND` before `REF_HASH_MISMATCH`.
"""

import hashlib
import json
import re
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    sys.stderr.reconfigure(encoding="utf-8", newline="\n")
except Exception:
    pass
from pathlib import Path

PROFILE = "nachweis/v1"
SPEC = "CG-PROFILE-NACHWEIS/2"
BOUNDARY = (
    "recomputes every record reached from the id and derives the intent hash; "
    "no signature, credential, revocation, gate or lookup verification; VERIFIED != SAFE"
)

RECORD_FIELDS = (
    "id", "kind", "refId", "mandateId", "agentId", "principalId", "intentHash",
    "stepUp", "gateState", "rail", "railStatus", "amount", "currency", "payee",
)
OPTIONAL_HASH_FIELDS = (
    "requestedBy", "receivedAt", "receivedAtClock", "revocationSeq", "statusAtSubmission",
)
DRIFT_FIELDS = ("amount", "currency", "rail")
# §8.2: the kinds that are a decision. The other kinds are events.
DECISION_KINDS = ("check", "pay")
RECEIPT_ID = re.compile(r"[0-9a-f]{64}")

_MISSING = object()


def _utf16_key(key):
    return key.encode("utf-16-be")


def _quote(text):
    return json.dumps(text, ensure_ascii=False)


def canonicalize(value):
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        if not -(2**53 - 1) <= value <= 2**53 - 1:
            raise ValueError("unsafe integer: pass large values as strings")
        return str(value)
    if isinstance(value, float):
        raise TypeError("non-integer numbers are not supported")
    if isinstance(value, str):
        text = value.lower() if value.startswith("0x") else value
        return _quote(text)
    if isinstance(value, (list, tuple)):
        return "[" + ",".join(canonicalize(item) for item in value) + "]"
    if isinstance(value, dict):
        for key in value:
            if not isinstance(key, str):
                raise TypeError("object keys must be strings")
        keys = sorted(value, key=_utf16_key)
        return "{" + ",".join(_quote(k) + ":" + canonicalize(value[k]) for k in keys) + "}"
    raise TypeError(f"unsupported type: {type(value).__name__}")


def sha256_hex(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def record_fields(record):
    rest = {key: record[key] for key in RECORD_FIELDS if key in record}
    if record.get("v") == 2 and not isinstance(record.get("v"), bool):
        rest["v"] = 2
        rest["mandateSeq"] = record.get("mandateSeq")
        rest["mandatePrevHash"] = record.get("mandatePrevHash")
        rest["agentName"] = record.get("agentName")
    for key in OPTIONAL_HASH_FIELDS:
        if key in record:
            rest[key] = record[key]
    return rest


def record_hash(record):
    if not isinstance(record, dict):
        raise TypeError("record must be an object")
    array = [
        record.get("prevHash"),
        record.get("intent"),
        record.get("decision"),
        record.get("reasons"),
        record.get("railRef"),
        record.get("createdAt"),
        record_fields(record),
    ]
    return sha256_hex(canonicalize(array))


def intent_hash(intent):
    if not isinstance(intent, dict):
        raise TypeError("intent must be an object")
    return "sha256:" + sha256_hex(canonicalize(intent))


def _same(a, b):
    """§8.4: two JSON values are the same when both are absent or their RFC 8785 forms are equal."""
    if a is _MISSING or b is _MISSING:
        return a is _MISSING and b is _MISSING
    return canonicalize(a) == canonicalize(b)


def _payee_value(record):
    payee = record.get("payee", _MISSING) if isinstance(record, dict) else _MISSING
    return payee.get("value", _MISSING) if isinstance(payee, dict) else _MISSING


def _derived_intent_matches(record, intent):
    stored = record.get("intentHash")
    return isinstance(stored, str) and isinstance(intent, dict) and intent_hash(intent) == stored


def _report(receipt_id, drift):
    drift_list = []
    return {
        "ok": False,
        "spec": SPEC,
        "profile": PROFILE,
        "receiptId": receipt_id,
        "codes": [],
        "record": None,
        "decision": None,
        "reached": [],
        "intent": "NOT_CHECKED",
        "drift": drift_list if drift else "NOT_CHECKED",
        "checks": {
            "receiptId": "NOT_CHECKED",
            "kind": None,
            "intent": "NOT_CHECKED",
            "drift": drift_list if drift else "NOT_CHECKED",
        },
        "boundary": BOUNDARY,
    }


def resolve_nachweis_export(export_doc, receipt_id, drift=True):
    """§8: resolve a VAR/1 `receipt_id` against a Nachweis export the holder supplies."""
    out = _report(receipt_id, drift)
    codes = out["codes"]
    records = export_doc if isinstance(export_doc, list) else (
        export_doc.get("records") if isinstance(export_doc, dict) else None
    )
    if not isinstance(records, list) or not records:
        codes.append("NO_RECORDS")
        out["detail"] = "export carries no records"
        return out
    if not isinstance(receipt_id, str) or not RECEIPT_ID.fullmatch(receipt_id):
        codes.append("INVALID_RECEIPT_ID")
        out["detail"] = "receipt_id must be 64 lowercase hex characters"
        return out

    objs = [r for r in records if isinstance(r, dict)]
    named = [r for r in objs if r.get("hash") == receipt_id]
    if not named:
        codes.append("RECORD_NOT_FOUND")
        out["detail"] = "no record in this export has that hash"
        return out
    if len(named) > 1:
        codes.append("AMBIGUOUS_RECORD")
        out["detail"] = "more than one record carries that hash"
        return out
    ex = named[0]

    # §8.1: the record the id names.
    ex_ok = record_hash(ex) == receipt_id
    out["record"] = {"id": ex.get("id"), "kind": ex.get("kind"), "hash": "MATCH" if ex_ok else "MISMATCH"}
    out["checks"]["receiptId"] = "MATCH" if ex_ok else "MISMATCH"
    out["checks"]["kind"] = ex.get("kind")
    if not ex_ok:
        codes.append("HASH_MISMATCH")
    if ex.get("kind") != "execution":
        codes.append("UNEXPECTED_KIND")

    # §8.2: every record reached from the id, each one recomputed.
    ref = ex.get("refId")
    hits = [r for r in objs if isinstance(ref, str) and r.get("id") == ref]
    if not hits:
        codes.append("REF_MISSING")
        out["detail"] = "refId does not resolve inside this export"
        return out
    if len(hits) > 1:
        codes.append("AMBIGUOUS_REF")
        out["detail"] = "refId names more than one record"
        return out
    dec = hits[0]
    # §8.2: the record the execution's refId names must be a decision.
    ref_kind_ok = dec.get("kind") in DECISION_KINDS
    ref_mismatch = False
    seen = {ex["id"]} if isinstance(ex.get("id"), str) else set()
    cur = dec
    while cur is not None:
        cur_ok = record_hash(cur) == cur.get("hash")
        ref_mismatch = ref_mismatch or not cur_ok
        out["reached"].append({"id": cur.get("id"), "kind": cur.get("kind"), "hash": "MATCH" if cur_ok else "MISMATCH"})
        if isinstance(cur.get("id"), str):
            seen.add(cur["id"])
        nxt = cur.get("refId")
        if not isinstance(nxt, str):
            break
        if nxt in seen:
            codes.append("REF_CYCLE")
            break
        found = [r for r in objs if r.get("id") == nxt]
        if len(found) > 1:
            codes.append("AMBIGUOUS_REF")
            break
        if not found:
            out["reached"].append({"id": nxt, "kind": None, "hash": "EXTERNAL"})
            break
        cur = found[0]
    if not ref_kind_ok:
        codes.append("UNEXPECTED_REF_KIND")
    if ref_mismatch:
        codes.append("REF_HASH_MISMATCH")
    out["decision"] = {
        "id": dec.get("id"),
        "kind": dec.get("kind"),
        "decision": dec.get("decision"),
        "reasons": dec.get("reasons") if isinstance(dec.get("reasons"), list) else [],
        "hash": out["reached"][0]["hash"],
    }

    # §8.3: derive the intent hash from decision.intent; never compare two stored strings.
    approved = dec.get("intent")
    if not isinstance(approved, dict):
        codes.append("INTENT_MISSING")
        out["intent"] = "MISMATCH"
        out["checks"]["intent"] = "MISMATCH"
    else:
        intent_ok = _derived_intent_matches(ex, approved) and _derived_intent_matches(dec, approved)
        # §2 encodes "no intent" as null; only a carried intent object is derived and compared.
        if "intent" in ex and ex.get("intent") is not None:
            intent_ok = intent_ok and _derived_intent_matches(ex, ex.get("intent"))
        out["intent"] = "MATCH" if intent_ok else "MISMATCH"
        out["checks"]["intent"] = out["intent"]
        if not intent_ok:
            codes.append("INTENT_HASH_MISMATCH")

    # §8.4: optional drift layer, only against an intent whose hash was derived and matched.
    if drift and out["intent"] == "MATCH":
        for field_name in DRIFT_FIELDS:
            if not _same(ex.get(field_name, _MISSING), approved.get(field_name, _MISSING)):
                codes.append(field_name.upper() + "_DRIFT")
                out["drift"].append(field_name)
        if not _same(_payee_value(ex), _payee_value(approved)):
            codes.append("PAYEE_DRIFT")
            out["drift"].append("payee")

    out["ok"] = not codes
    return out


def _fixture_path():
    return Path(__file__).resolve().parents[2] / "test" / "fixtures" / "nachweis" / "demo-allow-reduced.json"


def main(argv):
    import argparse

    parser = argparse.ArgumentParser(description="nachweis/v1 fixture check and resolver")
    parser.add_argument("--json", action="store_true", help="print ids and one resolution as JSON")
    parser.add_argument("--receipt", default=None, help="receipt_id to resolve")
    parser.add_argument("--set", dest="set_field", default=None, metavar="FIELD=VALUE",
                        help="edit that field on the execution record before resolving")
    parser.add_argument("--fixture", default=str(_fixture_path()))
    args = parser.parse_args(argv[1:])

    doc = json.loads(Path(args.fixture).read_text(encoding="utf-8"))
    ids = [record_hash(r) for r in doc["records"]]
    receipt = args.receipt or next(r["hash"] for r in doc["records"] if r["kind"] == "execution")
    if args.set_field:
        field_name, _, value = args.set_field.partition("=")
        execution = next(r for r in doc["records"] if r["kind"] == "execution")
        execution[field_name] = value
    resolved = resolve_nachweis_export(doc, receipt)

    if args.json:
        print(json.dumps({"ids": ids, "resolve": resolved}, ensure_ascii=False))
        return 0

    for expected, actual in zip(ids, [r["hash"] for r in doc["records"]]):
        print(("MATCH " if expected == actual else "DIFFER ") + expected)
    print(f"{sum(1 for r in doc['records'] if record_hash(r) == r.get('hash'))}/{len(doc['records'])} ids reproduce")
    print(f"resolve {receipt[:12]}: ok={resolved['ok']} codes={resolved['codes']}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
