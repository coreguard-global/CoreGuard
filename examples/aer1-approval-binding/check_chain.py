#!/usr/bin/env python3
"""Cold checker for the AER-1 approval-binding profile (CoreGuard hardened copy).

Run:  python3 check_chain.py <vector_dir>

Original checker for the AER-1 approval-binding profile draft (version 1,
Dec 29, 2026) by Brennan Zambo, creator of AER-1. This copy keeps the CLI,
the three outcome classes and the exit codes, and adds the hardening checks
listed under "CoreGuard additions" below so that a chain can never be called
complete while a record is uninspected.

No account, no network, no key. Reads the record files in the folder
(offer.json, acceptance.json, and where present execution.json and
packet.json) and checks the chain as ONE claim:

  1. every record verifies on its own bytes (output_hash, input_hash and
     metadata_hash recompute from the record itself, and the payload bytes
     are canonical JSON);
  2. every citation {id, output_hash} matches the record it names,
     recomputed from that record;
  3. the responder on the acceptance is the counterparty the offer
     named, and the executor is that counterparty (or the executor the
     acceptance names);
  4. coverage: the tool call that ran is the tool call the offer
     proposed and the acceptance accepted;
  5. order: created_at does not go backwards along the chain.

Outcome classes, following the draft-zambo-aer1-26 section 6 discipline
that a rejection is never reported as a failure:

  CHAIN VERIFIED              exit 0
  CHAIN VERIFICATION FAILED   exit 1  (a hash or citation does not
                                       recompute: bytes were changed,
                                       or the wrong record was cited)
  REJECTED: <reason>          exit 2  (the records are authentic and the
                                       citations are exact, but they do
                                       not form a covered chain: the
                                       offer was refused, or the job
                                       that ran is not the job that was
                                       accepted)

CoreGuard additions (fail-closed; each has a vector in vectors/):
  - payload bytes must equal canonical JSON over the decoded payload;
  - input_hash recomputes over the canonical inputs member;
  - envelope declares schema 0.4, sha256 and a well-formed tool block whose
    name equals the payload tool;
  - a refusal MUST carry a non-empty reason;
  - an accepted chain is complete only with execution and handover packet;
  - a packet that cites an absent execution receipt fails the chain;
  - job_id must agree across every record;
  - packet delivered result, job_id and chain status must agree with the
    execution record;
  - coverage is all-or-nothing over the complete arguments object.

Canonical JSON rule: json.dumps with member names sorted, compact
separators, UTF-8. A hash written "sha256:<hex>" is the SHA-256 of those
exact bytes.
"""
import base64
import hashlib
import json
import pathlib
import sys


def canon(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def digest(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def load(folder, name):
    p = folder / name
    if not p.exists():
        return None
    return json.loads(p.read_bytes())


def payload_of(rec):
    return json.loads(base64.b64decode(rec["canonical_bytes"]))


def main():
    folder = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else pathlib.Path(".")
    failures = []       # verification failures (bytes / citations)
    rejection = []      # well-formed records, uncovered chain

    def check(name, ok, detail):
        print(f"[{'PASS' if ok else 'FAIL'}] {name}: {detail}")
        return ok

    records = {}
    for name in ("offer", "acceptance", "execution", "packet"):
        rec = load(folder, f"{name}.json")
        if rec is not None:
            records[name] = rec

    if "offer" not in records or "acceptance" not in records:
        print("[FAIL] chain files load: offer.json and acceptance.json are required")
        print("OUTCOME: CHAIN VERIFICATION FAILED")
        return 1

    # Step 1: every record verifies on its own bytes.
    for name, rec in records.items():
        try:
            raw = base64.b64decode(rec["canonical_bytes"])
            payload = json.loads(raw)
            ok_hash = digest(raw) == rec["output_hash"]
            ok_len = len(raw) == rec["canonical_byte_length"]
            meta = {"created_at": rec["created_at"], "id": rec["id"],
                    "provenance_class": rec["provenance_class"], "tool": rec["tool"]}
            ok_meta = digest(canon(meta)) == rec["metadata_hash"]
            ok_canon = canon(payload) == raw
            ok_input = digest(canon(payload.get("inputs"))) == rec.get("input_hash")
            tool = rec.get("tool")
            ok_tool = (isinstance(tool, dict)
                       and all(isinstance(tool.get(k), str) and tool.get(k) for k in ("name", "version", "scope"))
                       and payload.get("tool") == tool.get("name"))
            ok_envelope = (rec.get("receipt_schema_version") == "0.4"
                           and rec.get("receipt_type") == "execution"
                           and rec.get("hash_algorithm") == "sha256")
            ok = ok_hash and ok_len and ok_meta and ok_canon and ok_input and ok_tool and ok_envelope
            detail = (f"output_hash {'recomputes' if ok_hash else 'DOES NOT recompute'}, "
                      f"byte length {'matches' if ok_len else 'MISMATCH'}, "
                      f"metadata_hash {'recomputes' if ok_meta else 'DOES NOT recompute'}, "
                      f"canonical payload {'ok' if ok_canon else 'NOT canonical'}, "
                      f"input_hash {'recomputes' if ok_input else 'DOES NOT recompute'}, "
                      f"envelope {'ok' if ok_tool and ok_envelope else 'INVALID'}")
        except Exception as e:
            ok, detail = False, f"{type(e).__name__}: {e}"
        if not check(f"{name} record verifies on its own bytes", ok, detail):
            failures.append(f"{name} record does not verify on its own bytes")

    if failures:
        print()
        print("OUTCOME: CHAIN VERIFICATION FAILED")
        return 1

    offer, acceptance = records["offer"], records["acceptance"]
    offer_p, acc_p = payload_of(offer), payload_of(acceptance)
    offer_cite = {"id": offer["id"], "output_hash": offer["output_hash"]}

    # Step 2: the acceptance cites this exact offer, in inputs and outputs.
    cited_in = acc_p.get("inputs", {}).get("offer", {})
    cited_out = acc_p.get("outputs", {}).get("offer", {})
    if not check("acceptance cites the offer by id and output_hash",
                 cited_in == offer_cite and cited_out == offer_cite,
                 f"acceptance carries {cited_out}, offer recomputes to {offer_cite}"):
        failures.append("acceptance citation does not match the offer record")

    # Step 3a: the responder is the counterparty the offer named.
    named_to = offer_p.get("inputs", {}).get("to")
    responder = acc_p.get("inputs", {}).get("responder")
    if not check("acceptance responder is the counterparty the offer named",
                 responder == named_to,
                 f"offer names {named_to}, acceptance responder is {responder}"):
        rejection.append(f"acceptance responder {responder} is not the counterparty the offer named ({named_to})")

    # job_id must agree across every record that names one.
    job_id = offer_p.get("inputs", {}).get("job_id")
    job_sources = {
        "offer": offer_p.get("inputs", {}).get("job_id"),
        "acceptance": acc_p.get("outputs", {}).get("job_id"),
    }
    if "execution" in records:
        job_sources["execution"] = payload_of(records["execution"]).get("outputs", {}).get("job_id")
    if "packet" in records:
        pkt_p = payload_of(records["packet"])
        job_sources["packet"] = pkt_p.get("inputs", {}).get("job_id")
        job_sources["packet delivered"] = pkt_p.get("outputs", {}).get("delivered", {}).get("job_id")
    mismatched_jobs = {k: v for k, v in job_sources.items() if v != job_id}
    if not check("every record names the same job_id", not mismatched_jobs,
                 f"offer job_id is {job_id!r}, differing members: {mismatched_jobs}"):
        rejection.append("records name different job_id values")

    # Step 4a: the verdict. A refusal terminates the chain as a rejection
    # carrying the recorded reason. It is a valid record, not a failure.
    verdict = acc_p.get("outputs", {}).get("verdict")
    reason = acc_p.get("outputs", {}).get("reason", "")
    if verdict == "refused":
        ok_reason = isinstance(reason, str) and reason.strip() != ""
        if not check("refusal carries its recorded reason",
                     ok_reason,
                     f"reason recorded: {reason!r}" if ok_reason else "refusal has no non-empty reason"):
            failures.append("refusal record carries no reason")
        if "execution" in records or "packet" in records:
            rejection.append("an execution or packet cites a refused acceptance; a refusal covers no work")
        else:
            rejection.append(f"offer refused by the counterparty: {reason}")
    elif verdict != "accepted":
        rejection.append(f"acceptance verdict is {verdict!r}, not accepted")

    execution = records.get("execution")
    packet = records.get("packet")
    if verdict == "accepted":
        if execution is None and packet is not None:
            if not check("packet cites an execution receipt that is present",
                         False, "packet.json is present but execution.json is missing"):
                failures.append("packet cites an execution receipt that is not present")
        elif execution is None:
            rejection.append("accepted offer has no execution receipt; the chain is incomplete")
        elif packet is None:
            rejection.append("accepted chain has no handover packet; the chain is incomplete")

    if execution is not None and verdict == "accepted":
        exe_p = payload_of(execution)
        acc_cite = {"id": acceptance["id"], "output_hash": acceptance["output_hash"]}

        # Step 2b: the execution cites this exact acceptance.
        if not check("execution cites the acceptance by id and output_hash",
                     exe_p.get("inputs", {}).get("acceptance", {}) == acc_cite,
                     f"execution carries {exe_p.get('inputs', {}).get('acceptance', {})}, acceptance recomputes to {acc_cite}"):
            failures.append("execution citation does not match the acceptance record")

        # Step 3b: the executor is the accepting counterparty, or the
        # executor the acceptance itself names.
        allowed_executor = acc_p.get("outputs", {}).get("executor", named_to)
        executor = exe_p.get("inputs", {}).get("executor")
        if not check("executor is the accepting counterparty",
                     executor == allowed_executor,
                     f"executor is {executor}, acceptance covers {allowed_executor}"):
            rejection.append(f"executor {executor} is not the party the acceptance covers ({allowed_executor})")

        # Step 4b: coverage. The tool call that ran is the tool call the
        # offer proposed, compared as the full canonical tool call (name and
        # the complete arguments object). A receipt for a job the acceptance
        # never covered fails here even if every hash above passes.
        proposed = offer_p.get("inputs", {}).get("tool_call")
        ran = exe_p.get("inputs", {}).get("tool_call")
        if not check("the executed tool call is the proposed tool call (coverage)",
                     isinstance(proposed, dict) and isinstance(ran, dict) and canon(ran) == canon(proposed),
                     f"offer proposed {proposed}, execution ran {ran}"):
            rejection.append("the execution is for a job the acceptance never covered")

        # The executed tool name must also be the record's declared tool.
        if not check("execution tool matches the executed tool name",
                     isinstance(ran, dict) and execution.get("tool", {}).get("name") == ran.get("name")
                     and exe_p.get("tool") == ran.get("name"),
                     f"record tool is {execution.get('tool', {}).get('name')}, executed tool call is {(ran or {}).get('name')}"):
            failures.append("execution record tool does not match the executed tool call")

    if packet is not None and execution is not None and verdict == "accepted":
        pkt_p = payload_of(packet)
        pins = pkt_p.get("inputs", {})
        ok = (pins.get("offer") == offer_cite
              and pins.get("acceptance") == {"id": acceptance["id"], "output_hash": acceptance["output_hash"]}
              and pins.get("execution_receipt") == {"id": execution["id"], "output_hash": execution["output_hash"]})
        if not check("packet cites offer, acceptance and execution by id and output_hash", ok,
                     f"packet inputs carry offer {pins.get('offer')}, acceptance {pins.get('acceptance')}, execution {pins.get('execution_receipt')}"):
            failures.append("packet citation does not match a chain record")
        delivered = pkt_p.get("outputs", {}).get("delivered", {}).get("result")
        ran_result = payload_of(execution).get("outputs", {}).get("result")
        if not check("packet delivered result is the execution result", delivered == ran_result,
                     "delivered result in packet compared with the execution record's committed result"):
            failures.append("packet delivered result differs from the execution record")
        if not check("packet declares the chain complete", pkt_p.get("outputs", {}).get("chain") == "complete",
                     f"packet outputs.chain is {pkt_p.get('outputs', {}).get('chain')!r}"):
            failures.append("packet does not declare a complete chain")

    # Step 5: order along the chain (form and order only, never truth).
    order = [records[n]["created_at"] for n in ("offer", "acceptance", "execution", "packet") if n in records]
    if not check("created_at order along the chain", order == sorted(order),
                 f"order is {order}"):
        rejection.append("records are out of order along the chain")

    print()
    print("NOT PROVEN by a verified chain, stated plainly:")
    print("- It does not prove the work was correct. A verifiable receipt proves the")
    print("  saved record was not changed after it was issued, nothing more.")
    print("- It does not prove the offer's terms were wise, or that the counterparty's")
    print("  own policy was followed. The acceptance proves an acceptance record")
    print("  exists and was not changed; the policy behind it is the counterparty's.")
    print("- It does not prove who operated either system. The identifiers in the")
    print("  records are producer-asserted; binding them to a key is the job of the")
    print("  AER-1 attribution profile, not of this profile.")
    print("- It carries no proof that any money moved, and created_at values are")
    print("  checked for form and order only, not for truth.")
    print()
    if failures:
        print("OUTCOME: CHAIN VERIFICATION FAILED")
        return 1
    if rejection:
        print(f"OUTCOME: REJECTED: {rejection[0]}")
        return 2
    print("OUTCOME: CHAIN VERIFIED (offer, acceptance, execution and handover packet check together as one chain)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
