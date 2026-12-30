# AER-1 approval-binding profile: implementation and hardening notes

CoreGuard reviewed the upstream `aer1-approval-binding-profile-bundle.zip`
(AER-1 approval-binding profile draft, version 1, Dec 29, 2026, by Brennan
Zambo, creator of AER-1). This page records what the bundle contains, the
gaps found, and the executable implementation now in the repository.

The runnable example is in
[`examples/aer1-approval-binding/`](../examples/aer1-approval-binding/README.md).

## What the bundle contains

- `PROFILE.md`: a four-record chain (offer, acceptance, execution, handover
  packet) in which each record is an AER-1 v1.0 record (schema `0.4`,
  `sha256`, canonical JSON bytes) and each step cites the previous record by
  `{id, output_hash}`.
- `check_chain.py`: a cold checker with three outcome classes and exit codes
  `0` (verified), `1` (verification failed), `2` (rejected).
- `build_vectors.py` and six vectors (`v1` to `v6`).
- `checker_output.txt`: recorded checker output for the six vectors.

## Gaps found in the bundle

1. **`run_vectors.py` is missing.** `PROFILE.md` instructs the reader to run
   `python3 run_vectors.py`, but no such file exists in the archive.
2. **Refusal reason not enforced.** The profile requires a refusal to state
   its reason; the checker accepted a refusal with a missing or empty reason
   and still printed a rejection.
3. **Accepted chain without execution could verify.** With only an offer and
   an accepted acceptance, the checker returned `CHAIN VERIFIED`; with an
   execution but no packet it also returned `CHAIN VERIFIED`.
4. **Packet without execution was skipped.** A packet that cited a missing
   execution receipt was not flagged.
5. **Weak execution coverage.** The checker compared only
   `tool_call["name"]`; extra or changed arguments were not detected.
6. **No canonical-form check.** A record whose hashes recomputed over
   non-canonical payload bytes still passed.
7. **No job consistency or packet consistency check.** `job_id` could differ
   between offer, acceptance, execution and packet; packet `outputs.chain`
   could be other than `"complete"`; packet delivered result could differ
   from the execution result.
8. **Responder / executor identity not checked.** Any responder could accept
   an offer addressed to another party, and any executor could run the
   accepted job.
9. **`input_hash` and the record envelope were not checked.**

## What the repository now contains

`examples/aer1-approval-binding/` adds:

- Hardened `check_chain.py` with all checks above, keeping the upstream CLI,
  outcome classes and exit codes. Upstream vectors v1-v6 still match their
  expected outcomes.
- A Node implementation (`chain.mjs`) with the same outcome classes and exit
  codes, plus a bridge from a CoreGuard authorization decision record into
  the offer's `inputs.decision` citation. The bridge accepts only verdict
  `allow`; a `deny` decision (synthetic out-of-schema negative fixture, since
  the emitter emits only `allow` or `hold`) makes it throw
  `DecisionBridgeError` code `DECISION_NOT_ALLOW` and build no offer.
- `run.mjs`, which replaces the missing `run_vectors.py`: it runs all 18
  vectors through both checkers, checks parity, and proves the synthetic
  decision-bound chain end to end.
- Twelve hardening vectors (`v7` to `v18`) built by
  `build_hardening_vectors.py`: refusal without reason, extra execution
  argument, wrong executor, packet result drift, packet without execution,
  accepted without execution, execution with wrong acceptance citation,
  wrong responder, non-canonical payload, job_id mismatch, plus positive
  controls for a named delegate executor and argument key order.
- Upstream `build_vectors.py` and vectors v1-v6 kept byte-for-byte, with
  provenance noted in the README.

## Run the check

From the repository root:

```bash
node examples/aer1-approval-binding/run.mjs
```

The command exits 0 only when every vector matches its expected outcome
class in Node and Python and the CoreGuard decision-bound chain verifies.
This is a synthetic fixture demonstration. A verified chain does not prove
the work was correct, that policy was followed, who operated either system,
or that money moved.
