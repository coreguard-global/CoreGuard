# CG-TIME-001 — Temporal Authorization & Execution Enforcement

Status: **IMPLEMENTED REFERENCE (reference/in-process, offline, synthetic tests).**
Not production infrastructure, not an independent security audit, and not an
external enforcement integration. The reference now includes the three layers
below plus direct negative-side-effect tests for the execution boundary.

- Layer 1 (cryptographic validity): `packages/hold-lifecycle` signed approvals,
  policy snapshots, quorum decisions and record digests.
- Layer 2 (temporal validity): `packages/hold-lifecycle/temporal-assurance.mjs`
  (`CG-TEMPORAL/1`) and recording-time enforcement in `evaluateHoldDecisions`.
- Layer 3 (operational enforcement): `packages/hold-lifecycle/execution-boundary.mjs`
  (`CG-EXEC/1`). The boundary calls the downstream executor only after a final
  state, expiry, action-hash and replay check, and records `UNKNOWN` when the
  executor's side effect is not proven.

Reference tests:
`test/integrations/hold-execution-boundary.test.mjs` (13 tests),
`test/integrations/hold-temporal-assurance.test.mjs`,
`test/integrations/hold-policy-authority.test.mjs`,
`test/integrations/hold-lifecycle.test.mjs`.

## Goal

Show that an authorization was not only correctly signed, but that it was still
valid at the execution boundary, and that the system demonstrably prevented the
downstream side effect when it should.

Returning `HOLD` or `DENY` from a decision layer is not by itself evidence of
enforcement. The reference boundary tests assert negative evidence: the
executor was not called, the ledger balance and entry count did not change, and
no partial write was left behind.

## Implemented evidence fields

The original proposal called for separate time and enforcement fields. The
reference implementation maps them as follows:

| Proposed field | Implemented reference field | Evidence / limit |
|---|---|---|
| `claimedIssuedAt` | `time.signerClaimedIssuedAt` on `HOLD_RELEASE_DECISION`; approval `issuedAt` | Signer-claimed provenance only; fenced by a 60-second future tolerance and strict expiry checks. |
| `localReceivedAt` | `time.locallyObservedReceiptAt` (`value`, `source`, `accuracyMs`) | Caller-supplied `receivedAt` reuses the caller's value; when absent, the single local evaluation reading is reused and labelled as entry time. It is not independent proof of receipt. |
| `trustedWitnessAt` | `time.independentTimeWitness` (`source`, `observedAt`, `proofDigest`) | Optional/required by policy. Checked for source separation, digest shape and consistency with evaluation time; witness truthfulness and external trust anchors are not proven. |
| `decisionExpiresAt` | Hold `expiresAt`, approval `expiresAt`, policy `expiresAt`, escalation window `expiresAt` | Enforced by the direct release path and the policy/escalation path independently. |
| `executionAttemptAt` | Boundary `preClock` / `finalClock` readings and execution record `startedAt` / `finishedAt` | Captured at the boundary using the injected clock; local clock trust limits apply. |
| `enforcementOutcome` | Execution record `status` (`ENFORCED`, `UNKNOWN`, `NOT_APPLIED` after reconciliation; boundary result `EXECUTED`, `HELD`, `DENIED`, `UNKNOWN`) and optional `enforcementReceipt` | Success requires an explicit enforcement receipt matching `authorizationDigest` and `actionHash`. Timeout, exception, missing receipt or mismatched receipt stays `UNKNOWN`. |

The presence of `independentTimeWitness` in a record does not establish an
independent clock. The repository has no live RFC 3161/TSA integration, no
distributed ordering service and no externally audited witness root. A caller's
`receivedAt` does not become independent receipt evidence merely because it is
stored in the record.

## Execution boundary contract (`CG-EXEC/1`)

`createExecutionBoundary({ executor, now, timeoutMs, storePath, trustedEnforcementKeys, trustedReconciliationKeys })` exposes
`execute`, `reconcile`, `getExecutionRecord` and `listExecutionRecords`.

`execute` accepts a gate `decision` (`HOLD`/`DENY` are refused before any
authorization handling), an explicit `authorization`, the exact `action`,
`expectedActionHash` (or an action hash bound on the authorization), and a
`contextProvider` returning the current `holdId`, `state`, `stateVersion`,
`expiresAt`, and optional `policySnapshotDigest`/`actionHash`.

Supported authorization paths:

1. `DIRECT_RELEASE` — the result of `lifecycle.releaseHold(...)`. Must be
   `ok: true`, `state: "RELEASED"`, `decision: "ALLOW"`, carry the hold id and
   a valid `recordDigest`, and match the current `RELEASED` state/version.
2. `ESCALATION_QUORUM` — `evaluateHoldDecisions(...)` plus the verified frozen
   `policySnapshot`. Must be `releaseAuthorized: true`, `decision: "ALLOW"`,
   `state: "RELEASE_AUTHORIZED"`, pass `verifyPolicySnapshot`, and contain the
   matching `QUORUM_SATISFIED`/`ESCALATION_QUORUM_SATISFIED` event (and
   `RELEASE_OVER_OBJECTION` for an over-objection release). It is evaluated
   independently from the direct release path.
3. `GATE_ALLOW` — an `ALLOW` gate decision may be bound to an exact action hash
   and executed without a hold release, still through the same replay, clock
   and receipt checks.

Fail-closed boundary rules:

- Refuse before invoking the executor when the decision is `DENY`/`HOLD`,
  authorization is missing/invalid, the action hash does not match, context is
  missing/invalid, the hold is not in an executable state, or the state version
  changed.
- Read the clock before and immediately before execution. Unavailable, invalid
  or rolled-back clock output returns `HELD`. Expiry is checked at both points;
  crossing the expiry boundary stops execution.
- Re-read the context immediately before execution and compare the normalized
  context with the precheck context. Any change returns
  `CONTEXT_CHANGED_BEFORE_EXECUTION`.
- Take a per-authorization claim file `${storePath}.claims/<digest>.claim`
  with `O_CREAT|O_EXCL` (`open` flag `"wx"`) before persisting the
  `IN_PROGRESS` execution record keyed by `authorizationDigest` and before
  invoking the executor. A replayed authorization against the same boundary, a
  second boundary sharing the store, a second OS process that loaded the store
  before the first write, or a boundary restarted from the file is refused
  with `AUTHORIZATION_REPLAYED` / `EXECUTION_IN_PROGRESS`. A pre-execution
  refusal releases the claim; an executed or `UNKNOWN` attempt keeps it.
  Limits: the lock relies on atomic `O_EXCL` on a shared local filesystem, has
  no lease/fencing token or HA quorum, and the JSON record file itself is not a
  multi-writer database.
- Invoke the executor only after the final checks and successful reservation.
  Refusals and store-write failures before invocation leave the executor call
  count at zero and leave the test ledger untouched.
- If the executor times out, throws, returns no `enforcementReceipt`, or returns
  a receipt whose status, `authorizationDigest` or `actionHash` does not match,
  the result is `UNKNOWN` with `reconciliationRequired: true`. The receipt must
  also be Ed25519-signed over `enforcementReceiptSigningPayload(receipt)` by a
  key in `trustedEnforcementKeys`; missing, unsigned, forged, tampered,
  wrong-role, or untrusted-key receipts return `ENFORCEMENT_RECEIPT_UNVERIFIED`
  and stay `UNKNOWN`. A late executor reply does not change the record. It is
  never silently upgraded because the decision layer returned `ALLOW`.
- `reconcile({ authorizationDigest, evidence })` is the only path from
  `UNKNOWN` to `ENFORCED`/`NOT_APPLIED`. It requires explicit evidence with the
  matching digest, `status: "APPLIED" | "NOT_APPLIED"`, a non-empty `source`,
  and an Ed25519 signature over `reconciliationEvidenceSigningPayload(evidence)`
  from a key in the separate `trustedReconciliationKeys` map. Unsigned, forged,
  tampered, wrong-role, or untrusted evidence returns
  `RECONCILIATION_EVIDENCE_UNVERIFIED` and the record stays `UNKNOWN`.

## Adversarial acceptance scenarios

| Scenario | Required behavior | Reference evidence |
|---|---|---|
| HOLD / DENY refusal | Executor never called; ledger balance/entries unchanged; zero partial writes | `test/integrations/hold-execution-boundary.test.mjs` — HOLD/DENY negative-evidence test |
| Direct approval refusal | Refused `releaseHold` cannot become execution authority; no executor call or ledger mutation | `hold-execution-boundary.test.mjs` — direct approval refusal test |
| Direct approval success and action tamper | Exact `actionHash` required; one execution and receipt on success; mismatch leaves zero effect | `hold-execution-boundary.test.mjs` — direct release binding test |
| Escalation quorum independent path | Pending conflict/quorum not met has zero effect; satisfied frozen quorum executes once with a separate executor | `hold-execution-boundary.test.mjs` — escalation-quorum test |
| Context mutation between verification and execution | Final context differs from precheck context -> `HELD`, zero executor calls, zero ledger mutation | `hold-execution-boundary.test.mjs` — context mutation test |
| Expiry crosses mid-flight | Precheck before expiry, final clock at/after expiry -> `HELD`, zero executor calls, zero ledger mutation | `hold-execution-boundary.test.mjs` — expiry crossing test |
| Replay against a second executor / restart | Shared file-backed record blocks replay; second executor not called; ledger unchanged | `hold-execution-boundary.test.mjs` — replay/restart test |
| Concurrent processes racing one authorization | Four separate Node processes on one shared store: exactly one executes, the rest are refused with zero executor calls | `hold-execution-boundary.test.mjs` — multi-process claim test |
| Pre-execution refusal vs consumed claim | Refusal releases the claim so a later valid attempt runs; a consumed claim still blocks even when the JSON store is emptied | `hold-execution-boundary.test.mjs` — claim release test |
| Executor timeout, throw or missing receipt | Status `UNKNOWN`, `executed: false`, `reconciliationRequired: true`; late reply ignored; explicit reconciliation required | `hold-execution-boundary.test.mjs` — UNKNOWN/reconciliation test |
| Store write failure before execution | `HELD` / `EXECUTION_STORE_WRITE_FAILED`; zero executor calls and zero ledger mutation | `hold-execution-boundary.test.mjs` — store failure test |
| Forged / unsigned enforcement receipt | Untrusted, unsigned, tampered, or wrong-role receipt -> `UNKNOWN` / `ENFORCEMENT_RECEIPT_UNVERIFIED`; no trusted keys -> same | `hold-execution-boundary.test.mjs` — receipt signature test |
| Forged / unsigned reconciliation evidence | Untrusted, unsigned, tampered, or wrong-role evidence -> `RECONCILIATION_EVIDENCE_UNVERIFIED` and record stays `UNKNOWN`; `NOT_APPLIED` never becomes success | `hold-execution-boundary.test.mjs` — reconciliation signature test |
| Clock rollback / invalid clock / exception | Fail closed; never release or invoke the executor | `test/integrations/hold-temporal-assurance.test.mjs` |
| Signed before expiry, received after expiry | Recording/receipt time decides; no release without an explicit tested grace policy | `hold-temporal-assurance.test.mjs`, `hold-policy-authority.test.mjs` |
| Restart after acceptance | Prior accepted decision cannot be replayed; expired approval cannot be revived; tampered store fails closed | `hold-temporal-assurance.test.mjs`, `hold-execution-boundary.test.mjs` |

Focused run commands (text, not a promise that the full suite ran):

```text
node --test test/integrations/hold-execution-boundary.test.mjs
node --test test/integrations/hold-temporal-assurance.test.mjs
node --test test/integrations/cg-time-001.test.mjs
```

## Mas Boy requested-case map (CG-EXEC/1)

This section maps each case Mas Boy requested to the exact test that asserts it
and to a direct link pinned at revision `400eba86`. The links stay stable when
`main` moves.

| Mas Boy requested case | Test and what it asserts | Direct link |
|---|---|---|
| Direct approval: HOLD or DENY never reaches the executor; a refused `releaseHold` cannot become execution authority | HOLD/DENY negative evidence (`executorCalls=0`, `executed=false`, ledger balance/entry count unchanged, `partialWrites=0`) and direct-approval refusal (refused release leaves the executor and ledger untouched) | [HOLD/DENY test](https://github.com/coreguard-global/CoreGuard/blob/400eba86/test/integrations/hold-execution-boundary.test.mjs#L195), [direct refusal test](https://github.com/coreguard-global/CoreGuard/blob/400eba86/test/integrations/hold-execution-boundary.test.mjs#L224) |
| Escalation quorum: independently enforced from direct approval | Pending conflict/quorum-not-met has zero effect; satisfied frozen quorum executes once with a separate executor; zero calls and unchanged ledger on refusal | [escalation-quorum test](https://github.com/coreguard-global/CoreGuard/blob/400eba86/test/integrations/hold-execution-boundary.test.mjs#L290) |
| Race condition: state or context changes after verification and before execution | Context mutation returns `HELD` with `executorCalls=0`; expiry crossing mid-flight returns `HELD` with zero ledger effect and `partialWrites=0` | [context mutation test](https://github.com/coreguard-global/CoreGuard/blob/400eba86/test/integrations/hold-execution-boundary.test.mjs#L345), [expiry crossing test](https://github.com/coreguard-global/CoreGuard/blob/400eba86/test/integrations/hold-execution-boundary.test.mjs#L379) |
| External executor timeout: must stay `UNKNOWN`, not success, and needs reconciliation | Timeout, throw, missing or tampered receipt returns `UNKNOWN` with `executed=false`, `reconciliationRequired=true`; late reply is ignored; explicit reconciliation is required | [UNKNOWN/reconciliation test](https://github.com/coreguard-global/CoreGuard/blob/400eba86/test/integrations/hold-execution-boundary.test.mjs#L459) |
| Partial write: a refused action must leave no partial effect | Refusal and pre-execution store failure leave `executorCalls=0`, ledger balance and entries unchanged, `partialWrites=0`; pre-execution refusal releases the cross-process claim while an executed/UNKNOWN claim stays consumed | [HOLD/DENY test](https://github.com/coreguard-global/CoreGuard/blob/400eba86/test/integrations/hold-execution-boundary.test.mjs#L195), [store failure test](https://github.com/coreguard-global/CoreGuard/blob/400eba86/test/integrations/hold-execution-boundary.test.mjs#L575), [claim test](https://github.com/coreguard-global/CoreGuard/blob/400eba86/test/integrations/hold-execution-boundary.test.mjs#L926) |
| Replay: repeated authorization must not execute twice | Shared file-backed record blocks replay against a second executor or after restart; four separate OS processes racing one authorization execute it exactly once | [replay/restart test](https://github.com/coreguard-global/CoreGuard/blob/400eba86/test/integrations/hold-execution-boundary.test.mjs#L407), [multi-process claim test](https://github.com/coreguard-global/CoreGuard/blob/400eba86/test/integrations/hold-execution-boundary.test.mjs#L821) |
| Receipt and reconciliation evidence must be authenticated | Enforcement receipts and reconciliation evidence need trusted external Ed25519 keys; unsigned, forged, tampered, or wrong-role evidence stays `UNKNOWN` or `RECONCILIATION_EVIDENCE_UNVERIFIED` | [receipt signature test](https://github.com/coreguard-global/CoreGuard/blob/400eba86/test/integrations/hold-execution-boundary.test.mjs#L635), [reconciliation signature test](https://github.com/coreguard-global/CoreGuard/blob/400eba86/test/integrations/hold-execution-boundary.test.mjs#L752) |

Observed locally on `400eba86`:

| Command | Observed result |
|---|---|
| `node --test test/integrations/hold-execution-boundary.test.mjs` | 13 tests, 13 pass, 0 fail |
| `node --test test/integrations/hold-temporal-assurance.test.mjs` | 15 tests, 15 pass, 0 fail |
| `node --test test/integrations/cg-time-001.test.mjs` | 7 tests, 7 pass, 0 fail |

Reproduce the exact pinned revision:

```text
node --test test/integrations/hold-execution-boundary.test.mjs
node --test test/integrations/hold-temporal-assurance.test.mjs
node --test test/integrations/cg-time-001.test.mjs
```

Pinned test files:
- [hold-execution-boundary.test.mjs @ 400eba86](https://github.com/coreguard-global/CoreGuard/blob/400eba86/test/integrations/hold-execution-boundary.test.mjs)
- [hold-temporal-assurance.test.mjs @ 400eba86](https://github.com/coreguard-global/CoreGuard/blob/400eba86/test/integrations/hold-temporal-assurance.test.mjs)
- [cg-time-001.test.mjs @ 400eba86](https://github.com/coreguard-global/CoreGuard/blob/400eba86/test/integrations/cg-time-001.test.mjs)
- [execution-boundary.mjs @ 400eba86](https://github.com/coreguard-global/CoreGuard/blob/400eba86/packages/hold-lifecycle/execution-boundary.mjs)

## Still open / not established

1. **External executor truth.** The boundary can prove it did not call the
   executor before every check passed. It cannot prove what an already-called
   external executor did. Timeout, exception and missing-receipt paths therefore
   remain `UNKNOWN` and require reconciliation; the reference has no live bank,
   payment or settlement executor integration.
2. **Reconciliation authenticity.** Reconciliation evidence is caller-supplied
   and only shape/digest checked. Authenticating a statement from an external
   bank, ledger or executor is outside the reference.
3. **Distributed replay and concurrency.** The replay store is a single JSON
   file with atomic replace, plus an `O_EXCL` claim file per authorization digest
   for cross-process races on the same host. This is a same-host filesystem
   boundary, not a distributed lock, HA database or consensus protocol; separate
   hosts or a shared filesystem without reliable `O_EXCL` semantics are not
   covered.
4. **Trusted time.** No live TSA, external timestamp authority or distributed
   ordering service exists. Local clock monotonicity is enforced only within one
   lifecycle/boundary instance; witness truthfulness and fresh receipt-time
   evidence are not independently established.
5. **Independent review and production adoption.** No third-party security
   audit, production deployment, payment-safety certification, approval,
   partnership or investment is claimed by this reference.

## Implementation order (reference status)

1. Freeze the scenarios and pass/fail criteria — documented above and encoded
   in the tests.
2. Review the direct release, policy/escalation and execution paths — direct
   and escalation paths are separate; both refuse on their own checks.
3. Add adversarial tests for clock, expiry, restart, missing checkpoint and
   replay — present in `hold-temporal-assurance.test.mjs`.
4. Prove no gap between authorization check and execution — the reference
   boundary adds a second context/clock/expiry check and a persisted reservation
   before invoking the executor; this is reference scope only.
5. Re-measure on one pinned revision and refresh the state snapshot — done via
   `scripts/state-repin.mjs` in the same change.
6. Independent review with reproducible raw results — still open; not claimed.
