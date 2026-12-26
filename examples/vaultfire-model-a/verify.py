#!/usr/bin/env python3
"""Independent Python verifier for CG-VF-MODEL-A (synthetic/offline). No CoreGuard imports."""
import hashlib
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))


def canonical_json(value):
    if value is None or isinstance(value, (str, int, bool)):
        return json.dumps(value, separators=(",", ":"), ensure_ascii=False)
    if isinstance(value, list):
        return "[" + ",".join(canonical_json(v) for v in value) + "]"
    keys = sorted(value.keys())
    return "{" + ",".join(json.dumps(k, ensure_ascii=False) + ":" + canonical_json(value[k]) for k in keys) + "}"


def sha256_hex(b):
    return "sha256:" + hashlib.sha256(b).hexdigest()


def digest_object(obj):
    return sha256_hex(canonical_json(obj).encode("utf-8"))


def parse_args(argv):
    require_pin = False
    expected_pin = None
    i = 0
    while i < len(argv):
        if argv[i] == "--require-manifest-pin":
            require_pin = True
        elif argv[i] == "--expected-manifest-sha256":
            i += 1
            expected_pin = argv[i] if i < len(argv) else None
        i += 1
    return require_pin, expected_pin


def verify_manifest_pin(expected_pin, require_pin):
    raw = open(os.path.join(HERE, "manifest.json"), "rb").read()
    actual = sha256_hex(raw)
    if require_pin and not expected_pin:
        return False, "MANIFEST_PIN_REQUIRED", actual
    if expected_pin and expected_pin != actual:
        return False, "MANIFEST_PIN_MISMATCH", actual
    manifest = json.loads(raw.decode("utf-8"))
    for name, expected in (manifest.get("files") or {}).items():
        if "/" in name or "\\" in name or ".." in name:
            return False, "MANIFEST_INVALID_ENTRY", actual
        p = os.path.join(HERE, name)
        if not os.path.exists(p):
            return False, f"MANIFEST_FILE_MISSING:{name}", actual
        if sha256_hex(open(p, "rb").read()) != expected:
            return False, f"MANIFEST_HASH_MISMATCH:{name}", actual
    return True, "OK", actual


def is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def authority_failure(auth, kind, ctx, expected_scope):
    prefix = "PREPARATION" if kind == "PREPARATION" else "HANDOFF"
    if auth is None or not isinstance(auth, dict):
        return f"{prefix}_AUTHORITY_MISSING"
    if auth.get("source") != ctx["acceptedAuthoritySource"]:
        return "PROVENANCE_UNVERIFIABLE"
    if not auth.get("provenance"):
        return "PROVENANCE_UNVERIFIABLE"
    if not is_int(auth.get("status_sequence")) or auth.get("status_sequence", 0) < 1:
        return "PROVENANCE_UNVERIFIABLE"
    if auth.get("status") != "ACTIVE":
        return f"{prefix}_AUTHORITY_REVOKED"
    if not is_int(auth.get("not_before")) or not is_int(auth.get("expires_at")):
        return f"{prefix}_AUTHORITY_EXPIRED"
    if not (auth["not_before"] <= ctx["evaluationTime"] < auth["expires_at"]):
        return f"{prefix}_AUTHORITY_EXPIRED"
    if not is_int(auth.get("observed_at")):
        return "PROVENANCE_UNVERIFIABLE"
    if auth["observed_at"] > ctx["evaluationTime"]:
        return "PROVENANCE_UNVERIFIABLE"
    if (ctx["evaluationTime"] - auth["observed_at"]) > ctx["maxAge"]:
        return "PROVENANCE_UNVERIFIABLE"
    if auth.get("scope") != expected_scope:
        return f"{prefix}_AUTHORITY_OUT_OF_SCOPE"
    return None


def evaluate_case(c, bundle):
    pc = bundle["publicContext"]
    ctx = {
        "evaluationTime": pc["evaluationTime"],
        "maxAge": pc["maxEvidenceAgeSeconds"],
        "acceptedAuthoritySource": pc["acceptedAuthoritySource"],
        "currencies": pc["currencies"],
    }
    exp = bundle["expected"]
    ev = c.get("evidence") or {}

    def hold(reason):
        return {"decision": "HOLD", "reason": reason}

    if ev.get("schema_id") != "CG-VF-MA-EVIDENCE" or ev.get("schema_version") != "0.1":
        return hold("SCHEMA_INVALID")
    if not is_int(ev.get("amount_minor")) or not is_int(ev.get("currency_exponent")) or not is_int(ev.get("revision")):
        return hold("SCHEMA_INVALID")
    if not ev.get("request_id") or not ev.get("beneficiary_id") or not ev.get("review_recipient_id"):
        return hold("SCHEMA_INVALID")
    cur = ctx["currencies"].get(ev.get("currency_code"))
    if not cur or cur.get("exponent") != ev.get("currency_exponent"):
        return hold("CURRENCY_METADATA_MISMATCH")

    if not is_int(ev.get("issued_at")) or not is_int(ev.get("not_before")) or not is_int(ev.get("expires_at")):
        return hold("TEMPORAL_UNVERIFIABLE")
    if not (ev["not_before"] <= ctx["evaluationTime"] < ev["expires_at"]):
        return hold("TEMPORAL_UNVERIFIABLE")
    if ev["issued_at"] > ctx["evaluationTime"]:
        return hold("TEMPORAL_UNVERIFIABLE")
    if (ctx["evaluationTime"] - ev["issued_at"]) > ctx["maxAge"]:
        return hold("EVIDENCE_STALE")

    if ev.get("request_id") != exp["request_id"] or ev.get("revision") != exp["revision"]:
        return hold("REVISION_MISMATCH")
    if ev.get("amount_minor") != exp["amount_minor"] or ev.get("currency_code") != exp["currency_code"] or ev.get("currency_exponent") != exp["currency_exponent"]:
        return hold("AMOUNT_MISMATCH")
    if ev.get("beneficiary_id") != exp["beneficiary_id"]:
        return hold("BENEFICIARY_MISMATCH")
    if ev.get("review_recipient_id") != exp["review_recipient_id"]:
        return hold("RECIPIENT_MISMATCH")
    if ev.get("preparation_mandate_id") != exp["preparation_mandate_id"]:
        return hold("PREPARATION_MANDATE_MISMATCH")
    if ev.get("handoff_mandate_id") != exp["handoff_mandate_id"]:
        return hold("HANDOFF_MANDATE_MISMATCH")

    if not isinstance(ev.get("artifact"), dict):
        return hold("ARTIFACT_DIGEST_MISMATCH")
    if ev.get("digest_algorithm") != "SHA-256":
        return hold("SCHEMA_INVALID")
    if digest_object(ev["artifact"]) != ev.get("artifact_digest"):
        return hold("ARTIFACT_DIGEST_MISMATCH")

    prep_fail = authority_failure(ev.get("preparation_authority"), "PREPARATION", ctx, exp["preparation_scope"])
    if prep_fail:
        return hold(prep_fail)
    if ev["preparation_authority"].get("mandate_id") != exp["preparation_mandate_id"]:
        return hold("PREPARATION_MANDATE_MISMATCH")
    hand_fail = authority_failure(ev.get("handoff_authority"), "HANDOFF", ctx, exp["handoff_scope"])
    if hand_fail:
        return hold(hand_fail)
    if ev["handoff_authority"].get("mandate_id") != exp["handoff_mandate_id"]:
        return hold("HANDOFF_MANDATE_MISMATCH")

    replay_key = f"{ev.get('review_recipient_id')}|{ev.get('request_id')}|{ev.get('revision')}|{ev.get('handoff_id')}"
    if replay_key in (c.get("consumed_replay_keys") or []):
        return hold("REPLAY_CONSUMED")

    if ev.get("claimed_financial_authority"):
        return hold("NO_FINANCIAL_AUTHORITY")

    return {"decision": "REVIEW_ONLY", "reason": "ALL_CHECKS_MATCH"}


def main():
    require_pin, expected_pin = parse_args(sys.argv[1:])
    bundle = json.load(open(os.path.join(HERE, "bundle.json"), encoding="utf-8"))
    ok_pin, pin_reason, actual = verify_manifest_pin(expected_pin, require_pin)
    failures = 0
    if not ok_pin:
        print(f"FAIL manifest pin: {pin_reason}", file=sys.stderr)
        failures += 1
    results = []
    for c in bundle["cases"]:
        computed = evaluate_case(c, bundle) if ok_pin else {"decision": "HOLD", "reason": "MANIFEST_UNVERIFIED"}
        expected = c["expected"]
        ok = computed["decision"] == expected["decision"] and computed["reason"] == expected["reason"]
        if not ok:
            failures += 1
        print(f"{'OK' if ok else 'FAIL'} {c['id']} -> computed={computed['decision']}/{computed['reason']} expected={expected['decision']}/{expected['reason']}")
        results.append((c["id"], ok))
    if failures:
        print(f"VAULTFIRE-MODEL-A: FAIL ({failures} failure(s))", file=sys.stderr)
        sys.exit(1)
    print(f"VAULTFIRE-MODEL-A: OK ({len(results)} cases, decision computed independently)")
    print(f"Manifest SHA-256: {actual}")
    if not expected_pin:
        print("NOTE: no external manifest pin supplied (use --require-manifest-pin --expected-manifest-sha256 <sha256:...>).")


if __name__ == "__main__":
    main()
