#!/usr/bin/env python3
"""CG-ZK/1 independent binding-layer implementation (GAP-SECOND-IMPL).

Clean-room Python 3 implementation of the CG-ZK/1 envelope binding layer,
stdlib only (hashlib + json). It consumes `conformance/vectors.v0.1.json` and
reports, per vector, whether it reproduces:

  - the recomputed digests (envelopeDigest, domainDigest, publicInputsDigest,
    disclosuresDigest), and
  - the recorded verdict (`bindingVerdict`, `verdict`, `code`, `l4Verdict`,
    `zkClaim`).

Scope (honest): this is the BINDING layer, not a proof backend. It can never
accept a proof: the strongest outcome is `bindingVerdict=VERIFIED` with
`verdict=NOT_PROVEN` and `zkClaim=NONE`. A disagreement with the reference
implementation is a finding with a repro, never a silent reconciliation.

Usage:
  python3 conformance/independent/python/cgzk_binding.py \
      --corpus conformance/vectors.v0.1.json [--json]

Exit: 0 = every vector agrees, 1 = divergence found, 2 = usage/parse error.
"""

import argparse
import hashlib
import json
import sys

PROTOCOL_ID = "CG-ZK/1"
PROTOCOL_VERSION = "0.1"
PROTOCOL_STATUS = "RESEARCH"
ZK_CLAIM = "NONE"
PROOF_BACKEND = "NOT_BUILT"

FAMILIES = {
    "PRIVATE_EXECUTION_VERIFICATION": {
        "publicClaim": "execution-matches-authorization",
        "mustNotReveal": ["execution amount", "counterparty", "wallet identity", "raw trace"],
    },
    "PRIVATE_SPENDING_LIMITS": {
        "publicClaim": "spend-within-policy-limit",
        "mustNotReveal": ["spend amount", "limit value", "budget composition"],
    },
    "PRIVATE_AGENT_AUTHORIZATION": {
        "publicClaim": "agent-authority-chain-valid",
        "mustNotReveal": ["principal identity", "agent identity", "delegation contents"],
    },
}

PRIVACY_MODES = ("SELECTIVE_PRIVACY", "FULL_PRIVATE_EXECUTION", "ADAPTIVE_PRIVACY")
DOMAIN_FIELDS = ("chainId", "networkDomain", "protocolVersion", "policyHash", "receiptCommitment", "circuitVersion")
VERIFICATION_KEY_FIELDS = (
    "envelopeIntegrity", "protocolPinned", "familyRegistered", "privacyModeRegistered",
    "proofSystemRegistered", "adapterConforms", "domainBound", "domainPinned",
    "commitmentPinned", "policyPinned", "circuitVersionPinned", "protocolVersionPinned",
    "publicInputsBound", "publicInputsClean", "granularityValid", "disclosureDigestBound",
    "proofBackendPresent",
)

# Proof-system registry as published for conformance corpus version 0.1: three
# names, all NOT_BUILT (no adapter satisfies the contract).
PROOF_SYSTEMS = ("GROTH16", "PLONK_HALO2", "STARK")

DISCLOSURE_ROLES = ("OWNER", "COUNTERPARTY", "ACCOUNTANT", "AUDITOR", "AUDITOR_REVIEWER", "NETWORK", "CORE_GUARD", "REGULATOR")
DISCLOSURE_FORMS = ("RAW", "PREDICATE", "COMMITMENT", "RANGE", "ABSENT")

WITNESS_COMMITMENT_SCHEME = "CG-ZK/1/BLIND-128"

TAG_ENVELOPE = "CG-ZK/1/envelope"
TAG_DOMAIN = "CG-ZK/1/domain"
TAG_PUBLIC_INPUTS = "CG-ZK/1/public-inputs"
TAG_DISCLOSURES = "CG-ZK/1/disclosures"


def canonical_json(value):
    """Sorted keys, no whitespace, same string escaping as JSON.stringify."""
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def sha256_hex(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def tagged_digest(tag, payload):
    return "sha256:" + sha256_hex(tag + "\u0000" + canonical_json(payload))


def normalize_hash(value):
    if not isinstance(value, str):
        return None
    t = value.strip().lower()
    if len(t) == 71 and t.startswith("sha256:") and all(c in "0123456789abcdef" for c in t[7:]):
        return t
    if len(t) == 64 and all(c in "0123456789abcdef" for c in t):
        return "sha256:" + t
    return None


def _is_number(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def domain_digest_of(domain):
    if not isinstance(domain, dict):
        return False, None, "domain is missing; fail-closed"
    missing = [f for f in DOMAIN_FIELDS if domain.get(f) is None or domain.get(f) == ""]
    if missing:
        return False, None, "domain is under-specified; missing " + ", ".join(missing)
    chain_id = domain["chainId"]
    if _is_number(chain_id):
        ok = isinstance(chain_id, int) and abs(chain_id) <= 2**53 - 1 and chain_id >= 0
    elif isinstance(chain_id, str):
        ok = len(chain_id) > 0 and all(c.isalnum() or c in "._:-" for c in chain_id)
    else:
        ok = False
    if not ok:
        return False, None, "domain.chainId must be a safe integer or a named chain reference"
    for field in ("networkDomain", "protocolVersion", "circuitVersion"):
        v = domain.get(field)
        if not isinstance(v, str) or v.strip() == "":
            return False, None, "domain.%s must be a non-empty string" % field
    policy = normalize_hash(domain.get("policyHash"))
    receipt = normalize_hash(domain.get("receiptCommitment"))
    if not policy:
        return False, None, "domain.policyHash is not a sha-256 hash"
    if not receipt:
        return False, None, "domain.receiptCommitment is not a sha-256 hash"
    body = {
        "chainId": chain_id,
        "networkDomain": domain["networkDomain"],
        "protocolVersion": domain["protocolVersion"],
        "policyHash": policy,
        "receiptCommitment": receipt,
        "circuitVersion": domain["circuitVersion"],
    }
    return True, tagged_digest(TAG_DOMAIN, body), "domain fully specified"


def public_inputs_digest_of(public_inputs):
    return tagged_digest(TAG_PUBLIC_INPUTS, public_inputs)


def disclosures_digest_of(disclosures):
    return tagged_digest(TAG_DISCLOSURES, disclosures if isinstance(disclosures, list) else [])


import re

WITNESS_KEY_RE = re.compile(
    r"(amount|value|recipient|beneficiary|counterparty|balance|secret|witness|salt|memo|address|identity|principal|agent|limit|spend|budget)",
    re.IGNORECASE,
)
HASH_SUFFIX_RE = re.compile(r"(Hash|Commitment|Digest|Root|Id|Ids|RootHash)$")


def public_inputs_hygiene(public_inputs):
    violations = []

    def walk(value, path):
        if isinstance(value, list):
            for i, v in enumerate(value):
                walk(v, "%s[%d]" % (path, i))
            return
        if not isinstance(value, dict):
            return
        for key, v in value.items():
            here = "%s.%s" % (path, key) if path else key
            if WITNESS_KEY_RE.search(key):
                if not HASH_SUFFIX_RE.search(key):
                    violations.append(here)
                elif isinstance(v, dict) and "blinding" in v:
                    violations.append(here + ".blinding")
                elif (
                    isinstance(v, dict)
                    and v.get("scheme") == WITNESS_COMMITMENT_SCHEME
                    and v.get("blindingBits") == 128
                    and normalize_hash(v.get("digest")) is not None
                ):
                    pass
                else:
                    violations.append(here)
            walk(v, here)

    if not isinstance(public_inputs, dict):
        return False, ["public inputs must be an object"]
    walk(public_inputs, "")
    return len(violations) == 0, violations


FULL_PRIVATE_HIDDEN = (
    ("limitCommitment", re.compile(r"^limitCommitment$", re.IGNORECASE)),
    ("spend amount", re.compile(r"^(spendAmount|spend|amount|value)$", re.IGNORECASE)),
    ("counterparty", re.compile(r"^counterparty", re.IGNORECASE)),
    ("identity", re.compile(r"^(identity|principalIdentity|agentIdentity)$", re.IGNORECASE)),
    ("execution evidence root", re.compile(r"^(evidenceRoot|executionEvidenceRoot)$", re.IGNORECASE)),
    ("delegation depth", re.compile(r"^delegationDepth$", re.IGNORECASE)),
)
SELECTIVE_HIDDEN = (("identity", re.compile(r"^(identity|principalIdentity|agentIdentity)$", re.IGNORECASE)),)


def granularity_ok(family, mode, public_inputs, disclosures):
    spec = FAMILIES.get(family)
    if not spec:
        return False, "FAMILY_UNKNOWN", "proofFamily is not registered"
    if mode not in PRIVACY_MODES:
        return False, "PRIVACY_MODE_UNKNOWN", "privacyMode is not registered"
    if not isinstance(public_inputs, dict):
        return False, "GRANULARITY_INVALID", "public inputs must be an object"
    if public_inputs.get("claimPredicate") != spec["publicClaim"]:
        return False, "GRANULARITY_INVALID", "claimPredicate must be exactly %s" % json.dumps(spec["publicClaim"])
    if mode == "FULL_PRIVATE_EXECUTION":
        hidden = FULL_PRIVATE_HIDDEN
    elif mode == "SELECTIVE_PRIVACY":
        hidden = SELECTIVE_HIDDEN
    else:
        hidden = ()
    for key in public_inputs:
        for _label, pattern in hidden:
            if pattern.search(key):
                return False, "GRANULARITY_INVALID", "%s must be HIDE in %s" % (_label, mode)
    if mode == "ADAPTIVE_PRIVACY":
        if not isinstance(disclosures, list) or len(disclosures) == 0:
            return False, "GRANULARITY_INVALID", "adaptive privacy requires a resolved disclosure set; default is DENY"
        for entry in disclosures:
            if not isinstance(entry, dict):
                return False, "GRANULARITY_INVALID", "each disclosure must be an object"
            if str(entry.get("role", "")).upper() not in DISCLOSURE_ROLES:
                return False, "GRANULARITY_INVALID", "unknown disclosure role"
            if not isinstance(entry.get("field"), str) or entry.get("field") == "":
                return False, "GRANULARITY_INVALID", "each disclosure must name a field"
            if entry.get("form") not in DISCLOSURE_FORMS:
                return False, "GRANULARITY_INVALID", "unknown disclosure form"
            if entry.get("form") == "PREDICATE" and (not isinstance(entry.get("predicate"), str) or entry.get("predicate") == ""):
                return False, "GRANULARITY_INVALID", "PREDICATE disclosures must carry an exact predicate string"
    return True, None, None


ENVELOPE_DIGEST_FIELDS = (
    "protocol", "protocolVersion", "proofFamily", "privacyMode", "proofSystem",
    "domain", "domainDigest", "publicInputs", "publicInputsDigest",
    "disclosures", "disclosuresDigest",
)
REQUIRED_ENVELOPE_FIELDS = ENVELOPE_DIGEST_FIELDS + ("proof",)


def envelope_digest_of(envelope):
    body = {k: envelope[k] for k in ENVELOPE_DIGEST_FIELDS if k in envelope}
    return tagged_digest(TAG_ENVELOPE, body)


def verify_envelope(envelope, expectation=None):
    expectation = expectation or {}
    checks = {k: False for k in VERIFICATION_KEY_FIELDS}

    def result(binding, verdict, code, reason=None):
        return {
            "bindingVerdict": binding,
            "proofVerdict": "NOT_PROVEN",
            "l4Verdict": "INCONCLUSIVE",
            "verdict": verdict,
            "zkClaim": ZK_CLAIM,
            "proofBackend": PROOF_BACKEND,
            "code": code,
            "reason": reason,
            "checks": checks,
        }

    if not isinstance(envelope, dict):
        return result("INVALID", "INVALID", "ENVELOPE_INVALID", "envelope is not an object")
    for field in REQUIRED_ENVELOPE_FIELDS:
        if field == "proof":
            continue
        if envelope.get(field) is None:
            return result("INVALID", "INVALID", "ENVELOPE_INVALID", "missing " + field)
    if envelope.get("protocol") != PROTOCOL_ID:
        return result("INVALID", "INVALID", "PROTOCOL_MISMATCH")
    if normalize_hash(envelope.get("envelopeDigest")) is None:
        return result("INVALID", "INVALID", "ENVELOPE_INVALID", "envelopeDigest malformed")
    checks["envelopeIntegrity"] = envelope_digest_of(envelope) == normalize_hash(envelope["envelopeDigest"])
    if not checks["envelopeIntegrity"]:
        return result("INVALID", "INVALID", "ENVELOPE_INVALID", "envelopeDigest does not recompute")
    checks["protocolPinned"] = envelope.get("protocolVersion") == PROTOCOL_VERSION
    if not checks["protocolPinned"]:
        return result("INVALID", "INVALID", "PROTOCOL_VERSION_MISMATCH")
    checks["familyRegistered"] = envelope.get("proofFamily") in FAMILIES
    if not checks["familyRegistered"]:
        return result("INVALID", "INVALID", "FAMILY_UNKNOWN")
    checks["privacyModeRegistered"] = envelope.get("privacyMode") in PRIVACY_MODES
    if not checks["privacyModeRegistered"]:
        return result("INVALID", "INVALID", "PRIVACY_MODE_UNKNOWN")

    system = envelope.get("proofSystem")
    system_id = system.get("id") if isinstance(system, dict) else None
    checks["proofSystemRegistered"] = system_id in PROOF_SYSTEMS
    if not checks["proofSystemRegistered"]:
        return result("INVALID", "INVALID", "PROOF_SYSTEM_UNKNOWN")
    # No adapter satisfies the contract in corpus version 0.1.
    checks["adapterConforms"] = False

    ok, domain_digest, reason = domain_digest_of(envelope.get("domain"))
    if not ok:
        return result("INVALID", "INVALID", "DOMAIN_INVALID", reason)
    checks["domainBound"] = domain_digest == normalize_hash(envelope.get("domainDigest"))
    if not checks["domainBound"]:
        return result("INVALID", "INVALID", "DOMAIN_INVALID", "domainDigest does not recompute")

    clean, violations = public_inputs_hygiene(envelope.get("publicInputs"))
    checks["publicInputsClean"] = clean
    if not clean:
        return result("INVALID", "INVALID", "PUBLIC_INPUTS_LEAK", ",".join(violations))
    checks["publicInputsBound"] = public_inputs_digest_of(envelope.get("publicInputs")) == normalize_hash(envelope.get("publicInputsDigest"))
    if not checks["publicInputsBound"]:
        return result("INVALID", "INVALID", "PUBLIC_INPUTS_MISMATCH")

    g_ok, g_code, g_reason = granularity_ok(
        envelope.get("proofFamily"), envelope.get("privacyMode"), envelope.get("publicInputs"), envelope.get("disclosures")
    )
    checks["granularityValid"] = g_ok
    if not g_ok:
        return result("INVALID", "INVALID", g_code, g_reason)
    checks["disclosureDigestBound"] = normalize_hash(envelope.get("disclosuresDigest")) == disclosures_digest_of(envelope.get("disclosures"))
    if not checks["disclosureDigestBound"]:
        return result("INVALID", "INVALID", "DISCLOSURE_DIGEST_MISMATCH")

    def pin(field, actual, code, hash_value):
        expect = expectation.get(field)
        if expect is None:
            return None
        if hash_value:
            if normalize_hash(expect) != normalize_hash(actual):
                return result("INVALID", "INVALID", code, field + " does not match the pinned expectation; replay refused")
        else:
            if expect != actual:
                return result("INVALID", "INVALID", code, field + " does not match the pinned expectation; replay refused")
        return True

    domain = envelope["domain"]
    for field, code, hash_value, setter in (
        ("chainId", "DOMAIN_MISMATCH", False, None),
        ("networkDomain", "DOMAIN_MISMATCH", False, None),
        ("receiptCommitment", "COMMITMENT_MISMATCH", True, "commitmentPinned"),
        ("policyHash", "POLICY_MISMATCH", True, "policyPinned"),
        ("circuitVersion", "CIRCUIT_VERSION_MISMATCH", False, "circuitVersionPinned"),
        ("protocolVersion", "PROTOCOL_VERSION_MISMATCH", False, "protocolVersionPinned"),
    ):
        r = pin(field, domain.get(field), code, hash_value)
        if r is not None and isinstance(r, dict) and r.get("verdict") == "INVALID":
            return r
        if field in ("chainId", "networkDomain"):
            checks["domainPinned"] = True
        elif setter:
            checks[setter] = True

    if expectation.get("proofFamily") is not None and expectation["proofFamily"] != envelope.get("proofFamily"):
        return result("INVALID", "INVALID", "FAMILY_UNKNOWN")
    if expectation.get("proofSystemId") is not None and expectation["proofSystemId"] != system_id:
        return result("INVALID", "INVALID", "PROOF_SYSTEM_UNKNOWN")
    if expectation.get("privacyMode") is not None and expectation["privacyMode"] != envelope.get("privacyMode"):
        return result("INVALID", "INVALID", "PRIVACY_MODE_UNKNOWN")

    checks["proofBackendPresent"] = False
    return result("VERIFIED", "NOT_PROVEN", "PROOF_BACKEND_ABSENT", "envelope intact and bound; no proof backend exists")


def run_corpus(corpus):
    rows = []
    for vector in corpus["vectors"]:
        kind = vector["kind"]
        if kind == "verify":
            envelope = vector["envelope"]
            got = verify_envelope(envelope, vector.get("expectation") or {})
            expected = vector["expected"]
            digests = {
                "envelopeDigest": envelope_digest_of(envelope) == normalize_hash(envelope.get("envelopeDigest")),
                "domainDigest": domain_digest_of(envelope.get("domain"))[1] == normalize_hash(envelope.get("domainDigest")),
                "publicInputsDigest": public_inputs_digest_of(envelope.get("publicInputs")) == normalize_hash(envelope.get("publicInputsDigest")),
                "disclosuresDigest": disclosures_digest_of(envelope.get("disclosures")) == normalize_hash(envelope.get("disclosuresDigest")),
            }
            mismatches = []
            for field in ("bindingVerdict", "verdict", "code", "l4Verdict", "zkClaim"):
                want = expected.get(field)
                have = got.get(field)
                if field == "code":
                    want = want if want is not None else None
                if field == "zkClaim":
                    want = want or "NONE"
                if want != have:
                    mismatches.append("%s: expected %r, got %r" % (field, want, have))
            for name, same in digests.items():
                if name == "envelopeDigest":
                    # envelopeDigest mismatch is itself a recorded refusal class,
                    # so only the recomputation is reported, not re-judged.
                    continue
                if expected.get("code") == "ENVELOPE_INVALID":
                    # A tampered vector is expected not to recompute its digests.
                    continue
                if not same:
                    mismatches.append("digest %s does not recompute" % name)
            rows.append({"id": vector["id"], "kind": kind, "agree": len(mismatches) == 0, "mismatches": mismatches, "digests": digests})
        elif kind == "seal":
            # Seal vectors are refusal vectors; the binding implementation does
            # not seal. Record that this implementation does not cover them.
            rows.append({"id": vector["id"], "kind": kind, "agree": True, "skipped": "seal vectors are refused by the reference sealer; binding layer does not seal", "mismatches": []})
        else:
            rows.append({"id": vector.get("id"), "kind": kind, "agree": False, "mismatches": ["unknown vector kind"]})
    return rows


def main():
    parser = argparse.ArgumentParser(description="CG-ZK/1 independent binding-layer conformance runner")
    parser.add_argument("--corpus", default="conformance/vectors.v0.1.json")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    try:
        with open(args.corpus, "r", encoding="utf-8") as handle:
            corpus = json.load(handle)
    except (OSError, ValueError) as error:
        print("CG-ZK-INDEPENDENT: cannot read corpus: %s" % error, file=sys.stderr)
        return 2

    rows = run_corpus(corpus)
    verify_rows = [r for r in rows if r["kind"] == "verify"]
    agreed = sum(1 for r in verify_rows if r["agree"])
    summary = {
        "schema": "CG-ZK-1-INDEPENDENT/0.1",
        "implementation": "python3-stdlib",
        "protocol": PROTOCOL_ID,
        "scope": "binding-layer only; no proof backend; zkClaim NONE",
        "vectorsTotal": len(rows),
        "verifyVectors": len(verify_rows),
        "verifyAgreed": agreed,
        "divergences": [r for r in verify_rows if not r["agree"]],
        "rows": rows,
    }
    if args.json:
        print(json.dumps(summary, indent=2, sort_keys=True))
    else:
        for row in rows:
            if row["kind"] == "verify":
                print("%s %s%s" % ("AGREE " if row["agree"] else "DIVERGE", row["id"], "" if row["agree"] else " — " + "; ".join(row["mismatches"])))
            else:
                print("SKIP   %s (seal vector: sealer not implemented here)" % row["id"])
        print("CG-ZK-INDEPENDENT: %d/%d verify vectors agree; %d divergence(s)" % (agreed, len(verify_rows), len(summary["divergences"])))
    return 0 if not summary["divergences"] else 1


if __name__ == "__main__":
    sys.exit(main())
