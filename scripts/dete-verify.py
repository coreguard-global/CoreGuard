#!/usr/bin/env python3
"""DETE/1 independent verifier (second implementation path, stdlib only).

Usage: python3 scripts/dete-verify.py <ledger.jsonl>
Recomputes the hash chain from scratch (own canonical JSON), validates
state transitions, and classifies every op. Exit 0 = chain+transitions
valid; 1 = violations found (named); 2 = usage/IO error.
Shares NO code with dete.mjs. Canonical rule duplicated by specification:
sorted keys (code-point), no whitespace, domain prefix line format:
  sha256(DOMAIN + "\\n" + seq + "\\n" + type + "\\n" + prevHash + "\\n" + canonical(body))
body = {opKey, fingerprint, decision, outcome, state}
"""
import hashlib
import json
import sys

DOMAIN = "coreguard-dete/1"
TRANSITIONS = {
    "CREATED": ["AUTHORIZED", "FAILED"],
    "AUTHORIZED": ["RESERVED", "FAILED"],
    "RESERVED": ["EXECUTING", "FAILED", "EXECUTED", "UNKNOWN", "RECONCILED"],
    "EXECUTING": ["EXECUTED", "FAILED", "UNKNOWN", "RECONCILED"],
    "UNKNOWN": ["RECONCILE_REQUIRED", "RECONCILED"],
    "RECONCILE_REQUIRED": ["RECONCILED"],
    "EXECUTED": [],
    "FAILED": [],
    "RECONCILED": [],
}


def canonical(v):
    return json.dumps(v, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def main():
    if len(sys.argv) != 2:
        print("usage: dete-verify.py <ledger.jsonl>", file=sys.stderr)
        return 2
    try:
        with open(sys.argv[1], encoding="utf-8") as fh:
            lines = fh.read().splitlines()
    except OSError as e:
        print(f"DETE-VERIFY-PY: ERROR {e}", file=sys.stderr)
        return 2
    problems = []
    prev = "GENESIS"
    states = {}
    last_epoch = None
    for i, line in enumerate(lines):
        if not line.strip():
            continue
        try:
            r = json.loads(line)
        except json.JSONDecodeError as e:
            problems.append(f"line {i+1}: malformed JSON ({e.msg})")
            continue
        body = {
            "opKey": r.get("opKey"), "fingerprint": r.get("fingerprint"),
            "decision": r.get("decision"), "outcome": r.get("outcome"), "state": r.get("state"),
            "epoch": r.get("epoch"), "holderToken": r.get("holderToken"),
        }
        # Fencing checks (Phase 2.2): epochs must be non-decreasing along the
        # chain; a record with an epoch lower than a previous record's was
        # written by a displaced owner (stale-owner write).
        ep = r.get("epoch")
        if ep is not None:
            if last_epoch is not None and ep < last_epoch:
                problems.append(f"seq {r.get('seq')}: stale-owner write (epoch {ep} < {last_epoch})")
            last_epoch = ep if last_epoch is None else max(last_epoch, ep)
        expect = "sha256:" + hashlib.sha256(
            f"{DOMAIN}\n{r.get('seq')}\n{r.get('type')}\n{prev}\n{canonical(body)}".encode("utf-8")
        ).hexdigest()
        if r.get("seq") != i + 1 or r.get("prevHash") != prev or r.get("hash") != expect:
            problems.append(f"seq {r.get('seq')}: hash-chain mismatch")
        cur = states.get(r.get("opKey"))
        nxt = r.get("state")
        # Reservation uniqueness: a second reserve record for the same key
        # is a protocol violation regardless of fingerprint.
        if r.get("type") == "reserve" and cur is not None:
            problems.append(f"seq {r.get('seq')}: duplicate reservation for {r.get('opKey')}")
        if cur is not None and nxt not in TRANSITIONS.get(cur, []):
            problems.append(f"seq {r.get('seq')}: illegal transition {cur} -> {nxt}")
        states[r.get("opKey")] = nxt
        prev = r.get("hash") or prev
    summary = {}
    for op, st in states.items():
        summary.setdefault(str(st), []).append(op)
    print(json.dumps({"ok": not problems, "problems": problems, "ops": len(states),
                      "byState": {k: len(v) for k, v in sorted(summary.items())}}, indent=2))
    return 0 if not problems else 1


if __name__ == "__main__":
    raise SystemExit(main())
