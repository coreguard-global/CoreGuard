# Payload commitment derivation (VF-CG-02-R2)

This document defines exactly how `payload-commitment.json` is derived so
Vaultfire can re-derive it independently from its withheld worksheet copy and
get the same digests.

## 1. Canonicalizer

Canonical bytes are produced with RFC 8785 (JSON Canonicalization Scheme, JCS)
over UTF-8, implemented by `examples/var1-offline-assurance/rfc8785-jcs.mjs`:

- object keys sorted by UTF-16 code units (not locale order);
- no insignificant whitespace;
- numbers serialized with ECMAScript Number::toString, `-0` as `0`;
- strings use minimal JSON escaping with literal UTF-8 for other characters;
- duplicate keys, lone UTF-16 surrogates and non-finite numbers are rejected.

The same module is checked against RFC 8785 reference vectors in
`test/integrations/vaultfire-model-a-r2-fixture.test.mjs` and in the VAR/1 JCS
test suite. The nine-field R2 payloads contain only ASCII strings and
integers, and each of the 33 payloads is tested to produce identical bytes to
the sorted-key compact JSON used by the pinned signature verifier.

## 2. Input order

Entries are taken from `unsigned-payload-worksheet.json` in worksheet order.
That order equals `case-mapping-v1.json` order with `A13` removed: 33 entries,
no duplicates, no `A13`. The verifier rejects any other count, order, repeat or
member. `A13` has no attestation entry and no commitment entry; it stays in the
34-case report and comparison as the missing-attestation negative case
(evaluated `HOLD` / `ISSUER_ATTESTATION_MISSING`), never dropped.

## 3. Per-payload digest

For each entry `{case_id, payload}`:

```text
payload_jcs_bytes   = JCS(payload)                     # UTF-8
payload_jcs_sha256  = "sha256:" + hex(SHA-256(payload_jcs_bytes))
```

`payload_jcs_bytes` are exactly the bytes Vaultfire signs for that payload.
There is no domain prefix on a per-payload digest, because it commits to the
signed message bytes themselves.

## 4. Payload set digest

The set digest is a single SHA-256 over the JCS UTF-8 bytes of this
domain-separated object (no concatenation of per-payload digests):

```json
{
  "schema": "coreguard.vf-model-a.r2-payload-set/1",
  "experiment": "VF-CG-02-R2",
  "receiver_fixture_sha256": "<R2 receiver pin>",
  "case_mapping_sha256": "<34-case mapping pin>",
  "revision_manifest_pin": "<upstream revision manifest pin>",
  "a13_status": "UNSIGNED_BY_DESIGN",
  "entries": [
    { "case_id": "A01", "payload": { "...": "nine fields" } }
  ]
}
```

`entries` is the ordered array of all 33 worksheet entries. The schema string
and the bound pins provide domain separation; `A13` is not in `entries`.
Missing, duplicate, reordered or extra entries fail verification.

## 5. Independent re-derivation

From the worksheet bytes and the repository's JCS module:

```js
import { createHash } from "node:crypto";
import { canonicalizeJcs } from "./examples/var1-offline-assurance/rfc8785-jcs.mjs";

const sha = (b) => "sha256:" + createHash("sha256").update(b).digest("hex");
const ws = JSON.parse(worksheetBytes.toString("utf8"));
const perPayload = ws.entries.map((e) => ({
  case_id: e.case_id,
  payload_jcs_sha256: sha(Buffer.from(canonicalizeJcs(e.payload), "utf8")),
}));
const setDigest = sha(Buffer.from(canonicalizeJcs({
  schema: "coreguard.vf-model-a.r2-payload-set/1",
  experiment: "VF-CG-02-R2",
  receiver_fixture_sha256: ws.receiver_fixture_sha256,
  case_mapping_sha256: ws.case_mapping_sha256,
  revision_manifest_pin: ws.revision_manifest_pin,
  a13_status: "UNSIGNED_BY_DESIGN",
  entries: ws.entries.map((e) => ({ case_id: e.case_id, payload: e.payload })),
}), "utf8"));
```

`perPayload` must equal `payload-commitment.json#payloads`, and `setDigest`
must equal both `payload-commitment.json#payload_set_sha256` and the value
printed by `verify-r2-set.mjs`.
