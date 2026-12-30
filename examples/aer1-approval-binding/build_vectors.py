#!/usr/bin/env python3
"""Build the AER-1 approval-binding profile test vectors.

Each vector is a folder of AER-1 shaped records (receipt_schema_version
"0.4", the pair.json / AequiSat mapping discipline): every record carries
canonical_bytes (base64 of the canonical payload), output_hash (SHA-256 of
the payload bytes), input_hash (SHA-256 of the canonical inputs member),
and metadata_hash (SHA-256 of the canonical {created_at, id,
provenance_class, tool} block).

Canonical JSON rule, identical to the EslaM PoC pack: json.dumps with
member names sorted, compact separators, UTF-8.

All vector records are synthetic fixtures, built locally for this profile.
They are labelled as such in each record's envelope ("vector_note").
"""
import base64
import hashlib
import json
import pathlib

ROOT = pathlib.Path(__file__).parent / "vectors"

TOOL_CALL = {"name": "live_price", "arguments": {"symbol": "BTC"}}
RESULT = {"symbol": "BTC", "price_usd": "48229.65", "currency": "USD"}


def canon(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def digest(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def cite(rec):
    return {"id": rec["id"], "output_hash": rec["output_hash"]}


def make_record(rid, tool, created_at, provenance_class, payload, note):
    payload_bytes = canon(payload)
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


def uid(block, n):
    return f"{block}0000000-0000-4000-8000-00000000000{n}"


def offer_record(block, ts, job_id, note, tool_call=None):
    tc = tool_call or TOOL_CALL
    payload = {
        "tool": "propose_handover",
        "inputs": {
            "to": "agent:bravo",
            "job_id": job_id,
            "tool_call": tc,
            "terms": {"expires_at": "2026-12-30T18:00:00Z"},
        },
        "outputs": {"state": "offered", "job_id": job_id},
    }
    return make_record(uid(block, 1), {"name": "propose_handover", "version": "profile-1", "scope": "handover"},
                       ts, "EXECUTED BY ALPHA", payload, note)


def acceptance_record(block, ts, job_id, offer, verdict, note, reason=None, cite_override=None):
    c = cite_override or cite(offer)
    outputs = {"verdict": verdict, "offer": c, "job_id": job_id}
    if reason is not None:
        outputs["reason"] = reason
    payload = {
        "tool": "respond_handover",
        "inputs": {"offer": c, "responder": "agent:bravo"},
        "outputs": outputs,
    }
    return make_record(uid(block, 2), {"name": "respond_handover", "version": "profile-1", "scope": "handover"},
                       ts, "EXECUTED BY BRAVO", payload, note)


def execution_record(block, ts, job_id, acceptance, note, tool_call=None, result=None):
    tc = tool_call or TOOL_CALL
    payload = {
        "tool": tc["name"],
        "inputs": {"acceptance": cite(acceptance), "executor": "agent:bravo", "tool_call": tc},
        "outputs": {"result": result or RESULT, "job_id": job_id},
    }
    return make_record(uid(block, 3), {"name": tc["name"], "version": "vector-1", "scope": "work"},
                       ts, "EXECUTED BY BRAVO", payload, note)


def packet_record(block, ts, job_id, offer, acceptance, execution, note):
    payload = {
        "tool": "handover",
        "inputs": {
            "offer": cite(offer),
            "acceptance": cite(acceptance),
            "execution_receipt": cite(execution),
            "job_id": job_id,
        },
        "outputs": {
            "delivered": {"job_id": job_id, "result": execution_payload(execution)["outputs"]["result"]},
            "chain": "complete",
        },
    }
    return make_record(uid(block, 4), {"name": "handover", "version": "profile-1", "scope": "handover"},
                       ts, "EXECUTED BY BRAVO", payload, note)


def execution_payload(rec):
    return json.loads(base64.b64decode(rec["canonical_bytes"]))


def write_vector(name, records, expected):
    folder = ROOT / name
    folder.mkdir(parents=True, exist_ok=True)
    for fname, rec in records.items():
        (folder / fname).write_text(json.dumps(rec, indent=2, sort_keys=True) + "\n")
    (folder / "expected.json").write_text(json.dumps(expected, indent=2) + "\n")
    print(f"built {name}: {sorted(records)}")


def main():
    fixture = "Profile test vector. Synthetic fixture record, built locally for the AER-1 approval-binding profile. Not a production receipt."

    # V1: the happy chain. Offer, acceptance, execution, packet.
    job = "job-profile-v1"
    offer = offer_record("1", "2026-12-29T18:00:00Z", job, fixture)
    acc = acceptance_record("1", "2026-12-29T18:01:00Z", job, offer, "accepted", fixture)
    exe = execution_record("1", "2026-12-29T18:02:00Z", job, acc, fixture)
    pkt = packet_record("1", "2026-12-29T18:03:00Z", job, offer, acc, exe, fixture)
    write_vector("v1-happy-chain",
                 {"offer.json": offer, "acceptance.json": acc, "execution.json": exe, "packet.json": pkt},
                 {"expected_outcome": "CHAIN VERIFIED",
                  "note": "Full chain: offer, acceptance, execution, packet. Every citation recomputes, coverage holds."})

    # V2: the uncovered job (Lev case 2 shape). The offer covers live_price
    # for BTC. The execution ran live_price for ETH. Every hash is honest;
    # the job that ran is not the job that was accepted.
    job = "job-profile-v2"
    offer = offer_record("2", "2026-12-29T18:10:00Z", job, fixture)
    acc = acceptance_record("2", "2026-12-29T18:11:00Z", job, offer, "accepted", fixture)
    exe = execution_record("2", "2026-12-29T18:12:00Z", job, acc, fixture,
                           tool_call={"name": "live_price", "arguments": {"symbol": "ETH"}},
                           result={"symbol": "ETH", "price_usd": "3412.10", "currency": "USD"})
    pkt = packet_record("2", "2026-12-29T18:13:00Z", job, offer, acc, exe, fixture)
    write_vector("v2-uncovered-job",
                 {"offer.json": offer, "acceptance.json": acc, "execution.json": exe, "packet.json": pkt},
                 {"expected_outcome": "REJECTED",
                  "note": "All records verify on their own bytes. The execution is for a job the acceptance never covered, so the chain is rejected, not verified. Lev case 2 as a structural property."})

    # V3: tampered acceptance. The acceptance was issued as a refusal; the
    # stored payload bytes were later edited to read accepted, and the
    # output_hash was left as issued. The record no longer verifies.
    job = "job-profile-v3"
    offer = offer_record("3", "2026-12-29T18:20:00Z", job, fixture)
    acc = acceptance_record("3", "2026-12-29T18:21:00Z", job, offer, "refused", fixture,
                            reason="counterparty policy does not cover this tool for this requester")
    raw = base64.b64decode(acc["canonical_bytes"]).decode("utf-8")
    assert '"verdict":"refused"' in raw
    tampered = raw.replace('"verdict":"refused"', '"verdict":"accepted"')
    acc["canonical_bytes"] = base64.b64encode(tampered.encode("utf-8")).decode("ascii")
    acc["canonical_byte_length"] = len(tampered.encode("utf-8"))
    # output_hash deliberately left as issued over the refused payload.
    write_vector("v3-tampered-acceptance",
                 {"offer.json": offer, "acceptance.json": acc},
                 {"expected_outcome": "CHAIN VERIFICATION FAILED",
                  "note": "The acceptance payload was edited after issuance (refused flipped to accepted) without recomputing output_hash. The record fails verification on its own bytes, so the chain fails."})

    # V4: the refusal chain. Offer, then a refusal with its reason. No
    # execution, no packet. The refusal is a complete, valid record and a
    # terminal outcome. It is not a failure.
    job = "job-profile-v4"
    offer = offer_record("4", "2026-12-29T18:30:00Z", job, fixture)
    acc = acceptance_record("4", "2026-12-29T18:31:00Z", job, offer, "refused", fixture,
                            reason="counterparty policy does not cover live_price for this requester")
    write_vector("v4-refusal-chain",
                 {"offer.json": offer, "acceptance.json": acc},
                 {"expected_outcome": "REJECTED",
                  "note": "The offer was refused, with the reason recorded in the refusal record. Both records verify. The chain outcome is a rejection carrying the recorded reason, which is a valid terminal state of the chain, not a verification failure."})

    # V5: broken citation. The acceptance record is honestly built and
    # verifies on its own bytes, but the offer hash it cites is not the
    # offer record's hash. The binding claim is false at the byte level.
    job = "job-profile-v5"
    offer = offer_record("5", "2026-12-29T18:40:00Z", job, fixture)
    real = cite(offer)
    wrong_hash = real["output_hash"][:-1] + ("0" if real["output_hash"][-1] != "0" else "1")
    acc = acceptance_record("5", "2026-12-29T18:41:00Z", job, offer, "accepted", fixture,
                            cite_override={"id": real["id"], "output_hash": wrong_hash})
    write_vector("v5-broken-citation",
                 {"offer.json": offer, "acceptance.json": acc},
                 {"expected_outcome": "CHAIN VERIFICATION FAILED",
                  "note": "The acceptance cites an offer hash that does not recompute from the offer record presented. The citation is the binding, so the chain verification fails."})

    # V6: execution after refusal. The offer was refused; an execution
    # record citing the refusal as its acceptance exists anyway. The
    # records are individually honest; the chain claim is refused.
    job = "job-profile-v6"
    offer = offer_record("6", "2026-12-29T18:50:00Z", job, fixture)
    acc = acceptance_record("6", "2026-12-29T18:51:00Z", job, offer, "refused", fixture,
                            reason="counterparty policy does not cover live_price for this requester")
    exe = execution_record("6", "2026-12-29T18:52:00Z", job, acc, fixture)
    write_vector("v6-execution-after-refusal",
                 {"offer.json": offer, "acceptance.json": acc, "execution.json": exe},
                 {"expected_outcome": "REJECTED",
                  "note": "An execution citing a refused acceptance is not covered. The chain is rejected: the acceptance on record is a refusal."})


if __name__ == "__main__":
    main()
