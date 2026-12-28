# x402 PR #4913 — two seams closed on the settlement-reference grader (2026-12-28)

Source: minia2auk's review of `packages/x402/settlement-reference-v03.mjs` at
[PR #4913 comment 8135501474](https://github.com/x402-foundation/x402/pull/4913#issuecomment-8135501474).
Both seams were real. Both are closed in code, with rows that would fail if the fix
regressed. The frozen 62-row v0.3 packet is untouched.

## Seam 1 — a bare CAIP-2 prefix reached the family branch

```js
} else if (response.network.startsWith("solana:")) {   // "solana:" passed
```

`network: "solana:"` with a valid 88-character signature graded **typed, actionable:
true**. So did `"eip155:"` with a canonical `0x…` hash. The family branch tested a
prefix, and a prefix is not a network.

Fix: a known family (`eip155`, `solana`, `hedera`) now needs a real CAIP-2 reference:

```
^(eip155|solana|hedera):[^\s:]+$
```

An empty reference, whitespace inside the reference, or a second colon holds
**malformed** as `network_reference_invalid` with `hold: true` and `actionable: false`.
The check runs before reference handling, so it is not tx_hash-only: a commitment whose
value matches its scheme pattern also holds malformed on an empty-reference network.
Other networks keep the rule-7 seam and still grade `unknown`, not malformed.

## Seam 2 — `settlement_pending` beside an empty transaction graded pending

`{ success: false, errorReason: "settlement_pending", transaction: "" }` returned
`outcome: "pending"`, `hold: false`. §9 says a `settlement_pending` SettleResponse MUST
carry a non-empty transaction, and the reviewer's point was exact: this is not a safety
hole, it is the grader being silent about a MUST.

Decision: the MUST is in scope now. Pending beside an empty transaction holds
**malformed** as `settlement_pending_without_transaction`, `hold: true`. A pending
envelope that does carry a transaction still grades `pending`, non-terminal, not
actionable and not held — the control row proves the other side, so the rule cannot
quietly swallow well-formed waits. `failed` and `settled` envelopes are untouched.

## What did not move

The 62-row v0.3 packet, its bytes, its report bytes and its report digest are identical:
`70669` bytes / `7cf27adc…` packet, `19891` bytes / `e63bf250…` report. Neither fix
changes a row the packet contains, so nothing minia2auk ran becomes stale.

## Additive hardening packet

`spec/x402-settlement-reference-v0.3-hardening.json` — 8 settle rows, no observation
rows, 8/8 pass.

| Row | Grades |
|---|---|
| `solana-empty-caip2-reference-malformed` | malformed · network_reference_invalid · hold |
| `eip155-empty-caip2-reference-malformed` | malformed · network_reference_invalid · hold |
| `hedera-empty-caip2-reference-malformed` | malformed · network_reference_invalid · hold |
| `solana-caip2-reference-with-space-malformed` | malformed · network_reference_invalid · hold |
| `solana-caip2-second-colon-malformed` | malformed · network_reference_invalid · hold |
| `commitment-empty-caip2-reference-malformed` | malformed · network_reference_invalid · hold |
| `settlement-pending-empty-transaction-malformed` | malformed · settlement_pending_without_transaction · hold |
| `settlement-pending-with-transaction-stays-pending` | pending · typed · non-terminal · not actionable · no hold |

Pins: packet `11432` bytes / sha256 `ecc8a855…`; report `2794` bytes / sha256
`a7813b48…`.

```bash
node packages/x402/settlement-reference-v03.mjs --packet spec/x402-settlement-reference-v0.3-hardening.json
node scripts/build-x402-settlement-reference-v03-hardening-packet.mjs
node scripts/x402-settlement-reference-v03-sync.mjs
```

```text
node --test test/integrations/x402-settlement-reference-v03.test.mjs test/integrations/x402-settlement-reference-v03-hardening.test.mjs
```

## Boundary

Offline grader and rows only. No network, no chain client, no signer, no funds, no
finality claim. A graded reference is not a settled payment, and `hold` is not a safety
verdict. `VERIFIED != SAFE`; `PASS != SAFE`.
