# x402 client re-sign evidence gate — v0.2 (frozen)

**Status:** `DRAFT_FROZEN_FOR_REVIEW` · **Date:** 2026-12-25
**Packet id:** `x402-resign-evidence-v0.2` · **Spec id:** `CG-X402-RESIGN-EVIDENCE/1`
**Frozen bytes:** [`x402-resign-evidence-v0.2.json`](x402-resign-evidence-v0.2.json) — 33,118 bytes
**Digest:** `8072921e65ff44fb8a10babfe70d11985de7bf88bfb567cbb01a52b447d76e4f`

This is the second cut of the client-side gate discussed under x402 issue #4253
and x402 issue #4293. It keeps the v0.1 decision vocabulary and changes one
default: **an absent `finalized` field is treated as unfinalized**. A lookup
proves never-landed only when it explicitly declares `finalized: true` and its
coverage reaches `validUntil`. A lookup that omits finality holds, and still
prints `coveredThrough` and `coverageMinusValidUntilSeconds` so the gap stays
visible. Absence is where the caller has not thought about finality, so absence
gets the conservative answer. The frozen v0.1 packet stays in the repository as
history; v0.1 absence was permissive and is superseded by this packet.

## Files

- Packet: `spec/x402-resign-evidence-v0.2.json` — 33,118 bytes, sha256
  `8072921e65ff44fb8a10babfe70d11985de7bf88bfb567cbb01a52b447d76e4f`.
- Node leg: `packages/x402/resign-evidence.mjs`.
- Python leg: `implementations/python/x402_resign_evidence_v01.py` (stdlib only).
- Sync guard: `scripts/x402-resign-evidence-sync.mjs`.
- Tests: `test/integrations/x402-resign-evidence.test.mjs` and
  `test/canonicalization/x402-resign-evidence-sync.test.mjs`.
- Prior pointer doc: `spec/x402-resign-evidence-v0.1.md` (historical).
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
     the lookup carries explicit `finalized: true` AND
     `coveredThroughConsensusTimestamp >= validUntil` →
     `not_landed_proven`, `retry_never_landed`; shorter coverage is
     `rail_absent_within_coverage`; a lookup that omits `finalized` or sets it
     to anything other than `true` is `rail_lookup_unfinalized`; missing or
     malformed coverage is `rail_coverage_absent` / `rail_lookup_malformed`;
     all hold.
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
Everything else — settled, unknown, unfinalized, conflict, malformed input — is
false.

## Vectors (15)

1. `same-payload-retry-unknown-hold` — result says failed, no money evidence → hold.
2. `fresh-signature-dropped-response-absent-short-coverage` — finalized lookup, coverage 20 s short of validUntil → hold.
3. `fresh-signature-dropped-response-absent-after-coverage` — finalized lookup, coverage 1 ns past validUntil → retry allowed.
4. `ghost-failure-result-says-failed-balance-moved` — result says failed, balance delta equals amount → settled, no re-sign.
5. `ghost-failure-result-says-failed-rail-success` — result says failed, bound SUCCESS transaction → settled, no re-sign.
6. `balance-settled-vs-rail-absent-after-coverage-conflict` — finalized lookup, contradictory evidence → hold conflict.
7. `rail-landed-failed-result` — bound non-SUCCESS consensus row → new authorization required.
8. `rail-other-transaction-not-bound` — only another transactionId present → unknown, hold.
9. `balance-unchanged-is-not-proof-of-never-landed` — balance delta zero, no rail coverage → hold.
10. `result-text-success-is-not-evidence` — success text, no money evidence → hold.
11. `unknown-coverage-hold-with-wait-observations` — no coverage; 409×2 over ten minutes then 503, plus server poll/hold policy → hold with wait facts.
12. `rail-duplicate-matching-entries-ambiguous` — two bound entries → hold, never first-match.
13. `rail-matching-entry-missing-consensus-timestamp` — malformed row → conflict hold.
14. `malformed-attempt-rejected` — invalid attempt timestamp → reject input, no retry.
15. `fresh-signature-dropped-response-undeclared-finality` — coverage past validUntil but `finalized` omitted → hold with `rail_lookup_unfinalized`; gap still printed.

## Checks run

Both legs run the frozen 15-vector packet and print one canonical JSON line with
sorted keys: 15/15, 13,261 bytes, report sha256
`cc15fff3981ba24bed0f78f9deaf5f212c14e4ef34cf488914d4c23ceb49dab3`. The sync
guard confirms the packet digest, shape and byte-identical Node/Python report.
Tests add negative controls (guard bites on a mutated expectation, result text
never decides, 1 ns boundary flips with explicit finality, omitted or false
finality holds and prints the gap, explicit `finalized: true` unlocks).

## Boundary

Caller-supplied money-side evidence only. No network, no signer, no facilitator,
no mirror-node call, no settlement and no finality claim. An explicit
`finalized: true` is a caller declaration, not a verifier-established fact. A
result message is never evidence. `VERIFIED != SAFE`; `PASS != SAFE`. This is an
additive packet cut: it does not change `CG-X402-IDEM/1`, `CG-X402-RECON/0`,
`x402-two-authorities-v0.2`, `x402-settlement-outcome-v0.6` or any pilot result.
