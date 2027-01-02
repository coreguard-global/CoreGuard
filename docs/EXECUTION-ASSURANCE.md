# CoreGuard Execution Assurance — reference integration and evidence map

This page maps the remaining gaps after the BeyondGlobal / 0XCON assessment
to what the repository now implements and verifies offline, and what stays
open. It does not claim production approval, certification, payment safety or
an independent security audit.

Runnable pack: [`examples/execution-assurance/`](../examples/execution-assurance/README.md)

Milestone 3 native-record bridge (exact CG-DECIDE/1 bytes, external anchor,
full tool-call binding, replay, trusted-time honesty and a self-contained
reproduction bundle): [`docs/AER1-COREGUARD-MILESTONE3.md`](AER1-COREGUARD-MILESTONE3.md).

## Baseline and change control

- Assessment baseline: `8bd98d739f909d014850eeaf3b564c1f01188d18`, kept as the
  reference revision for independent review.
- Later fixes and this integration are separate revisions with a visible
  history. The baseline is not rewritten.
- Earlier related work: AER-1 approval-binding hardenings
  ([AER1-APPROVAL-BINDING-PROFILE.md](AER1-APPROVAL-BINDING-PROFILE.md)) and
  the CORE-SHIELD-001 remediation note
  ([execution-trust/README.md](execution-trust/README.md)).

## The chain now implemented

1. **CoreGuard Authorization** — `pack/decision.json` is emitted by
   `examples/aer1-decision-binding/emit.mjs`; its SHA-256 is recomputed from
   the exact bytes.
2. **Signed decision attestation** — `pack/decision_attestation.json` binds
   the decision id, hash, nonce, issue/expiry window, verdict and tool call,
   and is Ed25519-signed by the issuer key pinned in the external trust
   anchor.
3. **AER-1 approval-binding chain** — offer, acceptance, execution and
   handover packet are AER-1 records checked by the hardened approval-binding
   verifier, and each is Ed25519-signed by a role key pinned in the anchor.
4. **Binding** — the offer and execution commit the exact decision id, hash,
   nonce, expiry and tool call; the packet cites the decision; the executor
   identity is checked.
5. **Independent cold verification** — `verify.mjs` reads only the pack, an
   external trust anchor path, out-of-band anchor and manifest pins, an
   explicit evaluation time, and an optional consumed-decision set. It never
   reads a pin, key, time or "verified" flag from inside the pack.

## Gap map

| Gap from the assessment | What is now implemented and checked offline | Still open (not claimed) |
| --- | --- | --- |
| Authorization-to-execution binding | Emitted CoreGuard decision -> signed attestation -> signed offer/acceptance/execution/packet chain -> independent verifier; decision hash, nonce, tool call, executor and expiry bound across layers. Adversarial case shows a re-signed execution for a different argument is REJECTED. | A real deployment with a CoreGuard-hosted authorization service and externally operated executor; keys here are synthetic. |
| Signature authenticity | Ed25519 over the attestation and every record; trust anchor pins role keys, validity windows and revocations; unknown, wrong-role, revoked, out-of-window and corrupted signatures fail. | Production key custody (KMS/HSM), issuer key compromise response, certificate/PKI issuance, independent crypto review. |
| Trust source outside the evidence pack | Anchor must live outside `pack/`; anchor pin and manifest pin are required and supplied out of band; anchor inside the pack, missing pins, wrong pins, extra files and hash mismatches fail closed. | Distributed pin distribution, transparency log, rotation ceremony, who the independent reviewer trusts as anchor owner. |
| HOLD lifecycle and timing | Signed HOLD decision is REJECTED even with a complete chain; expired decision, execution after expiry, execution predating the decision, future records relative to evaluation time and missing evaluation time are rejected/failed. The gated `flow.mjs` writes no offer/acceptance/execution/handover artifact on HOLD or DECLINE, records a terminal non-resumable state, and refuses resume (`FLOW_TERMINAL_BLOCKED`; tampered state still `FLOW_DECISION_NOT_ALLOWED` from the stored decision bytes). | A trusted time source (evaluation time is supplied by the verifier); production workflow engine and operator escalation beyond a local state file; clock-skew policy; multi-host lifecycle. |
| Storage and distributed operation | Reference offline bundles and a verifier-side consumed-decision set demonstrate replay rejection per evaluation context. | Multi-node high availability, SQLite WAL remains single-node, shared durable replay ledger/consensus, backup and failover proof. |
| Key management | Role-pinned keys, rotation-friendly anchor shape (multiple keys, validity windows, revocation list) exercised in tests. | Managed KMS/HSM integration, key ceremony, dual control, production incident procedures. |
| Real payment integrations | Not implemented. The synthetic result is a price lookup fixture, not a payment. | Stripe or Base production integration, settlement finality, reconciliation against a real rail. |
| External security review | Internal adversarial suite only (28 reproducible cases). | Independent penetration test or security certification; no such review has been performed. |
| Commercial readiness | A bounded review request and commercial model are drafted in `docs/execution-assurance/`. | No paying customer, production contract, SLA or revenue exists or is claimed. |

## Reproduce

From the repository root:

```bash
node examples/execution-assurance/run.mjs
```

Expected final line: `EXECUTION-ASSURANCE: OK (fixture verified, deterministic
rebuild, 28/28 adversarial cases)`.

The committed pins and evaluation time are in
`examples/execution-assurance/expectations.json`. Reviewer instructions are in
[execution-assurance/REVIEW-REQUEST.md](execution-assurance/REVIEW-REQUEST.md);
the commercial shape is in
[execution-assurance/COMMERCIAL-MODEL.md](execution-assurance/COMMERCIAL-MODEL.md).

## Honest boundaries

- All fixture records, keys, decisions and results are synthetic.
- `EXECUTION ASSURANCE VERIFIED` proves the pack matches pinned keys and one
  covered chain. It does not prove the work was correct, that the policy was
  fair, that the issuer key was not misused, or that money moved.
- Evaluation time is an input supplied by the verifier. There is no trusted
  clock in this package.
- Replay checking is a verifier-side consumed-decision set, not a distributed
  consensus store.
- No production approval, certification, partnership, investment, customer or
  audit is claimed.
