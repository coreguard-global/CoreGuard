# CoreGuard Verifiable Execution Receipt v1 (VER/1)

**Status:** PROTOTYPE  
**Claim boundary:** VER/1 is a proposed deterministic receipt specification. It does not replace existing CGEP/1 receipt formats and does not by itself assert third-party audits, production deployments, or external integrations.

## Principle

> Never trust an intention. Verify the operation. Preserve the evidence.

Authorization, Execution, and Settlement are **three independent stages** and MUST NEVER be merged:
- A valid signature proves **Authorization**, not that the executed operation matched intent.
- Observed **Execution** does not establish **Settlement** or finality.
- Missing, malformed, or unverifiable evidence MUST fail closed as `NOT_VERIFIED` — never silently downgraded to approval.

## Required Fields

| Field | Type | Description |
|---|---|---|
| `version` | `"VER/1"` | Specification version identifier. |
| `status` | `"PROTOTYPE"` | Maturity tag for this specification profile. |
| `requester` | `object` | Identity scheme, identifier, and identity evidence references. |
| `intent` | `object` | Requested action, asset, unit, amount (decimal string for big integers), recipient, and constraints. |
| `authorization` | `object` | Applied policy IDs/versions, authorization evidence, stage `verdict`, and declared `scope`. |
| `execution` | `object` | Observed execution payload, evidence references, stage `verdict`, and declared `scope`. |
| `settlement` | `object` | Observed settlement/finality data, evidence references, stage `verdict`, and declared `scope`. |
| `context` | `object` | Network identifier, `observed_at`, `evaluated_at`, `clock_source`, `transaction_id`, `block_id`. |
| `verdict` | `"VERIFIED" \| "NOT_VERIFIED" \| "REJECTED"` | Overall fail-closed verdict. |
| `not_verified` | `array` | Explicit list of everything NOT verified (`{ stage, code, explanation }`). Required even when empty. |
| `evidence` | `array` | Content-addressed evidence references (`{ id, sha256, provenance, uri }`). |
| `signatures` | `array` | Detached signature records (`{ algorithm, key_id, digest, signature }`). Required even when empty. |

## Verdict Aggregation (Fail-Closed)

1. If any stage (`authorization`, `execution`, `settlement`) is `REJECTED` → overall `verdict = "REJECTED"`.
2. Else if any stage is `NOT_VERIFIED` OR `not_verified.length > 0` OR required signatures/evidence are unvalidated → overall `verdict = "NOT_VERIFIED"`.
3. Else → `verdict = "VERIFIED"`.
4. Only `VERIFIED` may pass a gate. Both `NOT_VERIFIED` and `REJECTED` deny passage.

## Canonical Hashing

1. Remove top-level `signatures` from the receipt object (keep all other fields, including `not_verified`).
2. Recursively serialize all objects with keys sorted lexicographically by UTF-16 code units; preserve array order; no insignificant whitespace; UTF-8 encoding; reject duplicate keys, `NaN`, `Infinity`, `-0`, and unsafe integers.
3. Compute lowercase hexadecimal `SHA-256` over the resulting UTF-8 bytes.
4. Signatures sign the raw 32-byte digest and record the hex digest in each signature entry.

## Illustrative Example (Unsigned → `NOT_VERIFIED`)

```json
{
  "version": "VER/1",
  "status": "PROTOTYPE",
  "requester": { "scheme": "local", "identifier": "agent-demo-1", "evidence": [] },
  "intent": { "action": "transfer", "asset": "USDC", "unit": "minor", "amount": "1000000", "recipient": "GEXAMPLE...", "constraints": { "network": "stellar:testnet" } },
  "authorization": { "policies": [{ "id": "agent-spend-v1", "version": "1" }], "evidence": [], "verdict": "NOT_VERIFIED", "scope": "spending policy" },
  "execution": { "observed": null, "evidence": [], "verdict": "NOT_VERIFIED", "scope": "transfer execution" },
  "settlement": { "observed": null, "evidence": [], "verdict": "NOT_VERIFIED", "scope": "ledger finality" },
  "context": { "network": "stellar:testnet", "observed_at": null, "evaluated_at": "2026-12-03T00:00:00Z", "clock_source": "fixture", "transaction_id": null, "block_id": null },
  "verdict": "NOT_VERIFIED",
  "not_verified": [
    { "stage": "authorization", "code": "MISSING_EVIDENCE", "explanation": "No authenticated policy proof supplied." },
    { "stage": "execution", "code": "UNOBSERVED", "explanation": "Execution not observed." },
    { "stage": "settlement", "code": "UNOBSERVED", "explanation": "Settlement not observed." },
    { "stage": "receipt", "code": "UNSIGNED", "explanation": "No signature attached." }
  ],
  "evidence": [],
  "signatures": []
}
```
