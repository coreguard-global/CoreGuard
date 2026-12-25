#!/usr/bin/env python3
"""VF-CG-02 v3 independent differential verifier (stdlib only).

Computes decisions from pinned authority stores + inputs. Does NOT read
`expected` to decide; it compares computed vs expected after computation.
Also verifies manifest SHA-256 hashes over raw published file bytes.
"""
from __future__ import annotations
import hashlib, json, os, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
KNOWN_STATUS = {"ACTIVE", "REVOKED", "SUSPENDED", "UNKNOWN"}
VALID_FOR_MATCH = {"ACTIVE"}


def sha256_bytes(b: bytes) -> str:
    return "sha256:" + hashlib.sha256(b).hexdigest()


def load_json(p: Path):
    return json.loads(p.read_bytes().decode("utf-8"))


def verify_manifest_and_files(here: Path):
    manifest_path = here / "manifest.json"
    try:
        manifest_raw = manifest_path.read_bytes()
        manifest = json.loads(manifest_raw.decode("utf-8"))
    except Exception:
        return {"ok": False, "errors": ["manifest missing or unreadable"], "manifest": None, "manifestSha256": None}
    errors = []
    manifest_sha256 = sha256_bytes(manifest_raw)
    files = manifest.get("files")
    if not isinstance(files, dict):
        return {"ok": False, "errors": ["manifest.files missing"], "manifest": manifest, "manifestSha256": manifest_sha256}
    required = ["README.md", "wire-format-v3.schema.json", "authority-status-active.json", "authority-status-revoked.json", "bundle.json", "verify.mjs", "build.mjs"]
    for name in required:
        if name not in files:
            errors.append(f"manifest missing required file entry: {name}")
    for name, expected in files.items():
        if not isinstance(name, str) or ".." in name or name.startswith("/") or name.startswith("\\") or "/" in name or "\\" in name:
            errors.append(f"invalid manifest entry name: {name}")
            continue
        full = here / name
        try:
            actual = sha256_bytes(full.read_bytes())
        except Exception:
            errors.append(f"missing/unreadable file: {name}")
            continue
        if actual != expected:
            errors.append(f"file hash mismatch: {name}")
    return {"ok": len(errors) == 0, "errors": errors, "manifest": manifest, "manifestSha256": manifest_sha256}


def load_store(bundle, store_file, here: Path, integrity):
    if not integrity or integrity.get("ok") is not True:
        return None, "UNVERIFIABLE_STATUS"
    if not isinstance(store_file, str) or ".." in store_file or store_file.startswith("/") or "/" in store_file or "\\" in store_file:
        return None, "UNVERIFIABLE_STATUS"
    manifest_files = (integrity.get("manifest") or {}).get("files") or {}
    if store_file not in manifest_files:
        return None, "UNVERIFIABLE_STATUS"
    full = here / store_file
    try:
        raw = full.read_bytes()
        store = json.loads(raw.decode("utf-8"))
    except Exception:
        return None, "UNVERIFIABLE_STATUS"
    if sha256_bytes(raw) != manifest_files[store_file]:
        return None, "UNVERIFIABLE_STATUS"
    ctx = bundle.get("publicContext") or {}
    if store.get("authoritativeForFixture") is not True: return None, "UNVERIFIABLE_STATUS"
    if store.get("schema") != "coreguard.vf-cg-02.v3.authority-status-store/1": return None, "UNVERIFIABLE_STATUS"
    if store.get("syntheticInstance") != ctx.get("syntheticInstance"): return None, "UNVERIFIABLE_STATUS"
    if store.get("mandateId") != ctx.get("mandateId"): return None, "UNVERIFIABLE_STATUS"
    if store.get("mandateRevision") != ctx.get("mandateRevision"): return None, "UNVERIFIABLE_STATUS"
    if not isinstance(store.get("sourceId"), str) or not store.get("sourceId"): return None, "UNVERIFIABLE_STATUS"
    records = store.get("records")
    if not isinstance(records, list): return None, "UNVERIFIABLE_STATUS"
    ids = [r.get("recordId") for r in records if isinstance(r, dict)]
    if len(ids) != len(set(ids)): return None, "UNVERIFIABLE_STATUS"
    store["_integrityVerified"] = True
    store["_verifiedFile"] = store_file
    return store, None


def is_int(n):
    return isinstance(n, int) and not isinstance(n, bool)


def evaluate_case(case, ctx, store):
    inp = (case or {}).get("inputs") or {}
    eval_time = inp.get("evaluationTime")
    max_age = (ctx or {}).get("maxStatusAgeSeconds")

    if not store or store.get("_integrityVerified") is not True:
        return {"decision": "HOLD", "reason": "UNVERIFIABLE_STATUS"}
    if store.get("authoritativeForFixture") is not True:
        return {"decision": "HOLD", "reason": "UNVERIFIABLE_STATUS"}

    record_id = inp.get("authorityStatusRecordId")
    if not isinstance(record_id, str) or not record_id:
        return {"decision": "HOLD", "reason": "UNVERIFIABLE_STATUS"}
    matches = [r for r in store.get("records", []) if isinstance(r, dict) and r.get("recordId") == record_id]
    if len(matches) != 1:
        return {"decision": "HOLD", "reason": "UNVERIFIABLE_STATUS"}
    rec = matches[0]

    bindings = [
        [inp.get("syntheticInstance"), ctx.get("syntheticInstance"), store.get("syntheticInstance")],
        [inp.get("mandateId"), ctx.get("mandateId"), store.get("mandateId")],
        [inp.get("mandateRevision"), ctx.get("mandateRevision"), store.get("mandateRevision")],
        [inp.get("operation"), ctx.get("operation")],
        [inp.get("approvedExecutorRole"), (ctx.get("approvedExecutor") or {}).get("role")],
    ]
    for group in bindings:
        if any(v is None or v == "" for v in group): return {"decision": "HOLD", "reason": "UNVERIFIABLE_STATUS"}
        if not all(v == group[0] for v in group): return {"decision": "HOLD", "reason": "UNVERIFIABLE_STATUS"}
    if inp.get("authorityStoreFile") != store.get("_verifiedFile"):
        return {"decision": "HOLD", "reason": "UNVERIFIABLE_STATUS"}
    if not isinstance(store.get("sourceId"), str) or not store.get("sourceId"):
        return {"decision": "HOLD", "reason": "UNVERIFIABLE_STATUS"}
    if not is_int(rec.get("statusSequence")) or rec.get("statusSequence") < 0:
        return {"decision": "HOLD", "reason": "UNVERIFIABLE_STATUS"}

    status = rec.get("status")
    if not isinstance(status, str) or status not in KNOWN_STATUS:
        return {"decision": "HOLD", "reason": "UNVERIFIABLE_STATUS"}
    observed = rec.get("observedAt")
    if not is_int(eval_time) or not is_int(observed) or not is_int(max_age) or max_age < 0:
        return {"decision": "HOLD", "reason": "UNVERIFIABLE_STATUS"}
    if observed > eval_time:
        return {"decision": "HOLD", "reason": "UNVERIFIABLE_STATUS"}
    age = eval_time - observed
    if age > max_age:
        return {"decision": "HOLD", "reason": "STALE_STATUS"}
    expiry = rec.get("expiry")
    if not is_int(expiry):
        return {"decision": "HOLD", "reason": "UNVERIFIABLE_STATUS"}
    if eval_time >= expiry:
        return {"decision": "HOLD", "reason": "REVOKED_OR_EXPIRED"}
    rev = rec.get("revocationEffectiveAt")
    if rev is not None:
        if not is_int(rev): return {"decision": "HOLD", "reason": "UNVERIFIABLE_STATUS"}
        if rev <= eval_time: return {"decision": "HOLD", "reason": "REVOKED_OR_EXPIRED"}
    if status == "REVOKED":
        return {"decision": "HOLD", "reason": "REVOKED_OR_EXPIRED"}
    if status not in VALID_FOR_MATCH:
        return {"decision": "HOLD", "reason": "UNVERIFIABLE_STATUS"}
    approved = ctx.get("approvedIntentCommitment")
    prepared = inp.get("preparedIntentCommitment")
    if not isinstance(approved, str) or not isinstance(prepared, str) or not approved or not prepared:
        return {"decision": "HOLD", "reason": "UNVERIFIABLE_STATUS"}
    if prepared != approved:
        return {"decision": "HOLD", "reason": "MISMATCH"}
    return {"decision": "MATCH", "reason": "MATCH_POLICY_INPUT_ONLY"}


def main():
    bundle = load_json(HERE / "bundle.json")
    integrity = verify_manifest_and_files(HERE)
    if not integrity["ok"]:
        print("VF-CG-02-v3 (python): FAIL (integrity)")
        for e in integrity["errors"]:
            print(" -", e)
        sys.exit(1)
    ctx = bundle.get("publicContext") or {}
    stores = {}
    def get_store(name):
        if name in stores: return stores[name]
        s, err = load_store(bundle, name, HERE, integrity)
        stores[name] = (s, err)
        return stores[name]
    ok = True
    for case in bundle.get("cases", []):
        s, _ = get_store(case.get("inputs", {}).get("authorityStoreFile"))
        computed = evaluate_case(case, ctx, s)
        expected = case.get("expected") or {}
        match = computed == expected
        print(("OK" if match else "FAIL") + f" {case.get('id')} -> computed={computed['decision']}/{computed['reason']} expected={expected.get('decision')}/{expected.get('reason')}")
        if not match: ok = False
    if not ok:
        print("VF-CG-02-v3 (python): FAIL")
        sys.exit(1)
    print(f"VF-CG-02-v3 (python): OK ({len(bundle.get('cases',[]))} cases, decision computed independently from pinned authority store + inputs)")
    print(f"Manifest SHA-256: {integrity['manifestSha256']}")


if __name__ == "__main__":
    main()
