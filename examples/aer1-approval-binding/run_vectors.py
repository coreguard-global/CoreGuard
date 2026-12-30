#!/usr/bin/env python3
"""Cold vector runner for the AER-1 Approval-Binding Profile v1.

The profile draft (section 8) says:

    python3 run_vectors.py            # all vectors beside this script
    python3 check_chain.py <vector_dir>

The supplied profile bundle did not include run_vectors.py, so this file is the
CoreGuard cold runner. It needs no account, no network and no key; Python
standard library only. It checks each vector under vectors/ as ONE chain and
compares the outcome against that vector's expected.json.

Usage:
    python3 run_vectors.py                 run every vector under ./vectors
    python3 run_vectors.py --root <dir>    run every vector under <dir>
    python3 run_vectors.py <vector_dir>    check one chain, print every check

Exit: 0 CHAIN VERIFIED / all vectors matched their expected outcome
      1 CHAIN VERIFICATION FAILED / a vector did not match its expectation
      2 REJECTED: <reason> (one chain) or usage error

Outcome classes follow draft-zambo-aer1-26 section 6: a rejection is never a
failure. CHAIN VERIFICATION FAILED means bytes or citations do not recompute
(somebody changed a record or cited the wrong one). REJECTED means the records
are authentic and the citations are exact, but they do not form a covered
chain (refused offer, wrong responder or executor, uncovered job, bad order).

CoreGuard's checks are deliberately stricter than the profile's minimal ones:
strict base64, canonical JSON payloads, input_hash recomputation, one shared
job_id, a refusal must carry a reason, both sides of coverage must commit a
valid tool_call, a packet needs its execution record, and timestamps compare
as instants (offsets included). The outcome classes stay the profile's.

Canonical JSON rule: member names sorted, compact separators, UTF-8.
A hash written "sha256:<hex>" is SHA-256 over those exact bytes.
"""
import base64
import binascii
import hashlib
import json
import pathlib
import re
import sys

RECORD_ORDER = ("offer", "acceptance", "execution", "packet")
RFC3339_RE = re.compile(
    r"^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$"
)


def canon(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def digest(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def is_object(value):
    return isinstance(value, dict)


def non_empty_string(value):
    return isinstance(value, str) and len(value) > 0


def parse_timestamp(value):
    """Return epoch seconds (float) or None. Form and instant only, never truth."""
    if not isinstance(value, str):
        return None
    m = RFC3339_RE.match(value)
    if not m:
        return None
    year, month, day, hour, minute, second = (int(m.group(i)) for i in range(1, 7))
    zone = m.group(8)
    if not (1 <= month <= 12 and 1 <= day <= 31 and hour <= 23 and minute <= 59 and second <= 59):
        return None
    try:
        import datetime

        moment = datetime.datetime(year, month, day, hour, minute, second, tzinfo=datetime.timezone.utc)
    except ValueError:
        return None
    offset = 0
    if zone != "Z":
        sign = 1 if zone[0] == "+" else -1
        oh, om = int(zone[1:3]), int(zone[4:6])
        if oh > 23 or om > 59:
            return None
        offset = sign * (oh * 60 + om) * 60
    fraction = m.group(7)
    extra = int(fraction.ljust(9, "0")) / 1e9 if fraction else 0.0
    return moment.timestamp() - offset + extra


def decode_base64_strict(text):
    if not isinstance(text, str) or len(text) == 0:
        return None
    if len(text) % 4 != 0 or not re.match(r"^[A-Za-z0-9+/]*={0,2}$", text):
        return None
    try:
        raw = base64.b64decode(text, validate=True)
    except (binascii.Error, ValueError):
        return None
    if base64.b64encode(raw).decode("ascii") != text:
        return None
    return raw


def payload_of(record):
    raw = decode_base64_strict(record.get("canonical_bytes"))
    if raw is None:
        return False, "canonical_bytes is not strict base64", None
    try:
        payload = json.loads(raw.decode("utf-8"))
    except Exception as exc:  # noqa: BLE001 - reported as a check detail
        return False, f"canonical_bytes is not JSON: {exc}", None
    if not is_object(payload):
        return False, "committed payload is not an object", None
    try:
        canonical = canon(payload)
    except Exception as exc:  # noqa: BLE001
        return False, f"committed payload is not canonicalizable: {exc}", None
    if canonical != raw:
        return False, "committed payload bytes are not canonical JSON", None
    return True, "", payload


def verify_record(name, record):
    """Return (ok, detail, payload)."""
    if not is_object(record):
        return False, f"{name} is not an object", None
    for key in ("id", "created_at", "provenance_class", "output_hash", "metadata_hash",
                "canonical_bytes", "input_hash", "receipt_schema_version", "tool"):
        if key not in record:
            return False, f"missing required member {key}", None
    if not non_empty_string(record.get("id")):
        return False, "id must be a non-empty string", None
    if record.get("receipt_schema_version") != "0.4":
        return False, "receipt_schema_version must be 0.4", None
    if "hash_algorithm" in record and record.get("hash_algorithm") != "sha256":
        return False, "hash_algorithm must be sha256", None
    if parse_timestamp(record.get("created_at")) is None:
        return False, "created_at is not a valid RFC 3339 timestamp", None
    tool = record.get("tool")
    if not is_object(tool) or not non_empty_string(tool.get("name")):
        return False, "tool must be an object with a non-empty name", None
    if not non_empty_string(record.get("provenance_class")):
        return False, "provenance_class must be a non-empty string", None

    ok, detail, payload = payload_of(record)
    if not ok:
        return False, detail, None
    if not is_object(payload.get("inputs")):
        return False, "committed payload must carry an inputs object", None
    if not is_object(payload.get("outputs")):
        return False, "committed payload must carry an outputs object", None

    try:
        raw = base64.b64decode(record["canonical_bytes"], validate=True)
    except Exception:  # noqa: BLE001
        raw = b""
    output_ok = digest(raw) == record.get("output_hash")
    length_ok = isinstance(record.get("canonical_byte_length"), int) and not isinstance(
        record.get("canonical_byte_length"), bool
    ) and record.get("canonical_byte_length") == len(raw)
    try:
        meta = {
            "created_at": record["created_at"],
            "id": record["id"],
            "provenance_class": record["provenance_class"],
            "tool": record["tool"],
        }
        metadata_ok = digest(canon(meta)) == record.get("metadata_hash")
    except Exception:  # noqa: BLE001
        metadata_ok = False
    try:
        input_ok = digest(canon(payload["inputs"])) == record.get("input_hash")
    except Exception:  # noqa: BLE001
        input_ok = False
    detail = ", ".join([
        f"output_hash {'recomputes' if output_ok else 'DOES NOT recompute'}",
        f"byte length {'matches' if length_ok else 'MISMATCH'}",
        f"metadata_hash {'recomputes' if metadata_ok else 'DOES NOT recompute'}",
        f"input_hash {'recomputes' if input_ok else 'DOES NOT recompute'}",
    ])
    if not (output_ok and length_ok and metadata_ok and input_ok):
        return False, detail, None
    return True, "output_hash recomputes, byte length matches, metadata_hash recomputes, input_hash recomputes", payload


def cite(record):
    return {"id": record["id"], "output_hash": record["output_hash"]}


def same_json(a, b):
    if a is None or b is None:
        return False
    try:
        return canon(a) == canon(b)
    except Exception:  # noqa: BLE001
        return False


def valid_tool_call(value):
    return (
        is_object(value)
        and non_empty_string(value.get("name"))
        and is_object(value.get("arguments"))
    )


def check_chain(records):
    """Check one chain in memory. Returns (outcome, exit_code, lines)."""
    lines = []
    failures = []
    rejections = []

    def add(name, ok, detail):
        lines.append((f"[{'PASS' if ok else 'FAIL'}] {name}: {detail}"))
        return ok

    def fail(name, detail):
        add(name, False, detail)
        failures.append(f"{name}: {detail}")

    def reject(name, detail, reason):
        add(name, False, detail)
        rejections.append(reason)

    def finish():
        lines.append("")
        lines.append("NOT PROVEN by a verified chain, stated plainly:")
        lines.append("- It does not prove the work was correct. A verifiable receipt proves the")
        lines.append("  saved record was not changed after it was issued, nothing more.")
        lines.append("- It does not prove the offer's terms were wise, or that the counterparty's")
        lines.append("  own policy was followed. The acceptance proves an acceptance record")
        lines.append("  exists and was not changed; the policy behind it is the counterparty's.")
        lines.append("- It does not prove who operated either system. The identifiers in the")
        lines.append("  records are producer-asserted; binding them to a key is the job of the")
        lines.append("  AER-1 attribution profile, not of this profile.")
        lines.append("- It carries no proof that any money moved, and created_at values are")
        lines.append("  checked for form and order only, not for truth.")
        lines.append("")
        if failures:
            outcome, code = "CHAIN VERIFICATION FAILED", 1
        elif rejections:
            outcome, code = f"REJECTED: {rejections[0]}", 2
        else:
            outcome = "CHAIN VERIFIED (offer, acceptance, execution and handover packet check together as one chain)"
            code = 0
        lines.append(f"OUTCOME: {outcome}")
        return outcome, code, lines

    present = {n: records[n] for n in RECORD_ORDER if isinstance(records.get(n), dict)}
    if "offer" not in present or "acceptance" not in present:
        fail("chain files load", "offer.json and acceptance.json are required")
        return finish()

    verified = {}
    for name in RECORD_ORDER:
        if name not in present:
            continue
        ok, detail, payload = verify_record(name, present[name])
        if add(f"{name} record verifies on its own bytes", ok, detail):
            verified[name] = payload
        else:
            failures.append(f"{name} record does not verify on its own bytes")
    if failures:
        return finish()

    offer = present["offer"]
    acceptance = present["acceptance"]
    offer_payload = verified["offer"]
    acceptance_payload = verified["acceptance"]
    offer_inputs = offer_payload["inputs"]
    offer_outputs = offer_payload["outputs"]
    acceptance_inputs = acceptance_payload["inputs"]
    acceptance_outputs = acceptance_payload["outputs"]
    offer_cite = cite(offer)
    acceptance_cite = cite(acceptance)

    if not add(
        "acceptance cites the offer by id and output_hash",
        same_json(acceptance_inputs.get("offer"), offer_cite)
        and same_json(acceptance_outputs.get("offer"), offer_cite),
        f"acceptance carries {acceptance_outputs.get('offer')}, offer recomputes to {offer_cite}",
    ):
        failures.append("acceptance citation does not match the offer record")

    named_to = offer_inputs.get("to")
    responder = acceptance_inputs.get("responder")
    if not non_empty_string(named_to) or not non_empty_string(responder):
        add("acceptance responder is the counterparty the offer named", False,
            f"offer names {named_to!r}, acceptance responder is {responder!r}")
        failures.append("offer or acceptance party identifier is missing")
    elif responder != named_to:
        reject("acceptance responder is the counterparty the offer named",
               f"offer names {named_to}, acceptance responder is {responder}",
               f"acceptance responder {responder} is not the counterparty the offer named ({named_to})")
    else:
        add("acceptance responder is the counterparty the offer named", True,
            f"offer names {named_to}, acceptance responder is {responder}")

    job_id = offer_inputs.get("job_id")
    job_fields = [
        ("offer.inputs.job_id", offer_inputs.get("job_id")),
        ("offer.outputs.job_id", offer_outputs.get("job_id")),
        ("acceptance.outputs.job_id", acceptance_outputs.get("job_id")),
    ]
    if "execution" in verified:
        job_fields.append(("execution.outputs.job_id", verified["execution"]["outputs"].get("job_id")))
    if "packet" in verified:
        packet_outputs = verified["packet"]["outputs"]
        delivered = packet_outputs.get("delivered")
        job_fields.append(("packet.inputs.job_id", verified["packet"]["inputs"].get("job_id")))
        job_fields.append(("packet.outputs.delivered.job_id",
                           delivered.get("job_id") if is_object(delivered) else None))
    if not non_empty_string(job_id) or any(value != job_id for _, value in job_fields):
        reject("records agree on one job_id",
               ", ".join(f"{key}={value!r}" for key, value in job_fields),
               "records do not share one job_id")
    else:
        add("records agree on one job_id", True, f"all records carry {job_id}")

    verdict = acceptance_outputs.get("verdict")
    reason = acceptance_outputs.get("reason")
    if verdict == "refused":
        if not non_empty_string(reason):
            fail("acceptance refusal records a reason",
                 f"offer refusal has no non-empty outputs.reason (got {reason!r})")
        else:
            add("acceptance verdict", True, f"refused, reason recorded: {reason!r}")
            if "execution" in verified or "packet" in verified:
                reject("refusal covers no execution or packet",
                       "an execution or packet cites a refused acceptance",
                       "an execution or packet cites a refused acceptance; a refusal covers no work")
            else:
                reject("acceptance verdict", f"refused: {reason}",
                       f"offer refused by the counterparty: {reason}")
    elif verdict != "accepted":
        reject("acceptance verdict", f"verdict is {verdict!r}, not accepted or refused",
               f"acceptance verdict is {verdict!r}, not accepted")
    else:
        add("acceptance verdict", True, "accepted")

    if "packet" in verified and "execution" not in verified:
        fail("packet has its execution record", "packet presented without execution")

    if "execution" in verified and verdict == "accepted":
        execution = present["execution"]
        execution_inputs = verified["execution"]["inputs"]
        execution_outputs = verified["execution"]["outputs"]
        execution_cite = cite(execution)

        if not add("execution cites the acceptance by id and output_hash",
                   same_json(execution_inputs.get("acceptance"), acceptance_cite),
                   f"execution carries {execution_inputs.get('acceptance')}, acceptance recomputes to {acceptance_cite}"):
            failures.append("execution citation does not match the acceptance record")

        allowed_executor = acceptance_outputs.get("executor", named_to) if "executor" in acceptance_outputs else named_to
        executor = execution_inputs.get("executor")
        if not non_empty_string(allowed_executor):
            fail("executor is the accepting counterparty",
                 f"acceptance names an invalid executor {allowed_executor!r}")
        elif not non_empty_string(executor) or executor != allowed_executor:
            reject("executor is the accepting counterparty",
                   f"executor is {executor!r}, acceptance covers {allowed_executor!r}",
                   f"executor {executor!r} is not the party the acceptance covers ({allowed_executor})")
        else:
            add("executor is the accepting counterparty", True,
                f"executor is {executor}, acceptance covers {allowed_executor}")

        proposed = offer_inputs.get("tool_call")
        ran = execution_inputs.get("tool_call")
        if not valid_tool_call(proposed) or not valid_tool_call(ran):
            fail("the executed tool call is the proposed tool call (coverage)",
                 f"offer tool_call={proposed!r}, execution tool_call={ran!r} "
                 "(both must be objects with a name and an arguments object)")
        elif not same_json(ran, proposed):
            reject("the executed tool call is the proposed tool call (coverage)",
                   f"offer proposed {proposed}, execution ran {ran}",
                   "the execution is for a job the acceptance never covered")
        else:
            add("the executed tool call is the proposed tool call (coverage)", True,
                f"offer proposed {proposed}, execution ran {ran}")

        if "packet" in verified:
            packet_inputs = verified["packet"]["inputs"]
            packet_outputs = verified["packet"]["outputs"]
            citations_ok = (
                same_json(packet_inputs.get("offer"), offer_cite)
                and same_json(packet_inputs.get("acceptance"), acceptance_cite)
                and same_json(packet_inputs.get("execution_receipt"), execution_cite)
            )
            if not add("packet cites offer, acceptance and execution by id and output_hash",
                       citations_ok,
                       f"packet inputs carry offer {packet_inputs.get('offer')}, "
                       f"acceptance {packet_inputs.get('acceptance')}, "
                       f"execution {packet_inputs.get('execution_receipt')}"):
                failures.append("packet citation does not match a chain record")
            delivered = packet_outputs.get("delivered")
            delivered_result = delivered.get("result") if is_object(delivered) else None
            if not add("packet delivered result is the execution result",
                       same_json(delivered_result, execution_outputs.get("result")),
                       "delivered result in packet compared with the execution record's committed result"):
                failures.append("packet delivered result differs from the execution record")

    times = []
    order_form_ok = True
    for name in RECORD_ORDER:
        if name not in present:
            continue
        parsed = parse_timestamp(present[name].get("created_at"))
        if parsed is None:
            order_form_ok = False
        else:
            times.append((name, parsed, present[name]["created_at"]))
    ordered = order_form_ok and all(
        entry[1] >= times[i - 1][1] for i, entry in enumerate(times) if i > 0
    )
    if not ordered:
        reject("created_at order along the chain",
               f"order is {[t[2] for t in times]}",
               "records are out of order along the chain")
    else:
        add("created_at order along the chain", True, f"order is {[t[2] for t in times]}")

    return finish()


def load_vector(folder):
    records = {}
    for name in RECORD_ORDER:
        path = folder / f"{name}.json"
        if path.exists():
            try:
                records[name] = json.loads(path.read_bytes())
            except Exception as exc:  # noqa: BLE001
                return records, f"{path.name}: {exc}", None
    expected = None
    exp_path = folder / "expected.json"
    if exp_path.exists():
        try:
            expected = json.loads(exp_path.read_bytes())
        except Exception:  # noqa: BLE001
            expected = None
    return records, None, expected


def run_one(folder):
    records, error, _expected = load_vector(folder)
    if error:
        print(f"[FAIL] chain files load: {error}")
        print("OUTCOME: CHAIN VERIFICATION FAILED")
        return 1
    outcome, code, lines = check_chain(records)
    for line in lines:
        print(line)
    return code


def run_all(root):
    folders = sorted(p for p in root.iterdir() if p.is_dir()) if root.is_dir() else []
    if not folders:
        print(f"run_vectors: no vector folders under {root}", file=sys.stderr)
        return 2
    mismatches = 0
    for folder in folders:
        records, error, expected = load_vector(folder)
        if error:
            print(f"MISMATCH {folder.name}: load error: {error}")
            mismatches += 1
            continue
        outcome, _code, _lines = check_chain(records)
        want = (expected or {}).get("expected_outcome")
        if want == "REJECTED":
            ok = outcome.startswith("REJECTED:")
        elif want == "CHAIN VERIFIED":
            ok = outcome.startswith("CHAIN VERIFIED")
        else:
            ok = outcome == want
        print(f"{'MATCH' if ok else 'MISMATCH'} {folder.name}: expected {want} -> {outcome}")
        if not ok:
            mismatches += 1
    print(f"VECTORS: {len(folders) - mismatches}/{len(folders)} outcomes as expected")
    return 0 if mismatches == 0 else 1


def main():
    here = pathlib.Path(__file__).resolve().parent
    args = sys.argv[1:]
    if args and args[0] == "--root":
        if len(args) != 2:
            print("run_vectors: --root takes one directory", file=sys.stderr)
            return 2
        return run_all(pathlib.Path(args[1]).resolve())
    if args and args[0] in ("-h", "--help"):
        print(__doc__)
        return 0
    if args:
        return run_one(pathlib.Path(args[0]).resolve())
    return run_all(here / "vectors")


if __name__ == "__main__":
    sys.exit(main())
