# x402 issue #4293 — independent verification and recovery-response reference

**Date:** 2026-12-22
**Issue:** https://github.com/x402-foundation/x402/issues/4293
**Candidate fix reviewed:** https://github.com/x402-foundation/x402/pull/4308
**Status:** measured, offline, reproducible; no maintainer endorsement claimed

## 1. What was measured

Issue #4293 reports that stock `x402HTTPResourceServer` hooks can only answer an
in-flight or unresolved payment with a fresh `402`. A `402` reads as "pay
again" to an agent, so the client may sign a second authorization for one
purchase.

PR #4308 adds additive route-level callbacks
(`verificationFailedResponse` and `settlementFailedResponse`) that may return a
custom 400-599 response instead of the synthesized `402`.

We ran the same wire-level harness against two pinned commits of
`typescript/packages/core`:

| Side | Pin | Meaning |
|---|---|---|
| Base of PR #4308 | `911709c32e62641f7bd4df345b2029ebe84968c8` | stock behavior |
| Head of PR #4308 | `9265d777d8bc2f168ecd5ad2a05f19b67ee3ae6d` | candidate callbacks |

The harness uses the real `x402HTTPResourceServer` and `x402ResourceServer`
classes and fakes only the facilitator, as in the original repro on the issue.

## 2. Observed results

### Stock (`911709c`)

- `onAfterVerify` abort with reason `payment_in_progress`:
  **`402`** with a fresh `PAYMENT-REQUIRED` challenge.
- Settlement failure with error reason `payment_unresolved`:
  **`402`** with a failed `PAYMENT-RESPONSE` header; no fresh challenge.
- Route callback fields are not honored at this commit.

### PR #4308 (`9265d777`)

With the reference callbacks wired:

- `onAfterVerify` abort with reason `payment_in_progress`:
  **`409`**, `Retry-After: 2`, `Cache-Control: no-store`,
  `retry: same_payment`, `error: operation_in_flight`; no `PAYMENT-REQUIRED`.
- Settlement failure with error reason `payment_unresolved`:
  **`503`**, **no `Retry-After`**, `Cache-Control: no-store`,
  `retry: same_payment`, `error: payment_unresolved`, and the existing
  settlement `PAYMENT-RESPONSE` header preserved.
- Ordinary invalid verification (`invalid_signature`) is not a recovery state
  and still receives the SDK default **`402`** with a challenge.
- The package's own unit suite passed at the PR head (Vitest summary: all unit
  test files green).
- The new failure-response test file passed in full.

Raw observed records are committed as
`examples/x402-issue-4293/wire-evidence-base.json` and
`examples/x402-issue-4293/wire-evidence-pr4308.json`.

## 3. Finding on PR #4308's example

The README example added by PR #4308 puts `Retry-After: 5` on the `503
payment_unresolved` branch. Wiring that exact example and driving the
settlement-unresolved path produced a `503` carrying `retry-after: 5`.

Recovery extension 0.11, section 5.1(7) and control 11 state that
`503 payment_unresolved` MUST NOT carry `Retry-After` (the block is not
time-based); only the `409 operation_in_flight` response carries it. The same
`Retry-After: 5` value appears in the PR's own 503 test. Recommendation: remove
`Retry-After` from the 503 example and assert its absence on the 503 branch
while keeping it on the 409 branch.

## 4. Reference mapping published here

`examples/x402-issue-4293/recovery-callbacks.mjs` provides pure callbacks that
implement the normative split:

- `409 operation_in_flight`: short `Retry-After` (integer 1-60), `retry:
  same_payment`, `reason: payment_in_progress` or the classified in-flight
  reason.
- `503 payment_unresolved`: no `Retry-After`, named reason, `retry:
  same_payment`, optional transaction reference; never a payment challenge.
- Unrecognized reasons return `undefined`, retaining the SDK default so an
  ordinary invalid payment is not mislabeled as a recovery state.

The module has no network, key, signing, storage or settlement logic. It is a
mapping, not a recovery implementation.

## 5. Boundary and relationship to CoreGuard's reconciliation work

The `409`/`503` split gives a client permission to wait. It does not by itself
give the client a way to stop waiting. A complete recovery boundary needs both
halves:

1. The server answer separates unknown from failed and never invites a second
   signature (`409` / `503`, no fresh `402`).
2. A durable, independently checkable record keyed to the same operation states
   whether the outcome is settled, not settled, or unknown, and blocks re-sign
   while unknown.

CoreGuard's draft offline reconciliation contract (`CG-X402-RECON/0`, see
`docs/x402-reconciliation-v0.1.md`) covers the second half. Neither half is a
claim of settlement finality or safety. `VERIFIED != SAFE`.

## 6. Reproduce

- Mapping self-check: `node examples/x402-issue-4293/run.mjs`
- Wire check: from an `@x402/core` checkout where `tsx` is available, run
  `npx tsx <CoreGuard>/examples/x402-issue-4293/wire-check.ts --core . --label <pin> --out <file>`
- No live payment, wallet, key, funds, or network call is used by the check.
