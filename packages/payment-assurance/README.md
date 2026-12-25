# @coreguard/payment-assurance (reference)

Deterministic, fail-closed **payment retry / re-sign assurance** reference (synthetic/offline).

- `verifyPinnedManifest({ dir, expectedManifestSha256, requirePin })`
- `verifyEvidenceAuthenticity(evidence, { now, purchaseId, hmacKey, requireSignature })`
- `createReplayGuard()` / `createFileReplayGuard(path)` (idempotency; conflict => fail closed)
- `issueDecisionReceipt(...)` / `verifyDecisionReceipt(receipt)`
- CLI: `node packages/payment-assurance/cli.mjs --input <case.json> [--replay-store <file>] [--idempotency-key <k>]`

Boundaries: reference/offline. No live rails, no custody, no signing, no settlement. `VERIFIED != SAFE`.
