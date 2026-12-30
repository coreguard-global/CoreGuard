# CG Temporal Evidence (CG-TEMPORAL/1) — Temporal Authorization Assurance

Status: **reference/in-process implementation, offline and synthetic.** This is
not a production timestamp authority, not an independent audit, and not an
approval or partnership. It closes the temporal gaps identified in the
CG-HOLD review with code, tests and honest boundaries.

## Governing rule

**UNKNOWN TIME -> NO RELEASE.**

Every `releaseHold` decision now carries time as part of the authorization
evidence. A release is refused when the clock is invalid, throws, contradicts
another observed time, jumps outside the configured policy, or cannot be
separated from the signer's claim.

## Release evidence record (`CG-TEMPORAL/1`)

`releaseHold` produces a `HOLD_RELEASE_DECISION` record and persists it with
the hold state in one atomic file replace. The record contains:

1. **Signer-claimed time** — `time.signerClaimedIssuedAt` (approval
   `issuedAt`). It is a provenance bound, not permission to extend a window.
2. **Locally observed receipt time** — `time.locallyObservedReceiptAt.value`
   with `source` and `accuracyMs`. When the caller does not pass `receivedAt`,
   the single evaluation reading is reused and labelled as entry time.
3. **Authorization evaluation time** — `time.authorizationEvaluationTime`,
   the exact single clock reading used for every check and persisted as
   `recordedAt`. The code never takes a second reading during save.
4. **Independent time witness** — `time.independentTimeWitness`, optional or
   required by policy. It carries its own `source`, `observedAt` and
   `proofDigest`; it must differ from the local clock source and agree with the
   evaluation time inside `witnessToleranceMs`.
5. **Persistence evidence** — `previousStateVersion`, `stateVersion`
   (`previous + 1`) and `recordDigest` (SHA-256 over canonical record JSON),
   saved together with the hold. `verifyRecordDigest` runs on load; a tampered
   store fails closed with `HOLD_STORE_INTEGRITY_FAILED`.

The record also binds the hold id, action, decision, signer actor/key/role,
approval digest and the effective temporal policy.

## Policy and options

`createHoldLifecycle({ temporalPolicy })` accepts:

| Option | Default | Meaning |
|---|---|---|
| `releaseGracePeriodMs` | `0` | Explicit post-expiry grace window. `0` means **no release at or after hold expiry**. |
| `requireTimeWitness` | `false` | Require an independent witness for release. |
| `witnessToleranceMs` | `300000` | Maximum allowed difference between witness and evaluation time. |
| `clockSource` | `"INJECTED_CLOCK"` | Source label recorded with the evaluation time. |
| `clockAccuracyMs` | `0` | Clock accuracy metadata recorded in the evidence. |
| `rejectClockRollback` | `true` | Reject a clock reading earlier than the previous local reading. |
| `maxForwardJumpMs` | `null` | Optional maximum forward jump between local readings. |
| `clockSkewMs` | `60000` | Future tolerance for the signer's `issuedAt`. |

With `releaseGracePeriodMs > 0`, a release is allowed after hold expiry only
if: evaluation and receipt are both inside the grace window, and the signer's
`issuedAt` is strictly before `hold.expiresAt`. Otherwise it fails with
`HOLD_EXPIRED`, `APPROVAL_RECEIVED_AFTER_EXPIRY` or
`APPROVAL_ISSUED_AFTER_HOLD_EXPIRY`.

## Fail-closed codes

- Clock/time input: `CLOCK_UNAVAILABLE` (clock threw), `CLOCK_INVALID`
  (null, undefined, NaN, Invalid Date, empty/non-ISO string, non-finite),
  `CLOCK_ROLLBACK`, `CLOCK_FORWARD_JUMP`, `CLOCK_CONTRADICTION` (receipt
  after evaluation), `RECEIPT_TIME_INVALID`, `CLOCK_POLICY_INVALID`.
- Witness: `TIME_WITNESS_REQUIRED`, `TIME_WITNESS_INVALID`,
  `TIME_WITNESS_CONFLICT`.
- Window: `HOLD_EXPIRED`, `APPROVAL_RECEIVED_AFTER_EXPIRY`,
  `APPROVAL_ISSUED_AFTER_HOLD_EXPIRY`, `APPROVAL_EXPIRED`, `INVALID_APPROVAL`.
- State/persistence: `STATE_VERSION_CONFLICT`,
  `STATE_CHANGED_DURING_EVALUATION`, `HOLD_ALREADY_CLOSED`,
  `HOLD_STORE_WRITE_FAILED`, `HOLD_STORE_INTEGRITY_FAILED`.
- External verification: `DECISION_RECORD_INVALID`,
  `DECISION_RECORD_TAMPERED`, `APPROVAL_DIGEST_MISMATCH`,
  `UNTRUSTED_SIGNER_KEY`, `INVALID_APPROVAL_SIGNATURE`,
  `STATE_RECORD_MISMATCH`.

## Direct release and escalation paths

- **Direct `releaseHold`** takes one clock reading and independently enforces
  hold expiry, receipt delay, approval expiry, state/version and the grace
  policy. It no longer relies on the escalation path having run.
- **Policy-bound evaluation (`evaluateHoldDecisions`)** accepts a strict ISO
  string or a clock function called once; invalid/exceptional time returns
  `INVALID_NOW` with `releaseAuthorized: false`. It records `evaluatedAt` and
  `timeEvidence`, validates the optional witness, and keeps the existing
  recording-time escalation deadline, quorum, duplicate-actor and
  modified-action checks.
- **`resolveHoldIntegration`** in agent-gate passes through `evaluationTime`,
  `receivedAt`, `timeWitness`, `expectedStateVersion` and `clockSource`.

## Persistence and restart

- `persist()` writes to a temporary file, fsyncs it, then renames it over the
  store. `releaseHold` checks the on-disk `stateVersion` and `state` before
  replacing the store; a stale instance fails with `STATE_VERSION_CONFLICT`
  and restores its in-memory hold.
- On load, every persisted decision record digest is verified. A tampered
  store throws `HOLD_STORE_INTEGRITY_FAILED`.
- Restart never revalidates or extends an old approval into a new release: an
  unreleased hold is still subject to the current clock and policy, and a
  released hold keeps its prior `RELEASED`/`ALLOW` state and refuses replay.

## External verification

`verifyTemporalDecisionRecord({ record, trustedPublicKeys })` is exported from
`packages/hold-lifecycle/temporal-assurance.mjs` (and re-exported by
`packages/hold-lifecycle/index.mjs`). A third party can verify the record
using Ed25519 public keys held outside the record/package. It checks the
record digest, approval digest, signer signature, state version and every
temporal invariant. It does not read a local clock. `lifecycle.verifyHoldEvidence`
uses the same verifier and also checks that the record's state/version match
the hold.

## Test coverage

`test/integrations/hold-temporal-assurance.test.mjs` covers: five-part
evidence and external verification after restart; invalid clock values and
clock exceptions; rollback and forward jump; hold/approval expiry boundaries,
late receipt and explicit grace policy; witness required/valid/invalid/
conflict; contradictory receipt; persistence failure restore; state-version
conflict across instances; restart safety and tampered store; HOLD states and
invalid status/escalation time; external verifier tamper/key/policy attacks;
policy-authority invalid time, witness checks, quorum/duplicate/expired/
restart determinism/policy expiry; and agent-gate release integration.

Run the focused suite with:

```text
node --test test/integrations/hold-temporal-assurance.test.mjs
```

## Honest boundaries (not built or claimed)

- No live external timestamp authority, RFC 3161/TSA integration or
  distributed clock ordering. An independent witness is checked for source
  separation, digest shape and consistency; its truthfulness is not proven.
- The single clock reading is trusted as configured by the caller. Clock
  monotonicity is tracked inside one lifecycle instance; cross-process clock
  ordering is not solved.
- JSON file persistence with atomic rename and version checks is a reference.
  It is not a distributed database, HA store, WORM ledger or multi-node
  consensus protocol.
- External key roots and trusted constants remain the verifier's
  responsibility; KMS/HSM custody and live payment/execution integrations are
  reference-only or not connected.
- No third-party security audit, commercial validation, production adoption,
  payment, approval or partnership is claimed by this work.
