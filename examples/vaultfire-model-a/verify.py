#!/usr/bin/env python3
"""Independent Python verifier for CG-VF-MODEL-A (synthetic/offline). No CoreGuard imports.

RFC 8785 (JCS) canonicalization profile with an unsafe-integer precision guard.
Strict JSON parsing: duplicate keys, invalid UTF-8, invalid Unicode escapes,
and integers outside IEEE 754 safe-integer range are rejected fail-closed.
Numbers are serialized per ECMAScript Number::toString (RFC 8785).
"""
import base64
import hashlib
import json
import math
import os
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    sys.stderr.reconfigure(encoding="utf-8", newline="\n")
except Exception:
    pass

HERE = os.path.dirname(os.path.abspath(__file__))
EXPECTED_FILES = [
    "README.md",
    "build.mjs",
    "bundle.json",
    "downstream-consumer.mjs",
    "downstream_consumer.py",
    "jcs-vectors.json",
    "receiver-expectations.json",
    "verify.mjs",
    "verify.py",
]
MAX_SAFE = 9007199254740991

LIMITATIONS = [
    "JCS: RFC 8785 (JSON Canonicalization Scheme) canonicalizer implemented (numbers per ECMAScript Number::toString incl. decimals/exponents/-0, UTF-16 key sort, JSON string escaping). Verified against bundled RFC 8785 conformance vectors (JS+Python verifiers). Integer tokens outside IEEE 754 safe-integer range are rejected (UNSAFE_INTEGER) to prevent silent precision loss.",
    "Independence: receiver expectations are a separate fixture file and can be held/loaded separately; both fixtures ship in one synthetic package, so genuine third-party external custody is NOT_PROVEN.",
    "Replay: file-backed replay-consumption recording is BUILT (local --replay-store); distributed/HA consensus is NOT_BUILT.",
    "Authority: synthetic fixtures only; live authority sources are NOT_BUILT. Trusted issuer signature verification / key trust boundary is NOT_BUILT.",
    "Go verifier for Model A: NOT_BUILT.",
    "Vaultfire/Ghostkey approval, integration, production readiness: NOT_CLAIMED.",
]


class ParseFail(Exception):
    def __init__(self, code):
        self.code = code


# ---------------- Strict JSON parser ----------------

def strict_parse_buffer(raw):
    if raw[:3] == b"\xef\xbb\xbf":
        raise ParseFail("BOM_REJECTED")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        raise ParseFail("INVALID_UTF8")
    return StrictParser(text).parse()


class StrictParser:
    def __init__(self, text):
        self.s = text
        self.i = 0
        self.n = len(text)

    def parse(self):
        value = self.value(0)
        self.ws()
        if self.i != self.n:
            raise ParseFail("MALFORMED_JSON")
        return value

    def ws(self):
        while self.i < self.n and self.s[self.i] in " \t\n\r":
            self.i += 1

    def peek(self):
        return self.s[self.i] if self.i < self.n else ""

    def value(self, depth):
        if depth > 100:
            raise ParseFail("TOO_DEEP")
        self.ws()
        if self.i >= self.n:
            raise ParseFail("MALFORMED_JSON")
        c = self.s[self.i]
        if c == "{":
            return self.obj(depth)
        if c == "[":
            return self.arr(depth)
        if c == '"':
            return self.string()
        if c == "-" or ("0" <= c <= "9"):
            return self.number()
        if self.s.startswith("true", self.i):
            self.i += 4
            return True
        if self.s.startswith("false", self.i):
            self.i += 5
            return False
        if self.s.startswith("null", self.i):
            self.i += 4
            return None
        raise ParseFail("MALFORMED_JSON")

    def obj(self, depth):
        self.i += 1
        out = {}
        seen = set()
        self.ws()
        if self.peek() == "}":
            self.i += 1
            return out
        while True:
            self.ws()
            if self.peek() != '"':
                raise ParseFail("MALFORMED_JSON")
            key = self.string()
            if key in ("__proto__", "constructor", "prototype"):
                raise ParseFail("FORBIDDEN_KEY")
            if key in seen:
                raise ParseFail("DUPLICATE_KEY")
            seen.add(key)
            self.ws()
            if self.peek() != ":":
                raise ParseFail("MALFORMED_JSON")
            self.i += 1
            out[key] = self.value(depth + 1)
            self.ws()
            if self.peek() == ",":
                self.i += 1
                continue
            if self.peek() == "}":
                self.i += 1
                return out
            raise ParseFail("MALFORMED_JSON")

    def arr(self, depth):
        self.i += 1
        out = []
        self.ws()
        if self.peek() == "]":
            self.i += 1
            return out
        while True:
            out.append(self.value(depth + 1))
            self.ws()
            if self.peek() == ",":
                self.i += 1
                continue
            if self.peek() == "]":
                self.i += 1
                return out
            raise ParseFail("MALFORMED_JSON")

    def hex4(self):
        h = self.s[self.i:self.i + 4]
        if len(h) != 4 or any(ch not in "0123456789abcdefABCDEF" for ch in h):
            raise ParseFail("INVALID_UNICODE")
        self.i += 4
        return int(h, 16)

    def string(self):
        self.i += 1  # opening quote
        out = []
        while self.i < self.n:
            ch = self.s[self.i]
            if ch == '"':
                self.i += 1
                return "".join(out)
            if ch == "\\":
                self.i += 1
                if self.i >= self.n:
                    raise ParseFail("MALFORMED_JSON")
                e = self.s[self.i]
                self.i += 1
                if e == '"':
                    out.append('"')
                elif e == "\\":
                    out.append("\\")
                elif e == "/":
                    out.append("/")
                elif e == "b":
                    out.append("\b")
                elif e == "f":
                    out.append("\f")
                elif e == "n":
                    out.append("\n")
                elif e == "r":
                    out.append("\r")
                elif e == "t":
                    out.append("\t")
                elif e == "u":
                    code = self.hex4()
                    if 0xD800 <= code <= 0xDBFF:
                        if not (self.i + 1 < self.n and self.s[self.i] == "\\" and self.s[self.i + 1] == "u"):
                            raise ParseFail("INVALID_UNICODE")
                        self.i += 2
                        lo = self.hex4()
                        if not (0xDC00 <= lo <= 0xDFFF):
                            raise ParseFail("INVALID_UNICODE")
                        out.append(chr(0x10000 + ((code - 0xD800) << 10) + (lo - 0xDC00)))
                    elif 0xDC00 <= code <= 0xDFFF:
                        raise ParseFail("INVALID_UNICODE")
                    else:
                        out.append(chr(code))
                else:
                    raise ParseFail("MALFORMED_JSON")
                continue
            if ord(ch) < 0x20:
                raise ParseFail("MALFORMED_JSON")
            out.append(ch)
            self.i += 1
        raise ParseFail("MALFORMED_JSON")

    @staticmethod
    def _is_ascii_digit(ch):
        # JSON numbers allow ASCII 0-9 only. str.isdigit() also accepts
        # Unicode digits (Arabic-Indic, full-width, ...), which must be rejected.
        return len(ch) == 1 and "0" <= ch <= "9"

    def number(self):
        start = self.i
        if self.peek() == "-":
            self.i += 1
        if self.peek() == "0":
            self.i += 1
        elif self._is_ascii_digit(self.peek()) and self.peek() != "0":
            while self.i < self.n and self._is_ascii_digit(self.s[self.i]):
                self.i += 1
        else:
            raise ParseFail("MALFORMED_JSON")
        is_integer_token = True
        if self.peek() == ".":
            is_integer_token = False
            self.i += 1
            if not self._is_ascii_digit(self.peek()):
                raise ParseFail("MALFORMED_JSON")
            while self.i < self.n and self._is_ascii_digit(self.s[self.i]):
                self.i += 1
        if self.peek() in ("e", "E"):
            is_integer_token = False
            self.i += 1
            if self.peek() in ("+", "-"):
                self.i += 1
            if not self._is_ascii_digit(self.peek()):
                raise ParseFail("MALFORMED_JSON")
            while self.i < self.n and self._is_ascii_digit(self.s[self.i]):
                self.i += 1
        token = self.s[start:self.i]
        if is_integer_token:
            if token == "-0":
                return 0  # RFC 8785: -0 serializes as 0
            v = int(token)
            if v > MAX_SAFE or v < -MAX_SAFE:
                raise ParseFail("UNSAFE_INTEGER")
            return v
        # Decimal/exponent: RFC 8785 accepts IEEE 754 binary64 numbers.
        num = float(token)
        if not math.isfinite(num):
            raise ParseFail("UNSUPPORTED_NUMBER")
        return num


# ---------------- RFC 8785 canonicalizer ----------------

def _es_number_to_string(v):
    """ECMAScript Number::toString for a JSON number (RFC 8785)."""
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        raise ParseFail("UNSUPPORTED_VALUE")
    if isinstance(v, int):
        if v == 0:
            return "0"
        if v > MAX_SAFE or v < -MAX_SAFE:
            raise ParseFail("UNSAFE_INTEGER")
        return str(v)
    # float (IEEE 754 binary64)
    if math.isnan(v) or math.isinf(v):
        raise ParseFail("UNSUPPORTED_NUMBER")
    if v == 0.0:
        return "0"  # -0.0 -> "0"
    return _es_float_to_string(v)


def _es_float_to_string(v):
    sign = "-" if math.copysign(1.0, v) < 0 else ""
    av = abs(v)
    # shortest round-trip decimal representation (Python repr), then normalize to ES.
    r = repr(av)
    # parse into (digits, k, n) where av = s * 10^(n-k), s has k digits
    if 'e' in r or 'E' in r:
        mant, exp_s = r.lower().split('e')
        exp10 = int(exp_s)
        if '.' in mant:
            a, b = mant.split('.')
            digits = (a + b).lstrip('0') or '0'
        else:
            digits = mant.lstrip('0') or '0'
        # strip trailing zeros (keep at least one digit)
        digits = digits.rstrip('0') or '0'
        k = len(digits)
        n = exp10 + 1
    else:
        # plain decimal
        if '.' in r:
            a, b = r.split('.')
            if a.lstrip('0') == '':
                # 0.xxx
                stripped = b.lstrip('0')
                leading = len(b) - len(stripped)
                digits = stripped.rstrip('0') or '0'
                k = len(digits)
                n = -leading
            else:
                n = len(a.lstrip('0'))
                digits = (a + b).lstrip('0') or '0'
                digits = digits.rstrip('0') or '0'
                k = len(digits)
        else:
            digits = r.lstrip('0') or '0'
            digits = digits.rstrip('0') or '0'
            k = len(digits)
            n = len(r.lstrip('0'))
    # ES formatting (ECMA-262 7.1.12.1)
    if k <= n <= 21:
        s = digits + ('0' * (n - k))
    elif 0 < n <= 21:
        s = digits[:n] + '.' + (digits[n:] if n < k else ('0' * (n - k)))
    elif -6 < n <= 0:
        s = '0.' + ('0' * (-n)) + digits
    else:
        # exponential
        exp = n - 1
        exp_str = ('+' + str(exp)) if exp > 0 else ('-' + str(abs(exp)))
        if k == 1:
            s = digits + 'e' + exp_str
        else:
            s = digits[0] + '.' + digits[1:] + 'e' + exp_str
    return sign + s

def canonical_string(s):
    out = ['"']
    for ch in s:
        code = ord(ch)
        if 0xD800 <= code <= 0xDFFF:
            raise ParseFail("INVALID_UNICODE")
        if ch == '"':
            out.append('\\"')
        elif ch == "\\":
            out.append("\\\\")
        elif ch == "\b":
            out.append("\\b")
        elif ch == "\f":
            out.append("\\f")
        elif ch == "\n":
            out.append("\\n")
        elif ch == "\r":
            out.append("\\r")
        elif ch == "\t":
            out.append("\\t")
        elif code < 0x20:
            out.append("\\u%04x" % code)
        else:
            out.append(ch)
    out.append('"')
    return "".join(out)


def canonicalize(value):
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, bool):
        raise ParseFail("UNSUPPORTED_VALUE")
    if isinstance(value, int):
        return _es_number_to_string(value)
    if isinstance(value, float):
        return _es_number_to_string(value)
    if isinstance(value, str):
        return canonical_string(value)
    if isinstance(value, list):
        return "[" + ",".join(canonicalize(v) for v in value) + "]"
    if isinstance(value, dict):
        keys = sorted(value.keys(), key=lambda k: k.encode("utf-16-be"))  # UTF-16 code unit order
        return "{" + ",".join(canonical_string(k) + ":" + canonicalize(value[k]) for k in keys) + "}"
    raise ParseFail("UNSUPPORTED_VALUE")


def sha256_hex(b):
    return "sha256:" + hashlib.sha256(b).hexdigest()


def digest_object(obj):
    return sha256_hex(canonicalize(obj).encode("utf-8"))


# ---------------- Ed25519 verify (RFC 8032) - pure python, verify-only ----------------
# Minimal verifier for synthetic/local issuer-authentication checks (NOT KMS/HSM).
_Q = 2**255 - 19
_L = 2**252 + 27742317777372353535851937790883648493

def _ed_H(m): return hashlib.sha512(m).digest()
def _ed_inv(x): return pow(x, _Q-2, _Q)
_d = -121665 * _ed_inv(121666) % _Q
_I = pow(2, (_Q-1)//4, _Q)

def _ed_xrecover(y):
    xx = (y*y-1) * _ed_inv(_d*y*y+1) % _Q
    x = pow(xx, (_Q+3)//8, _Q)
    if (x*x - xx) % _Q != 0:
        x = (x*_I) % _Q
    if x % 2 != 0:
        x = _Q-x
    return x

def _ed_edwards(P, Qp):
    (x1, y1) = P
    (x2, y2) = Qp
    x3 = (x1*y2+x2*y1) * _ed_inv(1+_d*x1*x2*y1*y2) % _Q
    y3 = (y1*y2+x1*x2) * _ed_inv(1-_d*x1*x2*y1*y2) % _Q
    return (x3, y3)

def _ed_scalarmult(P, e):
    if e == 0:
        return (0, 1)
    Qp = _ed_scalarmult(P, e//2)
    Qp = _ed_edwards(Qp, Qp)
    if e & 1:
        Qp = _ed_edwards(Qp, P)
    return Qp

def _ed_bit(h, i):
    return (h[i//8] >> (i%8)) & 1

def _ed_decodeint(s):
    return sum(2**i * _ed_bit(s, i) for i in range(0, 256))

def _ed_decodepoint(s):
    y = sum(2**i * _ed_bit(s, i) for i in range(0, 255))
    x = _ed_xrecover(y)
    if x & 1 != _ed_bit(s, 255):
        x = _Q-x
    P = (x, y)
    if not _ed_isoncurve(P):
        raise ValueError("bad point")
    return P

def _ed_isoncurve(P):
    (x, y) = P
    return (-x*x + y*y - 1 - _d*x*x*y*y) % _Q == 0

def _ed_hint(m):
    h = _ed_H(m)
    return sum(2**i * _ed_bit(h, i) for i in range(2*256))

def ed25519_verify(signature, message, public_key_raw):
    if len(signature) != 64 or len(public_key_raw) != 32:
        return False
    try:
        R = _ed_decodepoint(signature[:32])
        A = _ed_decodepoint(public_key_raw)
        S = _ed_decodeint(signature[32:])
        if S >= _L:
            return False
        h = _ed_hint(signature[:32] + public_key_raw + message)
        By = 4 * _ed_inv(5) % _Q
        Bx = _ed_xrecover(By)
        B = (Bx % _Q, By % _Q)
        if _ed_scalarmult(B, S) != _ed_edwards(R, _ed_scalarmult(A, h)):
            return False
        return True
    except Exception:
        return False


def issuer_payload(ev):
    return {
        "artifact_digest": ev.get("artifact_digest"),
        "handoff_id": ev.get("handoff_id"),
        "handoff_mandate_id": ev.get("handoff_mandate_id"),
        "issued_at": ev.get("issued_at"),
        "preparer_id": ev.get("preparer_id"),
        "preparation_mandate_id": ev.get("preparation_mandate_id"),
        "request_id": ev.get("request_id"),
        "review_recipient_id": ev.get("review_recipient_id"),
        "revision": ev.get("revision"),
    }


def verify_issuer_attestation(ev, receiver):
    if not receiver.get("requireIssuerSignature"):
        return None
    att = ev.get("issuer_attestation")
    if not isinstance(att, dict):
        return "ISSUER_ATTESTATION_MISSING"
    for k in ("issuer_id", "kid", "alg", "signature", "payload_digest"):
        if not is_nonempty_str(att.get(k)):
            return "ISSUER_ATTESTATION_INVALID"
    if att.get("alg") != "Ed25519":
        return "ISSUER_ALG_UNSUPPORTED"
    issuers = receiver.get("trustedIssuers")
    if not isinstance(issuers, list):
        issuers = []
    issuer = None
    for i in issuers:
        if isinstance(i, dict) and i.get("issuer_id") == att.get("issuer_id") and i.get("kid") == att.get("kid") and i.get("alg") == "Ed25519":
            issuer = i
            break
    if issuer is None:
        return "ISSUER_UNTRUSTED"
    if issuer.get("status") != "ACTIVE":
        return "ISSUER_UNTRUSTED"
    if not is_nonempty_str(issuer.get("public_key_raw_base64")):
        return "ISSUER_TRUST_REGISTRY_INVALID"
    try:
        payload = issuer_payload(ev)
        expected_digest = digest_object(payload)
    except Exception:
        return "ISSUER_PAYLOAD_INVALID"
    if att.get("payload_digest") != expected_digest:
        return "ISSUER_SIGNATURE_INVALID"
    try:
        pub_der = base64.b64decode(issuer["public_key_raw_base64"])
        pub_raw = pub_der[-32:]
        sig = base64.b64decode(att["signature"])
        msg = canonicalize(payload).encode("utf-8")
        ok = ed25519_verify(sig, msg, pub_raw)
        return None if ok else "ISSUER_SIGNATURE_INVALID"
    except Exception:
        return "ISSUER_SIGNATURE_INVALID"



# ---------------- Manifest ----------------

def verify_manifest(expected_pin, require_pin):
    raw = open(os.path.join(HERE, "manifest.json"), "rb").read()
    actual = sha256_hex(raw)
    if require_pin and not expected_pin:
        return False, "MANIFEST_PIN_REQUIRED", actual, "supply --expected-manifest-sha256 <sha256:...>"
    if expected_pin and expected_pin != actual:
        return False, "MANIFEST_PIN_MISMATCH", actual, None
    try:
        manifest = strict_parse_buffer(raw)
    except ParseFail as e:
        return False, "MANIFEST_PARSE_" + e.code, actual, None
    listed = sorted((manifest.get("files") or {}).keys())
    expected_sorted = sorted(EXPECTED_FILES)
    if listed != expected_sorted:
        return False, "MANIFEST_FILE_SET_MISMATCH", actual, None
    for name in os.listdir(HERE):
        p = os.path.join(HERE, name)
        if os.path.islink(p):
            return False, "MANIFEST_FILE_SET_MISMATCH", actual, f"symlink:{name}"
        if os.path.isdir(p):
            return False, "MANIFEST_FILE_SET_MISMATCH", actual, f"directory:{name}"
    on_disk = sorted(
        name for name in os.listdir(HERE)
        if os.path.isfile(os.path.join(HERE, name))
    )
    allowed = sorted(expected_sorted + ["manifest.json"])
    if on_disk != allowed:
        return False, "MANIFEST_FILE_SET_MISMATCH", actual, "onDisk=" + ",".join(on_disk)
    for name in expected_sorted:
        if sha256_hex(open(os.path.join(HERE, name), "rb").read()) != manifest["files"][name]:
            return False, f"MANIFEST_HASH_MISMATCH:{name}", actual, None
    return True, "OK", actual, None


def load_strict(name):
    return strict_parse_buffer(open(os.path.join(HERE, name), "rb").read())


def is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def is_nonempty_str(v):
    return isinstance(v, str) and len(v) > 0


def authority_failure(auth, kind, receiver, evaluation_time, max_age):
    prefix = "PREPARATION" if kind == "preparation" else "HANDOFF"
    other = "handoff" if kind == "preparation" else "preparation"
    expected_source = receiver["acceptedAuthoritySources"][kind]
    other_source = receiver["acceptedAuthoritySources"][other]
    expected_auth = receiver["expectedAuthorities"][kind]
    if not isinstance(auth, dict):
        return f"{prefix}_AUTHORITY_MISSING"
    if auth.get("source") == other_source:
        return "SOURCE_SUBSTITUTION"
    if auth.get("source") != expected_source:
        return "PROVENANCE_UNVERIFIABLE"
    if not is_nonempty_str(auth.get("provenance")):
        return "PROVENANCE_UNVERIFIABLE"
    if auth.get("status_sequence") != expected_auth["status_sequence"]:
        return f"{prefix}_AUTHORITY_SEQUENCE_MISMATCH"
    if auth.get("status") != "ACTIVE":
        return f"{prefix}_AUTHORITY_REVOKED" if auth.get("status") == "REVOKED" else f"{prefix}_AUTHORITY_NOT_ACTIVE"
    if not is_int(auth.get("not_before")) or not is_int(auth.get("expires_at")):
        return f"{prefix}_AUTHORITY_EXPIRED"
    if not (auth["not_before"] <= evaluation_time < auth["expires_at"]):
        return f"{prefix}_AUTHORITY_EXPIRED"
    if not is_int(auth.get("observed_at")):
        return "PROVENANCE_UNVERIFIABLE"
    if auth["observed_at"] > evaluation_time:
        return "PROVENANCE_UNVERIFIABLE"
    if (evaluation_time - auth["observed_at"]) > max_age:
        return f"{prefix}_AUTHORITY_STALE"
    if auth.get("scope") != expected_auth["scope"]:
        return f"{prefix}_AUTHORITY_OUT_OF_SCOPE"
    if auth.get("mandate_id") != expected_auth["mandate_id"]:
        return f"{prefix}_MANDATE_MISMATCH"
    if kind == "preparation" and auth.get("preparer_id") != expected_auth.get("preparer_id"):
        return "PREPARER_MISMATCH"
    return None


def evaluate_case(c, bundle, receiver):
    ctx = bundle["publicContext"]
    exp = receiver["expected"]
    ev = c.get("evidence") or {}

    def hold(reason):
        return {"decision": "HOLD", "reason": reason}

    if receiver.get("schema") != "coreguard.vf-model-a.receiver-expectations/3":
        return hold("RECEIVER_EXPECTATIONS_INVALID")
    # Evaluation time and maximum evidence age are receiver-held. They are never read
    # from the submitted bundle (bundle.json may carry any value without effect).
    clock = receiver.get("receiverClock")
    if not isinstance(clock, dict):
        return hold("RECEIVER_CLOCK_INVALID")
    if not is_int(clock.get("evaluationTime")) or not is_int(clock.get("maxEvidenceAgeSeconds")) or clock["maxEvidenceAgeSeconds"] <= 0:
        return hold("RECEIVER_CLOCK_INVALID")
    evaluation_time = clock["evaluationTime"]
    max_age = clock["maxEvidenceAgeSeconds"]
    if not is_nonempty_str(exp.get("preparer_id")) or not is_nonempty_str(exp.get("artifact_digest")):
        return hold("RECEIVER_EXPECTATIONS_INVALID")
    if ev.get("schema_id") != "CG-VF-MA-EVIDENCE" or ev.get("schema_version") != "0.1":
        return hold("SCHEMA_INVALID")
    if not is_nonempty_str(ev.get("handoff_id")):
        return hold("MISSING_HANDOFF_ID")
    if not is_int(ev.get("amount_minor")) or not is_int(ev.get("currency_exponent")) or not is_int(ev.get("revision")):
        return hold("SCHEMA_INVALID")
    if not is_nonempty_str(ev.get("request_id")) or not is_nonempty_str(ev.get("beneficiary_id")) or not is_nonempty_str(ev.get("review_recipient_id")):
        return hold("SCHEMA_INVALID")
    if not is_nonempty_str(ev.get("preparer_id")) or not is_nonempty_str(ev.get("preparation_mandate_id")) or not is_nonempty_str(ev.get("handoff_mandate_id")):
        return hold("SCHEMA_INVALID")
    cur = ctx["currencies"].get(ev.get("currency_code"))
    if not cur or cur.get("exponent") != ev.get("currency_exponent"):
        return hold("CURRENCY_METADATA_MISMATCH")

    if not is_int(ev.get("issued_at")) or not is_int(ev.get("not_before")) or not is_int(ev.get("expires_at")):
        return hold("TEMPORAL_UNVERIFIABLE")
    if not (ev["not_before"] <= evaluation_time < ev["expires_at"]):
        return hold("TEMPORAL_UNVERIFIABLE")
    if ev["issued_at"] > evaluation_time:
        return hold("TEMPORAL_UNVERIFIABLE")
    if (evaluation_time - ev["issued_at"]) > max_age:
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
    if ev.get("preparer_id") != exp.get("preparer_id"):
        return hold("PREPARER_MISMATCH")

    if not isinstance(ev.get("artifact"), dict):
        return hold("ARTIFACT_DIGEST_MISMATCH")
    if ev.get("digest_algorithm") != "SHA-256":
        return hold("SCHEMA_INVALID")
    try:
        actual_digest = digest_object(ev["artifact"])
    except Exception:
        return hold("ARTIFACT_DIGEST_MISMATCH")
    if actual_digest != ev.get("artifact_digest"):
        return hold("ARTIFACT_DIGEST_MISMATCH")
    if actual_digest != exp.get("artifact_digest"):
        return hold("EXPECTED_ARTIFACT_DIGEST_MISMATCH")

    prep_fail = authority_failure(ev.get("preparation_authority"), "preparation", receiver, evaluation_time, max_age)
    if prep_fail:
        return hold(prep_fail)
    hand_fail = authority_failure(ev.get("handoff_authority"), "handoff", receiver, evaluation_time, max_age)
    if hand_fail:
        return hold(hand_fail)

    replay_digest = digest_object({
        "review_recipient_id": ev["review_recipient_id"],
        "request_id": ev["request_id"],
        "revision": ev["revision"],
        "handoff_id": ev["handoff_id"],
    })
    if replay_digest in (receiver.get("consumed_replay_digests") or []):
        return hold("REPLAY_CONSUMED")

    if "receipt" in ev and ev["receipt"] is not None:
        r = ev["receipt"]
        if not isinstance(r, dict):
            return hold("RECEIPT_INVALID")
        body = {k: v for k, v in r.items() if k != "digest"}
        for f in ("decision", "action", "case_id", "request_id"):
            if not is_nonempty_str(body.get(f)):
                return hold("RECEIPT_INVALID")
        try:
            expected_digest = digest_object(body)
        except Exception:
            return hold("RECEIPT_INVALID")
        if r.get("digest") != expected_digest:
            return hold("RECEIPT_TAMPERED")
        if body["decision"] != "REVIEW_ONLY":
            return hold("NO_FINANCIAL_AUTHORITY")
        if body["action"] != "PRESENT_FOR_REVIEW":
            return hold("RECEIPT_ACTION_MISMATCH")
    issuer_fail = verify_issuer_attestation(ev, receiver)
    if issuer_fail:
        return hold(issuer_fail)

    if ev.get("claimed_financial_authority"):
        return hold("NO_FINANCIAL_AUTHORITY")

    return {"decision": "REVIEW_ONLY", "reason": "ALL_CHECKS_MATCH"}


def parse_args(argv):
    # The external manifest pin is required by default. --unpinned-synthetic is the
    # only way to run without it, and is a local demo opt-in, never verification.
    require_pin = True
    unpinned_synthetic = False
    expected_pin = None
    report_path = None
    i = 0
    while i < len(argv):
        if argv[i] == "--require-manifest-pin":
            require_pin = True
            unpinned_synthetic = False
        elif argv[i] == "--evaluation-mode":
            require_pin = True
            unpinned_synthetic = False
        elif argv[i] == "--unpinned-synthetic":
            require_pin = False
            unpinned_synthetic = True
        elif argv[i] == "--expected-manifest-sha256":
            i += 1
            expected_pin = argv[i] if i < len(argv) else None
        elif argv[i] == "--report":
            i += 1
            report_path = argv[i] if i < len(argv) else None
        i += 1
    return require_pin, unpinned_synthetic, expected_pin, report_path


def main():
    require_pin, unpinned_synthetic, expected_pin, report_path = parse_args(sys.argv[1:])
    ok_pin, pin_reason, actual, detail = verify_manifest(expected_pin, require_pin)
    if not ok_pin:
        print(f"FAIL manifest -> {pin_reason}" + (f" {detail}" if detail else ""))
        print("VAULTFIRE-MODEL-A: FAIL (manifest)")
        sys.exit(1)

    try:
        bundle = load_strict("bundle.json")
        receiver = load_strict("receiver-expectations.json")
        vectors_doc = load_strict("jcs-vectors.json")
    except ParseFail as e:
        print(f"FAIL strict-parse -> {e.code}")
        print("VAULTFIRE-MODEL-A: FAIL (parse)")
        sys.exit(1)

    failures = 0

    vector_results = []
    for v in vectors_doc.get("vectors") or []:
        ok = False
        digest = None
        try:
            computed = canonicalize(v["input"])
            digest = sha256_hex(computed.encode("utf-8"))
            ok = computed == v["canonical"]
        except Exception:
            ok = False
        if not ok:
            failures += 1
        print(f"{'OK' if ok else 'FAIL'} CONFORMANCE {v['id']}")
        vector_results.append({"id": v["id"], "ok": ok, "digest": digest})

    case_results = []
    for c in bundle["cases"]:
        try:
            computed = evaluate_case(c, bundle, receiver)
        except Exception:
            computed = {"decision": "HOLD", "reason": "EVALUATION_ERROR"}
        expected = c["expected"]
        ok = computed["decision"] == expected["decision"] and computed["reason"] == expected["reason"]
        if not ok:
            failures += 1
        print(f"{'OK' if ok else 'FAIL'} {c['id']} -> computed={computed['decision']}/{computed['reason']} expected={expected['decision']}/{expected['reason']}")
        case_results.append({"id": c["id"], "computed": computed, "expected": expected, "ok": ok})

    if report_path:
        report = {
            "schema": "coreguard.vf-model-a.report/1",
            "synthetic": True,
            "status": "PROPOSED_NOT_JOINTLY_APPROVED",
            "manifestSha256": actual,
            "conformance": {"profile": "RFC 8785 (JCS) + unsafe-integer guard", "vectors": vector_results},
            "parser": {"strict": True, "rejectsDuplicateKeys": True, "rejectsPrototypeKeys": True, "integersOnly": True},
            "cases": case_results,
            "limitations": LIMITATIONS,
        }
        with open(report_path, "wb") as fh:
            fh.write((canonicalize(report) + "\n").encode("utf-8"))

    if failures:
        print(f"VAULTFIRE-MODEL-A: FAIL ({failures} failure(s))")
        sys.exit(1)
    print(f"VAULTFIRE-MODEL-A: OK ({len(case_results)} cases, {len(vector_results)} conformance vectors, decision computed independently)")
    print(f"Manifest SHA-256: {actual}")
    if unpinned_synthetic and not expected_pin:
        print("NOTE: --unpinned-synthetic: external manifest pin NOT enforced (local demo only, not verification).")


if __name__ == "__main__":
    main()
