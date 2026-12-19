#!/usr/bin/env python3
"""DETE-AUTH independent signature-bundle verifier (second implementation).

Usage: python3 scripts/dete-auth-verify.py <bundle.json> <public.pem>
Bundle format (canonical, v1):
  {"alg":"Ed25519","keyId":<16hex>,"digest":"sha256:<64hex>","signature":<b64>}
Signed message: "coreguard-dete-auth/1\\n<keyId>\\n<digest>" (UTF-8).
keyId MUST equal sha256(SPKI-DER of presented public key)[:16] hex.
Exit 0 = valid; 1 = refusal with named problems; 2 = usage/IO error.
Shares NO code with dete-auth.mjs. Uses only stdlib + `cryptography`
(already installed; not installed by this task). Fail-closed throughout.
"""
import base64
import hashlib
import json
import re
import sys

DOMAIN = "coreguard-dete-auth/1"
DIGEST_RE = re.compile(r"^sha256:[0-9a-f]{64}$")
MAX_BYTES = 65536
MAX_DEPTH = 100


def resource_refusal(raw_bytes):
    """Iterative size/depth/surrogate pre-scan (Phase 3B.6 contract)."""
    if len(raw_bytes) > MAX_BYTES:
        return f"bundle exceeds {MAX_BYTES} bytes"
    if raw_bytes.startswith(b"\xef\xbb\xbf"):
        return "UTF-8 BOM refused"
    try:
        text = raw_bytes.decode("utf-8")
    except UnicodeDecodeError:
        return "invalid UTF-8"
    depth = 0
    in_str = False
    i = 0
    hex4 = re.compile(r"^[0-9a-fA-F]{4}$")
    while i < len(text):
        ch = text[i]
        if in_str:
            if ch == "\\":
                nxt = text[i + 1] if i + 1 < len(text) else ""
                if nxt == "u":
                    hx = text[i + 2:i + 6]
                    if not hex4.match(hx):
                        return "malformed unicode escape"
                    code = int(hx, 16)
                    if 0xD800 <= code <= 0xDBFF:
                        if text[i + 6:i + 8] != "\\u":
                            return "lone high surrogate refused"
                        hx2 = text[i + 8:i + 12]
                        if not hex4.match(hx2):
                            return "malformed unicode escape"
                        lo = int(hx2, 16)
                        if not (0xDC00 <= lo <= 0xDFFF):
                            return "lone high surrogate refused"
                        i += 12
                        continue
                    if 0xDC00 <= code <= 0xDFFF:
                        return "lone low surrogate refused"
                    i += 6
                    continue
                i += 2
                continue
            if ch == '"':
                in_str = False
            i += 1
            continue
        if ch == '"':
            in_str = True
        elif ch in "{[":
            depth += 1
            if depth > MAX_DEPTH:
                return f"nesting depth exceeds {MAX_DEPTH}"
        elif ch in "}]":
            depth = max(0, depth - 1)
        i += 1
    return None


def main():
    if len(sys.argv) != 3:
        print("usage: dete-auth-verify.py <bundle.json> <public.pem>", file=sys.stderr)
        return 2
    try:
        with open(sys.argv[1], "rb") as fh:
            raw_bytes = fh.read()
        with open(sys.argv[2], encoding="utf-8") as fh:
            pem = fh.read()
    except OSError as e:
        print(json.dumps({"ok": False, "problems": [f"io error: {e}"]}))
        return 2
    refusal = resource_refusal(raw_bytes)
    if refusal:
        print(json.dumps({"ok": False, "problems": [f"resource limit: {refusal}"]}))
        return 1
    raw = raw_bytes.decode("utf-8")

    # Strict duplicate-key rejection BEFORE any semantics (Phase 3B.4):
    # object_pairs_hook sees every key at every depth, including
    # escaped-equivalent names after JSON unescaping.
    dup_problems = []

    def no_dups(pairs):
        obj = {}
        for k, v in pairs:
            if k in obj:
                dup_problems.append(f"duplicate key: {k}")
            obj[k] = v
        return obj

    try:
        bundle = json.loads(raw, object_pairs_hook=no_dups)
    except json.JSONDecodeError as e:
        print(json.dumps({"ok": False, "problems": [f"malformed JSON: {e}"]}))
        return 1
    if dup_problems:
        print(json.dumps({"ok": False, "problems": dup_problems}))
        return 1
    problems = []
    if not isinstance(bundle, dict):
        print(json.dumps({"ok": False, "problems": ["bundle is not an object"]}))
        return 1
    if set(bundle.keys()) != {"alg", "keyId", "digest", "signature"}:
        problems.append(f"bundle keys must be exactly alg/keyId/digest/signature, got {sorted(bundle.keys())}")
    if bundle.get("alg") != "Ed25519":
        problems.append(f"unsupported alg: {bundle.get('alg')!r} (expected Ed25519; no negotiation)")
    digest = bundle.get("digest")
    if not isinstance(digest, str) or not DIGEST_RE.match(digest):
        problems.append("digest malformed")
    try:
        from cryptography.hazmat.primitives.serialization import load_pem_public_key
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
        from cryptography.exceptions import InvalidSignature
        pub = load_pem_public_key(pem.encode())
    except Exception as e:
        print(json.dumps({"ok": False, "problems": problems + [f"public key unparsable: {type(e).__name__}"]}))
        return 1
    if not isinstance(pub, Ed25519PublicKey):
        problems.append("public key is not Ed25519 (downgrade refused)")
        print(json.dumps({"ok": False, "problems": problems}))
        return 1
    from cryptography.hazmat.primitives import serialization
    der = pub.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
    expect_key_id = hashlib.sha256(der).hexdigest()[:16]
    if bundle.get("keyId") != expect_key_id:
        problems.append("keyId does not fingerprint-bind to presented public key")
    try:
        sig = base64.b64decode(str(bundle.get("signature", "")), validate=True)
    except Exception:
        problems.append("signature is not valid base64")
        sig = b""
    if len(sig) != 64:
        problems.append(f"signature length {len(sig)} != 64 (Ed25519)")
    if not problems:
        msg = f"{DOMAIN}\n{bundle['keyId']}\n{digest}".encode()
        try:
            pub.verify(sig, msg)
        except InvalidSignature:
            problems.append("signature does not verify")
        except Exception as e:
            problems.append(f"verification error: {type(e).__name__}")
    print(json.dumps({"ok": not problems, "problems": problems}))
    return 0 if not problems else 1


if __name__ == "__main__":
    raise SystemExit(main())
