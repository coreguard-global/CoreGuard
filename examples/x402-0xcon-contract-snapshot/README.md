# 0XCON Contract Snapshot — Stripe (single rail) Payment Assurance PoC (reference)

**Status:** synthetic/offline reference PoC kit. No live Stripe, no real funds, no production integration.

## Scenario (from Matthew's proposed starting point)
- Product: 0XCON Contract Snapshot ($99 USD)
- Rail: Stripe (single rail)
- Question: may the system issue/deliver a Contract Snapshot when payment evidence is missing/stale/conflicting/ambiguous?

## What this proves (reference)
- **Fail-closed delivery decisions** (10 cases): confirmed+matched allow-once, duplicate webhook event (no redelivery), duplicate delivery after already-issued snapshot, missing/delayed webhook (unknown), interrupted/ambiguous conflict, stale evidence, amount mismatch, settled-but-not-delivered (allow once), unjustified retry/expired auth, settled/no-second-charge.
- **Separation of concerns:** webhook/event dedupe != delivery dedupe != payment settlement/retry. (A settled payment does not justify duplicate delivery; a duplicate webhook does not justify a second delivery.)
- **Idempotency/replay protection:** same key + same decision = no re-exec; same key + different decision = conflict/HOLD.
- **Verifiable signed decision receipts** (Ed25519 + digest) and structured reason codes (independently re-verifiable by recomputing digest/signature).
- **Deterministic outputs** for identical inputs.

## What this does NOT prove / NOT do
- No live Stripe API/webhook integration, no Stripe production keys, no real charges, no PCI scope.
- **No live Stripe webhook-signature verification claim** (CoreGuard receipt signatures are verified here; Stripe raw-webhook signature verification requires a real/sandbox webhook integration step).
- **Webhook ACK semantics (production note):** `DENY_DUPLICATE_WEBHOOK_EVENT_NO_REDELIVERY` is a CoreGuard decision (no reprocessing/no redelivery). In a real Stripe integration the webhook endpoint should still return an appropriate HTTP acknowledgment after safe dedupe handling so Stripe does not keep retrying; this is an integration concern, not proven here.
- No 0XCON system access/integration/deployment.
- No production KMS/HSM/HA/idempotency service, no external security audit.
- `ALLOW` here is a policy/verification result in a synthetic model — **not** authorization to move funds or deliver in production. `VERIFIED != SAFE`.

## Run
```bash
node examples/x402-0xcon-contract-snapshot/run.mjs
```

## Acceptance criteria (for a funded PoC)
See `docs/payment-assurance/0XCON-STRIPE-POC-SCOPE.md`.
