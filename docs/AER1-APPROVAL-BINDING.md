# AER-1 Approval-Binding Profile v1 — implementation note

**Status:** verification surface implemented and tested offline. **NOT_DEPLOYED**
as a hosted service; no production authorization or settlement is claimed.

CoreGuard now ships a fail-closed checker for Brennan Zambo's AER-1
Approval-Binding Profile draft v1. The profile is additive over the closed
`draft-zambo-aer1-26` specification: an offer, an acceptance or refusal, an
execution receipt, and a handover packet are ordinary AER-1 `0.4` records bound
by `{id, output_hash}` citations inside their committed payloads.

## Files

- `packages/agent-commerce/aer1-approval-binding.mjs` — pure Node checker.
- `scripts/aer1-approval-binding.mjs` — CLI for one chain or a vector folder.
- `examples/aer1-approval-binding/vectors/` — the six supplied synthetic vectors,
  unchanged (`v1-happy-chain`, `v2-uncovered-job`, `v3-tampered-acceptance`,
  `v4-refusal-chain`, `v5-broken-citation`, `v6-execution-after-refusal`).
- `test/integrations/aer1-approval-binding.test.mjs` — vector, CLI, and negative
  controls.

## Decisions and fail-closed additions

The supplied `check_chain.py` produces the six expected outcomes, but its checks
are narrower than the profile text in several places. CoreGuard's checker keeps
the same outcome classes and adds:

1. **Record shape and commitment checks** — `canonical_bytes` must be strict
   base64 and canonical JSON; `output_hash`, `canonical_byte_length`,
   `metadata_hash`, and `input_hash` must recompute.
2. **Job identity** — every record must agree on one non-empty `job_id`.
3. **Refusal reason required** — a `refused` acceptance without a non-empty
   `outputs.reason` fails closed instead of passing as a refusal.
4. **Coverage must be committed** — both offer and execution must carry a valid
   `tool_call` with a name and an arguments object; missing calls cannot compare
   equal as `{}` and pass. Arguments compare canonically in full.
5. **No dangling packet** — a packet presented without its execution record
   fails verification.
6. **Party fields present** — missing `to`/`responder` values cannot compare
   equal.
7. **Timestamp form and instant order** — RFC 3339 timestamps are validated and
   compared as instants, including offsets.

## Input packs reviewed on 2026-12-29

- **AER-1 profile bundle** — profile draft v1, six vectors, `check_chain.py`,
  `build_vectors.py`. The ZIP does not include the `run_vectors.py` file named
  in section 8 of the profile; the CLI's `--vectors` mode covers the same six
  vectors. All six supplied outcomes reproduce.
- **CoreGuard/AER-1 PoC pack v1 and v2** — v2 fixes a real gap in v1: v1's first
  check was unconditional (`check(..., True, ...)`), so a flipped decision byte
  would not fail that check. v2 recomputes the decision hash and compares it to
  the pair's committed value. The supplied v2 verifier still compares only the
  wrapper `result_text` and does not tie it to the execution receipt's committed
  output; CoreGuard's `examples/aer1-decision-binding/verify_pair.py` adds a
  separate check for that binding, alongside the external manifest pin, full
  canonical tool-call coverage, and optional maker attribution.

Honest labels remain unchanged: the decision record in the supplied PoC is a
**fixture**, not produced or endorsed by CoreGuard; the execution receipt is
real and issued by Zambo; the pair record is local. The tests and vectors in
this repository are synthetic fixtures. Nothing here claims an external audit,
investment, partnership, customer, or deployment.
