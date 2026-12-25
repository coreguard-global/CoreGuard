# CoreGuard Payment Assurance ? Product Sheet (draft)

## One-line
Independent, fail-closed verification for payment retry / re-sign decisions: **allow only when evidence justifies it; hold when unknown.**

## Problem
Payment systems and agents face ambiguous outcomes (timeout/ghost failure/late confirmation). Retrying or re-signing blindly can duplicate or misroute payments; treating unknown as failure is unsafe.

## What CoreGuard adds
A decision layer that separates:
1. Authorization validity/binding (who/what/amount/payee/expiry)
2. Money-side outcome evidence (landed/settled/conflict/unknown)
3. Retry/re-sign permission (allow / require new auth / hold / deny)

## Product components (roadmap)
- **Evidence Pack / Verifier** (shipped, synthetic): `examples/x402-payment-assurance`
- **SDK module** (reference): `packages/payment-assurance` (manifest pinning, replay guard, decision receipts)
- **Integration kit**: `docs/payment-assurance/INTEGRATION-KIT.md`
- **PoC proposal**: `docs/payment-assurance/POC-PROPOSAL.md`

## Commercial model (planning assumptions, not agreed pricing)
- Integration/setup fee (one-time)
- SDK/API subscription (monthly/annual)
- Usage-based verification volume tier
- Enterprise support/SLA (separate contract)

## Boundaries
Not a payment processor, not custody, not a signer, not settlement/finality oracle. `VERIFIED != SAFE`. Production use requires separate scoped integration, security review, and written agreement.
