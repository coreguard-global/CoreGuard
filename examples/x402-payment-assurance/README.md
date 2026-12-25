# CoreGuard Payment Assurance ? Retry / Re-sign Evidence Pack (synthetic, offline)

**Review pack for a narrow question:** when is a payment retry / re-signing justified by evidence, and when must execution remain on `HOLD`?

This is a **synthetic, offline, format-only** evidence package. It is **not** a live payment integration, not a settlement/finality oracle, not a security audit, and not a payment-success guarantee.

## What this pack shows

A fail-closed decision layer that separates three facts that must not be conflated:

1. **Is the authorization valid/bound?** (identity/intent/expiry/revocation/binding)
2. **Is retry/re-signing permitted by money-side evidence?** (not by a result message)
3. **Did the original payment actually settle?** (only money-side evidence can support that)

A result/status message (`failed`, `success`, `pending`, `queued`, etc.) is **never** treated as money-side evidence.

## Decision outcomes (review labels)

- `ALLOW_RETRY_WITH_FRESH_AUTHORIZATION` ? money-side evidence proves the prior attempt did not land after coverage; retry is allowed only with a **fresh authorization** (new id/window, same intent) and structured new evidence. *Policy/evidence input only; not a payment guarantee.*
- `REQUIRE_NEW_AUTHORIZATION` ? the attempt landed but failed; a new authorization is required (no blind retry).
- `HOLD` ? unknown/ambiguous/conflicting/missing evidence, missing fresh authorization, invalid/missing new evidence, or duplicate with no new evidence. Fail closed.
- `DENY` ? settled already confirmed, authorization expired/revoked (expiry boundary fail-closed: `evaluationTime >= validUntil`), or retry changes authorized intent.

## Evidence model (built on existing CoreGuard x402 work)

- Money-side evidence decisions are computed by the real **CG-X402-RESIGN-EVIDENCE/1** evaluator (`packages/x402/resign-evidence.mjs`, spec `spec/x402-resign-evidence-v0.2.json`); every absence case declares `finalized: true` explicitly.
- Policy-layer checks (authorization binding/expiry boundary, intent match, fresh-authorization requirement, duplicate/no-new-evidence, structured new-evidence validation) are explicit and fail-closed in the verifier.
- The verifier computes the decision from inputs; it does **not** read `expected` to decide. Computed results are then compared to expected labels.
- Manifest SHA-256 hashes are verified at runtime before evaluation.

## Cases (14)

1. Not landed after coverage (proven absence) + fresh authorization + new evidence -> `ALLOW_RETRY_WITH_FRESH_AUTHORIZATION`
2. Unknown outcome / "failed" message only (no money-side evidence) -> `HOLD`
3. Settled confirmed (ghost failure; balance moved) -> `DENY`
4. Landed but failed (rail non-success) -> `REQUIRE_NEW_AUTHORIZATION`
5. "success" message with no money-side evidence -> `HOLD`
6. Rail absent but coverage too short (not proven) -> `HOLD`
7. Amount mismatch / tampered re-sign -> `DENY`
8. Payee mismatch / tampered re-sign -> `DENY`
9. Expired authorization -> `DENY`
10. Duplicate same payload, no new evidence -> `HOLD`
11. Ambiguous rail (duplicate matching entries) -> `HOLD`
12. Evidence conflict (balance settled vs rail absent after coverage) -> `HOLD`
13. Expiry boundary (`evaluationTime == validUntil`) -> `DENY`
14. Not landed proven but fresh authorization missing -> `HOLD`

## Run

```bash
node examples/x402-payment-assurance/verify.mjs
```

## Files

- `bundle.json` ? case inputs + expected labels (synthetic)
- `verify.mjs` ? independent decision computation + manifest integrity check
- `build.mjs` ? regenerates manifest
- `manifest.json` ? SHA-256 over raw published file bytes
- `README.md`

## Boundary (non-claims)

- Synthetic/offline only. No real funds, wallets, customer data, credentials, signers, or live payment rails.
- `VERIFIED != SAFE`. A clean decision is a policy/evidence input only ? not a payment guarantee, not settlement, not finality.
- Unknown/ambiguous/conflicting/missing/invalid evidence => `HOLD` (fail closed).
- This pack does not claim compatibility with any specific BeyondGlobal/0XCON production system; any integration would require a separate scoped technical review and written agreement.
