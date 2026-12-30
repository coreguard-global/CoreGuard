# AER-1 Approval-Binding Profile v1 — CoreGuard verification surface

This folder carries the six synthetic test vectors from Brennan Zambo's AER-1
Approval-Binding Profile draft v1 (`vectors/v1-happy-chain` through
`v6-execution-after-refusal`), plus CoreGuard's own fail-closed chain checker at
`packages/agent-commerce/aer1-approval-binding.mjs`.

The profile rides ordinary AER-1 `0.4` records and committed
`{id, output_hash}` citations. It does not amend or extend `draft-zambo-aer1-26`.

## Run

```text
node scripts/aer1-approval-binding.mjs --vectors examples/aer1-approval-binding/vectors
node scripts/aer1-approval-binding.mjs examples/aer1-approval-binding/vectors/v1-happy-chain
node scripts/aer1-approval-binding.mjs <chain_dir> --decision examples/aer1-decision-binding/decision.json
python3 examples/aer1-approval-binding/run_vectors.py
python3 examples/aer1-approval-binding/run_vectors.py <vector_dir>
```

`run_vectors.py` is the cold Python version of the profile's section 8 command.
The supplied profile ZIP named `run_vectors.py` but did not include it; this
file closes that gap and applies the same stricter checks as the Node checker.

`--decision` binds a CoreGuard authorization decision record to the offer root:
canonical non-fixture `allow` decision, the exact committed `tool_call`, the
authorized party (`subject` equals the offer's `to`), and a decision time at or
before the offer. A mismatch fails the chain (exit 1).

Outcomes, matching the profile:

| Outcome | Exit | Meaning |
|---|---:|---|
| `CHAIN VERIFIED` | 0 | Every record verifies, citations recompute, party/job/identity/coverage/delivery/order hold |
| `CHAIN VERIFICATION FAILED` | 1 | Bytes, citations, or required record shape failed |
| `REJECTED: <reason>` | 2 | Authentic records and exact citations, but no covered chain |

## What CoreGuard adds beyond the supplied reference checker

- Checks `input_hash` for every record as well as `output_hash`,
  `canonical_byte_length`, and `metadata_hash`.
- Refuses non-canonical `canonical_bytes`, missing or malformed `tool_call`,
  missing refusal `reason`, missing party identifiers, and a packet presented
  without its execution record.
- Checks job identity across every record (`job_id`), not only the tool call.
- Parses RFC 3339 timestamps for form and instant order, including offsets, not
  by lexicographic string order alone.
- Compares the whole committed `tool_call` (name and complete arguments object)
  canonically; a partial argument match is never coverage.

Honest boundary: the vectors are synthetic fixtures authored by Brennan Zambo.
CoreGuard did not produce the offer, acceptance, execution, or packet records
and makes no endorsement, partnership, or production-deployment claim. A
verified chain proves record integrity and agreement binding; it does not prove
the work or price was correct, that policy was followed, or that money moved.
