# x402 issue #4293 — January row replay intake (2026-12-28)

Scope: `CG-X402-AUTH-STATE/1` packet cut v0.2 (`spec/x402-auth-state-v0.2.json`) and the
January auth-state rows VoiceScapee offered in
[issue #4293 comment 8134406267](https://github.com/x402-foundation/x402/issues/4293#issuecomment-8134406267).

This document is the intake contract for those rows. The replay tool exists so that the
capture is graded the hour it lands, row by row, and the disagreements print beside the
matches — not a week later, and not by memory.

## 1. What the capture sends

A single JSON file, unedited:

```json
{
  "rowsSchema": "CG-X402-AUTH-STATE-ROW-INTAKE/1",
  "packetId": "x402-auth-state-v0.2",
  "source": {
    "capturedFrom": "seller deployment name + record table",
    "capturedAt": "2026-01-…T…Z",
    "edited": false
  },
  "rows": [
    {
      "rowId": "unique row name",
      "payload": { "exactly the evidence the server graded" },
      "production": { "httpStatus": 409, "retryAfter": "2", "freshAttemptAllowed": false }
    }
  ]
}
```

Field rules:

| Field | Rule |
|---|---|
| `rowsSchema` | must be `CG-X402-AUTH-STATE-ROW-INTAKE/1` |
| `packetId` | must be `x402-auth-state-v0.2` |
| `source.capturedFrom` | non-empty; names the deployment and the record table |
| `source.capturedAt` | non-empty chain/UTC timestamp of the capture |
| `source.edited` | must not be `true`; an edited capture is refused before grading |
| `rows[].rowId` | non-empty, unique |
| `rows[].payload` | the raw evidence object the server graded, keys as recorded |
| `rows[].production.httpStatus` | number; the status the seller answered |
| `rows[].production.retryAfter` | optional string, as sent |
| `rows[].production.freshAttemptAllowed` | optional boolean, as recorded |

The payload keys are the ones the packet already reads: `attempt` (`purchaseId`, `network`,
`rail`, `transactionId`), `authorizationState`, `eventRead`, `events[]`, `coverage`
(`sinceChainTime`, `readPosition`), `readPosition`, `evidenceSinceChainTime`,
`decisionChainTime`, `alreadyPaid`, `recovery.settlement`. Timestamps are
`YYYY-MM-DDTHH:MM:SSZ`. Unknown extra keys are ignored and never echoed.

## 2. What the replay does

```text
node scripts/replay-auth-state-rows-v02.mjs --rows <capture.json>
```

For each row it:

1. replays the captured payload through `evaluateAuthState` (no network, no re-read);
2. classifies the row from the packet answer;
3. checks the packet's own rule for that class;
4. compares the packet answer with the captured production answer;
5. prints the payload sha256, both answers, the elapsed chain seconds and whether the
   row sits on the 59s/60s boundary.

Exit codes: `0` every row replayed and every packet invariant held; `1` at least one
packet invariant failed (a capture or row-shape defect — the boundary does not move
because a row says so); `2` unreadable or invalid intake.

## 3. Row classes and the five disciplines

| Row class | Named discipline | Packet rule enforced |
|---|---|---|
| `bare_absence_never_earns_not_paid` | bare-absence-never-earns-not-paid | readable absence without proven coverage is never 402 and never `freshAttemptAllowed` |
| `coverage_with_read_position_earns` | coverage-with-read-position-or-hold | 402 only with `coverageProven` and elapsed ≥ 60 |
| `coverage_with_read_position_holds` | coverage-with-read-position-or-hold | inside the window: 409, no fresh attempt |
| `canceled_event_crossing_earns` | canceled-event-crossing-earns | 402 with fresh attempt at elapsed ≥ 60 |
| `canceled_event_inside_window_holds` | canceled-event-crossing-earns | 409, no fresh attempt below 60 |
| `malformed_coverage_fails_closed` | malformed-coverage-fails-closed | `invalid_evidence`, null status, no payment, no fresh attempt; production must not answer 2xx |
| `paid_event_decides` | event-decides-bit-does-not | 200, never a fresh attempt |
| `already_paid_or_named_recovery` | event-decides-bit-does-not | 200, never a fresh attempt |
| `unreadable_never_paid` | unreadable-never-paid | never 200, never a fresh attempt |
| `conflict_holds` | conflict-holds | 503, never a fresh attempt |
| `no_event_read_available` | no-event-read-available | never 200, never a fresh attempt |

A readable-absence row with a read position but no window is classed as bare absence:
the read position alone is a claim about where the read stood, not about what it covered.

## 4. How a disagreement is published

`matchesPublishedBesideDisagreements` is always `true` in the report. The report carries:

- `rows[]`: every row, match or not, with the payload digest and both answers;
- `matches`: the count that agreed;
- `disagreements[]`: one entry per disagreeing row with `rowId`, `payloadSha256`,
  `packetStatus`, `productionStatus`, `packetReason`, `elapsedChainSeconds`, `boundaryRow`
  and the comparison notes (`status_differs`, `retry_after_differs`,
  `fresh_attempt_flag_differs`, `production_answered_402_on_invalid_evidence`,
  `production_not_fail_closed_on_invalid_evidence`);
- `boundaryRows[]`: the rows at 59s or 60s.

A disagreement is data. It is reported, never silently resolved and never hidden by a
retry. Each one can be opened as its own thread with its digest and the two answers.

One comparator rule is deliberate: on a packet refusal (malformed coverage, invalid
input) a captured 4xx or 5xx counts as fail-closed, but a captured 402 does not. A 402
is itself a payment decision, so it must never ride on evidence the packet could not
grade.

## 5. Synthetic shape proof

`examples/x402-auth-state-intake/synthetic-rows.json` is a **synthetic** intake, clearly
labelled, that exercises every class above plus the 59s/60s boundary and one deliberate
production counterexample (readable absence at 120s without coverage answered 402).
It proves the harness, not production:

- 11 rows, 10 matches, 1 published disagreement, 0 packet invariant failures;
- boundary rows: bare absence at 60s, covered absence at 60s and 59s, canceled event at
  60s and 59s;
- a sentinel key planted in one payload never appears in the report;
- the report prints payloads by digest only, so a raw capture is never re-published.

```bash
node scripts/replay-auth-state-rows-v02.mjs --rows examples/x402-auth-state-intake/synthetic-rows.json
```

```text
node --test test/integrations/x402-auth-state-v02-replay.test.mjs
```

## 6. Boundary

Rows are caller-supplied seller records. The replay re-grades the evidence the seller
already read; it does not re-read the chain, does not call a mirror node, does not settle
anything and does not use a clock. A match means production and the packet agree on that
row. It does not mean the row is safe, the deployment is safe or the payment state is
final. `VERIFIED != SAFE`; `PASS != SAFE`.
