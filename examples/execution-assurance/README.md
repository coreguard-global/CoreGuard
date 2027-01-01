# CoreGuard Execution Assurance — reference bundle and adversarial suite

This folder is the working reference implementation of **CoreGuard Execution
Assurance**: a CoreGuard authorization decision, signed by an issuer key, is
bound to an AER-1 approval-binding chain (offer -> acceptance -> execution ->
handover packet), each record Ed25519-signed, with an **external trust anchor**
and an explicit evaluation time. It closes the reference-layer gaps between
"the decision allowed it" and "the execution happened and is covered".

Status: synthetic/local reference. **NOT a production authorization service,
not an audit, not a payment system.** No network, no account, Node built-ins
only. All keys, records and results are clearly labelled synthetic fixtures.

## Run it

From the repository root:

```bash
node examples/execution-assurance/run.mjs
```

This verifies the committed fixture, proves the rebuild is byte-deterministic,
and runs 28 adversarial cases. It exits 0 only when all three pass.

Cold verification of the committed fixture (text, not run by the docs
contract). The anchor is outside `pack/`; the pins come from the pinned
revision (`expectations.json` is the reviewer sheet), never from inside the
pack:

```text
node examples/execution-assurance/verify.mjs examples/execution-assurance/pack \
  --trust-anchor examples/execution-assurance/anchor/trust-anchor.json \
  --trust-anchor-pin <sha256 from expectations.json> \
  --expected-manifest-sha256 <sha256 from expectations.json> \
  --now 2026-12-29T00:30:00Z
```

Rebuild the committed fixture:

```text
node examples/execution-assurance/build.mjs
node examples/execution-assurance/adversarial.mjs
```

## What is in the pack

- `pack/decision.json` — CoreGuard authorization decision, emitted by
  `examples/aer1-decision-binding/emit.mjs` (synthetic default request).
- `pack/decision_attestation.json` — issuer attestation binding the decision
  id, SHA-256 of its exact bytes, nonce, issue/expiry window, verdict and
  tool call; Ed25519 signed by `cg-issuer-1`.
- `pack/offer.json` — the offer commits `inputs.decision = {id, output_hash,
  nonce, expires_at}` and the exact `tool_call`. Signed by `cg-issuer-1`.
- `pack/acceptance.json` — the counterparty accepts the exact offer. Signed by
  `zg-executor-1`.
- `pack/execution.json` — the execution names the same decision, nonce,
  executor and exact tool call. Signed by `zg-executor-1`.
- `pack/packet.json` — the handover packet cites offer, acceptance, execution
  and decision, delivers the execution result and declares the chain complete.
  Signed by `zg-executor-1`.
- `pack/scope.json` — synthetic fixture note and boundaries, listed in the
  manifest.
- `pack/manifest.json` — SHA-256 and byte length of every pack file; the pin
  is supplied out of band.
- `anchor/trust-anchor.json` — external trust anchor: two pinned Ed25519 role
  keys (`issuer`, `executor`) with validity windows and a revocation list.
- `expectations.json` — reviewer sheet: pins, evaluation time and expected
  outcome for the committed fixture.
- `assurance.mjs` — builders, signing and cold verifier.
- `verify.mjs` — cold verifier CLI with exit codes 0 / 1 / 2.
- `adversarial.mjs` — 28-case mutation, replay, expiry, HOLD and identity
  suite.
- `flow.mjs` — gated ALLOW / HOLD / DECLINE flow, terminal blocked state and
  operator resume guard. No chain artifact may exist for HOLD or DECLINE.
- `build.mjs` — deterministic fixture generator.

## Outcome classes

| Outcome | Exit | Meaning |
| --- | --- | --- |
| `EXECUTION ASSURANCE VERIFIED` | 0 | Pins, anchor, signatures, keys, chain, decision binding, timing and replay checks all pass. |
| `CHAIN VERIFICATION FAILED` | 1 | Hash, canonical form, manifest, signature, key role/validity/revocation, pin, evaluation time or structural check failed; or approval-binding verification failed. |
| `REJECTED: <reason>` | 2 | Records are authentic and signed by pinned keys, but the chain is not allowed or not covered: HOLD verdict, expired decision, execution after expiry, record predating decision or in the future relative to evaluation time, uncovered tool call, missing execution, or replay against the consumed-decision set. |

## Adversarial cases (all reproducible)

| Case | Mutation | Expected |
| --- | --- | --- |
| happy-path | none | VERIFIED |
| decision-tool-call-tampered-resealed | change decision args, reseal manifest | FAILED |
| decision-bytes-noncanonical-resealed | reformat decision bytes, reseal manifest | FAILED |
| attestation-nonce-tampered-resealed | change nonce in attestation, reseal | FAILED |
| execution-argument-changed-and-resigned | change execution args, re-sign execution and packet citation with the executor key, reseal | REJECTED |
| execution-payload-tampered-without-resignature | change executor in payload, reseal | FAILED |
| acceptance-signature-corrupted | corrupt signature bytes, reseal | FAILED |
| wrong-executor-role-issuer-signs-execution | issuer key signs execution | FAILED |
| unknown-signing-key | unlisted key signs packet | FAILED |
| executor-key-revoked-in-anchor | anchor revokes executor key | FAILED |
| executor-key-not-yet-valid | anchor key window starts later | FAILED |
| anchor-pin-missing | omit anchor pin | FAILED |
| anchor-pin-wrong | wrong anchor pin | FAILED |
| anchor-stored-inside-pack | anchor file moved into pack and listed | FAILED |
| manifest-pin-wrong | wrong manifest pin | FAILED |
| manifest-pin-missing | omit manifest pin | FAILED |
| unlisted-extra-file-in-pack | add file not listed in manifest | FAILED |
| required-execution-file-missing | delete execution.json | FAILED |
| packet-result-drift-resigned | change delivered result, re-sign packet with executor key, reseal | FAILED |
| hold-decision-rejected | signed HOLD decision with a complete chain | REJECTED |
| decision-expired-at-evaluation | evaluation time after expiry | REJECTED |
| execution-after-decision-expiry | execution after expiry, evaluate later | REJECTED |
| execution-predates-decision | execution before decision issue time | REJECTED |
| record-in-the-future-relative-to-evaluation | evaluation time before packet | REJECTED |
| evaluation-time-missing | no evaluation time | FAILED |
| decision-replayed-against-consumed-set | verifier consumed set already holds decision id/nonce | REJECTED |
| consumed-set-unreadable | consumed set path missing | FAILED |
| scope-note-mismatch-resealed | scope note decision hash changed, reseal | FAILED |

## Gated HOLD / DECLINE flow

`flow.mjs` is an end-to-end flow wrapper with a persisted operator state file.
It starts from one CoreGuard decision:

- An `ALLOW` decision starts in `READY_FOR_EXECUTION`. A resume builds the
  offer -> acceptance -> execution -> handover chain once and moves the flow to
  terminal `COMPLETED`; a second resume is refused.
- A `HOLD` or `DECLINE` decision starts in terminal `BLOCKED_HOLD` or
  `BLOCKED_DECLINE` and writes no `offer.json`, `acceptance.json`,
  `execution.json` or `packet.json` artifact. Only `decision.json` and
  `flow-state.json` exist.
- Resume refuses a blocked flow with `FLOW_TERMINAL_BLOCKED`. Resume also
  re-checks the stored decision bytes, so editing `flow-state.json` to say
  `resumable: true` still fails with `FLOW_DECISION_NOT_ALLOWED` and creates no
  artifact.

Reference commands (text, not run by the docs contract):

```text
node examples/execution-assurance/flow.mjs start --out <new-dir> --verdict hold
node examples/execution-assurance/flow.mjs resume --dir <new-dir>
```

`start` for `hold` or `decline` writes only the decision and terminal state;
`resume` exits 2 with the named refusal. The operator guard is a local file
check, not a production workflow engine.

## What is proven and what is not

The suite exercises the reference checks with synthetic records and keys. It
does not prove that a real deployment uses managed keys (KMS/HSM), durable
multi-node replay state (SQLite WAL is single-node), a real payment
integration, or an external security audit. See
[`docs/EXECUTION-ASSURANCE.md`](../../docs/EXECUTION-ASSURANCE.md) for the gap
map and honest boundaries.
