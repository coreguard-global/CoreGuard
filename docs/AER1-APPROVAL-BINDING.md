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
- `examples/aer1-approval-binding/run_vectors.py` — cold Python vector runner
  (standard library only). Closes the profile bundle gap: PROFILE.md section 8
  names `run_vectors.py`, and the supplied ZIP did not contain it. It reproduces
  the six expected outcomes and supports one chain per `check_chain.py`.
- `test/integrations/aer1-approval-binding.test.mjs` — vector, CLI, and negative
  controls, plus the decision-authority binding below.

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

## Decision authority binding (CoreGuard addition)

The profile's chain root is an offer. CoreGuard's product question is one step
earlier: did CoreGuard authorize the work the offer proposes?
`verifyDecisionCoversOffer()` in `packages/agent-commerce/aer1-approval-binding.mjs`
(CLI flag `--decision <decision.json>` on a single chain) binds the emitted
CoreGuard authorization decision record (`coreguard.authorization-decision/1`) to
the offer root. It fails closed unless:

- the decision file bytes are canonical JSON, schema
  `coreguard.authorization-decision/1`, kind `authorization_decision`;
- the verdict is `allow` and the record is not labelled `fixture: true`;
- the decision's committed `tool_call` (name and complete arguments object)
  equals the offer's committed `inputs.tool_call`;
- the decision `subject` equals the offer counterparty `inputs.to` — the party
  the decision authorized is the party the offer covers;
- the decision `created_at` is at or before the offer `created_at` (authority
  precedes the offer);
- the offer record verifies on its own bytes.

When the binding passes, the decision's `output_hash` (SHA-256 of its canonical
file bytes) is printed so it can be cited by id and hash in later records. A
failure makes the chain outcome `CHAIN VERIFICATION FAILED` (exit 1). The
binding is optional: without `--decision` the profile check is unchanged, and
the supplied fixture-shaped PoC pack is never treated as a CoreGuard decision.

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
  output, and its coverage check compares only the tool name and `symbol` rather
  than the complete canonical arguments object; CoreGuard's
  `examples/aer1-decision-binding/verify_pair.py` adds a separate check for that
  binding, alongside the external manifest pin, full canonical tool-call
  coverage, and optional maker attribution. The supplied decision record is a
  labelled fixture; the real Zambo execution receipt inside the pack recomputes
  and verifies on its own bytes, as our review reproduced.

Honest labels remain unchanged: the decision record in the supplied PoC is a
**fixture**, not produced or endorsed by CoreGuard; the execution receipt is
real and issued by Zambo; the pair record is local. The tests and vectors in
this repository are synthetic fixtures. Nothing here claims an external audit,
investment, partnership, customer, or deployment.
