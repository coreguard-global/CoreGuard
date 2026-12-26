# 0XCON Contract Snapshot — Stripe (single rail) Payment Assurance PoC (reference)

**Status:** synthetic/offline reference PoC kit. No live Stripe, no real funds, no production integration.

## Scenario (from Matthew's proposed starting point)
- Product: 0XCON Contract Snapshot ($99 USD)
- Rail: Stripe (single rail)
- Question: may the system issue/deliver a Contract Snapshot when payment evidence is missing/stale/conflicting/ambiguous?

## What this proves (reference)
- Fail-closed decisions for the exact risk cases: delayed/missing webhook, duplicate event, interrupted processing, unknown outcome, stale/expired evidence, amount/payee mismatch, settled-already (no second charge), unjustified retry.
- Idempotency/replay protection (same key + same decision = no re-exec; same key + different decision = conflict/HOLD).
- Independently verifiable decision receipt (Ed25519 + digest) and structured reason codes.
- Deterministic outputs for identical inputs.

## What this does NOT prove / NOT do
- No live Stripe API/webhook integration, no Stripe production keys, no real charges, no PCI scope.
- No 0XCON system access/integration/deployment.
- No production KMS/HSM/HA/idempotency service, no external security audit.
- `ALLOW` here is a policy/verification result in a synthetic model — **not** authorization to move funds or deliver in production. `VERIFIED != SAFE`.

## Run
```bash
node examples/x402-0xcon-contract-snapshot/run.mjs
```

## Acceptance criteria (for a funded PoC)
See `docs/payment-assurance/0XCON-STRIPE-POC-SCOPE.md`.
