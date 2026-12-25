# x402 issue #4253 — client re-sign evidence gate (CG-X402-RESIGN-EVIDENCE/1)

**Target:** [x402-foundation/x402#4253](https://github.com/x402-foundation/x402/issues/4253)
**Date:** 2026-12-23
**Status:** draft reference packet + dual-leg implementation; offline, caller-supplied evidence only
**Boundary:** no network, no signer, no facilitator, no funds, no settlement, no finality or production claim. `VERIFIED != SAFE`; `PASS != SAFE`.

## 1. What the thread agreed on

In the comment thread around
[issue comment 7956460470](https://github.com/x402-foundation/x402/issues/4253#issuecomment-7956460470),
Clearance (Selliksss) and Voicescape (VoiceScapee) converged on three points:

- Facilitator idempotency on `scheme + payload nonce` closes the same-payload
  retry, but not the retry that **re-signs**: a fresh signature creates a
  second payment by construction.
- A result message saying `failed`, `pending`, `queued`, `escrow`, `retry` or
  `not received` is not money-side evidence. The client must read the money or
  the rail: balance delta, a bound chain transaction, or a lookup with stated
  coverage, and an explicit `unknown` must hold the reservation.
- Coverage and the authorization validity end must be **two timestamps in the
  record, with the difference computed** so a stranger can re-derive the gap;
  short coverage is not-landed-yet, coverage past the validity end with no
  matching transaction is proven never-landed. Wait facts (for example 409
  answers for about ten minutes before 503) belong beside the graded row, not
  averaged away.

The three fixtures named in the thread are: same-payload retry,
fresh-signature retry after a dropped response, and unknown-coverage hold.

## 2. What CoreGuard added

`CG-X402-RESIGN-EVIDENCE/1` is a deterministic client-side gate over
caller-supplied evidence. It is the client half that the thread said was
missing from `/settle` idempotency.

Files:

- Packet: `spec/x402-resign-evidence-v0.2.json` — 33,118 bytes, sha256
  `8072921e65ff44fb8a10babfe70d11985de7bf88bfb567cbb01a52b447d76e4f`.
- Pointer doc: `spec/x402-resign-evidence-v0.2.md` (v0.1 is kept as history).
- Node leg: `packages/x402/resign-evidence.mjs`.
- Python leg: `implementations/python/x402_resign_evidence_v01.py` (stdlib only).
- Sync guard: `scripts/x402-resign-evidence-sync.mjs`.
- Tests: `test/integrations/x402-resign-evidence.test.mjs` and
  `test/canonicalization/x402-resign-evidence-sync.test.mjs`.

Key rules encoded in every view:

| Input | Decision | Why |
|---|---|---|
| result text `failed` / `success`, no money evidence | `pending_unknown` / `hold_unknown` / `resignPermitted: false` | result text is never evidence |
| balance delta equals amount, even if result says failed | `settled_confirmed` / `stop_settled` | the money left |
| bound rail transaction `SUCCESS` | `settled_confirmed` / `stop_settled` | consensus row for this transactionId |
| bound rail result non-`SUCCESS` | `landed_failed` / `new_authorization_required` | outcome known failed; tx id and fee are spent |
| empty rail lookup, coverage 20 s **before** validUntil | `pending_unknown` / `rail_absent_within_coverage` / no re-sign | absence inside the window is not proof |
| finalized lookup, coverage 1 ns **after** validUntil | `not_landed_proven` / `retry_never_landed` / `resignPermitted: true` | explicit finality plus absence past coverage proves never-landed |
| lookup omits `finalized`, coverage past validUntil | `pending_unknown` / `rail_lookup_unfinalized` / no re-sign | an absent finality field gets the conservative answer; gap still printed |
| missing or malformed coverage | `pending_unknown` / hold | explicit unknown holds the reservation |
| duplicate matching rail entries | `pending_unknown` / `rail_ambiguous` / no re-sign | never pick the first entry |
| balance settled vs rail absent-after-coverage | `evidence_conflict` / `hold_conflict` | contradictory money evidence holds |
| balance unchanged, no rail coverage | `pending_unknown` / hold | unchanged balance may be lag; not proof of never-landed |

Exact nanoseconds are computed from `validStartTimestamp` and
`validDurationSeconds`; `validUntil`, `coveredThrough` and
`coverageMinusValidUntilSeconds` are printed together. `waitObservations`
prints count, per-status counts, first/last timestamp and span in seconds;
`waitPolicy` echoes the server-declared poll interval and hold maximum.

A lookup proves absence only when it explicitly carries `finalized: true` and
`coveredThroughConsensusTimestamp >= validUntil`. A lookup that omits
`finalized` or sets it to `false` cannot prove absence; its timestamp and gap
are still printed, but the row stays `pending_unknown` with reason
`rail_lookup_unfinalized`. The frozen v0.1 packet is unchanged and kept as
history; v0.2 applies the safe default to every caller, including those who
never heard of the field. Explicit `finalized: true` is a caller declaration,
not a verifier-established fact.

## 3. Three fixtures from the thread, mapped to vectors

| Thread fixture | Vectors |
|---|---|
| Same-payload retry | `same-payload-retry-unknown-hold`, `result-text-success-is-not-evidence` |
| Fresh-signature retry after a dropped response | `fresh-signature-dropped-response-absent-short-coverage`, `fresh-signature-dropped-response-absent-after-coverage`, `fresh-signature-dropped-response-undeclared-finality`, `ghost-failure-result-says-failed-balance-moved`, `ghost-failure-result-says-failed-rail-success`, `rail-landed-failed-result`, `rail-other-transaction-not-bound` |
| Unknown-coverage hold | `unknown-coverage-hold-with-wait-observations`, `balance-unchanged-is-not-proof-of-never-landed`, `rail-duplicate-matching-entries-ambiguous`, `rail-matching-entry-missing-consensus-timestamp` |

## 4. Measured result

Both legs run the same frozen packet and print one canonical JSON line with
sorted keys: **15/15**, 13,261 bytes, report sha256
`cc15fff3981ba24bed0f78f9deaf5f212c14e4ef34cf488914d4c23ceb49dab3`.
The two implementations are byte-identical. The guard verifies the packet
digest and shape; the negative control mutates one expected verdict in a copy
of the packet and the guard fails as expected.

## 5. Relation to existing CoreGuard x402 work

This packet is additive and does not modify:

- `CG-X402-IDEM/1` (`packages/x402/idempotency.mjs`) — reservation and
  idempotency layer;
- `CG-X402-RECON/0` (`packages/x402/reconciliation.mjs`) — unknown/not_settled
  state contract;
- `x402-two-authorities-v0.2` — store-row vs mirror-shaped rail comparison
  with coverage bounds;
- `x402-settlement-outcome-v0.6` and the pilot results.

It answers the specific client question left open in the thread: **may the
client sign again**. It does not claim to close every x402 failure mode,
perform a chain lookup, or prove safety.

## 6. Reproduce

Regenerate the legs' output (both print identical canonical JSON):

    node packages/x402/resign-evidence.mjs --packet spec/x402-resign-evidence-v0.2.json
    python3 implementations/python/x402_resign_evidence_v01.py --packet spec/x402-resign-evidence-v0.2.json

Run the guard and focused tests:

    node scripts/x402-resign-evidence-sync.mjs
    node --test test/integrations/x402-resign-evidence.test.mjs test/canonicalization/x402-resign-evidence-sync.test.mjs

Offline only: no network, no keys, no funds. `VERIFIED != SAFE`.
