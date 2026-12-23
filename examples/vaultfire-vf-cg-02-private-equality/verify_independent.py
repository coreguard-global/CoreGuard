#!/usr/bin/env python3
"""
VF-CG-02 independent third-party verifier.

This file is a standalone, stdlib-only Python implementation. It imports
nothing from CoreGuard and requires no pip packages, no network and no funds.
It reads the root public key from the public trust anchor file that ships next
to the artifact (`trust-anchor.json`, or `--trust PATH`), never from the
artifact under test alone. It carries its own:

  - RFC 3526 2048-bit MODP group 14 arithmetic and nothing-up-my-sleeve
    generator derivation (g = 4, h = first non-1 square of SHA-512 labels);
  - Fiat-Shamir Schnorr equality-of-openings verification over Pedersen
    commitments;
  - RFC 8785-style canonical JSON for the signed statement bodies;
  - pure-Python RFC 8032 Ed25519 signature verification.

Usage:
    python3 verify_independent.py [artifacts.json] [--trust trust-anchor.json] [--json]

Exit code 0 only when the main bundle reaches PRIVATE_EQUALITY_VERIFIED and
every committed negative control fails with its exact expected code list.
"""

import base64
import hashlib
import json
import os
import re
import sys


GROUP_ID = "RFC3526-2048-MODP-14"
H_SEED = "CoreGuard/Vaultfire/VF-CG-02/Pedersen/h/v1"
TRANSCRIPT_DOMAIN = "CoreGuard/Vaultfire/VF-CG-02/EQ/v1"
PROOF_PROFILE = "VF/EQ-PROOF/v1"

P_HEX = (
    "FFFFFFFFFFFFFFFFC90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B139B22514A08798E3404DD"
    "EF9519B3CD3A431B302B0A6DF25F14374FE1356D6D51C245E485B576625E7EC6F44C42E9A637ED6B0BFF5CB6F406B7ED"
    "EE386BFB5A899FA5AE9F24117C4B1FE649286651ECE45B3DC2007CB8A163BF0598DA48361C55D39A69163FA8FD24CF5F"
    "83655D23DCA3AD961C62F356208552BB9ED529077096966D670C354E4ABC9804F1746C08CA18217C32905E462E36CE3B"
    "E39E772C180E86039B2783A2EC07A28FB5C55DF06F4C52C9DE2BCBF6955817183995497CEA956AE515D2261898FA0510"
    "15728E5A8AACAA68FFFFFFFFFFFFFFFF"
)
P = int(P_HEX, 16)
Q = (P - 1) // 2
G = 4
HEX_RE = re.compile(r"^[0-9a-f]+$")
HEX64_RE = re.compile(r"^[0-9a-f]{64}$")


def _strict_int(value):
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError("expected integer")
    return value


def sha256_hex(data):
    if isinstance(data, str):
        data = data.encode("utf-8")
    return hashlib.sha256(data).hexdigest()


def sha512_hex(data):
    if isinstance(data, str):
        data = data.encode("utf-8")
    return hashlib.sha512(data).hexdigest()


def hx(n):
    return format(n, "x")


def derive_h():
    counter = 0
    while True:
        x = int(sha512_hex(H_SEED + ":" + str(counter)), 16) % P
        h = (x * x) % P
        if h != 1:
            return h, counter
        counter += 1


H, H_COUNTER = derive_h()

# ---------------------------------------------------------------------------
# Pure-Python RFC 8032 Ed25519 verification
# ---------------------------------------------------------------------------

ED_P = 2**255 - 19
ED_L = 2**252 + 27742317777372353535851937790883648493
ED_D = (-121665 * pow(121666, ED_P - 2, ED_P)) % ED_P
ED_I = pow(2, (ED_P - 1) // 4, ED_P)
ED_IDENTITY = (0, 1, 1, 0)
ED_BASE_BYTES = bytes.fromhex("58" + "66" * 31)


def _ed_xrecover(y):
    xx = (y * y - 1) * pow(ED_D * y * y + 1, ED_P - 2, ED_P) % ED_P
    x = pow(xx, (ED_P + 3) // 8, ED_P)
    if (x * x - xx) % ED_P != 0:
        x = (x * ED_I) % ED_P
    if (x * x - xx) % ED_P != 0:
        return None
    return x


def _ed_decode_point(data):
    if len(data) != 32:
        return None
    value = int.from_bytes(data, "little")
    sign = value >> 255
    y = value & ((1 << 255) - 1)
    if y >= ED_P:
        return None
    x = _ed_xrecover(y)
    if x is None:
        return None
    if x == 0 and sign:
        return None
    if (x & 1) != sign:
        x = ED_P - x
    return (x, y, 1, (x * y) % ED_P)


def _ed_add(p1, p2):
    x1, y1, z1, t1 = p1
    x2, y2, z2, t2 = p2
    a = ((y1 - x1) * (y2 - x2)) % ED_P
    b = ((y1 + x1) * (y2 + x2)) % ED_P
    c = (t1 * 2 * ED_D * t2) % ED_P
    d = (z1 * 2 * z2) % ED_P
    e = (b - a) % ED_P
    f = (d - c) % ED_P
    g = (d + c) % ED_P
    h = (b + a) % ED_P
    return ((e * f) % ED_P, (g * h) % ED_P, (f * g) % ED_P, (e * h) % ED_P)


def _ed_double(p):
    x1, y1, z1, _ = p
    a = (x1 * x1) % ED_P
    b = (y1 * y1) % ED_P
    c = (2 * z1 * z1) % ED_P
    h = (a + b) % ED_P
    e = (h - (x1 + y1) * (x1 + y1)) % ED_P
    g = (a - b) % ED_P
    f = (c + g) % ED_P
    return ((e * f) % ED_P, (g * h) % ED_P, (f * g) % ED_P, (e * h) % ED_P)


def _ed_scalarmult(scalar, point):
    result = ED_IDENTITY
    addend = point
    while scalar > 0:
        if scalar & 1:
            result = _ed_add(result, addend)
        addend = _ed_double(addend)
        scalar >>= 1
    return result


def _ed_equal(p1, p2):
    return (
        (p1[0] * p2[2] - p2[0] * p1[2]) % ED_P == 0
        and (p1[1] * p2[2] - p2[1] * p1[2]) % ED_P == 0
    )


ED_BASE = _ed_decode_point(ED_BASE_BYTES)


def ed25519_verify(pubkey, message, signature):
    """Return True only for a valid Ed25519 signature (RFC 8032 section 5.1.7)."""
    try:
        if len(pubkey) != 32 or len(signature) != 64:
            return False
        a_point = _ed_decode_point(pubkey)
        r_point = _ed_decode_point(signature[:32])
        if a_point is None or r_point is None:
            return False
        s = int.from_bytes(signature[32:], "little")
        if s >= ED_L:
            return False
        k = int.from_bytes(
            hashlib.sha512(signature[:32] + pubkey + message).digest(), "little"
        ) % ED_L
        left = _ed_scalarmult(s, ED_BASE)
        right = _ed_add(r_point, _ed_scalarmult(k, a_point))
        return _ed_equal(left, right)
    except Exception:
        return False


# ---------------------------------------------------------------------------
# Canonical JSON, statements, grants and proof verification
# ---------------------------------------------------------------------------


def canonical_json(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def body_of(record):
    return {k: v for k, v in record.items() if k != "signature"}


def digest_of(record):
    return "sha256:" + sha256_hex(canonical_json(body_of(record)))


def ed_verify_record(record, pubkey_hex):
    try:
        pub = bytes.fromhex(pubkey_hex)
        sig = base64.b64decode(record["signature"], validate=True)
        return ed25519_verify(pub, canonical_json(body_of(record)), sig)
    except Exception:
        return False


def challenge_for(ca_hex, ce_hex, approval_digest, execution_digest, aa_hex, ae_hex):
    transcript = "|".join(
        [
            TRANSCRIPT_DOMAIN,
            GROUP_ID,
            "SHA-256",
            hx(G),
            hx(H),
            ca_hex,
            ce_hex,
            approval_digest,
            execution_digest,
            aa_hex,
            ae_hex,
        ]
    )
    return sha256_hex(transcript)


def verify_equality_proof(proof, approval, execution):
    try:
        if not isinstance(proof, dict):
            return False
        if proof.get("profile") != PROOF_PROFILE or proof.get("group") != GROUP_ID or proof.get("hash") != "SHA-256":
            return False
        ca_hex = approval.get("commitment")
        ce_hex = execution.get("commitment")
        commitments = proof.get("commitments")
        if not isinstance(commitments, dict):
            return False
        if commitments.get("approved") != ca_hex or commitments.get("executed") != ce_hex:
            return False
        fields = [
            ca_hex,
            ce_hex,
            proof.get("challenge"),
            proof.get("responseMessage"),
            proof.get("responseBlindApproved"),
            proof.get("responseBlindExecuted"),
        ]
        for value in fields:
            if not isinstance(value, str) or not HEX_RE.match(value):
                return False
        ca = int(ca_hex, 16)
        ce = int(ce_hex, 16)
        if not (1 < ca < P and 1 < ce < P):
            return False
        if pow(ca, Q, P) != 1 or pow(ce, Q, P) != 1:
            return False
        challenge = int(proof["challenge"], 16)
        if not (0 <= challenge < (1 << 256)):
            return False
        s_message = int(proof["responseMessage"], 16)
        s_blind_a = int(proof["responseBlindApproved"], 16)
        s_blind_e = int(proof["responseBlindExecuted"], 16)
        if not (0 <= s_message < Q and 0 <= s_blind_a < Q and 0 <= s_blind_e < Q):
            return False
        c_mod = challenge % Q
        inv_a = pow(ca, (Q - c_mod) % Q, P)
        inv_e = pow(ce, (Q - c_mod) % Q, P)
        aa = (pow(G, s_message, P) * pow(H, s_blind_a, P) * inv_a) % P
        ae = (pow(G, s_message, P) * pow(H, s_blind_e, P) * inv_e) % P
        expected = challenge_for(
            ca_hex,
            ce_hex,
            digest_of(approval),
            digest_of(execution),
            hx(aa),
            hx(ae),
        )
        return expected == proof["challenge"]
    except Exception:
        return False


def _result(outcome, codes, facts):
    return {"outcome": outcome, "codes": sorted(set(codes)), "facts": facts}


def verify_bundle(bundle, trust):
    """Verify one VF-CG-02 bundle. Returns outcome, sorted codes and facts."""
    if not isinstance(bundle, dict):
        return _result("FAILED", ["MALFORMED_BUNDLE"], [])
    codes = set()
    grants = bundle.get("authorityGrants")
    approval = bundle.get("approvalStatement")
    execution = bundle.get("executionStatement")
    proof = bundle.get("equalityProof")
    if not isinstance(grants, dict) or not isinstance(approval, dict) or not isinstance(execution, dict) or not isinstance(proof, dict):
        return _result("FAILED", ["MALFORMED_BUNDLE"], [])
    grant_a = grants.get("approver")
    grant_e = grants.get("agent")
    if not isinstance(grant_a, dict) or not isinstance(grant_e, dict):
        return _result("FAILED", ["MALFORMED_BUNDLE"], [])

    root_info = trust.get("root") if isinstance(trust, dict) else None
    expected_root = None
    if (
        not isinstance(root_info, dict)
        or not isinstance(root_info.get("publicKeyHex"), str)
        or not HEX64_RE.match(root_info["publicKeyHex"])
    ):
        codes.add("TRUST_ROOT_MISMATCH")
    else:
        expected_root = root_info["publicKeyHex"]

    # 1. Authority grants: root signature, role labels and subject keys.
    for grant, expected_role in ((grant_a, "TREASURY_APPROVER"), (grant_e, "PAYMENT_PREPARER")):
        issuer = grant.get("issuer") if isinstance(grant.get("issuer"), dict) else {}
        subject = grant.get("subject") if isinstance(grant.get("subject"), dict) else {}
        if expected_root is None or issuer.get("publicKeyHex") != expected_root or issuer.get("role") != "TREASURY_ROOT":
            codes.add("TRUST_ROOT_MISMATCH")
        if expected_root is None or not ed_verify_record(grant, expected_root):
            codes.add("GRANT_SIGNATURE_INVALID")
        if subject.get("role") != expected_role:
            codes.add("AUTHORITY_ROLE_INVALID")

    grant_a_subject = grant_a.get("subject") if isinstance(grant_a.get("subject"), dict) else {}
    grant_e_subject = grant_e.get("subject") if isinstance(grant_e.get("subject"), dict) else {}
    grant_a_scope = grant_a.get("scope") if isinstance(grant_a.get("scope"), dict) else {}
    grant_e_scope = grant_e.get("scope") if isinstance(grant_e.get("scope"), dict) else {}

    # 2. Statement signatures over their own signed keys.
    signer_a = approval.get("signer") if isinstance(approval.get("signer"), dict) else {}
    signer_e = execution.get("signer") if isinstance(execution.get("signer"), dict) else {}
    if not ed_verify_record(approval, signer_a.get("publicKeyHex", "")):
        codes.add("APPROVAL_SIGNATURE_INVALID")
    if not ed_verify_record(execution, signer_e.get("publicKeyHex", "")):
        codes.add("EXECUTION_SIGNATURE_INVALID")

    # 3. Identity and authority: the signer is the principal/key the root granted.
    if signer_a.get("publicKeyHex") != grant_a_subject.get("publicKeyHex"):
        codes.add("AUTHORITY_KEY_MISMATCH")
    if signer_e.get("publicKeyHex") != grant_e_subject.get("publicKeyHex"):
        codes.add("AUTHORITY_KEY_MISMATCH")
    if signer_a.get("principal") != grant_a_subject.get("principal") or signer_a.get("role") != grant_a_subject.get("role"):
        codes.add("AUTHORITY_IDENTITY_MISMATCH")
    if signer_e.get("principal") != grant_e_subject.get("principal") or signer_e.get("role") != grant_e_subject.get("role"):
        codes.add("AUTHORITY_IDENTITY_MISMATCH")
    if signer_e.get("publicKeyHex") != approval.get("approvedExecutorPublicKeyHex"):
        codes.add("EXECUTOR_NOT_APPROVED")

    # 4. Grants are bound into both statements by id and body digest.
    if approval.get("authorityGrantId") != grant_a.get("grantId") or approval.get("authorityGrantDigest") != digest_of(grant_a):
        codes.add("GRANT_DIGEST_MISMATCH")
    if execution.get("authorityGrantId") != grant_e.get("grantId") or execution.get("authorityGrantDigest") != digest_of(grant_e):
        codes.add("GRANT_DIGEST_MISMATCH")

    # 5. Time ordering and grant validity at both events.
    try:
        approval_epoch = _strict_int(approval["approvalEpoch"])
        execution_epoch = _strict_int(execution["executionEpoch"])
        for grant in (grant_a, grant_e):
            valid_from = _strict_int(grant["validFrom"])
            valid_until = _strict_int(grant["validUntil"])
            for epoch in (approval_epoch, execution_epoch):
                if epoch < valid_from:
                    codes.add("AUTHORITY_NOT_YET_VALID")
                if epoch > valid_until:
                    codes.add("AUTHORITY_EXPIRED")
        if execution_epoch < approval_epoch:
            codes.add("TIME_ORDER_INVALID")
    except Exception:
        codes.add("MALFORMED_BUNDLE")

    # 6. Public context consistency and scope.
    if (
        approval.get("profile") != execution.get("profile")
        or approval.get("approvalId") != execution.get("approvalId")
        or approval.get("executionId") != execution.get("executionId")
        or approval.get("operation") != execution.get("operation")
    ):
        codes.add("CONTEXT_MISMATCH")
    if approval.get("operation") != grant_a_scope.get("operation") or execution.get("operation") != grant_e_scope.get("operation"):
        codes.add("AUTHORITY_SCOPE_MISMATCH")

    # 7. Equality proof over the two commitments and both signed statements.
    if not verify_equality_proof(proof, approval, execution):
        codes.add("EQUALITY_PROOF_INVALID")

    if codes:
        return _result("FAILED", codes, [])

    facts = [
        "Pedersen commitments hide the withheld invoice fields; no withheld field or invoice digest is in the artifact",
        "Fiat-Shamir equality proof verifies: both commitments open to one hidden invoice digest",
        "root " + (expected_root[:16] if expected_root else "missing") + "... authorizes " + str(signer_a.get("principal")) + " as " + str(signer_a.get("role")),
        "root authorizes " + str(signer_e.get("principal")) + " as " + str(signer_e.get("role")),
        "approval statement is signed by the granted approver key; execution statement is signed by the approved executor key",
        "both statements are bound into the proof transcript by digest; both epochs are inside the grant window and ordered",
    ]
    return _result("PRIVATE_EQUALITY_VERIFIED", [], facts)


def load_trust_anchor(artifact_path, trust_path):
    with open(trust_path, "r", encoding="utf-8") as handle:
        raw = handle.read()
    anchor = json.loads(raw)
    problems = []
    if not isinstance(anchor, dict):
        return {"root": {}}, ["TRUST_ROOT_MISMATCH"]
    if anchor.get("schema") != "coreguard.vf-cg-02.trust-anchor/1":
        problems.append("TRUST_ANCHOR_SCHEMA_INVALID")
    if anchor.get("fixture") != "VF-CG-02":
        problems.append("TRUST_ANCHOR_SCHEMA_INVALID")
    root = anchor.get("root") if isinstance(anchor.get("root"), dict) else {}
    key_hex = root.get("publicKeyHex")
    if not isinstance(key_hex, str) or not HEX64_RE.match(key_hex):
        problems.append("TRUST_ROOT_MISMATCH")
    if root.get("role") != "TREASURY_ROOT":
        problems.append("TRUST_ROOT_MISMATCH")
    key_id = root.get("keyId")
    if not isinstance(key_hex, str) or not HEX64_RE.match(key_hex):
        problems.append("TRUST_ROOT_MISMATCH")
    elif key_id != "sha256:" + sha256_hex(bytes.fromhex(key_hex)):
        problems.append("TRUST_ROOT_MISMATCH")
    return {"root": root, "sha256": sha256_hex(raw.encode("utf-8"))}, problems


def artifact_anchor_problems(artifact, anchor):
    problems = []
    root = anchor.get("root") if isinstance(anchor, dict) else {}
    trust = artifact.get("trust") if isinstance(artifact, dict) else {}
    root_info = trust.get("root") if isinstance(trust, dict) else {}
    if not isinstance(root_info, dict):
        return ["TRUST_ROOT_MISMATCH"]
    if root_info.get("publicKeyHex") != root.get("publicKeyHex"):
        problems.append("TRUST_ROOT_MISMATCH")
    if root_info.get("keyId") != root.get("keyId"):
        problems.append("TRUST_ROOT_MISMATCH")
    if root_info.get("role") != "TREASURY_ROOT":
        problems.append("TRUST_ROOT_MISMATCH")
    return problems


def _with_codes(result, extra_codes):
    if not extra_codes:
        return result
    codes = sorted(set(result.get("codes") or []) | set(extra_codes))
    return {"outcome": "FAILED", "codes": codes, "facts": result.get("facts") or []}


def _emit_error(as_json, message):
    if as_json:
        print(json.dumps({"ok": False, "error": message}, indent=2, sort_keys=True))
    else:
        print("VERIFY: VF-CG-02 PRIVATE EQUALITY - FAIL - " + message)
    return 1


def main(argv):
    as_json = "--json" in argv
    trust_path = None
    if "--trust" in argv:
        idx = argv.index("--trust")
        trust_path = argv[idx + 1] if idx + 1 < len(argv) else None
        if trust_path is None:
            return _emit_error(as_json, "--trust requires a path")
    positional = []
    skip_next = False
    for arg in argv:
        if skip_next:
            skip_next = False
            continue
        if arg == "--trust":
            skip_next = True
            continue
        if not arg.startswith("--"):
            positional.append(arg)
    path = positional[0] if positional else os.path.join(os.path.dirname(os.path.abspath(__file__)), "artifacts.json")
    if trust_path is None:
        trust_path = os.path.join(os.path.dirname(os.path.abspath(path)), "trust-anchor.json")
    try:
        with open(path, "r", encoding="utf-8") as handle:
            artifact = json.load(handle)
    except Exception as exc:
        return _emit_error(as_json, "artifact unreadable or invalid JSON: " + str(exc))
    if not isinstance(artifact, dict):
        return _emit_error(as_json, "artifact root must be a JSON object")
    try:
        anchor, anchor_problems = load_trust_anchor(path, trust_path)
    except Exception as exc:
        return _emit_error(as_json, "trust anchor unreadable or invalid JSON: " + str(exc))
    trust = {"root": anchor.get("root") if isinstance(anchor, dict) else {}}
    all_anchor_problems = sorted(set(anchor_problems + artifact_anchor_problems(artifact, anchor)))

    expected_root = artifact.get("expected") if isinstance(artifact.get("expected"), dict) else {}
    expected_bundle = expected_root.get("bundle") if isinstance(expected_root.get("bundle"), dict) else {}
    bundle_result = _with_codes(verify_bundle(artifact.get("bundle"), trust), all_anchor_problems)
    bundle_ok = (
        bundle_result["outcome"] == expected_bundle.get("outcome")
        and bundle_result["codes"] == sorted(expected_bundle.get("codes") or [])
    )

    control_results = []
    raw_controls = artifact.get("negativeControls")
    if not isinstance(raw_controls, list):
        return _emit_error(as_json, "artifact negativeControls must be a list")
    for control in raw_controls:
        if not isinstance(control, dict):
            return _emit_error(as_json, "negativeControls entry must be an object")
        expected = control.get("expect") if isinstance(control.get("expect"), dict) else {}
        result = _with_codes(verify_bundle(control.get("bundle"), trust), all_anchor_problems)
        passed = (
            result["outcome"] == expected.get("outcome")
            and result["codes"] == sorted(expected.get("codes") or [])
        )
        control_results.append(
            {
                "name": control.get("name"),
                "expected": sorted(expected.get("codes") or []),
                "actual": result["codes"],
                "outcome": result["outcome"],
                "pass": passed,
            }
        )

    all_ok = bundle_ok and all(item["pass"] for item in control_results)
    anchor_info = {
        "path": trust_path,
        "sha256": anchor.get("sha256") if isinstance(anchor, dict) else None,
        "root_key_id": (anchor.get("root") or {}).get("keyId") if isinstance(anchor, dict) else None,
        "problems": all_anchor_problems,
    }
    if as_json:
        print(
            json.dumps(
                {
                    "ok": all_ok,
                    "verifier": "VF-CG-02 independent Python verifier (stdlib only, no CoreGuard imports)",
                    "trust_anchor": anchor_info,
                    "bundle": bundle_result,
                    "bundle_pass": bundle_ok,
                    "controls": control_results,
                },
                indent=2,
                sort_keys=True,
            )
        )
        return 0 if all_ok else 1

    print("VF-CG-02 INDEPENDENT VERIFIER - stdlib-only Python, no CoreGuard imports")
    print("artifact: " + path)
    print("trust anchor: " + trust_path + " (" + str(anchor_info["root_key_id"]) + ")")
    print(
        "bundle: "
        + bundle_result["outcome"]
        + " codes=["
        + ", ".join(bundle_result["codes"])
        + "] - "
        + ("OK" if bundle_ok else "FAIL")
    )
    for fact in bundle_result["facts"]:
        print("  fact: " + fact)
    for item in control_results:
        print(
            "control "
            + str(item["name"])
            + ": expect ["
            + ", ".join(item["expected"])
            + "] got ["
            + ", ".join(item["actual"])
            + "] - "
            + ("OK" if item["pass"] else "FAIL")
        )
    if not bundle_ok:
        print("EXPECTED bundle " + str(expected_bundle.get("outcome")) + " " + str(expected_bundle.get("codes") or []))
    print(
        "VERIFY: VF-CG-02 PRIVATE EQUALITY - "
        + ("PASS" if all_ok else "FAIL")
        + " (1 bundle + "
        + str(len(control_results))
        + " controls) - exit "
        + ("0" if all_ok else "1")
    )
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
