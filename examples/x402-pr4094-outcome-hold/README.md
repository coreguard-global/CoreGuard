# x402 PR #4094 - hold and reconcile outcome verification

Independent wire-level check of
[x402-foundation/x402#4094](https://github.com/x402-foundation/x402/pull/4094)
at its pinned head `f5b58455f1d352b6a6b52c08457c7b2df349fbf5`
(`@x402/fetch@2.29.0`, `@x402/core@2.29.0`).

The PR holds a signed payment per purchase and re-presents it while the outcome
is open. This example checks when the wrapper still creates a second payload for
the same purchase, and records a reference hardening patch that closes the
wrapper-level cases.

## Files

- `wire-check.ts` - drives the real PR source (`wrapFetchWithPayment`) and the
  built `@x402/core` client and header codecs against a fake transport and a
  counting scheme client. No network, no keys, no signer, no facilitator, no
  funds. It counts payload creation and presented payload ids; it does not claim
  two on-chain settlements.
- `evidence-pr4094-head.json` - measured at PR head (`--expect current`):
  12 scenarios, 48/48 assertions true. Reproduces the reported defects and adds
  three new findings plus one advisory.
- `evidence-hardening-local.json` - measured on the local reference patch
  (`--expect fixed`): 12 scenarios, 51/51 assertions true, except the clock-skew
  scenario which is marked advisory (scheme-level timing, not changed by the
  wrapper patch).
- `reference-hardening.patch` - diff against `f5b58455` for
  `typescript/packages/http/fetch/src/index.ts` and its test file. Not upstream
  and not adopted by the x402 maintainers.
- `run.mjs` - offline check of the committed evidence and patch invariants.

## Local checks

- `node examples/x402-pr4094-outcome-hold/run.mjs` - checks the committed
  evidence files and patch markers. No x402 checkout needed.
- Wire check, from an x402 checkout that has the core package built:

      cd <x402>/typescript
      corepack pnpm install --filter @x402/fetch... --frozen-lockfile --ignore-scripts
      corepack pnpm --filter @x402/core run build
      cd packages/http/fetch
      ./node_modules/.bin/tsx <CoreGuard>/examples/x402-pr4094-outcome-hold/wire-check.ts \
        --x402 <x402>/typescript --label pr4094-f5b58455 --expect current --out out.json

  Use `--expect fixed` on a checkout that has `reference-hardening.patch`
  applied. `git apply --check reference-hardening.patch` verifies it applies to
  `f5b58455`.

## Findings measured at the pinned head

- Already in the PR thread and independently reproduced here:
  - an ambiguous snake_case `errorReason` (`upstream_timeout`, empty
    `transaction`) drops the hold and the retry signs fresh;
  - two overlapping calls for one purchase both sign (`hold()` runs after the
    await);
  - hook-driven corrective 402 recovery re-presents the stale payload instead of
    signing against repaired state;
  - a scheme that reconciles `unknown` (the default minimal signer or any
    non-EVM-exact scheme) keeps re-presenting an expired payload forever, with no
    release API;
  - hook recovery on a re-presented call returns a plain 502 instead of
    `PaymentOutcomeUnknownError`;
  - the hold is released when the paid response status is `< 400`, before the
    caller reads the body, so a mid-body drop signs fresh on the next call.
- Added by this check:
  - two overlapping calls after the window both reconcile and both sign fresh;
  - x402 v1 payloads have no `accepted.maxTimeoutSeconds`, so `hold()` returns
    early and v1 retries always sign fresh;
  - reaching `MAX_HELD_PAYMENTS` evicts the oldest live hold, so its retry signs
    fresh inside the window (1001st distinct purchase evicts purchase 0);
  - advisory: signing fresh after `reconcile(unsettled)` relies on local expiry.
    `validBefore` and the 15 s grace both use the local clock, so a client clock
    60 s ahead of chain time signs fresh while the old authorization still has
    44 s left on chain.

## Reference hardening patch (local, not upstream)

The patch closes the wrapper-level findings:

- definite failure uses an allowlist of known pre-broadcast reason codes, so
  unknown or copied error messages keep the hold;
- one in-flight promise per purchase covers both signing and post-window
  reconcile;
- a recovered 402 with no settle response releases the hold and signs against
  repaired state; the retry path throws `PaymentOutcomeUnknownError` when the
  outcome stays open;
- the hold is released only after the response body is consumed;
- v1 payloads are held using the requirement's `maxTimeoutSeconds`;
- reaching the hold cap fails closed with `PaymentHoldCapacityError` before
  signing, instead of evicting a live hold;
- `wrappedFetch.releaseHeldPayment(input, init)` releases a key after out-of-band
  reconciliation.

Measured on the local branch: the PR's fetch unit suite passes 42/42 (nine
identity expectations were updated because a delivered response is now wrapped
for body-consumption release, and one recovery expectation now signs fresh), the
fetch package builds, and the wire check passes 51/51 with `--expect fixed`. The
clock-skew advisory is not changed by the patch; it belongs in the EVM scheme's
reconcile check (read block time and return `unknown` until `validBefore` has
passed).

## Boundary

Fake transport and fake scheme only. No network, no real signer, no
facilitator, no settlement, no on-chain read, no funds. The harness measures
payload creation, not on-chain money movement. Evidence is a local reproduction,
not a statement from the PR author or the x402 maintainers. The patch is a
proposed diff, not an upstream commitment. `VERIFIED != SAFE`.

Report: `docs/x402-PR4094-OUTCOME-HOLD-VERIFICATION-2026-12-22.md`.
