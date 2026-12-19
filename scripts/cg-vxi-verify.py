#!/usr/bin/env python3
"""CG-VXI independent verifier (second implementation path, stdlib only).

Usage: python3 scripts/cg-vxi-verify.py <sealed.json> <receipt.json>
Recomputes the domain-separated binding digest with an independent
canonical-JSON implementation (sorted keys, separators=(',',':')) and
cross-checks receipt identity. Exit 0 = binding holds; 1 = refusal with
named problems; 2 = usage/IO error. Shares no code with cg-vxi.mjs.
Note: Python json string escaping differs from JS JSON.stringify for
non-ASCII/control characters; bindings over such values may legitimately
refuse here (fail-closed direction) — documented common-mode caveat.
"""
import hashlib
import json
import sys


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def main():
    if len(sys.argv) != 3:
        print("usage: cg-vxi-verify.py <sealed.json> <receipt.json>", file=sys.stderr)
        return 2
    try:
        with open(sys.argv[1], encoding="utf-8") as fh:
            sealed = json.load(fh)
        with open(sys.argv[2], encoding="utf-8") as fh:
            receipt = json.load(fh)
    except (OSError, json.JSONDecodeError) as error:
        print(f"CG-VXI-VERIFY-PY: ERROR {error}", file=sys.stderr)
        return 2
    problems = []
    if sealed.get("domain") != "coreguard-cg-vxi/1" or sealed.get("v") != 1:
        problems.append("domain/version mismatch")
    if sealed.get("aer1ReceiptId") != receipt.get("id"):
        problems.append("receipt id mismatch")
    if sealed.get("aer1OutputHash") != receipt.get("output_hash"):
        problems.append("output_hash mismatch")
    if sealed.get("aer1ProvenanceClass") != receipt.get("provenance_class"):
        problems.append("provenance_class mismatch")
    body = {k: v for k, v in sealed.items() if k != "bindingDigest"}
    recomputed = "sha256:" + hashlib.sha256(
        f"coreguard-cg-vxi/1\n{canonical(body)}".encode("utf-8")
    ).hexdigest()
    if sealed.get("bindingDigest") != recomputed:
        problems.append("binding digest mismatch (record was altered after sealing)")
    if sealed.get("outcome") == "unknown" and sealed.get("state") != "reconcile_required":
        problems.append("unknown outcome must seal as reconcile_required")
    if sealed.get("state") == "executed_bound" and not (
        sealed.get("decision") == "ALLOW" and sealed.get("outcome") == "executed"
    ):
        problems.append("executed_bound requires ALLOW + executed")
    print(json.dumps({"ok": not problems, "problems": problems}, indent=2))
    return 0 if not problems else 1


if __name__ == "__main__":
    raise SystemExit(main())
