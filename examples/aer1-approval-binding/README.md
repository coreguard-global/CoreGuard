# AER-1 approval-binding profile: worked example and hardened checker

This folder is a self-contained, offline implementation of the AER-1
approval-binding profile draft (version 1, Dec 29, 2026) by Brennan Zambo,
creator of AER-1, together with the hardening checks CoreGuard added after
reviewing the upstream bundle and a bridge from a CoreGuard authorization
decision record into the profile's offer citation.

It answers one question with records alone: **can two parties show, after
the fact, that what ran is what was offered and accepted?** The chain is
offer -> acceptance -> execution -> handover packet, and every record is
checked as part of one claim.

## Run it

From the repository root:

```bash
node examples/aer1-approval-binding/run.mjs
```

This runs all 18 vectors through the Node checker and, when `python3` is
available, through `check_chain.py` too, and checks that both agree on every
outcome class and exit code. It also builds a synthetic chain whose offer
cites the committed CoreGuard decision (`examples/aer1-decision-binding/decision.json`)
by id and hash, and verifies it in both checkers. Exit 0 means every vector
matched its expected outcome class.

Other entry points (text, not run by the docs contract):

```text
python3 examples/aer1-approval-binding/check_chain.py examples/aer1-approval-binding/vectors/v1-happy-chain
python3 examples/aer1-approval-binding/build_vectors.py             # rebuild upstream v1-v6 (byte-identical)
python3 examples/aer1-approval-binding/build_hardening_vectors.py   # rebuild CoreGuard v7-v18
```

## Outcome classes and exit codes

Following draft-zambo-aer1-26 section 6, a rejection is never reported as a
failure:

| Outcome | Exit | Meaning |
| --- | --- | --- |
| `CHAIN VERIFIED` | 0 | Offer, acceptance, execution and handover packet check together as one chain. |
| `CHAIN VERIFICATION FAILED` | 1 | A hash, byte length, envelope, canonical form or citation does not recompute. Bytes changed or the wrong record was cited. |
| `REJECTED: <reason>` | 2 | Records are authentic and citations exact, but they do not form a covered chain: refused offer, uncovered job, wrong responder, wrong executor, mismatched job_id, out-of-order records, or an accepted chain missing execution or packet. |

## What the hardened checker adds over the upstream bundle

The upstream `PROFILE.md` names `run_vectors.py`, which is not in the
archive. `run.mjs` replaces it. The upstream `check_chain.py` also accepted
several under-specified chains; each fix has a vector here:

| Vector | Check added | Expected |
| --- | --- | --- |
| `v7-refusal-no-reason` | A refusal must carry a non-empty reason. | FAILED |
| `v8-execution-extra-argument` | Coverage compares the complete canonical arguments object, not only the tool name. | REJECTED |
| `v9-wrong-executor` | Executor must be the accepting counterparty (or the executor the acceptance names). | REJECTED |
| `v10-packet-result-drift` | Packet delivered result must equal the execution record's committed result. | FAILED |
| `v11-packet-without-execution` | A packet that cites an absent execution receipt fails; it is no longer skipped. | FAILED |
| `v12-accepted-without-execution` | An accepted chain without execution receipt (or without packet) is incomplete. | REJECTED |
| `v13-execution-wrong-acceptance-citation` | Execution must cite the acceptance's exact recomputed hash. | FAILED |
| `v14-wrong-responder` | Acceptance responder must be the party the offer named. | REJECTED |
| `v15-noncanonical-payload` | Payload bytes must be canonical JSON, even when hashes recompute. | FAILED |
| `v16-job-id-mismatch` | `job_id` must agree across every record. | REJECTED |
| `v17-named-delegate-executor` | Positive control: an executor named by the acceptance is covered. | VERIFIED |
| `v18-argument-key-order` | Positive control: argument key order is not semantic; canonical objects match. | VERIFIED |

The checker also requires `input_hash` to recompute over the canonical
`inputs` member, the envelope to declare schema `0.4`, `sha256` and a
well-formed `tool` block whose name equals the payload tool, and the executed
tool name to equal the record's declared tool.

Vectors `v1` to `v6` are the upstream vectors, copied byte-for-byte and
reproduced by `build_vectors.py`. Vectors `v7` to `v18` are CoreGuard
additions built by `build_hardening_vectors.py`. Every record is a synthetic
fixture; none is a production receipt.

## CoreGuard decision -> approval-binding bridge

`chain.mjs` exports `buildDecisionBoundChain` and `verifyDecisionBinding`.
A CoreGuard decision record (`decision.json`, schema
`coreguard.aer1-decision-binding/1`) is committed into the offer as
`inputs.decision = {id, output_hash}` and its `tool_call` is the offered tool
call. `run.mjs` proves the whole path:

1. the offer's `decision` citation matches the id and SHA-256 of the exact
   `decision.json` bytes;
2. the decision verdict is `allow` and its `tool_call` equals the offer's
   `tool_call`;
3. the complete offer -> acceptance -> execution -> packet chain verifies in
   Node and Python.

The bridge fails closed on verdict: it builds an offer only from a decision
with verdict `allow`. A decision with verdict `deny` (or `hold`, or any other
value) throws `DecisionBridgeError` with code `DECISION_NOT_ALLOW` and no
AER-1 offer is created. The CoreGuard emitter accepts only `allow` or `hold`,
so the negative test uses a clearly labelled synthetic out-of-schema `deny`
record; it exercises the bridge guard, not the emitter.

To reuse it from another program:

```js
import { buildDecisionBoundChain, verifyChain, verifyDecisionBinding } from "./examples/aer1-approval-binding/chain.mjs";
```

The decision record is a synthetic fixture in this repository, and the
execution result in the bridge is synthetic too. This is a demonstrated
mechanism, not a production deployment.

## What a verified chain does not prove

Stated plainly, and printed by both checkers:

- It does not prove the work was correct. It proves the saved record was not
  changed after it was issued, nothing more.
- It does not prove the offer's terms were wise or the counterparty's policy
  was followed. The acceptance proves an acceptance record exists and was not
  changed.
- It does not prove who operated either system. Identifiers are
  producer-asserted; binding them to a key is the AER-1 attribution profile's
  job, not this profile's.
- It carries no proof that money moved. `created_at` values are checked for
  form and order only, not truth.

## Provenance

- Profile text and upstream vectors v1-v6: Brennan Zambo's
  `aer1-approval-binding-profile-bundle.zip` (`PROFILE.md`, `check_chain.py`,
  `build_vectors.py`, `vectors/`). Profile text is not vendored here; this
  folder holds the executable checks and fixtures.
- Hardened checker, vectors v7-v18, Node implementation and decision bridge:
  CoreGuard, 2026-12-29.
