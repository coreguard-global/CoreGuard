#!/usr/bin/env python3
"""Pinned pair verifier for the CoreGuard decision record and the AER-1 execution receipt.

Based on Brennan Zambo's verify_pair.py (poc pack v2, nine checks). Milestone 1 changes:

  1. External manifest pin is required. The SHA-256 of manifest.json must be supplied with
     --expected-manifest-sha256; the raw decision.json bytes must match its manifest entry
     (SHA-256 and, when present, byte length).
  2. Decision hash: the recomputed hash of decision.json must equal the value the pair
     commits to in both inputs and outputs (Brennan's v2 check 1, kept).
  3. Full coverage: the pair's committed tool_call must equal the decision's tool_call
     (name and all arguments), the execution tool name must match, and every argument
     named by the decision must equal the value in the execution receipt request.
  4. Maker attribution (optional, separate result): Ed25519 signature over the 32-octet
     digest of the five-member commitment in draft-zambo-aer1-attribution-profile-01
     sections 4 and 5.1. Reported beside the pair verdict; it does not change the verdict.
  5. Evidence citation (optional, separate result): the pair payload may cite the
     untouched Model A v0.7 package in inputs.evidence. Its hashes are checked against
     the package bytes when --model-a-dir is supplied. Reported beside the pair verdict;
     it does not change the verdict.

Run:  python3 verify_pair.py <pack_dir> --expected-manifest-sha256 <sha256:...> [--manifest <path>] [--model-a-dir <path>]
The pin is required and the verifier fails closed without it. --unpinned-synthetic is a
labelled local demo only: it skips the pin comparison, keeps every other check, and
never prints a plain PAIR VERIFIED.
Stdlib only. No account, no network, no key.
"""
import base64
import hashlib
import json
import pathlib
import sys

# --- Minimal RFC 8032 Ed25519 verification (pure Python, stdlib only) -----------------
_P = 2**255 - 19
_L = 2**252 + 27742317777372353535851937790883648493
_D = -121665 * pow(121666, _P - 2, _P) % _P
_I = pow(2, (_P - 1) // 4, _P)


def _ed_xrecover(y):
    xx = (y * y - 1) * pow(_D * y * y + 1, _P - 2, _P) % _P
    x = pow(xx, (_P + 3) // 8, _P)
    if (x * x - xx) % _P != 0:
        x = x * _I % _P
    if x % 2 != 0:
        x = _P - x
    return x


_ED_BY = 4 * pow(5, _P - 2, _P) % _P
_ED_B = (_ed_xrecover(_ED_BY) % _P, _ED_BY)


def _ed_add(p1, p2):
    x1, y1 = p1
    x2, y2 = p2
    t = _D * x1 * x2 * y1 * y2 % _P
    x3 = (x1 * y2 + x2 * y1) * pow(1 + t, _P - 2, _P) % _P
    y3 = (y1 * y2 + x1 * x2) * pow(1 - t, _P - 2, _P) % _P
    return (x3, y3)


def _ed_mul(pt, e):
    if e == 0:
        return (0, 1)
    q = _ed_mul(pt, e // 2)
    q = _ed_add(q, q)
    if e & 1:
        q = _ed_add(q, pt)
    return q


def _ed_decode(s):
    if len(s) != 32:
        raise ValueError("point must be 32 bytes")
    y = int.from_bytes(s, "little") & ((1 << 255) - 1)
    x = _ed_xrecover(y)
    if (x & 1) != ((s[31] >> 7) & 1):
        x = _P - x
    if (-x * x + y * y - 1 - _D * x * x * y * y) % _P != 0:
        raise ValueError("point not on curve")
    return (x, y)


def ed25519_verify(public_key, message, signature):
    if len(public_key) != 32 or len(signature) != 64:
        return False
    try:
        a = _ed_decode(public_key)
        r = _ed_decode(signature[:32])
    except ValueError:
        return False
    s = int.from_bytes(signature[32:], "little")
    if s >= _L:
        return False
    h = int.from_bytes(hashlib.sha512(signature[:32] + public_key + message).digest(), "little") % _L
    return _ed_mul(_ED_B, s) == _ed_add(r, _ed_mul(a, h))


# --- Pack helpers --------------------------------------------------------------------

def canon(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def digest(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def b64u_decode(s):
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def b64u_encode(b):
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode("ascii")


def attribution_commitment(receipt, attribution):
    """Five members, exact order, no whitespace (attribution profile section 4)."""
    caller_scope = (receipt.get("tool_context") or {}).get("scope")
    if caller_scope is None:
        caller_scope = (receipt.get("tool") or {}).get("scope") if isinstance(receipt.get("tool"), dict) else None
    parts = [
        ("profile", attribution.get("profile")),
        ("receipt_id", receipt.get("id")),
        ("output_hash", receipt.get("output_hash")),
        ("caller_scope", caller_scope),
        ("key_thumbprint", attribution.get("key_thumbprint")),
    ]
    if any(v is None or not isinstance(v, str) for _, v in parts):
        return None
    return ("{" + ",".join(json.dumps(k) + ":" + json.dumps(v, ensure_ascii=False) for k, v in parts) + "}").encode("utf-8")


def check_maker_attribution(zreceipt):
    """Returns (state, detail) with state in PASS / FAIL / NOT CHECKED."""
    att = zreceipt.get("attribution")
    if att is None:
        return "NOT CHECKED", "no attribution member on the receipt"
    items = att if isinstance(att, list) else [att]
    if not items:
        return "NOT CHECKED", "empty attribution list"
    states = []
    details = []
    for item in items:
        if not isinstance(item, dict):
            states.append("FAIL"); details.append("attribution member is not an object"); continue
        if item.get("profile") != "aer1-attribution/1":
            states.append("FAIL"); details.append(f"unsupported profile {item.get('profile')!r}"); continue
        if item.get("alg") != "Ed25519":
            states.append("NOT CHECKED"); details.append(f"alg {item.get('alg')!r} not Ed25519; not evaluated here"); continue
        key = item.get("key") or {}
        try:
            x = b64u_decode(key.get("x", ""))
            sig = b64u_decode(item.get("signature", ""))
        except Exception as e:
            states.append("FAIL"); details.append(f"bad base64url: {type(e).__name__}"); continue
        if key.get("kty") != "OKP" or key.get("crv") != "Ed25519" or len(x) != 32:
            states.append("FAIL"); details.append("carried key is not an OKP Ed25519 key"); continue
        # JWK thumbprint (RFC 7638) must equal key_thumbprint.
        tp = b64u_encode(hashlib.sha256(canon({"crv": "Ed25519", "kty": "OKP", "x": key.get("x")})).digest())
        if tp != item.get("key_thumbprint"):
            states.append("FAIL"); details.append("key_thumbprint does not match the carried key"); continue
        commitment = attribution_commitment(zreceipt, item)
        if commitment is None:
            states.append("FAIL"); details.append("commitment fields missing"); continue
        digest32 = hashlib.sha256(commitment).digest()
        if ed25519_verify(x, digest32, sig):
            states.append("PASS"); details.append(f"Ed25519 valid over digest {digest32.hex()[:16]}…; thumbprint {item.get('key_thumbprint')}")
        else:
            states.append("FAIL"); details.append("Ed25519 signature invalid for the recomputed commitment digest")
    overall = "PASS" if all(s == "PASS" for s in states) else ("NOT CHECKED" if all(s == "NOT CHECKED" for s in states) else "FAIL")
    return overall, "; ".join(details)


def check_evidence_citation(payload, model_a_dir):
    """Optional citation of the Model A v0.7 package in inputs.evidence.

    Returns (state, detail) with state in PASS / FAIL / NOT CHECKED. Separate result:
    it never changes the pair verdict.
    """
    ev = (payload.get("inputs") or {}).get("evidence")
    if ev is None:
        return "NOT CHECKED", "pair payload has no inputs.evidence citation"
    if not isinstance(ev, dict):
        return "FAIL", "inputs.evidence is not an object"
    fixed = {
        "schema": "coreguard.evidence-citation/1",
        "package": "vaultfire-model-a",
        "version": "0.7",
    }
    expected_keys = set(fixed) | {"manifest_sha256", "bundle_sha256"}
    if set(ev) != expected_keys:
        return "FAIL", f"inputs.evidence keys {sorted(ev)} do not match {sorted(expected_keys)}"
    for key, value in fixed.items():
        if ev[key] != value:
            return "FAIL", f"inputs.evidence {key} is {ev[key]!r}, expected {value!r}"
    for key in ("manifest_sha256", "bundle_sha256"):
        value = ev[key]
        if not isinstance(value, str) or len(value) != 7 + 64 or not value.startswith("sha256:") \
                or any(c not in "0123456789abcdef" for c in value[7:]):
            return "FAIL", f"inputs.evidence {key} is not sha256:<64 hex>"
    if model_a_dir is None:
        return "NOT CHECKED", (
            f"cited {ev['package']} {ev['version']} manifest {ev['manifest_sha256']}; "
            "--model-a-dir not supplied, package bytes not checked"
        )
    mdir = pathlib.Path(model_a_dir)
    try:
        manifest_bytes = (mdir / "manifest.json").read_bytes()
        bundle_bytes = (mdir / "bundle.json").read_bytes()
    except Exception as e:
        return "FAIL", f"cannot read cited package: {type(e).__name__}: {e}"
    actual_manifest = digest(manifest_bytes)
    if actual_manifest != ev["manifest_sha256"]:
        return "FAIL", f"manifest pin mismatch: citation {ev['manifest_sha256']}, package {actual_manifest}"
    try:
        entry = json.loads(manifest_bytes)["files"]["bundle.json"]
    except Exception as e:
        return "FAIL", f"cited package manifest has no bundle.json entry: {type(e).__name__}"
    entry_sha = entry.get("sha256") if isinstance(entry, dict) else entry
    actual_bundle = digest(bundle_bytes)
    if entry_sha != actual_bundle or actual_bundle != ev["bundle_sha256"]:
        return "FAIL", (
            f"bundle.json mismatch: citation {ev['bundle_sha256']}, "
            f"package {actual_bundle}, manifest entry {entry_sha}"
        )
    return "PASS", (
        f"cited {ev['package']} {ev['version']} manifest {actual_manifest} "
        f"and bundle {actual_bundle} match the package bytes"
    )


def parse_args(argv):
    out = {"pack": None, "pin": None, "manifest": None, "model_a_dir": None, "demo": False}
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--expected-manifest-sha256":
            out["pin"] = argv[i + 1] if i + 1 < len(argv) else None
            i += 2
        elif a.startswith("--expected-manifest-sha256="):
            out["pin"] = a.split("=", 1)[1]
            i += 1
        elif a == "--manifest":
            out["manifest"] = argv[i + 1] if i + 1 < len(argv) else None
            i += 2
        elif a == "--model-a-dir":
            out["model_a_dir"] = argv[i + 1] if i + 1 < len(argv) else None
            i += 2
        elif a == "--unpinned-synthetic":
            out["demo"] = True
            i += 1
        elif not a.startswith("--") and out["pack"] is None:
            out["pack"] = a
            i += 1
        else:
            print(f"[FAIL] arguments: unknown argument {a}")
            print("OVERALL: PAIR FAILED")
            sys.exit(1)
    return out


def main():
    args = parse_args(sys.argv[1:])
    pack = pathlib.Path(args["pack"]) if args["pack"] else pathlib.Path(__file__).parent
    results = []

    def check(name, ok, detail):
        results.append(ok)
        print(f"[{'PASS' if ok else 'FAIL'}] {name}: {detail}")

    # --- External manifest pin and decision entry (Milestone 1 additions) ----------
    pinned = True
    if not args["pin"] or not args["pin"].startswith("sha256:") or len(args["pin"]) != 7 + 64:
        if args["pin"] is None and args["demo"]:
            pinned = False
            print("[DEMO] UNPINNED SYNTHETIC: --expected-manifest-sha256 omitted; the manifest pin is NOT checked. Local demo only, not verification.")
        else:
            print("FAIL manifest -> MANIFEST_PIN_REQUIRED supply --expected-manifest-sha256 <sha256:...>")
            print("OVERALL: PAIR FAILED")
            return 1
    manifest_path = pathlib.Path(args["manifest"]) if args["manifest"] else pack / "manifest.json"
    try:
        manifest_bytes = manifest_path.read_bytes()
    except Exception as e:
        print(f"FAIL manifest -> MANIFEST_MISSING {type(e).__name__}: {e}")
        print("OVERALL: PAIR FAILED")
        return 1
    actual_pin = digest(manifest_bytes)
    if pinned and actual_pin != args["pin"]:
        print(f"FAIL manifest -> MANIFEST_PIN_MISMATCH expected {args['pin']} actual {actual_pin}")
        print("OVERALL: PAIR FAILED")
        return 1
    if pinned:
        print(f"[PASS] manifest pin matches manifest.json bytes: {actual_pin}")
    try:
        manifest = json.loads(manifest_bytes)
        files = manifest["files"]
        if not isinstance(files, dict):
            raise ValueError("files is not an object")
    except Exception as e:
        print(f"FAIL manifest -> MANIFEST_MALFORMED {type(e).__name__}: {e}")
        print("OVERALL: PAIR FAILED")
        return 1
    if "manifest.json" in files:
        print("FAIL manifest -> MANIFEST_SELF_LISTED manifest.json must not list itself")
        print("OVERALL: PAIR FAILED")
        return 1
    entry = files.get("decision.json")
    if entry is None:
        print("FAIL manifest -> DECISION_NOT_IN_MANIFEST decision.json has no manifest entry")
        print("OVERALL: PAIR FAILED")
        return 1
    try:
        decision_bytes = (pack / "decision.json").read_bytes()
    except Exception as e:
        print(f"[FAIL] pack files load: {type(e).__name__}: {e}")
        print("OVERALL: PAIR FAILED")
        return 1
    entry_sha = entry.get("sha256") if isinstance(entry, dict) else entry
    entry_bytes = entry.get("bytes") if isinstance(entry, dict) else None
    actual_sha = digest(decision_bytes)
    if actual_sha != entry_sha or (entry_bytes is not None and entry_bytes != len(decision_bytes)):
        print(f"FAIL manifest -> DECISION_MANIFEST_MISMATCH manifest entry {entry} but decision.json is {actual_sha} ({len(decision_bytes)} bytes)")
        print("OVERALL: PAIR FAILED")
        return 1
    check("decision.json matches its manifest entry", True, f"{actual_sha}, {len(decision_bytes)} bytes")

    # --- Original nine checks (Brennan Zambo's verify_pair.py, poc v2) --------------
    try:
        decision = json.loads(decision_bytes)
        zexec = json.loads((pack / "zambo_execution.json").read_bytes())
        pair = json.loads((pack / "pair.json").read_bytes())
    except Exception as e:
        print(f"[FAIL] pack files load: {type(e).__name__}: {e}")
        print("OVERALL: PAIR FAILED")
        return 1

    zreceipt = zexec["receipt"]

    try:
        payload_bytes = base64.b64decode(pair["canonical_bytes"])
        payload = json.loads(payload_bytes)
    except Exception as e:
        check("pair payload decodes", False, f"{type(e).__name__}: {e}")
        print("OVERALL: PAIR FAILED")
        return 1

    # Check 1: recomputed decision hash equals the value the pair commits to.
    dec_hash = digest(canon(decision))
    committed_dec_hash = (payload.get("outputs", {}).get("decision", {}) or {}).get("output_hash")
    check("decision hash recomputes to the value the pair commits to",
          dec_hash == committed_dec_hash,
          f"recomputed {dec_hash} from decision.json canonical bytes, pair commits to {committed_dec_hash}")

    # Check 2: pair output_hash recomputes over its canonical payload bytes.
    pair_hash = digest(payload_bytes)
    check("pair output_hash recomputes", pair_hash == pair["output_hash"],
          f"recomputed {pair_hash}, pair record states {pair['output_hash']}")

    # Check 3 and 4: decision reference in pair outputs and inputs matches id and hash.
    ref_out = payload.get("outputs", {}).get("decision", {})
    ref_in = payload.get("inputs", {}).get("decision", {})
    expect_ref = {"id": decision["id"], "output_hash": dec_hash}
    check("decision reference in pair outputs matches decision record",
          ref_out == expect_ref, f"pair outputs carry {ref_out}, decision recomputes to {expect_ref}")
    check("decision reference in pair inputs matches decision record",
          ref_in == expect_ref, f"pair inputs carry {ref_in}")

    # Check 5: the Zambo execution receipt verifies on its own bytes.
    try:
        zbytes = base64.b64decode(zreceipt["canonical_bytes"])
        zhash = digest(zbytes)
        zok = zhash == zreceipt["output_hash"]
        zdetail = f"recomputed {zhash}, execution receipt states {zreceipt['output_hash']}"
    except Exception as e:
        zok, zdetail = False, f"{type(e).__name__}: {e}"
    check("Zambo execution receipt output_hash recomputes", zok, zdetail)

    # Check 6: the pair cites that exact execution receipt, id and hash.
    zref_expect = {"id": zreceipt["id"], "output_hash": zreceipt["output_hash"]}
    zref_out = payload.get("outputs", {}).get("execution_receipt", {})
    zref_in = payload.get("inputs", {}).get("execution_receipt", {})
    check("pair cites the execution receipt by id and hash",
          zref_out == zref_expect and zref_in == zref_expect,
          f"pair carries {zref_out}, execution record is {zref_expect}")

    # Check 7: result text in the pair payload equals the saved execution result.
    check("pair payload result matches the saved execution result",
          payload.get("outputs", {}).get("result_text") == zexec.get("result_text"),
          "result_text in pair payload compared with zambo_execution.json")

    # Check 8 (changed): full coverage.
    # The committed tool_call must equal the decision tool_call (name and all arguments);
    # the execution tool name must match; every argument the decision names must equal the
    # value in the execution receipt request. Extra execution routing fields are reported,
    # not treated as authorized.
    tool_call = decision.get("tool_call") or {}
    dec_args = tool_call.get("arguments") or {}
    exec_tool = (zreceipt.get("tool_context") or {}).get("name") or zreceipt.get("tool")
    exec_req = ((zreceipt.get("provenance") or {}).get("request") or {})
    extra_exec_args = sorted(k for k in exec_req if k not in dec_args)
    args_match = isinstance(exec_req, dict) and all(k in exec_req and exec_req[k] == v for k, v in dec_args.items())
    committed_call = payload.get("inputs", {}).get("tool_call")
    covered = (
        decision.get("verdict") == "allow"
        and committed_call == tool_call
        and tool_call.get("name") == exec_tool
        and args_match
    )
    check("decision covers this exact execution (full tool_call)",
          covered,
          f"decision allows {tool_call}, pair commits {committed_call}, execution ran tool {exec_tool} with request {exec_req}"
          + (f"; extra execution fields not authorized by the decision: {extra_exec_args}" if extra_exec_args else "")
          + f", verdict {decision.get('verdict')}")

    # Check 9: pair metadata_hash binds id, tool, created_at, provenance_class.
    meta = {"created_at": pair["created_at"], "id": pair["id"],
            "provenance_class": pair["provenance_class"], "tool": pair["tool"]}
    check("pair metadata_hash recomputes", digest(canon(meta)) == pair["metadata_hash"],
          f"recomputed {digest(canon(meta))}, pair record states {pair['metadata_hash']}")

    # Maker attribution: separate result, does not change the pair verdict.
    att_state, att_detail = check_maker_attribution(zreceipt)
    print(f"[{att_state}] maker attribution: {att_detail}")

    # Optional Model A v0.7 evidence citation: separate result, does not change the verdict.
    cit_state, cit_detail = check_evidence_citation(payload, args["model_a_dir"])
    print(f"[{cit_state}] evidence citation: {cit_detail}")

    print()
    print("NOT PROVEN by this pack, stated plainly:")
    print("- It does not prove the decision was correct, wise, or made by CoreGuard production.")
    print("  The decision record here is emitted by the CoreGuard Milestone 1 reference emitter.")
    print("- It does not prove the execution result was right. A verifiable receipt proves")
    print("  the saved record was not changed after it was issued, nothing more.")
    print("- It does not prove who operated either system, and it carries no money movement proof.")
    print("- created_at values are checked for form only, not for truth.")
    print()
    if all(results):
        if pinned:
            print("OVERALL: PAIR VERIFIED (decision and execution receipt check together as one chain)")
        else:
            print("OVERALL: PAIR VERIFIED (UNPINNED SYNTHETIC DEMO — manifest pin not checked; not verification)")
        return 0
    print("OVERALL: PAIR FAILED")
    return 1


if __name__ == "__main__":
    sys.exit(main())
