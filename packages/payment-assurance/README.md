# @coreguard/payment-assurance (reference)

Deterministic, fail-closed **payment retry / re-sign assurance** reference (synthetic/offline).

- `verifyPinnedManifest({ dir, expectedManifestSha256, requirePin })`
- `verifyEvidenceAuthenticity(evidence, { now, purchaseId, hmacKey, requireSignature })`
- `createReplayGuard()` / `createFileReplayGuard(path)` (idempotency; conflict => fail closed)
- `issueDecisionReceipt(...)` / `verifyDecisionReceipt(receipt)`
- CLI: `node packages/payment-assurance/cli.mjs --input <case.json> [--replay-store <file>] [--idempotency-key <k>]`

Boundaries: reference/offline. No live rails, no custody, no signing, no settlement. `VERIFIED != SAFE`.

- Buyer value / commercial validation (reference): [`docs/payment-assurance/BUYER-VALUE-AND-COMMERCIAL-VALIDATION.md`](../../docs/payment-assurance/BUYER-VALUE-AND-COMMERCIAL-VALIDATION.md)
- Commercial pilot technical gaps: [`docs/payment-assurance/COMMERCIAL-PILOT-TECHNICAL-GAPS.md`](../../docs/payment-assurance/COMMERCIAL-PILOT-TECHNICAL-GAPS.md)

## Reference controls (evidence-first hardening)
- `evidence-contract.mjs` ? Rail Evidence Contract (Base/Stripe/generic shape validation + intent/authorization binding). Fail-closed.
- `assurance-controls.mjs` ? Trusted Evidence Provenance, Temporal Consistency policy, Payment Lifecycle State Machine, Operational Observability (decision log + reason catalog).
- `replay-cas.mjs` ? Versioned/CAS replay guard reference (fail-closed; single-host reference, not distributed HA).
- `docs/payment-assurance/SECURITY-THREAT-MODEL.md` ? threat model, trust boundaries, fail-closed invariants, residual risks.

All reference/offline. No live rails, no KMS/HSM production connection, no managed HA service, no independent security audit.
