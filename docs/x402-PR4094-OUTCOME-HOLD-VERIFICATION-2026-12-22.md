# x402 PR #4094 outcome-hold verification report

**Target:** [x402-foundation/x402#4094](https://github.com/x402-foundation/x402/pull/4094)
**Pinned head:** `f5b58455f1d352b6a6b52c08457c7b2df349fbf5` (`@x402/fetch@2.29.0`, `@x402/core@2.29.0`)
**Base:** `main` at `a17c668ac3fd1dd98cc74c4f2914dc0575870dca`
**Date:** 2026-12-22
**Runtime:** Node v24.22.1, tsx 4.21.0, pnpm 11.1.1
**Boundary:** fake transport, fake scheme; no network, no keys, no signer, no facilitator, no settlement, no funds

## 1. What this check does

PR #4094 adds a client-side hold: after a paid attempt ends without delivery,
`wrapFetchWithPayment` re-presents the signed payload for the same method, URL
and body instead of signing a fresh authorization. The open review thread lists
several cases where a second signature still happens or the hold misbehaves.

This check drives the real PR source (`wrapFetchWithPayment`) and the real
`@x402/core` client and header codecs against a fake HTTP transport and a
counting scheme client. It records, for each scenario, how many times
`createPaymentPayload` ran and which payload id was presented on each request.
It does not claim two on-chain settlements; it measures payload creation under
the wrapper's own rules.

Files:

- `examples/x402-pr4094-outcome-hold/wire-check.ts` - harness, 12 scenarios.
- `examples/x402-pr4094-outcome-hold/evidence-pr4094-head.json` - PR head run,
  `--expect current`, 48/48 assertions true.
- `examples/x402-pr4094-outcome-hold/evidence-hardening-local.json` - local
  reference patch run, `--expect fixed`, 51/51 assertions true, clock-skew
  scenario marked advisory.
- `examples/x402-pr4094-outcome-hold/reference-hardening.patch` - diff against
  `f5b58455` (fetch source and test file only).
- `examples/x402-pr4094-outcome-hold/run.mjs` - offline invariant check over the
  committed evidence and patch.

Two controls pass on both builds: re-presenting a held payment delivers once
with one signature, and a definite `insufficient_funds` failure releases the
hold and signs fresh.

## 2. Findings at the pinned head

| # | Scenario | Status | Measured at `f5b58455` |
|---|---|---|---|
| A | Ambiguous snake_case reason | Reproduced from thread | 500 with `errorReason: upstream_timeout`, empty `transaction`, leads to 2 signatures and 0 reconcile calls; retry signs `pay-2` |
| B | Overlapping calls both sign | Reproduced from thread | Two concurrent calls complete 200 with 2 signatures and ids `pay-1`, `pay-2` |
| B2 | Post-window overlap both sign fresh | Extension (new) | After expiry with reconcile `unsettled`, two concurrent calls reconcile twice and create 2 fresh payloads (`pay-2`, `pay-3`) |
| C | Hook recovery re-presents stale payload | Reproduced from thread | Corrective 402 with `recovered: true` retries with the same `pay-1`; 1 signature, not 2 |
| D | `unknown` reconcile is sticky | Reproduced from thread | After window + 15 s grace, calls re-present expired `pay-1` and throw `PaymentOutcomeUnknownError`; still stuck 10 minutes later; no release API |
| E | Represented + hook recovery returns plain response | Reproduced from thread | Re-presented call with recovery hook returns a plain 502, not `PaymentOutcomeUnknownError`; 1 signature |
| F | Body drop releases hold too early | Reproduced from thread | 200 headers returned, body read fails, next call signs fresh `pay-2` (2 signatures) |
| G | Clock skew vs on-chain `validBefore` | New advisory | Local clock 60 s ahead of chain; after local window + 15 s grace the wrapper signs fresh while the old authorization has 44 s left on chain. Aligned clock control signs fresh 16 s after validity ends |
| H | v1 payloads not held | New | v1 `X-PAYMENT` flow, 402 then 502 then retry: 2 signatures, 0 reconcile calls; `hold()` returns early because v1 payloads have no `accepted.maxTimeoutSeconds` |
| I | Hold cap evicts a live hold | New | After 1000 ambiguous purchases, the 1001st purchase evicts purchase 0; retrying purchase 0 at +5 s (window 600 s) signs fresh `pay-1002` (1002 signatures) |

Sources from the thread: A and B were reported by epistemedeus and carsonbot402;
F by surferkook; C, D and E by minia2auk. This report does not claim those
findings as new. The check reproduces them at the pinned head and adds B2, G, H
and I.

### Why these are safety issues

- A, B, B2 and F create a second authorization for one purchase. At the
  protocol boundary a second authorization has a new nonce, so every replay
  guard admits it as a separate payment.
- C breaks in-repo hook recovery (`batch-settlement` corrective 402 and any hook
  that repairs state and returns `recovered: true`) by replaying the rejected
  authorization.
- D makes a purchase key permanently unusable when the scheme cannot reconcile.
- E hides an unresolved outcome behind a retryable 502.
- G relies on wall-clock agreement between client and chain for the safety of
  signing fresh; `validBefore` and `RECONCILE_GRACE_MS` are both local.
- H leaves the whole v1 flow without the new protection.
- I drops a hold under load with no error, exactly when ambiguous failures are
  most likely.

## 3. Reference hardening patch (local, not upstream)

`examples/x402-pr4094-outcome-hold/reference-hardening.patch` applies to
`f5b58455` and changes only `typescript/packages/http/fetch/src/index.ts` and
`src/index.test.ts`.

- Definite failure is an allowlist of known pre-broadcast reason codes with no
  transaction. Unknown or copied error strings keep the hold.
- `inflight` map per purchase shares one promise across resolve, reconcile and
  sign, closing B and B2.
- Recovery from a 402 rejection with no settle response releases the hold and
  signs against repaired state; C is fixed. The retry branch throws
  `PaymentOutcomeUnknownError` when the outcome stays open; E is fixed.
- Delivered responses wrap the body stream and release the hold only after the
  body is fully consumed; F is fixed.
- v1 payloads are held using the requirement's `maxTimeoutSeconds`; H is fixed
  for the in-window case.
- Reaching the hold cap prunes expired entries and otherwise throws
  `PaymentHoldCapacityError` before creating a payload; I fails closed.
- `wrappedFetch.releaseHeldPayment(input, init)` releases a key after out-of-band
  reconciliation; D gets an explicit release path while `unknown` stays sticky
  by default.

Measured on the local branch:

- PR fetch unit suite: 42/42 pass (nine response-identity expectations updated
  because delivered responses are wrapped for body-consumption release, and one
  recovery expectation now signs fresh).
- `@x402/fetch` package build: success.
- Wire check with `--expect fixed`: 12 scenarios, 51/51 assertions true,
  including the v1 hold, capacity fail-closed, release API, and single-signature
  overlap cases.
- G is not changed by the wrapper patch. It belongs in the EVM exact scheme's
  reconcile: return `unknown` until block time has passed `validBefore`.

## 4. Determinism and artifacts

- Head evidence: `evidence-pr4094-head.json`, sha256
  `26754d8c454ccf9753a89396908166a305d838c7b7f6fa81a7d292eb88d2c41b`; two
  consecutive runs were byte-identical.
- Hardening evidence: `evidence-hardening-local.json`, sha256
  `ee460d1855ee690ba8329e372d0a473c170546264b249f41d2badef77adb87bb`; two
  consecutive runs were byte-identical.
- Both runs use a fixed fake clock and deterministic scenario ordering; the JSON
  carries no timestamps.

## 5. Standing limits

- The transport and scheme are fakes. No request left the process and no
  settlement occurred. Payload ids are synthetic strings.
- Findings A-F were already in the public PR thread; this check is independent
  reproduction at a pinned commit, not a first report.
- The reference patch is a proposed diff in this repository. It is not a
  comment from the PR author, not an x402 maintainer decision, and not merged
  upstream. The PR's own 42 tests passed before this patch and after it with
  the noted expectation updates.
- The clock-skew finding is timing arithmetic over the real `validBefore`
  formula (`floor(Date.now()/1000) + maxTimeoutSeconds`) and the wrapper's
  `Date.now()` expiry; no live chain was read.
- `VERIFIED != SAFE`. Evidence of payload creation is not evidence of on-chain
  payment.
