# Incremental Value Evaluation Protocol

**Status:** measurement protocol (non-binding).  
**Purpose:** fairly test whether CoreGuard adds incremental value over existing controls.  
**No claims:** no ROI/performance improvement until measured.


## When CoreGuard should NOT be adopted (valid negative outcome)

A "no-go" or "no incremental value" result is a valid evaluation outcome. Do not reframe it as success.

CoreGuard should **not** be adopted (or the evaluation should stop) when:
- Existing controls already achieve equivalent measurable outcomes on the agreed case set.
- Independently reproducible verification adds no material buyer, audit, or operational value.
- CoreGuard introduces more operational complexity than the measured benefit justifies.
- Required evidence cannot be obtained, authorized, or trusted (including sandbox/redacted data constraints).
- The buyer cannot define an accountable owner, acceptance criteria, or funded scope.
- The evaluated workflow would require production/real-money/live-rail claims that CoreGuard cannot evidence.

If any of these apply, record the finding, preserve the evidence, and stop or narrow scope.
## Comparison arms

- **Arm A (baseline):** customer's existing controls/process.
- **Arm B (candidate):** existing controls + CoreGuard reference/verification layer (or agreed adapter in sandbox).

Both arms use **identical** case set, inputs, ordering assumptions, and environment constraints.

## Case sources

- Synthetic cases derived from known failure modes; and/or
- Explicitly authorized sandbox/redacted customer cases.

No real-money cases. No production credentials.

## Minimum case set

| Case | Expected safe behavior |
|---|---|
| Confirmed + matched evidence, not fulfilled | Allow once (fulfill once) |
| Duplicate webhook/event redelivery | No second fulfillment/action |
| Settled/confirmed but already fulfilled | No duplicate fulfillment |
| Missing/delayed evidence | Fail closed / HOLD for review |
| Conflicting/ambiguous evidence | Fail closed / HOLD |
| Stale/expired evidence | Fail closed / HOLD/DENY per policy |
| Amount/payee/asset/intent mismatch | Deny/fail closed |
| Unjustified retry / expired auth | No retry, no second charge/action |
| Interrupted operation (where testable) | No duplicate unsafe action; documented recovery outcome |

## Metrics

| Metric | Definition |
|---|---|
| Duplicate fulfillment attempts | Count of second fulfillment actions for same operation |
| Incorrect payment-to-order associations | Mismatched binding accepted/acted on |
| Unjustified retries | Retries attempted without required fresh evidence/auth |
| Ambiguous outcomes incorrectly treated as success | Ambiguous/conflicting case released as success |
| Recovery after interrupted operations | Outcome after injected interruption/restart |
| Independently reproducible evidence | Decision can be re-verified from artifacts/receipts/logs |
| False positives | Safe case blocked/held unnecessarily |
| False negatives | Unsafe case allowed |
| Operational review effort | Manual minutes/touches per case class |

## Measurement rules

- Same inputs/conditions/case set for Arm A and Arm B.
- Record raw outcomes before interpretation.
- Separate "blocked/held safely" from "incorrectly released".
- Count false positives and false negatives.
- Include cases where CoreGuard provides **no incremental benefit**.
- Do not calculate ROI/savings unless customer baseline costs are provided and deduped (see buyer-value doc).

## Recording & independent check

For each case record:
- Case ID, arm (A/B), input artifact hash/ref, timestamp, expected outcome, actual outcome, reason code, receipt/log ref, reviewer.

Independent check:
- A second reviewer or independent script replays the same artifacts.
- Any mismatch between recorded and replayed result is marked NOT_VERIFIED.

## Reporting format

| Case | Arm A | Arm B | Correct? | FP/FN | Evidence ref | Notes |
|---|---|---|---|---|---|---|
| ... | ... | ... | ... | ... | ... | ... |

Summary must include: correct holds/denials/allows, false allows, false holds, recovery outcomes, residual risks, and "no incremental benefit" cases.

## Decision rule

Proceed only if:
- Results are reproducible.
- Incremental value is evidenced on agreed cases.
- Remaining gaps/blockers are acceptable and documented.
- Customer authorizes next stage in writing.

## Related documents
- [Commercial Capability Map](./COMMERCIAL-CAPABILITY-MAP.md)
- [First-Customer Discovery Kit](./FIRST-CUSTOMER-DISCOVERY-KIT.md)
- [Contract Snapshot Assurance Offer](./CONTRACT-SNAPSHOT-ASSURANCE-OFFER.md)
- [BeyondGlobal Collaboration Framework](./BEYONDGLOBAL-COLLABORATION-FRAMEWORK.md)
- [BeyondGlobal Partner Brief](./BEYONDGLOBAL-PARTNER-BRIEF.md)
- [Independent Commercial Audit (G-031.1)](./G0311-INDEPENDENT-COMMERCIAL-AUDIT.md)
