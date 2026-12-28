# x402 settlement reference v0.3 — row replay intake (2026-12-28)

Scope: `CG-X402-SETTLEMENT-REFERENCE/1` packet cut v0.3 (`spec/x402-settlement-reference-v0.3.json`) and captured seller rows graded against `gradeSettleResponse`.

## 1. Intake contract

`CG-X402-SETTLEMENT-REFERENCE-ROW-INTAKE/1`:

```json
{
  "rowsSchema": "CG-X402-SETTLEMENT-REFERENCE-ROW-INTAKE/1",
  "packetId": "x402-settlement-reference-v0.3",
  "source": { "capturedFrom": "...", "capturedAt": "...", "edited": false },
  "rows": [
    {
      "rowId": "unique row name",
      "payload": { "...input to gradeSettleResponse..." },
      "production": { "referenceGrade": "typed", "gradeReason": "ok",
                      "actionable": true, "hold": false, "outcome": "settled",
                      "nonTerminal": false }
    }
  ]
}
```

`source.edited: true` is refused before grading. Payloads are printed by digest only.

## 2. Replay

```bash
node scripts/replay-settlement-reference-rows-v03.mjs --rows examples/x402-settlement-reference-intake/synthetic-rows.json
```

```text
node scripts/replay-settlement-reference-rows-v03.mjs --rows <capture.json>
node --test test/integrations/x402-settlement-reference-v03-replay.test.mjs
```

Exit codes: `0` every row replayed and every packet invariant held; `1` at least one packet invariant failed; `2` unreadable or invalid intake.

## 3. Row classes

| Class | Discipline | Packet rule enforced |
|---|---|---|
| `typed_reference` | typed_reference_only_actionable_when_settled | typed reference is never a hold |
| `malformed_reference` | malformed_holds_and_is_not_actionable | malformed holds and is not actionable |
| `unknown_reference` | unknown_is_not_a_hold_and_not_actionable | unknown is not a hold and not actionable |
| `none_declared_absence` | none_declared_is_absence_not_success | none declared is actionable only when settled |
| `malformed_envelope` | envelope_malformed_fails_closed | malformed envelope holds fail-closed |
| `legacy_typed_disagreement` | disagreement_between_legacy_and_typed_is_published | disagreement between legacy and typed holds |

## 4. Boundary

Rows are caller-supplied seller records. The replay re-grades the evidence the seller already graded; it does not call a chain client, does not settle and does not use a clock. A match means production and the packet agree on that row. It does not mean the reference is safe. `VERIFIED != SAFE`; `PASS != SAFE`.
