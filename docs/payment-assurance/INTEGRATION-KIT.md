# CoreGuard Payment Assurance ? Integration Kit (v0.1)

**Status:** review-ready reference (synthetic/offline). Not a production integration.

- Commercial/buyer validation (reference): [BUYER-VALUE-AND-COMMERCIAL-VALIDATION.md](./BUYER-VALUE-AND-COMMERCIAL-VALIDATION.md)
- Technical gaps / pilot readiness: [COMMERCIAL-PILOT-TECHNICAL-GAPS.md](./COMMERCIAL-PILOT-TECHNICAL-GAPS.md)

## Goal
Evaluate whether a payment retry/re-sign is justified by evidence, or must `HOLD`.

## Integration surface (reference)

### 1) SDK/module (local reference)
Package: `packages/payment-assurance/index.mjs`

Exports:
- `verifyPinnedManifest({ dir, expectedManifestSha256 })` ? verifies manifest bytes + file hashes. If `expectedManifestSha256` is provided (external pin), it must match.
- `evaluate...` (see example verifier) ? compute decision from inputs.
- `createReplayGuard()` ? deterministic idempotency guard (conflict => fail closed).
- `issueDecisionReceipt(...)` ? emits a verifiable decision receipt (policy/evidence artifact only).

### 2) Decision API contract (proposed)
`POST /v1/payment-assurance/evaluate` (proposed; not deployed)

Input (JSON):
- `evaluationTime` (int)
- `authorization` (id, payer, payee, asset, amount, validUntil, status)
- `retry` (intent + kind + payloadHash + freshAuthorization when required)
- `priorAttempt` (samePayloadHash / refs)
- `newEvidence` (structured: source, digest, observedAt, boundToPurchaseId) ? boolean not accepted
- `resignEvidence` (CG-X402-RESIGN-EVIDENCE/1 input)

Output (JSON):
- `decision`: `ALLOW_RETRY_WITH_FRESH_AUTHORIZATION | REQUIRE_NEW_AUTHORIZATION | HOLD | DENY`
- `reason` (machine code)
- `engine` (underlying resign-evidence verdict/action)
- `receiptDigest` / receipt object
- `manifestSha256` (when pack/policy pinned)

### 3) Fail-closed rules
- Unknown/ambiguous/conflicting/missing/invalid evidence => `HOLD`
- Result text is not money-side evidence
- Expiry boundary: `evaluationTime >= validUntil` => `DENY`
- Intent mismatch / settled-confirmed => `DENY`
- Not-landed-proven requires fresh authorization (new id/window, same intent) + structured new evidence
- Manifest/file hash mismatch or pin mismatch => fail closed

## How to run the reference pack
```bash
node examples/x402-payment-assurance/verify.mjs
# optional external pin:
# node examples/x402-payment-assurance/verify.mjs --expected-manifest-sha256 sha256:<manifest-hash>
```

## Boundaries
Synthetic/offline reference only. No live rails, no signing, no settlement, no custody. `VERIFIED != SAFE`.
