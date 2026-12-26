#!/usr/bin/env python3
"""x402-pilot-verify.py — stdlib-only verifier for a CoreGuard one-purchase,
one-permit pilot evidence pack.

Run beside pack.json and manifest.sha256:

    python3 verify_pack.py

What it checks, fail closed:
  1. manifest.sha256 lists exactly pack.json and verify_pack.py, the folder
     holds exactly those two files plus manifest.sha256, and every listed
     sha256 matches the file bytes on disk.
  2. pack.json has the pinned schema and summary counts.
  3. Every intent digest in the pack is re-derived from canonical JSON
     (sorted keys, compact separators, UTF-8, no trailing newline).
  4. Every row/control/finding digest is re-derived from canonical JSON of the
     record without its digest field.
  5. Every row, control and finding invariant is recomputed here from the
     observed values and the pinned inputs. A tampered count, code, digest or
     receipt reference fails, even if the manifest was recomputed.

What it does not check: that the run happened, that a signer or settlement
exists, wall-clock timing, or anything about safety, finality, conformance or
production readiness. Records are unsigned; the external anchor is the commit
and the pack hash posted in the thread. VERIFIED != SAFE and PASS != SAFE.
"""
import hashlib
import json
import re
import sys
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    sys.stderr.reconfigure(encoding="utf-8", newline="\n")
except Exception:
    pass

HERE = Path(__file__).resolve().parent
PACK = HERE / "pack.json"
MANIFEST = HERE / "manifest.sha256"
SELF = HERE / "verify_pack.py"
SCHEMA = "coreguard-x402-pilot-evidence/1"
EXPECTED_FILES = {PACK.name, SELF.name}
LINE_RE = re.compile(r"^([0-9a-f]{64})  (.+)$")


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def sha256_text(text):
    return sha256_bytes(text.encode("utf-8"))


def value_digest(value):
    return "sha256:" + sha256_text(canonical(value))


def fail(errors):
    for e in errors:
        print(f"PACK VERIFY FAIL: {e}", file=sys.stderr)
    return 1


def main():
    errors = []

    # 1. Folder and manifest -------------------------------------------------
    entries = {p.name for p in HERE.iterdir() if not p.name.startswith(".")}
    expected_tree = EXPECTED_FILES | {MANIFEST.name}
    if entries != expected_tree:
        errors.append(f"folder file set is {sorted(entries)}, expected {sorted(expected_tree)}")
    if not MANIFEST.is_file() or not PACK.is_file() or not SELF.is_file():
        return fail(errors + ["manifest.sha256, pack.json and verify_pack.py are all required"])
    listed = {}
    for number, line in enumerate(MANIFEST.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        m = LINE_RE.match(line)
        if not m:
            errors.append(f"manifest line {number} is not '<sha256>  <name>'")
            continue
        listed[m.group(2)] = m.group(1)
    if set(listed) != EXPECTED_FILES:
        errors.append(f"manifest lists {sorted(listed)}, expected {sorted(EXPECTED_FILES)}")
    for name, expected in listed.items():
        target = HERE / name
        if target.is_file():
            actual = sha256_bytes(target.read_bytes())
            if actual != expected:
                errors.append(f"manifest sha256 mismatch for {name}: listed {expected}, actual {actual}")

    if not PACK.is_file():
        return fail(errors)

    # 2. Pack shape ----------------------------------------------------------
    try:
        pack = json.loads(PACK.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        return fail(errors + [f"pack.json is not valid JSON: {exc}"])
    if pack.get("schema") != SCHEMA:
        errors.append(f"schema is {pack.get('schema')!r}, expected {SCHEMA!r}")
    for key in ("pins", "inputs", "rows", "controls", "findings", "summary", "limitations"):
        if key not in pack:
            errors.append(f"missing top-level key {key!r}")
    if errors and "rows" not in pack:
        return fail(errors)

    inputs = pack["inputs"]
    rows = pack["rows"]
    controls = pack["controls"]
    findings = pack["findings"]
    summary = pack["summary"]

    # 3. Re-derive intent digests from canonical JSON ------------------------
    def check_intent(label, intent, claimed):
        if not isinstance(intent, dict):
            errors.append(f"{label}: intent is not an object")
            return
        derived = value_digest(intent)
        if derived != claimed:
            errors.append(f"{label}: intent digest {claimed} != re-derived {derived}")
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", str(claimed)):
            errors.append(f"{label}: intent digest is not sha256:<64 hex>")

    check_intent("inputs.intent", inputs.get("intent"), inputs.get("intentDigest"))
    check_intent("inputs.changedAmount", inputs.get("changedAmount", {}).get("intent"), inputs.get("changedAmount", {}).get("intentDigest"))
    check_intent("inputs.changedResource", inputs.get("changedResource", {}).get("intent"), inputs.get("changedResource", {}).get("intentDigest"))

    # Pinned inputs: purchase IDs and the mock settlement reference are fixed;
    # a pack with a renamed purchase ID is a different claim and is rejected.
    pinned_ids = {
        "firstCreate": "pilot-create-0001",
        "race": "pilot-race-0002",
        "fresh": "pilot-fresh-0003",
        "failedSettlement": "pilot-settlefail-0004",
        "signerFailure": "pilot-signerfail-0005",
    }
    if inputs.get("purchaseIds") != pinned_ids:
        errors.append(f"inputs.purchaseIds is {inputs.get('purchaseIds')!r}, expected the five pinned IDs")
    derived_tx = "0x" + sha256_text("mock-settlement|pilot-race-0002")
    if inputs.get("mockSettlementTxForRacePurchase") != derived_tx:
        errors.append("inputs.mockSettlementTxForRacePurchase does not re-derive from the pinned race purchase ID")
    pins = pack.get("pins", {})
    if not isinstance(pins, dict) or pins.get("verifier", {}).get("sha256") != sha256_bytes(SELF.read_bytes()):
        errors.append("pins.verifier.sha256 does not match verify_pack.py on disk")
    if not isinstance(pins, dict) or pins.get("harness", {}).get("path") != "scripts/x402-one-purchase-one-permit.mjs":
        errors.append("pins.harness.path is not the pinned harness path")

    # 4. Re-derive every record digest --------------------------------------
    record_ids = {"rows": [], "controls": [], "findings": []}

    def check_record_digest(kind, record):
        if not isinstance(record, dict):
            errors.append(f"{kind}: record is not an object")
            return
        record_id = record.get("id")
        record_ids[kind].append(record_id)
        digest = record.get("digest")
        body = {k: v for k, v in record.items() if k != "digest"}
        derived = value_digest(body)
        if digest != derived:
            errors.append(f"{kind}/{record_id}: digest {digest} != re-derived {derived}")
        verdict = record.get("verdict")
        checks = record.get("checks")
        if not isinstance(checks, list) or not checks:
            errors.append(f"{kind}/{record_id}: checks missing")
        elif any(c.get("ok") is not True for c in checks):
            errors.append(f"{kind}/{record_id}: a recorded check is not ok")

    for record in rows:
        check_record_digest("rows", record)
    for record in controls:
        check_record_digest("controls", record)
    for record in findings:
        check_record_digest("findings", record)

    def record(kind, record_id):
        for item in {"rows": rows, "controls": controls, "findings": findings}[kind]:
            if isinstance(item, dict) and item.get("id") == record_id:
                return item
        errors.append(f"missing {kind} record {record_id!r}")
        return {}

    # 5. Invariants ----------------------------------------------------------
    def require(condition, message):
        if not condition:
            errors.append(message)

    # Row 1: first create
    r1 = record("rows", "first-create")
    o1 = r1.get("observed", {})
    require(r1.get("verdict") == "PASS", "row 1 verdict is not PASS")
    require(r1.get("proposalRow") == 1, "row 1 proposalRow is not 1")
    require(o1.get("outcome") == "RESERVED" and o1.get("http") == 200 and o1.get("bodyCode") == "reserved", "row 1: first create is not RESERVED/200/reserved")
    require(o1.get("signerCalls") == 1 and o1.get("paidRequests") == 1, "row 1: signer/paid delta is not exactly one")
    require(o1.get("attachCode") == "SIGNED" and o1.get("artifactId") == "mock-signature:pilot-create-0001", "row 1: mock artifact was not attached once")
    require(o1.get("gateRowsBefore") == 0 and o1.get("gateRowsAfter") == 1, "row 1: gate row count is not 0 -> 1")

    # Row 2: 32 concurrent attempts
    r2 = record("rows", "concurrent-32-same-key")
    o2 = r2.get("observed", {})
    counts = o2.get("outcomeCounts", {})
    losers = {k: v for k, v in counts.items() if k != "RESERVED"}
    require(r2.get("verdict") == "PASS" and r2.get("proposalRow") == 2, "row 2 verdict/proposalRow is wrong")
    require(o2.get("attempts") == 32 and sum(counts.values()) == 32, "row 2: not 32 reported attempts")
    require(counts.get("RESERVED") == 1 and o2.get("reservedCount") == 1, "row 2: RESERVED count is not exactly one")
    require(set(losers) <= {"PENDING", "REPLAY"} and sum(losers.values()) == 31 and o2.get("loserCount") == 31, f"row 2: loser outcomes are not 31 PENDING/REPLAY (got {counts})")
    require(sorted(losers) == o2.get("loserCodes"), "row 2: loserCodes does not match outcomeCounts")
    require(o2.get("signerCalls") == 1 and o2.get("paidRequests") == 1, "row 2: signer/paid count is not exactly one")
    require(o2.get("winnerAttachCode") == "SIGNED" and o2.get("rowState") == "SIGNED" and o2.get("artifactId") == "mock-signature:pilot-race-0002", "row 2: winner artifact/state is wrong")
    require(o2.get("gateRowsBefore") == 1 and o2.get("gateRowsAfter") == 2, "row 2: gate row count is not 1 -> 2")

    # Row 3: same key after mock settlement
    r3 = record("rows", "replay-after-settlement")
    o3 = r3.get("observed", {})
    expected_tx = inputs.get("mockSettlementTxForRacePurchase")
    require(r3.get("verdict") == "PASS" and r3.get("proposalRow") == 3, "row 3 verdict/proposalRow is wrong")
    require(o3.get("settleCode") == "SETTLED" and o3.get("rowState") == "SETTLED", "row 3: row is not SETTLED")
    require(o3.get("outcome") == "RECEIPT_REPLAY" and o3.get("http") == 200 and o3.get("bodyCode") == "replay" and o3.get("replay") is True, "row 3: retry is not RECEIPT_REPLAY/200/replay")
    require(o3.get("signerCalls") == 0 and o3.get("paidRequests") == 0, "row 3: retry produced a signature or paid-shaped request")
    require(o3.get("receiptTransaction") == expected_tx and o3.get("receiptStatus") == "mock_settled", "row 3: original mock transaction reference is not exposed")
    require(o3.get("gateRowsBefore") == 2 and o3.get("gateRowsAfter") == 2, "row 3: retry created a row")

    # Row 4: changed intent
    r4 = record("rows", "changed-intent-conflict")
    o4 = r4.get("observed", {})
    probes = o4.get("probes", [])
    require(r4.get("verdict") == "PASS" and r4.get("proposalRow") == 4, "row 4 verdict/proposalRow is wrong")
    require(isinstance(probes, list) and len(probes) == 2, "row 4: expected two probes")
    if len(probes) == 2:
        p_amount, p_resource = probes
        require([p.get("name") for p in probes] == ["changed-amount", "changed-resource"], "row 4: probe names are wrong")
        for p in probes:
            require(p.get("outcome") == "INTENT_MISMATCH" and p.get("http") == 409 and p.get("bodyCode") == "intent_mismatch", f"row 4/{p.get('name')}: not INTENT_MISMATCH/409/intent_mismatch")
            require(p.get("signerCalls") == 0 and p.get("paidRequests") == 0, f"row 4/{p.get('name')}: conflict produced a signature or paid-shaped request")
            require(p.get("storedIntentDigest") == inputs.get("intentDigest"), f"row 4/{p.get('name')}: stored digest changed")
            require(value_digest(p.get("intent")) == p.get("intentDigest"), f"row 4/{p.get('name')}: probe intent digest does not re-derive")
        require(p_amount.get("incomingIntentDigest") == inputs.get("changedAmount", {}).get("intentDigest") and p_amount.get("intentDigest") == inputs.get("changedAmount", {}).get("intentDigest"), "row 4: changed-amount digest mismatch")
        require(p_resource.get("incomingIntentDigest") == inputs.get("changedResource", {}).get("intentDigest") and p_resource.get("intentDigest") == inputs.get("changedResource", {}).get("intentDigest"), "row 4: changed-resource digest mismatch")
        require(p_amount.get("intentDigest") != inputs.get("intentDigest") and p_resource.get("intentDigest") != inputs.get("intentDigest"), "row 4: a changed probe reuses the stored digest")
    require(o4.get("gateRowsBefore") == 2 and o4.get("gateRowsAfter") == 2 and o4.get("rowState") == "SETTLED", "row 4: gate rows or settled state changed")

    # Row 5: fresh ID
    r5 = record("rows", "fresh-id-second-purchase")
    o5 = r5.get("observed", {})
    require(r5.get("verdict") == "PASS" and r5.get("proposalRow") == 5, "row 5 verdict/proposalRow is wrong")
    require(o5.get("outcome") == "RESERVED" and o5.get("http") == 200 and o5.get("bodyCode") == "reserved", "row 5: fresh purchase ID did not reserve")
    require(o5.get("signerCalls") == 1 and o5.get("paidRequests") == 1 and o5.get("attachCode") == "SIGNED", "row 5: fresh purchase did not get one signing permit")
    require(o5.get("artifactId") == "mock-signature:pilot-fresh-0003", "row 5: artifact id is wrong")
    require(o5.get("gateRowsBefore") == 2 and o5.get("gateRowsAfter") == 3 and o5.get("freshRowState") == "SIGNED" and o5.get("distinctFromEarlier") is True, "row 5: fresh purchase was merged into the earlier purchase")
    require(o5.get("earlierRowState") == "SETTLED", "row 5: earlier settled row changed")

    # Controls
    c1 = record("controls", "unauthenticated-cannot-enter")
    oc1 = c1.get("observed", {})
    require(c1.get("verdict") == "PASS", "control 1 verdict is not PASS")
    require(oc1.get("outcome") == "UNAUTHENTICATED" and oc1.get("http") == 401 and oc1.get("bodyCode") == "unauthenticated", "control 1: asserted identity was not refused")
    require(oc1.get("signerCalls") == 0 and oc1.get("paidRequests") == 0 and oc1.get("gateRowsBefore") == 3 and oc1.get("gateRowsAfter") == 3, "control 1: refused attempt changed counters or rows")

    c2 = record("controls", "verified-payer-scopes-the-key")
    oc2 = c2.get("observed", {})
    require(c2.get("verdict") == "PASS", "control 2 verdict is not PASS")
    require(oc2.get("outcome") == "RESERVED" and oc2.get("http") == 200 and oc2.get("bodyCode") == "reserved", "control 2: second verified payer did not reserve independently")
    require(oc2.get("owner") == inputs.get("otherOwner") == "pilot-buyer-B", "control 2: second owner is wrong")
    require(oc2.get("gateRowsBefore") == 3 and oc2.get("gateRowsAfter") == 4 and oc2.get("ownerBRowState") == "RESERVED" and oc2.get("ownerARowState") == "SETTLED", "control 2: owner rows are wrong")
    require(oc2.get("signerCalls") == 0 and oc2.get("paidRequests") == 0, "control 2: controls should not sign or send")

    # Findings: recorded, not passes
    f1 = record("findings", "F1-signed-failed-settlement-retained")
    of1 = f1.get("observed", {})
    require(f1.get("verdict") == "FINDING" and f1.get("disposition") == "recorded-finding-not-pass", "F1: finding disposition is wrong")
    require(of1.get("reserveOutcome") == "RESERVED" and of1.get("attachCode") == "SIGNED", "F1: setup is not RESERVED -> SIGNED")
    require(of1.get("settlementAttempt", {}).get("outcome") == "mock_settlement_failed" and of1.get("settlementAttempt", {}).get("markSettledCalled") is False, "F1: mock settlement did not fail before markSettled")
    require(of1.get("retryOutcome") == "REPLAY" and of1.get("http") == 200 and of1.get("bodyCode") == "replay" and of1.get("replay") is True, "F1: retry is not REPLAY/replay")
    require(of1.get("signerCallsOnRetry") == 0 and of1.get("paidRequestsOnRetry") == 0, "F1: retry signed or sent again")
    require(of1.get("artifactExposedOnRetry") == "mock-signature:pilot-settlefail-0004" and of1.get("receiptExposedOnRetry") is None, "F1: retry artifact/receipt is wrong")
    require(of1.get("rowState") == "SIGNED" and of1.get("storedReceipt") is None and of1.get("fabricatedSettlement") is False, "F1: failed settlement changed the row or fabricated a receipt")
    require(of1.get("gateRowsBefore") == 4 and of1.get("gateRowsAfter") == 5, "F1: gate row count is not 3 -> 4")

    f2 = record("findings", "F2-unsigned-creation-failure-lapses-at-ttl")
    of2 = f2.get("observed", {})
    pg = of2.get("preGateFailure", {})
    sf = of2.get("signerFailure", {})
    require(f2.get("verdict") == "FINDING" and f2.get("disposition") == "recorded-finding-not-pass", "F2: finding disposition is wrong")
    require(pg.get("outcome") == "INVALID_INTENT_DIGEST" and pg.get("http") == 400 and pg.get("bodyCode") == "invalid_intent_digest" and pg.get("signerCalls") == 0 and pg.get("paidRequests") == 0, "F2: pre-gate validation failure is wrong")
    require(pg.get("gateRowsBefore") == 5 and pg.get("gateRowsAfter") == 5, "F2: pre-gate failure created a row")
    require(sf.get("reserveOutcome") == "RESERVED" and sf.get("http") == 200 and sf.get("bodyCode") == "reserved", "F2: unsigned reservation not RESERVED")
    require(sf.get("signerError") == "mock_signer_creation_failed" and sf.get("signerCalls") == 0 and sf.get("paidRequests") == 0 and sf.get("artifactProduced") is False, "F2: signer failure produced an artifact or request")
    dup = sf.get("duplicateWhileReserved", {})
    exp = sf.get("afterExpiry", {})
    require(dup.get("outcome") == "PENDING" and dup.get("http") == 503 and dup.get("bodyCode") == "settlement_pending" and dup.get("replay") is True, "F2: duplicate while reserved is not PENDING/503")
    require(exp.get("at") == 1090 and exp.get("outcome") == "RESERVATION_LAPSED" and exp.get("http") == 409 and exp.get("bodyCode") == "reservation_lapsed" and exp.get("replay") is False, "F2: expiry is not RESERVATION_LAPSED at 1090")
    require(sf.get("lateAttachCode") == "RESERVATION_EXPIRED" and sf.get("settleWithoutArtifactCode") == "NOT_SIGNED", "F2: late attach or settlement without artifact is wrong")
    require(sf.get("rowState") == "RESERVED" and sf.get("storedReceipt") is None and sf.get("fabricatedSettlement") is False, "F2: unsigned failure fabricated a receipt or moved the row")
    require(sf.get("gateRowsBefore") == 5 and sf.get("gateRowsAfter") == 6, "F2: gate row count is not 4 -> 5")

    # Summary
    require(len(rows) == 5 and [r.get("id") for r in rows] == ["first-create", "concurrent-32-same-key", "replay-after-settlement", "changed-intent-conflict", "fresh-id-second-purchase"], "rows are not the five pinned rows in order")
    require(len(controls) == 2 and len(findings) == 2, "controls/findings counts are not 2/2")
    require(summary.get("rows") == 5 and summary.get("pass") == 5 and summary.get("fail") == 0, "summary row counts are wrong")
    require(summary.get("controls") == 2 and summary.get("controlsPass") == 2 and summary.get("findings") == 2, "summary control/finding counts are wrong")
    require(all(r.get("verdict") == "PASS" for r in rows), "a row verdict is not PASS")
    require(all(c.get("verdict") == "PASS" for c in controls), "a control verdict is not PASS")
    require(all(f.get("verdict") == "FINDING" for f in findings), "a finding verdict is not FINDING")
    require(inputs.get("raceWorkers") == 32, "inputs.raceWorkers is not 32")

    if errors:
        return fail(errors)

    pack_sha = sha256_bytes(PACK.read_bytes())
    manifest_sha = sha256_bytes(MANIFEST.read_bytes())
    print(
        "PACK VERIFY OK: manifest ok (2 files, exact file set); 5/5 rows; 2/2 controls; "
        "2 findings recorded; all row digests, intent digests and invariants re-derived"
    )
    print(f"pack sha256 {pack_sha}")
    print(f"manifest sha256 {manifest_sha}")
    print("VERIFIED != SAFE · PASS != SAFE — unsigned local records; verifier checks internal consistency, not that the run happened.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
