#!/usr/bin/env python3
"""Build the CoreGuard hardening vectors (v7-v18) for the AER-1
approval-binding profile.

v1-v6 are the upstream profile vectors from Brennan Zambo's pack and are
reproduced byte-for-byte by build_vectors.py. These additional vectors pin
the fail-closed checks added in check_chain.py. Every record is a synthetic
fixture labelled as such; none is a production receipt.

Run: python3 build_hardening_vectors.py
"""
import base64
import hashlib
import json
import pathlib

ROOT = pathlib.Path(__file__).parent / "vectors"
NOTE = ("CoreGuard hardening vector for the AER-1 approval-binding profile. "
        "Synthetic fixture record, not a production receipt.")
TOOL_CALL = {"name": "live_price", "arguments": {"symbol": "BTC"}}
RESULT = {"symbol": "BTC", "price_usd": "48229.65", "currency": "USD"}


def canon(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def digest(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def cite(rec):
    return {"id": rec["id"], "output_hash": rec["output_hash"]}


def uid(block, n):
    return f"{block:08d}-0000-4000-8000-{n:012d}"


def make_record(rid, tool, created_at, provenance_class, payload, note, raw=None):
    payload_bytes = raw if raw is not None else canon(payload)
    meta = {"created_at": created_at, "id": rid, "provenance_class": provenance_class, "tool": tool}
    return {
        "id": rid,
        "receipt_schema_version": "0.4",
        "receipt_type": "execution",
        "tool": tool,
        "created_at": created_at,
        "provenance_class": provenance_class,
        "hash_algorithm": "sha256",
        "canonical_bytes": base64.b64encode(payload_bytes).decode("ascii"),
        "canonical_byte_length": len(payload_bytes),
        "output_hash": digest(payload_bytes),
        "input_hash": digest(canon(payload["inputs"])),
        "metadata_hash": digest(canon(meta)),
        "metadata_layout": "canonical JSON (sorted keys, compact) of {created_at, id, provenance_class, tool}",
        "verification_status": "not_verified",
        "vector_note": note,
    }


def offer(block, ts, job, tool_call=None, to="agent:bravo"):
    tc = tool_call or TOOL_CALL
    payload = {
        "tool": "propose_handover",
        "inputs": {"to": to, "job_id": job, "tool_call": tc,
                   "terms": {"expires_at": "2026-12-30T18:00:00Z"}},
        "outputs": {"state": "offered", "job_id": job},
    }
    return make_record(uid(block, 1), {"name": "propose_handover", "version": "profile-1", "scope": "handover"},
                       ts, "EXECUTED BY ALPHA", payload, NOTE)


def acceptance(block, ts, job, off, verdict, reason=None, responder="agent:bravo",
               executor=None, cite_override=None, raw=None):
    c = cite_override or cite(off)
    outputs = {"verdict": verdict, "offer": c, "job_id": job}
    if reason is not None:
        outputs["reason"] = reason
    if executor is not None:
        outputs["executor"] = executor
    payload = {"tool": "respond_handover",
               "inputs": {"offer": c, "responder": responder},
               "outputs": outputs}
    return make_record(uid(block, 2), {"name": "respond_handover", "version": "profile-1", "scope": "handover"},
                       ts, "EXECUTED BY BRAVO", payload, NOTE, raw=raw)


def execution(block, ts, job, acc, tool_call=None, executor="agent:bravo", result=None,
              cite_override=None):
    tc = tool_call or TOOL_CALL
    payload = {"tool": tc["name"],
               "inputs": {"acceptance": cite_override or cite(acc), "executor": executor, "tool_call": tc},
               "outputs": {"result": result or RESULT, "job_id": job}}
    return make_record(uid(block, 3), {"name": tc["name"], "version": "vector-1", "scope": "work"},
                       ts, "EXECUTED BY BRAVO", payload, NOTE)


def packet(block, ts, job, off, acc, exe, delivered_result=None, chain="complete"):
    result = delivered_result if delivered_result is not None else json.loads(
        base64.b64decode(exe["canonical_bytes"]))["outputs"]["result"]
    payload = {"tool": "handover",
               "inputs": {"offer": cite(off), "acceptance": cite(acc),
                          "execution_receipt": cite(exe), "job_id": job},
               "outputs": {"delivered": {"job_id": job, "result": result}, "chain": chain}}
    return make_record(uid(block, 4), {"name": "handover", "version": "profile-1", "scope": "handover"},
                       ts, "EXECUTED BY BRAVO", payload, NOTE)


def write_vector(name, records, outcome, note):
    folder = ROOT / name
    folder.mkdir(parents=True, exist_ok=True)
    for fname, rec in records.items():
        (folder / fname).write_text(json.dumps(rec, indent=2, sort_keys=True) + "\n")
    (folder / "expected.json").write_text(
        json.dumps({"expected_outcome": outcome, "note": note}, indent=2) + "\n")
    print(f"built {name}: {sorted(records)}")


def chain(block, job):
    off = offer(block, "2026-12-29T19:10:00Z", job)
    acc = acceptance(block, "2026-12-29T19:11:00Z", job, off, "accepted")
    exe = execution(block, "2026-12-29T19:12:00Z", job, acc)
    pkt = packet(block, "2026-12-29T19:13:00Z", job, off, acc, exe)
    return off, acc, exe, pkt


def main():
    # V7: refusal without the reason the profile requires.
    job = "job-cg-v7"
    off = offer(7, "2026-12-29T19:00:00Z", job)
    acc = acceptance(7, "2026-12-29T19:01:00Z", job, off, "refused", reason=None)
    write_vector("v7-refusal-no-reason", {"offer.json": off, "acceptance.json": acc},
                 "CHAIN VERIFICATION FAILED",
                 "A refusal record carries no reason. The profile requires every refusal to state its reason.")

    # V8: coverage is all-or-nothing over the arguments object.
    job = "job-cg-v8"
    off, acc, _, _ = chain(8, job)
    exe = execution(8, "2026-12-29T19:12:00Z", job, acc,
                    tool_call={"name": "live_price", "arguments": {"symbol": "BTC", "venue": "uniswap"}})
    pkt = packet(8, "2026-12-29T19:13:00Z", job, off, acc, exe)
    write_vector("v8-execution-extra-argument",
                 {"offer.json": off, "acceptance.json": acc, "execution.json": exe, "packet.json": pkt},
                 "REJECTED",
                 "The execution adds an argument the offer never proposed. Partial coverage is not coverage.")

    # V9: executor is not the party the acceptance covers.
    job = "job-cg-v9"
    off, acc, _, _ = chain(9, job)
    exe = execution(9, "2026-12-29T19:12:00Z", job, acc, executor="agent:charlie")
    pkt = packet(9, "2026-12-29T19:13:00Z", job, off, acc, exe)
    write_vector("v9-wrong-executor",
                 {"offer.json": off, "acceptance.json": acc, "execution.json": exe, "packet.json": pkt},
                 "REJECTED",
                 "The acceptance covers agent:bravo; the execution was run by agent:charlie.")

    # V10: packet delivers a different result than the execution committed.
    job = "job-cg-v10"
    off, acc, exe, _ = chain(10, job)
    pkt = packet(10, "2026-12-29T19:13:00Z", job, off, acc, exe,
                 delivered_result={"symbol": "BTC", "price_usd": "99999.99", "currency": "USD"})
    write_vector("v10-packet-result-drift",
                 {"offer.json": off, "acceptance.json": acc, "execution.json": exe, "packet.json": pkt},
                 "CHAIN VERIFICATION FAILED",
                 "The handover packet delivers a result that differs from the execution record's committed result.")

    # V11: packet cites an execution receipt that is not present.
    job = "job-cg-v11"
    off, acc, exe, pkt = chain(11, job)
    write_vector("v11-packet-without-execution",
                 {"offer.json": off, "acceptance.json": acc, "packet.json": pkt},
                 "CHAIN VERIFICATION FAILED",
                 "The packet cites an execution receipt that is not in the pack; the citation cannot be checked.")

    # V12: an acceptance with no execution and no packet is not a complete chain.
    job = "job-cg-v12"
    off = offer(12, "2026-12-29T19:00:00Z", job)
    acc = acceptance(12, "2026-12-29T19:01:00Z", job, off, "accepted")
    write_vector("v12-accepted-without-execution",
                 {"offer.json": off, "acceptance.json": acc},
                 "REJECTED",
                 "The offer was accepted but the chain has no execution receipt and no handover packet.")

    # V13: execution cites the wrong acceptance hash.
    job = "job-cg-v13"
    off, acc, _, _ = chain(13, job)
    real = cite(acc)
    wrong = {"id": real["id"], "output_hash": real["output_hash"][:-1] + ("0" if real["output_hash"][-1] != "0" else "1")}
    exe = execution(13, "2026-12-29T19:12:00Z", job, acc, cite_override=wrong)
    pkt = packet(13, "2026-12-29T19:13:00Z", job, off, acc, exe)
    write_vector("v13-execution-wrong-acceptance-citation",
                 {"offer.json": off, "acceptance.json": acc, "execution.json": exe, "packet.json": pkt},
                 "CHAIN VERIFICATION FAILED",
                 "The execution cites an acceptance hash that does not recompute from the acceptance record.")

    # V14: acceptance responder is not the party the offer named.
    job = "job-cg-v14"
    off = offer(14, "2026-12-29T19:00:00Z", job)
    acc = acceptance(14, "2026-12-29T19:01:00Z", job, off, "accepted", responder="agent:charlie")
    write_vector("v14-wrong-responder",
                 {"offer.json": off, "acceptance.json": acc},
                 "REJECTED",
                 "The offer names agent:bravo; the acceptance responder is agent:charlie.")

    # V15: self-consistent record whose payload bytes are not canonical JSON.
    job = "job-cg-v15"
    off = offer(15, "2026-12-29T19:00:00Z", job)
    payload = {"tool": "respond_handover",
               "inputs": {"offer": cite(off), "responder": "agent:bravo"},
               "outputs": {"verdict": "accepted", "offer": cite(off), "job_id": job}}
    noncanonical = json.dumps(payload, indent=1, sort_keys=True).encode("utf-8")
    acc = acceptance(15, "2026-12-29T19:01:00Z", job, off, "accepted", raw=noncanonical)
    write_vector("v15-noncanonical-payload",
                 {"offer.json": off, "acceptance.json": acc},
                 "CHAIN VERIFICATION FAILED",
                 "The acceptance hashes recompute, but its payload bytes are not canonical JSON.")

    # V16: job_id differs between offer and execution.
    job = "job-cg-v16"
    off, acc, _, _ = chain(16, job)
    exe = execution(16, "2026-12-29T19:12:00Z", "job-cg-v16-other", acc)
    pkt = packet(16, "2026-12-29T19:13:00Z", job, off, acc, exe)
    write_vector("v16-job-id-mismatch",
                 {"offer.json": off, "acceptance.json": acc, "execution.json": exe, "packet.json": pkt},
                 "REJECTED",
                 "The execution names a different job_id than the offer and acceptance.")

    # V17: positive control for a delegated executor named by the acceptance.
    job = "job-cg-v17"
    off = offer(17, "2026-12-29T19:10:00Z", job)
    acc = acceptance(17, "2026-12-29T19:11:00Z", job, off, "accepted", executor="agent:delegate")
    exe = execution(17, "2026-12-29T19:12:00Z", job, acc, executor="agent:delegate")
    pkt = packet(17, "2026-12-29T19:13:00Z", job, off, acc, exe)
    write_vector("v17-named-delegate-executor",
                 {"offer.json": off, "acceptance.json": acc, "execution.json": exe, "packet.json": pkt},
                 "CHAIN VERIFIED",
                 "The acceptance names agent:delegate as executor and the execution runs as that delegate.")

    # V18: arguments in a different key order are the same JSON object.
    job = "job-cg-v18"
    tc_offer = {"name": "live_price", "arguments": {"symbol": "BTC", "quote": "USD"}}
    tc_exec = {"name": "live_price", "arguments": {"quote": "USD", "symbol": "BTC"}}
    off = offer(18, "2026-12-29T19:10:00Z", job, tool_call=tc_offer)
    acc = acceptance(18, "2026-12-29T19:11:00Z", job, off, "accepted")
    exe = execution(18, "2026-12-29T19:12:00Z", job, acc, tool_call=tc_exec)
    pkt = packet(18, "2026-12-29T19:13:00Z", job, off, acc, exe)
    write_vector("v18-argument-key-order",
                 {"offer.json": off, "acceptance.json": acc, "execution.json": exe, "packet.json": pkt},
                 "CHAIN VERIFIED",
                 "The execution arguments have a different key order and are the same canonical object.")


if __name__ == "__main__":
    main()
