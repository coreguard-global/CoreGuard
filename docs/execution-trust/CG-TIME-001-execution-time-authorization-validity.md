# CG-TIME-001 — Temporal Authorization & Execution Enforcement (Proposed)

Status: PROPOSED. Not implemented. No code or tests added yet.

## Goal

Show that an authorization was not only correctly signed, but that it was still valid at the exact moment of execution, and that the system actually enforced a HOLD when it should.

Three layers, evaluated independently:
1. Cryptographic validity — the signature verifies.
2. Temporal validity — it was still valid at execution time, not only at approval time.
3. Operational enforcement — the system actually held when it should.

## Independent temporal record (proposed fields)

These are proposed specification fields, not confirmed existing fields.

| Field | Meaning | What must be proven |
|---|---|---|
| claimedIssuedAt | Claimed issue time | Source of the claim and its binding to the decision |
| localReceivedAt | Local receive time | Clock source and its trust limits |
| trustedWitnessAt | Independent witness time | Witness identity and verification of its evidence |
| decisionExpiresAt | Expiry boundary | Policy that set the authorization expiry |
| executionAttemptAt | Execution attempt time | Time evidence at the execution point |
| enforcementOutcome | Enforcement result | Whether execution was allowed, held, or rejected |

Note: presence of trustedWitnessAt is not enough. Witness identity, signature, trust limits, and coverage of the event must all be verified. Local receive time alone does not prove when the event happened.

## Adversarial acceptance scenarios

1. Delayed recording — distinguish event time from recording time.
2. Clock rollback across expiry — a clock moving backwards must not extend validity.
3. Missing checkpoint — unavailable or unverifiable time evidence means HOLD.
4. Replay after expiry — an old, correctly signed approval must not become valid again.
5. Restart recovery — revalidate against current state; do not resume a stale approval.
6. Execution boundary race — no context or expiry change between check and execution may pass unnoticed; enforcement must happen at the execution boundary.

## Additional priority tests

- Clock returns NaN or an invalid value.
- Time source throws an exception.
- System clock rolls back after expiry.
- Decision accepted, then service restarted.
- Independent witness unavailable at execution time.
- Signature valid but authorization expired.
- Owner approval after escalation.
- Escalation approval after expiry.
- Reuse of an approval for another operation.
- Validity changes between check and execution.

## Acceptance matrix

| Scenario | Required behavior | Evidence |
|---|---|---|
| Delayed recording | Keep event time and recording time separate | Both timestamps and their sources |
| Clock rollback | No validity extension on clock rollback | HOLD or rejection |
| Missing checkpoint | No guessing about validity | HOLD |
| Replay after expiry | Reject expired approval | Replay rejection |
| Restart recovery | Revalidate current state | No stale approval restored |
| Execution race | Enforce at execution boundary | Enforcement at the boundary |

## Open gaps

1. Trusted time source — local clock alone is not enough against tampering or rollback. Need an independent witness or time source, plus a defined behavior when it is unreachable.
2. Separation of signature and time — a valid signature proves data integrity under the verification key; it does not alone prove validity at execution time. Need independent, verifiable time evidence.
3. Enforcement at the execution point — early verification is not enough if execution is delayed. Validity must be enforced at the execution boundary itself.

## Implementation order

1. Freeze this spec and the scenarios with pass/fail criteria.
2. Review current HOLD path: authorityDenial(), releaseHold(), and the time source; define release policy after escalation.
3. Add adversarial tests for clock rollback, expiry, restart, missing checkpoint, and replay.
4. Prove no gap between authorization check and execution.
5. Re-measure on one pinned revision; refresh state snapshot with the real test count.
6. Independent review with reproducible raw results, including failures.

## Boundaries

- Current HOLD implementation remains reference/in-process. These are verification targets, not production guarantees.
- No production approval, certification, or payment-safety claim.
- Synthetic/offline only where applicable.
- Temporal record fields above are proposed, not confirmed existing fields.
