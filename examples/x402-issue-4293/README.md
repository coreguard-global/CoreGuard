# x402 issue #4293 — recovery failure responses

Independent, reproducible work for
[x402-foundation/x402#4293](https://github.com/x402-foundation/x402/issues/4293)
and the additive API proposed in
[x402-foundation/x402#4308](https://github.com/x402-foundation/x402/pull/4308).

The problem: a stock `x402HTTPResourceServer` answers an in-flight or unresolved
payment with a fresh `402`, which invites a second signature. The recovery
extension requires `409 operation_in_flight` while settlement can still resolve,
and `503 payment_unresolved` once the outcome is stuck.

## Files

- `recovery-callbacks.mjs` — pure reference mapping for the route-level
  `verificationFailedResponse` / `settlementFailedResponse` callbacks:
  - `409 operation_in_flight` with a short `Retry-After` and
    `retry: same_payment` while the outcome can resolve;
  - `503 payment_unresolved` with NO `Retry-After`, a named reason, and
    `retry: same_payment` once stuck;
  - unrecognized failures return `undefined`, so ordinary invalid payments keep
    the SDK's default `402`.
- `run.mjs` — offline self-check of that mapping contract.
- `wire-check.ts` — independent check against an `@x402/core` source checkout.
  It drives the real `x402HTTPResourceServer` / `x402ResourceServer` classes
  with a faked facilitator only, and records the control (stock) path and the
  callback path.
- `wire-evidence-base.json` — measured output against the base commit of PR
  #4308 (`911709c`): both paths still answer `402`.
- `wire-evidence-pr4308.json` — measured output against PR #4308 head
  (`9265d777`): callbacks answer `409` / `503` correctly, and the README example
  is measured emitting `Retry-After: 5` on the `503` branch.

## Local checks

- `node examples/x402-issue-4293/run.mjs` — offline mapping self-check.
- Wire check, from an `@x402/core` checkout that has `tsx` available:
  `npx tsx <CoreGuard>/examples/x402-issue-4293/wire-check.ts --core . --label <pin> --out <file>`

## Boundary

Response mapping only. No network, no keys, no signing, no settlement, no
durable storage in this example. `409`/`503` give a client permission to wait;
they are not proof that a payment is safe, final, or reconciled. The caller
still needs a durable recovery record and rail reconciliation before it can stop
waiting. `VERIFIED != SAFE`.

## Re-pin audit (2026-12-31)

- `repin-audit/evidence-3f64f48-to-df10aec.json` - pinned evidence for the
  verify402 production move `3f64f48` -> `df10aec` (test pin stays `3f64f48`),
  including the four commits, 26 changed files, 18 protected rule-surface
  blob pairs, restricted shared-file patches and one captured free LCX
  `/lcx/example` response.
- Module / CLI: `packages/x402/repin-audit.mjs` (`CG-X402-REPIN/1`).
- Profile: `spec/x402-repin-audit-v0.1.md`.
- Report: `docs/x402-ISSUE-4293-REPIN-AUDIT-2026-12-31.md`.
- Tests: `test/integrations/x402-repin-audit.test.mjs` (10/10, including
  negative controls for changed recovery/price files, paid-route additions,
  removed shared lines, pin moves, forged frozen digest and altered read-only
  body).

Full report: `docs/x402-ISSUE-4293-INDEPENDENT-VERIFICATION-2026-12-22.md`.
