# x402 client re-sign evidence gate — v0.1 (frozen, historical)

> **Superseded by [`x402-resign-evidence-v0.2.md`](x402-resign-evidence-v0.2.md).**
> v0.1 treated an omitted `finalized` field as permissive; v0.2 treats omitted
> finality as unfinalized and holds. This file and its frozen bytes stay for
> history.

**Status:** `DRAFT_FROZEN_FOR_REVIEW` · **Date:** 2026-12-23
**Packet id:** `x402-resign-evidence-v0.1` · **Spec id:** `CG-X402-RESIGN-EVIDENCE/1`
**Frozen bytes:** [`x402-resign-evidence-v0.1.json`](x402-resign-evidence-v0.1.json) — 30,716 bytes
**Digest:** `107980df1991a3f6f190bd926c2ee167b2efb5811e63479aeb1cbf64f3ccc416`

This packet is the client-side half discussed under x402 issue #4253 after
the Clearance and Voicescape comments: facilitator idempotency covers the
same-payload retry, but a client that re-signs after a ghost failure or a
dropped response creates a second payment by construction. Before re-signing,
the client must classify the first attempt from **money-side evidence** — a
balance delta, a bound rail transaction, or a rail lookup with an explicit
coverage timestamp compared against the signed authorization validity end.
A result message (`failed`, `pending`, `queued`, `escrow`, `retry`, `not
received`, `success`) is never evidence.

## Files

- Packet: `spec/x402-resign-evidence-v0.1.json` — 30,716 bytes, sha256
  `107980df1991a3f6f190bd926c2ee167b2efb5811e63479aeb1cbf64f3ccc416`.
- Node leg: `packages/x402/resign-evidence.mjs`.
- Python leg: `implementations/python/x402_resign_evidence_v01.py` (stdlib only).
- Sync guard: `scripts/x402-resign-evidence-sync.mjs`.
- Tests: `test/integrations/x402-resign-evidence.test.mjs` and
  `test/canonicalization/x402-resign-evidence-sync.test.mjs`.
- Report: `docs/x402-ISSUE-4253-RESIGN-EVIDENCE-GATE-2026-12-23.md`.

## Decision rule

Input: one first-attempt record (`purchaseId`, `network`, `asset`, `payer`,
`amount`, `transactionId`, `validStartTimestamp`, `validDurationSeconds`),
optional result text, optional proposed retry (`same_payload` or
`fresh_signature`), optional balance observation, optional rail observation,
optional wait observations and server-declared wait policy.

1. **Attempt validation.** `validUntil = validStartTimestamp +
   validDurationSeconds`, computed in exact nanoseconds from the two supplied
   timestamps. Malformed attempt → `invalid_attempt`, `reject_input`, no retry.
2. **Result text is ignored.** It is printed as `resultTextIgnored: true` and
   never changes the decision — not even when it says `success`.
3. **Balance evidence.** Decimal integer strings; bound by `asset` and `payer`.
   `before - after == amount` is positive evidence the money left →
   `settled_confirmed`, `stop_settled`. An unchanged or different delta is
   `not_observed`: it is not proof of never-landed (lag or another debit can
   explain it) and does not license a retry.
4. **Rail evidence.** A transaction binds only by exact `transactionId`
   equality.
   - two or more matching entries → `ambiguous`, hold (never first-match);
   - one matching entry needs a valid `consensusTimestamp`; `SUCCESS` →
     `settled_confirmed`, `stop_settled`; any other non-empty result string →
     `landed_failed`, `new_authorization_required`;
   - zero matching entries is absence. It is proven never-landed only when
     `coveredThroughConsensusTimestamp >= validUntil` →
     `not_landed_proven`, `retry_never_landed`; shorter coverage is
     `rail_absent_within_coverage`; missing or malformed coverage is
     `rail_coverage_absent` / `rail_lookup_malformed`; all hold.
   - validUntil, coveredThrough and `coverageMinusValidUntilSeconds` are printed
     beside the row so a stranger can re-derive the comparison.
5. **Conflict.** Positive settled evidence together with negative evidence
   (balance settled vs absent-after-coverage rail, balance settled vs landed
   failed, balance settled vs ambiguous rail) or malformed evidence →
   `evidence_conflict`, `hold_conflict`, never re-sign.
6. **Wait facts.** `waitObservations` (`status`, `at`, optional
   `retryAfterSeconds`) are summarized as count, per-status counts, first/last
   timestamps and exact span in seconds. `waitPolicy` echoes the server's
   declared poll interval and hold maximum. They are printed facts; they do
   not change the decision and never license a retry.

`resignPermitted` is true only for `not_landed_proven` and `landed_failed`.
Everything else — settled, unknown, conflict, malformed input — is false.

## Vectors (14)

1. `same-payload-retry-unknown-hold` — result says failed, no money evidence → hold.
2. `fresh-signature-dropped-response-absent-short-coverage` — coverage 20 s short of validUntil → hold.
3. `fresh-signature-dropped-response-absent-after-coverage` — coverage 1 ns past validUntil → retry allowed.
4. `ghost-failure-result-says-failed-balance-moved` — result says failed, balance delta equals amount → settled, no re-sign.
5. `ghost-failure-result-says-failed-rail-success` — result says failed, bound SUCCESS transaction → settled, no re-sign.
6. `balance-settled-vs-rail-absent-after-coverage-conflict` — contradictory evidence → hold conflict.
7. `rail-landed-failed-result` — bound non-SUCCESS consensus row → new authorization required.
8. `rail-other-transaction-not-bound` — only another transactionId present → unknown, hold.
9. `balance-unchanged-is-not-proof-of-never-landed` — balance delta zero, no rail coverage → hold.
10. `result-text-success-is-not-evidence` — success text, no money evidence → hold.
11. `unknown-coverage-hold-with-wait-observations` — no coverage; 409×2 over ten minutes then 503, plus server poll/hold policy → hold with wait facts.
12. `rail-duplicate-matching-entries-ambiguous` — two bound entries → hold, never first-match.
13. `rail-matching-entry-missing-consensus-timestamp` — malformed row → conflict hold.
14. `malformed-attempt-rejected` — invalid attempt timestamp → reject input, no retry.

## Checks run

Both legs run the frozen 14-vector packet and print one canonical JSON line with
sorted keys: 14/14, 12,354 bytes, report sha256
`538ba88cc84853e6c7da8f40ebc9372fbe04ab9f132f4b1b9ed4c6d8e9227b4a`. The sync
guard confirms the packet digest, shape and byte-identical Node/Python report.
Tests add negative controls (guard bites on a mutated expectation, result text
never decides, 1 ns boundary flips, conflict holds).

## Boundary

Caller-supplied money-side evidence only. No network, no signer, no facilitator,
no mirror-node call, no settlement and no finality claim. A result message is
never evidence. `VERIFIED != SAFE`; `PASS != SAFE`. This is an additive packet:
it does not change `CG-X402-IDEM/1`, `CG-X402-RECON/0`,
`x402-two-authorities-v0.2`, `x402-settlement-outcome-v0.6` or any pilot result.
